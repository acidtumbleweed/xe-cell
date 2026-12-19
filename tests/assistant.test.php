<?php

/*
 * The assistant's server side: the answer format, the instructions, cleaning the agent's actions, the rounds of
 * look-ups, and what the page gets when xe-agent isn't there. Run: php tests/assistant.test.php (a fake agent;
 * nothing is asked of a real one).
 */

require __DIR__ . '/../vendor/autoload.php';

use App\AiError;
use App\Assistant;
use XeAgent\Client\XeAgentError;

$passed = 0;
$failed = 0;
function eq(mixed $got, mixed $want, string $what): void
{
    global $passed, $failed;
    if ($got === $want) { $passed++; return; }
    $failed++;
    echo "FAIL $what\n  got:  " . json_encode($got, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE) . "\n  want: " . json_encode($want, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE) . "\n";
}

/** Stands in for xe-agent's client: canned answers, and it remembers what it was asked. */
final class FakeAgent
{
    public array $calls = [];
    public function __construct(private array $answers, private string $status = 'allowed') {}
    public function Status(): string { return $this->status; }
    public function Ask(string $task, array $messages, array $opts): array
    {
        $this->calls[] = ['task' => $task, 'messages' => $messages, 'opts' => $opts];
        $a = array_shift($this->answers) ?? ['reply' => 'Done.', 'actions' => []];
        if ($a instanceof XeAgentError) throw $a;
        return ['data' => $a, 'stop' => 'end', 'effort' => 'medium', 'cost_usd' => 0.0123];
    }
}

// The format: every object requires every property (optional fields make the grammar slow).
function optionalProps(array $schema, string $at = ''): array
{
    $out = [];
    if (($schema['type'] ?? '') === 'object')
    {
        $req = $schema['required'] ?? [];
        foreach ($schema['properties'] ?? [] as $k => $sub)
        {
            if (!in_array($k, $req, true)) $out[] = "$at$k";
            $out = [...$out, ...optionalProps($sub, "$at$k.")];
        }
        if (($schema['additionalProperties'] ?? null) !== false) $out[] = "{$at}additionalProperties";
    }
    if (($schema['type'] ?? '') === 'array') $out = [...$out, ...optionalProps($schema['items'] ?? [], "{$at}[].")];
    return $out;
}
eq(optionalProps(Assistant::Schema()), [], 'no optional fields anywhere in the schema');
eq(Assistant::Schema()['properties']['actions']['items']['properties']['type']['enum'], [...Assistant::READS, ...Assistant::CHANGES], 'the action types are the enum');

// The instructions are the same bytes every time and name every action.
$fns = ['SUM(number1, [number2, …])', 'IF(test, [value_if_true], [value_if_false])'];
eq(Assistant::System($fns) === Assistant::System($fns), true, 'byte-stable instructions');
eq(str_contains(Assistant::System($fns), 'SUM(number1, [number2, …])'), true, 'the functions are listed');
foreach ([...Assistant::READS, ...Assistant::CHANGES] as $type)
    eq((bool)preg_match('~[-, ]' . $type . '[ ,{]~', Assistant::System([])), true, "the instructions explain $type");
eq(preg_match('/20\d\d-\d\d-\d\d/', str_replace('2025-03-01', '', Assistant::System([]))), 0, 'no dates in the instructions');

