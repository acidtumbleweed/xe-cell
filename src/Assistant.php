<?php

namespace App;

use Phpxe\Desktop\Desktop;
use XeAgent\Client\XeAgent;
use XeAgent\Client\XeAgentError;

require_once __DIR__ . '/../lib/XeAgent.php';

/**
 * The assistant: a person's question about their workbook goes to xe-agent (the local AI gateway every xe app shares)
 * with what the page knows (the sheets, the selection, the cells on show) and comes back as a reply and actions. The
 * workbook lives in the page, so the page carries the actions out (each an undo step) and runs the look-ups
 * (`read`), sending what it found back here for the next round. Nothing here touches a file or a cell.
 */
final class Assistant
{
    public const APP = 'com.acidtumbleweed.xecell';
    public const TASK = 'sheet-assistant';
    public const TASKS = [[
        'name' => self::TASK, 'label' => 'Help with a spreadsheet', 'effort' => 'medium', 'needs' => ['schema'],
        'description' => 'Reads the workbook and changes it on the person’s behalf: formulas, data, tables, formatting, sheets.',
    ]];
    public const READS = ['read'];
    public const CHANGES = ['set', 'rows', 'clear', 'format', 'table', 'table_totals', 'table_sort', 'resize_table', 'insert_rows', 'insert_cols', 'delete_rows', 'delete_cols', 'add_sheet', 'rename_sheet', 'delete_sheet', 'column_width', 'row_height', 'highlight', 'dropdown', 'theme', 'select'];
    public const MAX_STEPS = 4; // rounds of look-ups and answers for one question
    public const MAX_PROMPT = 4000;
    public const MAX_HISTORY = 6; // earlier questions sent along
    public const MAX_CONTEXT = 40000; // characters of the workbook's state as JSON
    public const MAX_FOUND = 30000; // characters of look-up results per round
    public const MAX_ACTIONS = 40;
    public const MAX_BLOCK_ROWS = 500;
    public const MAX_BLOCK_COLS = 64;
    public const MAX_TEXT = 4000;
    public const MAX_FUNCTIONS = 200;

    private ?object $agent = null;
    private ?string $problem = null;
    private bool $tried = false;

    /** @param \Closure(): ?object $connect gives the xe-agent connection (null = not running), tried once per request */
    public function __construct(private \Closure $connect)
    {
    }

    /** The real thing: xe-agent through phpxe-desktop's local API, the app's key beside its other data. */
    public static function Make(): self
    {
        $dir = Desktop::IsDesktop() ? Desktop::DataDir() : dirname(__DIR__) . '/storage';
        return new self(fn() => XeAgent::Connect(self::APP, 'xe-cell', self::TASKS, $dir . '/xe-agent.key', 'A fast spreadsheet with tables, formulas and sheets.'));
    }

    /** GET /api/assistant → is there an agent to ask; POST → an answer. Returns [status, body]. */
    public function Handle(string $path, string $method, array $body): array
    {
        if ($path !== '/api/assistant')
            return [404, ['error' => 'Not found.']];
        try
        {
            if ($method !== 'POST')
                return [200, $this->State()];
            return [200, $this->Ask((string)($body['prompt'] ?? ''), (array)($body['history'] ?? []), (array)($body['context'] ?? []), (array)($body['steps'] ?? []))];
        }
        catch (AiError $e)
        {
            return [$e->status, ['error' => $e->getMessage(), 'type' => $e->type]];
        }
    }

    /** available = an agent answered the hello and allows the app; status = allowed | pending | blocked | off; message for the page. */
    public function State(): array
    {
        $a = $this->Agent();
        if ($a === null)
            return ['available' => false, 'status' => 'off', 'message' => $this->problem ?? 'Asking needs xe-agent: install it from xe-market and start it.'];
        $status = $a->Status();
        return [
            'available' => $status === 'allowed',
            'status' => $status,
            'message' => match ($status) {
                'allowed' => '',
                'pending' => 'xe-agent is waiting for you to allow xe-cell: open xe-agent.',
                default => 'xe-agent has blocked xe-cell. You can allow it again in xe-agent.',
            },
        ];
    }

    private function Agent(): ?object
    {
        if ($this->tried)
            return $this->agent;
        $this->tried = true;
        try
        {
            $this->agent = ($this->connect)();
        }
        catch (XeAgentError $e)
        {
            $this->problem = AiError::From($e)->getMessage();
            $this->agent = null;
        }
        return $this->agent;
    }

