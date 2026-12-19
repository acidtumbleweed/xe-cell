<?php

/*
 * The file API: paths it accepts, saving and opening by path, the recent list. Run: php tests/files.test.php
 * (no desktop: dialogs aren't tried, those branches answer with an error).
 */

require __DIR__ . '/../vendor/autoload.php';

use App\Files;

$passed = 0;
$failed = 0;
function eq(mixed $got, mixed $want, string $what): void
{
    global $passed, $failed;
    if ($got === $want) { $passed++; return; }
    $failed++;
    echo "FAIL $what\n  got:  " . json_encode($got, JSON_UNESCAPED_SLASHES) . "\n  want: " . json_encode($want, JSON_UNESCAPED_SLASHES) . "\n";
}

$dir = sys_get_temp_dir() . '/xe-cell-files-' . bin2hex(random_bytes(4));
mkdir($dir);
$files = new Files($dir . '/data', false);

// Paths.
eq(Files::Check('/nowhere/book.cells', true), 'There’s no file at /nowhere/book.cells.', 'a missing file');
eq(Files::Check('book.cells', false), 'That isn’t a file path this app can use.', 'a relative path');
eq(Files::Check("$dir/notes.txt", false), 'Only .cells workbooks (or older .xecell ones) and .csv files open here.', 'another kind of file');
eq(Files::Check("$dir/missing/book.cells", false), "The folder $dir/missing doesn’t exist.", 'a folder that isn’t there');
eq(Files::Check("$dir/book.cells", false), null, 'a new file in a real folder');
eq(Files::Check("$dir", false) !== null, true, 'a folder isn’t a file');
eq(Files::IsAbsolute('C:\\Users\\me\\book.cells'), true, 'a Windows path is absolute');
eq(Files::KindOf('/a/B.CELLS'), 'cells', 'the kind ignores case');
eq(Files::KindOf('/a/old.xecell'), 'cells', 'an older .xecell is a cells file');
eq(Files::SafeName('../weird:name?.csv', 'cells'), 'weird name.cells', 'a safe suggested name');
eq(Files::SafeName('budget.cells', 'cells'), 'budget.cells', 'an older name gets the new extension');
eq(Files::SafeName('', 'csv'), 'Book1.csv', 'a default name');

// Save by path, open it back, the recent list.
$book = json_encode(['version' => 3, 'sheets' => [['name' => 'Sheet1', 'cells' => [[0, 0, 'hello']]]]]);
$saved = $files->Save("$dir/budget.cells", 'ignored', 'cells', $book);
eq($saved, ['path' => "$dir/budget.cells", 'name' => 'budget.cells', 'kind' => 'cells'], 'saved by path');
eq(file_get_contents("$dir/budget.cells"), $book, 'the file holds the text');
eq(glob("$dir/*.tmp"), [], 'no temp file left behind');
$opened = $files->Open("$dir/budget.cells");
eq([$opened['name'], $opened['kind'], $opened['text']], ['budget.cells', 'cells', $book], 'opened by path');
eq(array_map(fn($e) => $e['name'], $files->Recent()), ['budget.cells'], 'one recent file');

// Refusals.
eq($files->Save("$dir/budget.csv", '', 'cells', $book)['error'], 'The file name has to end in .cells.', 'the extension must fit the kind');
file_put_contents("$dir/old.xecell", $book);
$old = $files->Open("$dir/old.xecell");
eq([$old['name'], $old['kind']], ['old.xecell', 'cells'], 'an older .xecell opens as a workbook');
eq($files->Save("$dir/old.xecell", '', 'cells', $book)['kind'], 'cells', 'and saves back under its own name');
$files->Forget("$dir/old.xecell");
eq($files->Save("$dir/bad.cells", '', 'cells', 'not json')['error'], 'Nothing to save: that isn’t a workbook.', 'a workbook must be JSON');
eq($files->Save("$dir/x.cells", '', 'docx', '{}')['error'], 'That kind of file isn’t known here.', 'unknown kinds');
file_put_contents("$dir/plain.cells", 'hello');
eq($files->Open("$dir/plain.cells")['error'], 'plain.cells isn’t an xe-cell workbook.', 'a non-JSON .xecell');
eq($files->Open('')['error'], 'Choosing a file here needs the desktop app.', 'no dialog without the desktop');
eq($files->Save('', 'a', 'cells', $book)['error'], 'Choosing where to save needs the desktop app.', 'no save dialog without the desktop');

// CSV saves as it is, and the recent list orders by time, drops gone files and forgets.
eq($files->Save("$dir/list.csv", '', 'csv', "a,b\r\n1,2\r\n")['kind'], 'csv', 'csv saved');
eq(array_map(fn($e) => $e['name'], $files->Recent()), ['list.csv', 'budget.cells'], 'newest first');
unlink("$dir/list.csv");
eq(array_map(fn($e) => $e['name'], $files->Recent()), ['budget.cells'], 'a deleted file leaves the list');
eq($files->Forget("$dir/budget.cells")['recent'], [], 'forgotten');
$files->Save("$dir/budget.cells", '', 'cells', $book);
eq(count($files->Forget(null)['recent']), 0, 'the whole list cleared');

// The API routing.
[$status, $answer] = $files->Handle('/api/file/open', 'POST', ['path' => "$dir/budget.cells"]);
eq([$status, $answer['name']], [200, 'budget.cells'], 'POST open by path');
[$status, $answer] = $files->Handle('/api/file/open', 'POST', ['path' => "$dir/none.cells"]);
eq([$status, isset($answer['error'])], [422, true], 'an error answers 422');
[$status] = $files->Handle('/api/file/recent', 'GET', []);
eq($status, 200, 'GET recent');
[$status] = $files->Handle('/api/file/recent', 'POST', []);
eq($status, 404, 'wrong method = not found');
[$status] = $files->Handle('/api/file/other', 'GET', []);
eq($status, 404, 'unknown route');

// Tidy up.
foreach (glob("$dir/data/*") ?: [] as $f) unlink($f);
@rmdir("$dir/data");
foreach (glob("$dir/*") ?: [] as $f) unlink($f);
rmdir($dir);
echo "$passed passed, $failed failed\n";
exit($failed ? 1 : 0);