// Cleaning actions.
eq(Assistant::Clean(['type' => 'make_coffee']), null, 'an unknown type is dropped');
eq(Assistant::Clean(['type' => 'theme', 'options' => [['name' => 'palette', 'value' => 'ocean'], ['name' => 'lines', 'value' => false]]])['options'], ['palette' => 'ocean', 'lines' => 'false'], 'a theme change keeps its options');
$a = Assistant::Clean(['type' => 'rows', 'sheet' => ' Sheet1 ', 'range' => 'A1', 'text' => '', 'rows' => [['Price', 3, true], 'not a row', [1.5]], 'options' => [['name' => 'style', 'value' => 'green'], ['name' => 'totals', 'value' => true], ['name' => '', 'value' => 'x'], 'junk']]);
eq($a, ['type' => 'rows', 'sheet' => 'Sheet1', 'range' => 'A1', 'text' => '', 'rows' => [['Price', '3', 'TRUE'], ['1.5']], 'options' => ['style' => 'green', 'totals' => 'true']], 'texts, rows and options cleaned');
$big = Assistant::Clean(['type' => 'rows', 'rows' => array_fill(0, 600, array_fill(0, 70, 'x'))]);
eq([count($big['rows']), count($big['rows'][0])], [Assistant::MAX_BLOCK_ROWS, Assistant::MAX_BLOCK_COLS], 'a block is cut to size');
eq(mb_strlen(Assistant::Clean(['type' => 'set', 'text' => str_repeat('é', 5000)])['text']), Assistant::MAX_TEXT, 'a long text is cut');

// Trimming the state.
$state = ['sheet' => 'Sheet1', 'rows' => array_map(fn($i) => ['n' => $i, 'A' => str_repeat('x', 100)], range(1, 100))];
$t = Assistant::Trim($state, 3000);
eq(strlen(Assistant::Json($t)) <= 3000, true, 'the state fits');
eq(count($t['rows']) > 0 && count($t['rows']) < 100 && isset($t['truncated']), true, 'rows went from the end, with a note');
eq(Assistant::Trim(['a' => 1], 100), ['a' => 1], 'a small state is untouched');

// Without xe-agent.
$off = new Assistant(fn() => null);
eq($off->Handle('/api/assistant', 'GET', []), [200, ['available' => false, 'status' => 'off', 'message' => 'Asking needs xe-agent: install it from xe-market and start it.']], 'the state without xe-agent');
eq($off->Handle('/api/assistant', 'POST', ['prompt' => 'hi'])[0], 503, 'asking without xe-agent');
eq($off->Handle('/api/elsewhere', 'GET', [])[0], 404, 'another path');
$pending = new Assistant(fn() => new FakeAgent([], 'pending'));
eq($pending->State()['available'], false, 'a pending app isn’t available');
eq(str_contains($pending->State()['message'], 'allow'), true, 'and the message says to allow it');
$blocked = new Assistant(fn() => throw new XeAgentError('blocked', 'No.'));
eq($blocked->State(), ['available' => false, 'status' => 'off', 'message' => 'xe-agent has blocked xe-cell. You can allow it again in xe-agent.'], 'a hello that fails');