    /**
     * One round for a question. $history = earlier turns [{ask, reply}]; $context = the page's state of the workbook;
     * $steps = this question's earlier rounds [{answer (the JSON the agent gave), found (what the page looked up)}].
     * Returns reply, actions (cleaned, in order; `reads` says whether any are look-ups the page should run and send
     * back as another step), answer (to send back as that step's `answer`), effort, cost_usd.
     */
    public function Ask(string $prompt, array $history, array $context, array $steps): array
    {
        $prompt = mb_substr(trim($prompt), 0, self::MAX_PROMPT);
        if ($prompt === '')
            throw new AiError('Say what you’d like.', 422);
        $a = $this->Agent() ?? throw new AiError($this->problem ?? 'Asking needs xe-agent: install it from xe-market and start it.', 503, 'unavailable');
        $functions = array_slice(array_values(array_filter(array_map(fn($f) => is_string($f) ? mb_substr($f, 0, 160) : '', (array)($context['functions'] ?? [])), fn($f) => $f !== '')), 0, self::MAX_FUNCTIONS);
        unset($context['functions']);
        $messages = [];
        foreach (array_slice($history, -self::MAX_HISTORY) as $turn)
        {
            $ask = mb_substr(trim((string)($turn['ask'] ?? '')), 0, self::MAX_PROMPT);
            $reply = mb_substr(trim((string)($turn['reply'] ?? '')), 0, self::MAX_PROMPT);
            if ($ask !== '' && $reply !== '')
                array_push($messages, ['role' => 'user', 'content' => $ask], ['role' => 'assistant', 'content' => $reply]);
        }
        $messages[] = ['role' => 'user', 'content' => "The workbook now:\n" . self::Json(self::Trim($context, self::MAX_CONTEXT)) . "\n\nWhat the person asks: $prompt"];
        $steps = array_slice(array_values($steps), 0, self::MAX_STEPS - 1);
        foreach ($steps as $i => $step)
        {
            $answer = mb_substr((string)($step['answer'] ?? ''), 0, self::MAX_FOUND);
            $messages[] = ['role' => 'assistant', 'content' => $answer !== '' ? $answer : '{"reply":"","actions":[]}'];
            $messages[] = ['role' => 'user', 'content' => "What you looked up:\n" . self::Json(self::Trim((array)($step['found'] ?? []), self::MAX_FOUND))
                . ($i === self::MAX_STEPS - 2 ? "\n\nNow answer: no more look-ups." : '')];
        }
        $round = count($steps) + 1;
        try
        {
            $r = $a->Ask(self::TASK, $messages, [
                'system' => self::System($functions),
                'schema' => self::Schema(),
                'max_tokens' => 16000,
                'cache' => true, // the same instructions every time, and the conversation grows: both come again
                'summary' => $round === 1 ? "Spreadsheet: $prompt" : "Spreadsheet (round $round): $prompt",
            ]);
        }
        catch (XeAgentError $e)
        {
            throw AiError::From($e);
        }
        if (($r['stop'] ?? '') === 'refusal')
            throw new AiError('The agent wouldn’t do that.', 422, 'refusal');
        if (!is_array($r['data'] ?? null))
            throw new AiError(($r['stop'] ?? '') === 'max_tokens' ? 'The answer was cut short: ask for less at once, or pick a higher effort in xe-agent.' : 'The agent’s answer wasn’t in the expected form.', 502, 'bad_answer');
        $actions = [];
        foreach (array_slice((array)($r['data']['actions'] ?? []), 0, self::MAX_ACTIONS) as $raw)
        {
            $act = self::Clean(is_array($raw) ? $raw : []);
            if ($act !== null)
                $actions[] = $act;
        }
        $reads = $round < self::MAX_STEPS && (bool)array_filter($actions, fn($x) => in_array($x['type'], self::READS, true));
        return [
            'reply' => mb_substr(trim((string)($r['data']['reply'] ?? '')), 0, 8000),
            'actions' => $actions,
            'reads' => $reads,
            'answer' => $reads ? self::Json(['reply' => (string)($r['data']['reply'] ?? ''), 'actions' => $actions]) : '',
            'effort' => (string)($r['effort'] ?? ''),
            'cost_usd' => round((float)($r['cost_usd'] ?? 0), 4),
        ];
    }

