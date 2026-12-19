# xe-cell

A fast spreadsheet: formulas, tables, highlight rules, themes, and an assistant that builds your sheets.
Built with [phpxe](https://github.com/acidtumbleweed/phpxe) and
[phpxe-desktop](https://github.com/acidtumbleweed/phpxe-desktop): one executable, no browser, no account.

- **Opens at once, recalculates as you type.** Formulas with Excel's operators and 76 functions (SUM, SUMIFS, IF,
  XLOOKUP, INDEX/MATCH, text, dates), references across sheets, whole columns and rows, errors that flow through.
  Numbers live in typed arrays and a change recalculates only what it reaches, so a column of 100,000 formulas
  edits in milliseconds.
- **Tables** with filters, sorting, total rows and calculated columns (`Table1[Price]`, `[@Qty]`), that grow as you
  type under them. **Highlight rules**, data bars and colour scales; **dropdown lists**; number formats and cell
  styles; right-click menus to insert and delete rows and columns.
- **A formula builder** helps as you type: suggestions, argument help, coloured outlines on the grid, click a cell to
  put it in, and a structure view of nested calls.
- **A theme per workbook**: font, text size, row height, colours, light or dark, saved with it.
- **Files**: `.cells` workbooks, CSV in and out, a recent list, autosave between runs.
- **An assistant**, through [xe-agent](https://github.com/acidtumbleweed/xe-agent): it reads the sheet on show and
  builds or changes it on request (tables, formulas, formats, rules, sheets, themes), every step undoable.

![A monthly budget: a table with totals, formulas, currency and percent formats, data bars and a highlight rule](docs/screenshots/budget.png)

| | |
|---|---|
| ![The assistant builds the sheet you describe](docs/screenshots/assistant.png) | ![The formula builder helps as you type](docs/screenshots/formula.png) |
| ![A theme per workbook: fonts, sizes, rows and colours](docs/screenshots/theme.png) | ![Night, with the right-click menu](docs/screenshots/night.png) |

## Install

Download `xe-cell-linux-x86_64` (or `-aarch64`) from the
[latest release](https://github.com/acidtumbleweed/xe-cell/releases/latest), make it executable and run it:

```bash
chmod +x xe-cell-linux-x86_64
./xe-cell-linux-x86_64
```

The first run offers to install it (a menu entry, `.cells` files open with it). It is also listed on
[xe-market](https://github.com/acidtumbleweed/xe-market), which installs and updates it. The default download brings
its own PHP; `-fetched` uses the PHP already on the computer when one fits (else downloads one) and `-system` needs a
PHP 8.2+ on the PATH. For the assistant, install xe-agent and allow xe-cell in it.

## Build it yourself

```bash
composer install
phpxe-desktop run
```

```bash
phpxe-desktop build
```

`dist/xe-cell` is the whole app in one file. `composer test` runs every test (Node for the engine and the page's
modules, PHP for files and the assistant).

## The engine

`public/js/engine/` calculates workbooks in plain JavaScript (the same code runs in the window and in
Node): formulas with Excel's operators and precedence, references across sheets (`'My data'!A1`), whole
columns and rows (`A:A`, `3:5`), errors that flow through (`#DIV/0!`, `#N/A`, `#CIRC!` for loops) and
76 functions (SUM…, ROWS/COLUMNS/ROW/COLUMN, SUMIFS/COUNTIFS, IF/IFS/IFERROR, text, VLOOKUP/XLOOKUP/INDEX/MATCH, dates).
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
tabs and a summary of the selection. The book autosaves in the window (localStorage), so closing and reopening
the app shows it as it was, file or no file.

**Writing formulas**: the formula bar colours what's typed (functions in bold, strings, matching brackets by
depth, and every reference in the colour of its outline on the grid, so you can see what a formula reads). Typing
a name lists the functions it could be (↑ ↓ to choose, Tab or Enter to take one, Escape to close the list); inside
a function the panel under the cell shows its arguments with the one you're on marked and a line about what it
does. Click a cell (or drag over a range) where a reference fits, right after `=`, `(`, a comma or an operator,
and it goes in. A formula with functions inside functions is laid out nested in the same panel as you type. The
*fx* button opens a picker of every function by category with a search box; picking one starts `=NAME(` in the
cell or puts it at the caret.

**Files** (File ▾): New, Open… (Ctrl+O), the recent files, Save (Ctrl+S), Save as… (Ctrl+Shift+S), Export the
sheet as CSV…, Close. A workbook is a `.cells` file (JSON: every sheet's cells as typed, formats, tables,
highlight rules, dropdown lists, widths and heights, the theme); `.csv` files open too (the separator is sniffed)
and the sheet on show exports as CSV of what the cells show. Files saved under the older `.xecell` name still open
and save back under it. In the desktop app the OS's own dialogs choose the files, the title shows the file's name
with a `*` while there's something to save, and `.cells` (and `.xecell`) files open in xe-cell from the file
manager. In a browser (`php -S`), Open takes a file from the computer and Save downloads one. Leaving a changed
book (New, Open, Close) asks first. The PHP behind it (`src/Files.php`, `/api/file/*`) only touches absolute
`.cells`/`.xecell`/`.csv` paths that came from a dialog, the recent list or the file the app was started with, and
writes by temp file + rename.

**Theme** (Theme ▾): each workbook has a look of its own, saved in the file: a preset (Paper, Ledger, Report, Night,
Garden, Big print, Plain) or any mix of font (system, humanist, rounded, narrow, serif, book serif, monospace,
typewriter: system fonts, nothing to download), text size (11–18 px: the default row height, column width and
headers scale with it), row density (compact, normal, roomy), a colour palette (Paper, Slate, Ocean, Forest, Plum,
Ember, Rose, Ink: the window, the grid's headers and lines, selection and buttons follow), light or dark or whatever
the system is, and grid lines on or off. A cell's own size and colours always win over the theme, and widths or
heights set by hand stay in pixels. Each change is an undo step; the assistant changes the theme too ("make this
dark with a serif font").

Keys: arrows, Ctrl+arrows (to the edge of data), Page Up/Down, Home/End, Tab/Enter, F2 or typing to edit,
Esc to cancel, Delete, Ctrl+A, Ctrl+Z/Y, Ctrl+D/R (fill down/right), Ctrl+C/X/V (TSV; formulas pasted inside
the app move their references), Ctrl++ / Ctrl+− (insert / delete the selected rows, or columns when whole
columns are selected). Drag a column or row edge to resize it, double-click the edge to fit.

**Right-click** a cell, a row number or a column letter for the menu: cut, copy, paste; insert rows above or
below and columns left or right (as many as are selected); delete the selected rows or columns; clear contents
or formatting; row height, column width, fit columns to their contents; format as a table, highlight cells.
Inserting and deleting moves everything along: formulas on every sheet follow the cells they point at (a
reference to a deleted cell becomes `#REF!`, a range over deleted rows shrinks, `A:A` stays `A:A`), formats,
tables (rows inserted inside a table join it; deleting its header row leaves the data as plain cells), highlight
rules, dropdown lists and widths and heights. One Ctrl+Z puts it all back.

Formatting (the toolbar above the formula bar): cell styles (Title, Headings, Total, Good, Bad, Neutral,
Note, Input), text size, bold/italic/underline/strike (Ctrl+B/I/U/5), text and fill colours, borders (all,
outside, inside, one side, none; in any colour), alignment, and clear. Looks are stored once and shared
(`public/js/formats.js`), undo covers them, and pasting cells copied in the app carries them along.

Number formats: General, Number, Currency, Accounting, Percent, Scientific, short and long dates, time,
date and time, plus more/fewer decimals. Typing `$12.50`, `15%`, `1,200`, `3/14/2025`, `2025-03-14 9:30`,
`Mar 14, 2025` or `9:30 pm` stores the number (dates as serial days, like other spreadsheets) and gives the
cell that format.

**Tables** (Table ▾ or Ctrl+T; one cell selected = the block of data around it): a header row with banded
rows in five colours. Type in the row under a table (under its total row, if it has one: the total row moves
down) or the column beside it and the table grows, taking the row's formatting with it; Tab from the last cell
of the last row adds a row; a formula typed into an empty table column fills the whole column, and new rows
carry those formulas down. Enter from the last row lands under the table, ready for the next one. Each
header's ▾ sorts (formulas move with their rows) and filters by value, with a search box; filtered rows are
hidden, their row numbers turn blue, and copying takes only what shows. The table menu renames it, changes
its colour, switches filter buttons, banded rows and a total row (Sum, Average, Count, Min, Max… through
`SUBTOTAL`, which counts only the rows a filter shows), clears filters, resizes the table (type the cells it
should cover: the header row stays, new columns get names, cells left outside stay as they are) or removes it.
Dragging the small mark at a table's bottom-right corner resizes it with the mouse.

**Assistant** (💬 Ask, or Ctrl+K): a drawer beside the grid where you ask about the sheet or say what to do:
"total each row in a new column", "make this a table with a total row, sorted by price", "why is C4 #VALUE!?",
"a sheet for March laid out like this one". It needs [xe-agent](https://github.com/acidtumbleweed/xe-agent) (from
xe-market) running: the first ask shows up there for you to allow, and nothing leaves the computer except through
it. Each question goes with the sheet on show (cells as typed and what formulas show, the tables, the selection)
and the list of functions; the assistant may look at other cells or sheets first (`read`), then answers with
changes it carries out here, through the same code as the buttons: write cells and formulas, format, number
formats, styles, borders, tables (make, total row, sort, resize), insert and delete rows and columns, sheets
(add, rename, delete), widths and heights, highlight rules, dropdown lists. Every change is listed under the
reply, each is an undo step, and **Undo these changes** under the reply takes them all back. The conversation
lives in the window until you clear it.

**Highlight ▾** (conditional formatting) for the selection: greater/less than, between, equal to, text
that contains, duplicate or unique values, top/bottom N, above/below average, blank cells, each in one of
six looks; data bars in five colours and four colour scales. Rules over whole columns cover rows added
later, and rules over a table's data follow it as it grows.

**Table references**: `=SUM(Table1[Price])`, `[@Price]*[@Qty]` (this row, inside the table), `Table1`
(its data), `Table1[#All]`, `Table1[#Headers]`, `Table1[#Totals]`, `Table1[[#Headers],[Qty]]` and
`Table1[[Price]:[Qty]]`. They follow the table as it grows, a total row writes them
(`=SUBTOTAL(109,Table1[Total])`), and renaming a table or a header rewrites the formulas that use it.
An unknown table or column gives `#REF!`.

**Dropdown lists** (List ▾): cells that offer choices from a table column (`=Products[Name]`, which grows
with the table), cells on any sheet (`=Lists!A2:A50`), a whole table (its first column) or choices you
type (`Yes, No, Maybe`). The selected cell shows an arrow; click it or press Alt+↓, type to narrow long
lists. With "Only allow these choices" anything else typed in is refused, and what's typed takes the
list's spelling (`plums` → `Plums`). Choices show as their cells do (a currency column lists `$1.20`), and a
number typed matches by value (`1.2` picks `$1.20`). Renaming the table, the column or the sheet updates the list.

**Sheets**: + adds one; double-click a tab to rename it (formulas and dropdowns that name it follow); drag a tab to
move it; right-click a tab to rename, insert a sheet before it, move it left or right, or delete it. Deleting turns
references to the sheet into `#REF!` and takes its tables, rules and dropdowns with it; Ctrl+Z brings it all back.

Run it in a browser: `php -S 127.0.0.1:8200 -t public public/index.php`.