// A question with a look-up round, then the answer.
$fake = new FakeAgent([
    ['reply' => 'Let me look.', 'actions' => [['type' => 'read', 'sheet' => '', 'range' => 'Sheet2!A1:B9', 'text' => '', 'rows' => [], 'options' => []], ['type' => 'nonsense']]],
    ['reply' => 'Added the totals.', 'actions' => [['type' => 'set', 'sheet' => '', 'range' => 'C2:C9', 'text' => '=A2*B2', 'rows' => [], 'options' => []], ['type' => 'format', 'sheet' => '', 'range' => 'C2:C9', 'text' => '', 'rows' => [], 'options' => [['name' => 'number_format', 'value' => 'currency']]]]],
]);
$as = new Assistant(fn() => $fake);
$ctx = ['sheet' => 'Sheet1', 'selection' => 'A1', 'rows' => [['n' => 1, 'A' => 'Price', 'B' => 'Qty']], 'functions' => $fns];
$r1 = $as->Ask('Total each row', [['ask' => 'hello', 'reply' => 'hi'], ['ask' => '', 'reply' => 'dropped']], $ctx, []);
eq($r1['reads'], true, 'the first round asks for a look-up');
eq(array_map(fn($x) => $x['type'], $r1['actions']), ['read'], 'only known actions come through');
eq($r1['answer'] !== '' && json_decode($r1['answer'], true)['reply'] === 'Let me look.', true, 'the answer to send back');
eq($r1['cost_usd'], 0.0123, 'the cost');
$m = $fake->calls[0]['messages'];
eq(array_map(fn($x) => $x['role'], $m), ['user', 'assistant', 'user'], 'history pairs then the question (an empty turn dropped)');
eq(str_contains($m[2]['content'], '"sheet":"Sheet1"') && str_contains($m[2]['content'], 'What the person asks: Total each row'), true, 'the state and the question');
eq(str_contains($m[2]['content'], 'functions'), false, 'the functions go in the instructions, not the state');
eq($fake->calls[0]['opts']['system'], Assistant::System($fns), 'the instructions with the functions');
eq($fake->calls[0]['opts']['cache'], true, 'cached');
eq($fake->calls[0]['opts']['summary'], 'Spreadsheet: Total each row', 'what the person reads when asked first');
$r2 = $as->Ask('Total each row', [], $ctx, [['answer' => $r1['answer'], 'found' => [['looked' => 'Sheet2!A1:B9', 'cells' => ['A1' => 'x']]]]]);
eq($r2['reads'], false, 'the second round answers');
eq(array_map(fn($x) => $x['type'], $r2['actions']), ['set', 'format'], 'the changes');
eq($r2['actions'][1]['options'], ['number_format' => 'currency'], 'options as name → value');
eq($r2['answer'], '', 'no answer to send back when done');
$m2 = $fake->calls[1]['messages'];
eq(array_map(fn($x) => $x['role'], $m2), ['user', 'assistant', 'user'], 'the question, the agent’s round, what was found');
eq($m2[1]['content'], $r1['answer'], 'the agent’s own answer comes back to it');
eq(str_starts_with($m2[2]['content'], "What you looked up:\n") && str_contains($m2[2]['content'], '"A1":"x"'), true, 'the look-up results');
eq($fake->calls[1]['opts']['summary'], 'Spreadsheet (round 2): Total each row', 'the round in the summary');

// The last round says so, and reads then don't loop.
$fake3 = new FakeAgent([['reply' => 'Still looking', 'actions' => [['type' => 'read', 'range' => 'A1']]]]);
$as3 = new Assistant(fn() => $fake3);
$steps = array_fill(0, Assistant::MAX_STEPS - 1, ['answer' => '{"reply":"","actions":[]}', 'found' => []]);
$r3 = $as3->Ask('x', [], $ctx, $steps);
eq($r3['reads'], false, 'no more rounds after the last');
eq(str_ends_with(end($fake3->calls[0]['messages'])['content'], 'Now answer: no more look-ups.'), true, 'the last round is told to answer');

// Trouble.
try { $as->Ask('   ', [], $ctx, []); eq(true, false, 'an empty question throws'); } catch (AiError $e) { eq($e->status, 422, 'an empty question'); }
$ref = new Assistant(fn() => new class { public function Status() { return 'allowed'; } public function Ask() { return ['stop' => 'refusal', 'data' => null]; } });
try { $ref->Ask('x', [], $ctx, []); eq(true, false, 'a refusal throws'); } catch (AiError $e) { eq([$e->status, $e->type], [422, 'refusal'], 'a refusal'); }
$cut = new Assistant(fn() => new class { public function Status() { return 'allowed'; } public function Ask() { return ['stop' => 'max_tokens', 'text' => '{']; } });
try { $cut->Ask('x', [], $ctx, []); eq(true, false, 'a cut answer throws'); } catch (AiError $e) { eq($e->status, 502, 'an answer cut short'); }
$limit = new Assistant(fn() => new FakeAgent([new XeAgentError('app_limit', 'Over.', '2026-01-02 00:00')]));
eq($limit->Handle('/api/assistant', 'POST', ['prompt' => 'x', 'context' => $ctx]), [429, ['error' => 'xe-cell has used what xe-agent allows it today. It has room again at 2026-01-02 00:00.', 'type' => 'app_limit']], 'xe-agent’s limit in the person’s words');
eq(AiError::From(new XeAgentError('unavailable', 'gone'))->status, 503, 'xe-agent gone');

echo "$passed passed, $failed failed\n";
exit($failed ? 1 : 0);