    /**
     * An action as the page will run it, or null when its type is unknown: type, sheet, range, text (cut to size),
     * rows (at most MAX_BLOCK_ROWS × MAX_BLOCK_COLS texts) and options as name → value.
     */
    public static function Clean(array $raw): ?array
    {
        $type = (string)($raw['type'] ?? '');
        if (!in_array($type, [...self::READS, ...self::CHANGES], true))
            return null;
        $rows = [];
        foreach (array_slice(is_array($raw['rows'] ?? null) ? $raw['rows'] : [], 0, self::MAX_BLOCK_ROWS) as $row)
        {
            if (!is_array($row))
                continue;
            $rows[] = array_map(fn($v) => mb_substr(is_scalar($v) ? (string)(is_bool($v) ? ($v ? 'TRUE' : 'FALSE') : $v) : '', 0, self::MAX_TEXT), array_slice(array_values($row), 0, self::MAX_BLOCK_COLS));
        }
        $options = [];
        foreach (array_slice(is_array($raw['options'] ?? null) ? $raw['options'] : [], 0, 40) as $o)
        {
            $name = is_array($o) ? trim((string)($o['name'] ?? '')) : '';
            if ($name === '')
                continue;
            $v = $o['value'] ?? '';
            $options[mb_substr($name, 0, 80)] = mb_substr(is_bool($v) ? ($v ? 'true' : 'false') : (is_scalar($v) ? (string)$v : ''), 0, self::MAX_TEXT);
        }
        return [
            'type' => $type,
            'sheet' => mb_substr(trim((string)($raw['sheet'] ?? '')), 0, 100),
            'range' => mb_substr(trim((string)($raw['range'] ?? '')), 0, 40),
            'text' => mb_substr((string)($raw['text'] ?? ''), 0, self::MAX_TEXT),
            'rows' => $rows,
            'options' => $options,
        ];
    }

    /** A state cut down to $max characters of JSON: the rows go first, from the end, with a note saying so. */
    public static function Trim(array $data, int $max): array
    {
        while (strlen(self::Json($data)) > $max)
        {
            if (!empty($data['rows']) && is_array($data['rows']))
            {
                array_pop($data['rows']);
                $data['truncated'] = 'Rows after the ones shown were left out: read them if you need them.';
                continue;
            }
            if (is_array($data['cells'] ?? null) && $data['cells'])
            {
                array_pop($data['cells']);
                $data['truncated'] = 'Cells after the ones shown were left out: read a smaller range.';
                continue;
            }
            // A list of look-up results: cut the biggest one.
            $big = null;
            foreach ($data as $k => $v)
                if (is_array($v) && !empty($v['found']) && is_array($v['found']) && ($big === null || strlen(self::Json($v)) > strlen(self::Json($data[$big]))))
                    $big = $k;
            if ($big === null)
                return ['truncated' => 'Too much to send at once.'];
            $data[$big]['found'] = self::Trim($data[$big]['found'], max(1000, intdiv($max, 2)));
            if (strlen(self::Json($data[$big]['found'])) > intdiv($max, 2))
                $data[$big]['found'] = ['truncated' => 'Too much: read a smaller range.'];
        }
        return $data;
    }

