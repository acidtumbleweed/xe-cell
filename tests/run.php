<?php

// Runs every test suite (composer test): the JavaScript ones in Node and the PHP ones, each in its own process, and
// exits 1 when any fails. Node is needed for the engine, formats, tables, shift, csv, formula and theme suites.

$root = dirname(__DIR__);
$node = trim((string)shell_exec('command -v node 2>/dev/null'));
if ($node === '')
{
    fwrite(STDERR, "Node.js isn't installed: the JavaScript suites (tests/*.test.mjs) need it.\n");
    exit(1);
}
$suites = [];
foreach (glob("$root/tests/*.test.mjs") ?: [] as $f)
    $suites[] = [$node, $f];
foreach (glob("$root/tests/*.test.php") ?: [] as $f)
    $suites[] = [PHP_BINARY, $f];

$failed = 0;
foreach ($suites as $argv)
{
    $name = basename($argv[1]);
    echo "▶ $name\n";
    $p = proc_open($argv, [0 => ['file', '/dev/null', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes, $root);
    if (!is_resource($p))
    {
        echo "  couldn't start\n";
        $failed++;
        continue;
    }
    $out = stream_get_contents($pipes[1]);
    $err = stream_get_contents($pipes[2]);
    fclose($pipes[1]);
    fclose($pipes[2]);
    $code = proc_close($p);
    $lines = array_values(array_filter(array_map('rtrim', explode("\n", trim($out . "\n" . $err)))));
    if ($code === 0)
        echo '  ' . (end($lines) ?: 'ok') . "\n";
    else
    {
        echo '  ' . implode("\n  ", $lines) . "\n  exit $code\n";
        $failed++;
    }
}
echo "\n" . (count($suites) - $failed) . ' of ' . count($suites) . " suites passed\n";
exit($failed ? 1 : 0);
