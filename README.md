# xe-cell

A fast spreadsheet (an Excel alternative), built with [phpxe](https://github.com/acidtumbleweed/phpxe) and
[phpxe-desktop](https://github.com/acidtumbleweed/phpxe-desktop).

```bash
composer install
phpxe-desktop run
```

```bash
phpxe-desktop build
```

`dist/xe-cell` is the whole app in one file.

## The engine

`public/js/engine/` calculates workbooks in plain JavaScript (the same code runs in the window and in
Node): formulas with Excel's operators and precedence, references across sheets (`'My data'!A1`), whole
columns and rows (`A:A`, `3:5`), errors that flow through (`#DIV/0!`, `#N/A`, `#CIRC!` for loops) and
71 functions (SUM…, SUMIFS/COUNTIFS, IF/IFS/IFERROR, text, VLOOKUP/XLOOKUP/INDEX/MATCH, dates).
Custom functions: `book.defineFunction('DOUBLE', ([x]) => …)`.

```js
import { Workbook } from './js/engine/index.js';
const book = new Workbook();
const s = book.addSheet('Sheet1');
book.set(s, 0, 0, '2');            // A1
book.set(s, 0, 1, '=A1*10');       // B1 → 20; returns the cells whose values changed
book.value(s, 0, 1);
```

Why it's fast: numbers live in typed arrays, formulas filled down a column share one compiled function,
and a change recalculates only the cells it reaches, in dependency order.

`node benchmarks/engine.mjs 100000` (100k rows: a number, a formula on it and a running total, plus
whole-column SUM/AVERAGE/COUNTIF; 200k formulas), in Node 22:

| | |
|---|---|
| Load and calculate everything | 1.8 s |
| Memory per formula | ~390 bytes |
| Edit one cell (5 formulas reach it, incl. three over 100k rows) | 15 ms |
| Edit A1 (reaches the whole 100k running total) | 0.25 s |
| Edit a cell nothing reads | under 1 ms |

Tests: `node tests/engine.test.mjs`.

## The grid

`public/js/grid.js` draws only the visible cells on a canvas (native scroll bars, HiDPI); `public/js/app.js`
wires it to the workbook with undo/redo, the formula bar, the name box (type a cell or range to jump), sheet
tabs and a summary of the selection. The book autosaves in the window (localStorage) for now.

Keys: arrows, Ctrl+arrows (to the edge of data), Page Up/Down, Home/End, Tab/Enter, F2 or typing to edit,
Esc to cancel, Delete, Ctrl+A, Ctrl+Z/Y, Ctrl+D/R (fill down/right), Ctrl+C/X/V (TSV; formulas pasted inside
the app move their references). Drag a column edge to resize, double-click it to fit.

Formatting (the toolbar above the formula bar): cell styles (Title, Headings, Total, Good, Bad, Neutral,
Note, Input), text size, bold/italic/underline/strike (Ctrl+B/I/U/5), text and fill colours, borders (all,
outside, inside, one side, none; in any colour), alignment, and clear. Looks are stored once and shared
(`public/js/formats.js`), undo covers them, and pasting cells copied in the app carries them along.

Run it in a browser: `php -S 127.0.0.1:8200 -t public public/index.php`.