    public static function Json(mixed $v): string
    {
        return json_encode($v, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    }

    // region the format

    /** Every field required ("" / [] when unused): optional fields make the format slow to compile. */
    public static function Schema(): array
    {
        return [
            'type' => 'object',
            'properties' => [
                'reply' => ['type' => 'string'],
                'actions' => ['type' => 'array', 'items' => [
                    'type' => 'object',
                    'properties' => [
                        'type' => ['type' => 'string', 'enum' => [...self::READS, ...self::CHANGES]],
                        'sheet' => ['type' => 'string'],
                        'range' => ['type' => 'string'],
                        'text' => ['type' => 'string'],
                        'rows' => ['type' => 'array', 'items' => ['type' => 'array', 'items' => ['type' => 'string']]],
                        'options' => ['type' => 'array', 'items' => [
                            'type' => 'object',
                            'properties' => ['name' => ['type' => 'string'], 'value' => ['type' => 'string']],
                            'required' => ['name', 'value'],
                            'additionalProperties' => false,
                        ]],
                    ],
                    'required' => ['type', 'sheet', 'range', 'text', 'rows', 'options'],
                    'additionalProperties' => false,
                ]],
            ],
            'required' => ['reply', 'actions'],
            'additionalProperties' => false,
        ];
    }

    /**
     * The instructions: who it is, the state it gets, every action, the rules, then the functions the engine has
     * (their signatures come from the page, where the engine lives). The same bytes for the same app version (no dates,
     * names or cells: those go in the user message), so xe-agent's agents can cache them.
     */
    public static function System(array $functions): string
    {
        $list = $functions ? "\n\nThe functions this spreadsheet has (use no others):\n" . implode("\n", $functions) : '';
        return "You are the assistant inside xe-cell, a spreadsheet app. You help the person with their workbook: write and "
            . "explain formulas, fill in data, make and change tables, format cells, add and tidy sheets. Every message starts "
            . "with the workbook now (JSON): sheets (name, used range, tables with their columns), the sheet on show, the "
            . "selection, the active cell, the theme, and the cells of the sheet on show as rows (a row number and its filled cells by "
            . "column letter; a formula shows as `=formula → what it shows`). Rows left out (`truncated`) and other sheets' "
            . "cells you can look up with read.\n\n"
            . "You answer with `reply` (plain sentences to the person: short; say what you did and anything they should "
            . "check) and `actions`, carried out in order the moment you answer, each undoable. Every field of an action is "
            . "required: use \"\" or [] for the ones its type doesn't use. `sheet` names a sheet; \"\" = the sheet on show. "
            . "`range` is a cell or range on that sheet: A1, A1:C9, whole columns B:C, whole rows 3:5. Cell texts are what "
            . "a person would type: numbers, text, dates like 2025-03-01, TRUE/FALSE, or formulas starting with =.\n\n"
            . "Look-ups come back to you in the next message (you get " . self::MAX_STEPS . " rounds in all):\n"
            . "- read {sheet, range}: the filled cells' texts (a formula as `=formula → shown`), at most 2,000 cells.\n\n"
            . "Changes:\n"
            . "- set {sheet, range, text}: puts the text in every cell of the range; a formula is moved per cell like filling "
            . "down or right (relative references move, $ ones stay): =A2*B2 set on C2:C10 fills the column. A whole column or "
            . "row stops at the used cells.\n"
            . "- rows {sheet, range, rows}: writes a block: rows = a list of rows, each a list of cell texts, starting at the "
            . "range's top-left cell (the range's size doesn't matter). Use it for data and headers.\n"
            . "- clear {sheet, range}: empties the cells (formats stay).\n"
            . "- format {sheet, range, options}: options from: bold, italic, underline, strike (true/false); color, fill "
            . "(#rrggbb, or \"\" to take it away); align (left, center, right); size (9–20); style (normal, title, heading1, "
            . "heading2, total, good, bad, neutral, note, input); number_format (general, number, currency, accounting, percent, "
            . "scientific, date, longdate, time, datetime); decimals (0–10); symbol (a currency sign such as $ or €); borders "
            . "(all, outside, inside, top, bottom, left, right, none).\n"
            . "- table {sheet, range, text, options}: makes a table of the range (its first row = the headers; empty headers "
            . "get names) called text (\"\" = Table1, Table2…); options: style (blue, green, orange, purple, gray), totals (true "
            . "= a total row). The range needs the headers and at least one data row.\n"
            . "- table_totals {text (the table's name), options}: totals (true/false = a total row or none), and one option per "
            . "column to set its total: the header name = sum, average, count, countnums, min, max, stdev or none.\n"
            . "- table_sort {text (the table's name), options}: column (a header name), direction (asc or desc).\n"
            . "- resize_table {text (the table's name), range (its new cells; the headers stay in its first row)}.\n"
            . "- insert_rows, delete_rows {sheet, range (the rows: 3:5, or any cells in them)}; insert_cols, delete_cols {sheet, "
            . "range (the columns: B:C, or any cells in them)}: cells, formulas, formats and tables everywhere move along. "
            . "Insert puts the new rows above / columns to the left of the range.\n"
            . "- add_sheet {text (the name, or \"\")}; rename_sheet {sheet, text (the new name)}; delete_sheet {sheet}.\n"
            . "- column_width {sheet, range (the columns), text (pixels)}; row_height {sheet, range (the rows), text (pixels)}.\n"
            . "- highlight {sheet, range, options}: a highlight rule on the cells: kind (gt, lt, between, eq, contains, dup, "
            . "unique, top, bottom, above, below, blank, bar, scale); value1 and value2 (gt/lt/eq/contains take one, between "
            . "two, top/bottom a count); look (red, yellow, green, blue, redtext, bold); for bar: color (blue, green, red, "
            . "orange, purple); for scale: scale (gyr, ryg, wb, wr).\n"
            . "- dropdown {sheet, range, text (the choices: \"Yes,No,Maybe\", or a formula naming cells or a table column: "
            . "=Sheet2!A2:A20, =Products[Name]), options: strict (true = only those choices may be typed)}.\n"
            . "- theme {options}: the workbook's look (the state's `theme` says what it is now): preset (paper, ledger, report, "
            . "night, garden, bigprint, plain: a whole look), or any of font (system, humanist, rounded, narrow, serif, book, "
            . "mono, typewriter), palette (paper, slate, ocean, forest, plum, ember, rose, ink), size (11, 12, 13, 14, 15, 16 or "
            . "18: the cells' text size), density (compact, normal, roomy: how tall rows are), scheme (auto, light, dark), lines "
            . "(true/false: grid lines). Cells keep their own formats.\n"
            . "- select {sheet, range}: shows the person the cells.\n\n"
            . "Rules: use only the functions listed below, and references the way the sheet writes them (A1, Sheet2!B3, "
            . "Table1[Price], and [@Qty] for the same row inside a table: a formula using [@…] in a table column fills the "
            . "column). Use the sheet and table names in the state, never invented ones. Put headers in the first row of "
            . "data and make tables of lists people will add to. When the person asks a question, answer it in reply with "
            . "no actions (read first if the cells you need aren't in the state). Keep changes to what was asked and say in "
            . "reply what each one does; never clear or delete more than they asked for. When something is unclear, ask in "
            . "reply with no actions." . $list;
    }

    // endregion
}
