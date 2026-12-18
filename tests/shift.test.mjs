// Inserting and deleting rows and columns: references, cells, formats, tables. Run: node tests/shift.test.mjs
import { Workbook, shiftRefs, MAX_ROWS, MAX_COLS } from '../public/js/engine/index.js';
import { shiftPlan, shiftRect, shiftTable, shiftKeys } from '../public/js/shift.js';
import { Formats } from '../public/js/formats.js';

let passed = 0, failed = 0;
const eq = (a, b, what) => {
  if (JSON.stringify(a) === JSON.stringify(b)) passed++;
  else { failed++; console.log('FAIL', what, '\n  got     ', JSON.stringify(a), '\n  expected', JSON.stringify(b)); }
};

// References follow inserted rows.
eq(shiftRefs('=A1+A5', 'S', 'S', 'row', 2, 1), '=A1+A6', 'a cell below the insert moves down');
eq(shiftRefs('=$A$5*2', 'S', 'S', 'row', 2, 3), '=$A$8*2', 'absolute references move too');
eq(shiftRefs('=SUM(A1:A10)', 'S', 'S', 'row', 5, 1), '=SUM(A1:A11)', 'a range grows when rows go inside it');
eq(shiftRefs('=SUM(A1:A10)', 'S', 'S', 'row', 10, 1), '=SUM(A1:A10)', 'rows added below a range leave it');
eq(shiftRefs('=SUM(A1:A10)', 'S', 'S', 'row', 0, 2), '=SUM(A3:A12)', 'rows added above a range move it');
eq(shiftRefs('=SUM(A:A)+SUM(3:3)', 'S', 'S', 'row', 0, 1), '=SUM(A:A)+SUM(4:4)', 'whole columns stay, whole rows move');
eq(shiftRefs('=SUM(A:A)+SUM(3:3)', 'S', 'S', 'col', 0, 1), '=SUM(B:B)+SUM(3:3)', 'whole rows stay, whole columns move');
// Deleting rows: references into them become #REF!, ranges shrink.
eq(shiftRefs('=A5', 'S', 'S', 'row', 1, -2), '=A3', 'a cell below deleted rows moves up');
eq(shiftRefs('=A3', 'S', 'S', 'row', 1, -2), '=#REF!', 'a deleted cell');
eq(shiftRefs('=SUM(A1:A10)', 'S', 'S', 'row', 1, -2), '=SUM(A1:A8)', 'a range over deleted rows shrinks');
eq(shiftRefs('=SUM(A2:A3)', 'S', 'S', 'row', 1, -2), '=SUM(#REF!)', 'a range wholly deleted');
eq(shiftRefs('=SUM(A3:A6)', 'S', 'S', 'row', 1, -2), '=SUM(A2:A4)', 'a range starting inside the deleted rows');
eq(shiftRefs('=SUM(A1:A3)', 'S', 'S', 'row', 2, -5), '=SUM(A1:A2)', 'a range ending inside the deleted rows');
eq(shiftRefs('=B1+C1', 'S', 'S', 'col', 1, -1), '=#REF!+B1', 'a deleted column');
// Other sheets.
eq(shiftRefs('=Other!A5+A5', 'S', 'Other', 'row', 0, 1), '=Other!A6+A5', 'only references to the changed sheet move');
eq(shiftRefs("='Other'!A5", 'S', 'other', 'row', 0, 1), '=Other!A6', 'sheet names match in any case');
eq(shiftRefs('=A5', 'S', 'Other', 'row', 0, 1), '=A5', 'a formula elsewhere is left alone');
eq(shiftRefs('=A5', 'S', 'S', 'row', 0, 0), '=A5', 'nothing to do');
eq(shiftRefs('12', 'S', 'S', 'row', 0, 1), '12', 'plain values are left alone');
eq(shiftRefs('=Table1[Price]', 'S', 'S', 'row', 0, 1), '=Table1[Price]', 'table references follow the table, not the text');
eq(shiftRefs('=A' + MAX_ROWS, 'S', 'S', 'row', 0, 1), '=#REF!', 'pushed off the sheet');

// A whole sheet: values move, formulas everywhere follow.
const book = new Workbook();
book.addSheet('Sheet1');
book.addSheet('Sheet2');
book.setMany([[0, 0, 0, '1'], [0, 1, 0, '2'], [0, 2, 0, '=A1+A2'], [0, 0, 1, '=SUM(A1:A2)'], [1, 0, 0, '=Sheet1!A3'], [0, 4, 0, 'last']]);
let plan = shiftPlan(book, 0, 'row', 1, 1);
book.setMany(plan.entries);
eq([book.input(0, 1, 0), book.input(0, 2, 0), book.input(0, 3, 0)], ['', '2', '=A1+A3'], 'cells moved down, the formula follows');
eq(book.input(0, 0, 1), '=SUM(A1:A3)', 'a range on the sheet grew');
eq(book.input(1, 0, 0), '=Sheet1!A4', 'a formula on another sheet follows');
eq([book.value(0, 3, 0), book.value(1, 0, 0), book.input(0, 5, 0)], [3, 3, 'last'], 'values after the move');
plan = shiftPlan(book, 0, 'row', 1, -2);
book.setMany(plan.entries);
eq([book.input(0, 0, 0), book.input(0, 1, 0), book.input(0, 2, 0), book.input(0, 3, 0)], ['1', '=A1+#REF!', '', 'last'], 'rows deleted: the formula lost a cell');
eq(book.input(0, 0, 1), '=SUM(A1:A1)', 'the range shrank to what is left');
eq(book.input(1, 0, 0), '=Sheet1!A2', 'the other sheet points at the moved formula');
plan = shiftPlan(book, 0, 'col', 0, 2);
book.setMany(plan.entries);
eq([book.input(0, 0, 2), book.input(0, 1, 2), book.input(0, 0, 3), book.input(1, 0, 0)], ['1', '=C1+#REF!', '=SUM(C1:C1)', '=Sheet1!C2'], 'columns inserted on the left');
book.setMany([[0, MAX_ROWS - 1, 0, 'end']]);
eq(shiftPlan(book, 0, 'row', 0, 1).error !== undefined, true, 'no room when the last row is in use');
eq(shiftPlan(book, 0, 'row', 0, -1).error, undefined, 'deleting always fits');

// Rectangles (tables, rules, lists).
const r = { r1: 2, c1: 1, r2: 6, c2: 3 };
eq(shiftRect(r, 'row', 8, 1), r, 'below: untouched');
eq(shiftRect(r, 'row', 0, 2), { r1: 4, c1: 1, r2: 8, c2: 3 }, 'above: moved');
eq(shiftRect(r, 'row', 3, 2), { r1: 2, c1: 1, r2: 8, c2: 3 }, 'inside: grows');
eq(shiftRect(r, 'row', 2, 1), { r1: 3, c1: 1, r2: 7, c2: 3 }, 'at the first row: moved, like other spreadsheets');
eq(shiftRect(r, 'row', 3, -2), { r1: 2, c1: 1, r2: 4, c2: 3 }, 'rows deleted inside: shrinks');
eq(shiftRect(r, 'row', 1, -10), null, 'wholly deleted');
eq(shiftRect(r, 'row', 0, -3), { r1: 0, c1: 1, r2: 3, c2: 3 }, 'top rows deleted: starts where the band was');
eq(shiftRect(r, 'col', 0, 1), { r1: 2, c1: 2, r2: 6, c2: 4 }, 'columns move it right');
eq(shiftRect({ r1: 0, c1: 2, r2: MAX_ROWS - 1, c2: 2 }, 'row', 5, -3), { r1: 0, c1: 2, r2: MAX_ROWS - 1, c2: 2 }, 'a whole column keeps its height');
eq(shiftRect({ r1: 3, c1: 0, r2: 3, c2: MAX_COLS - 1 }, 'row', 0, 1), { r1: 4, c1: 0, r2: 4, c2: MAX_COLS - 1 }, 'a whole row moves');

// Tables keep filters, totals and the sort with their columns.
const table = () => ({ name: 'T', sheet: 0, r1: 0, c1: 1, r2: 5, c2: 3, totals: true, totalFns: { 2: 'sum' }, filters: { 1: { hide: ['x'] } }, sort: { col: 2, dir: 'asc' } });
let t = table();
eq(shiftTable(t, 'col', 2, 1), true, 'column inserted inside');
eq([t.c1, t.c2, t.totalFns, t.filters, t.sort], [1, 4, { 3: 'sum' }, { 2: { hide: ['x'] } }, { col: 3, dir: 'asc' }], 'the filter, sum and sort moved right with their columns');
t = table();
eq(shiftTable(t, 'col', 2, -1), true, 'the filtered column deleted');
eq([t.c1, t.c2, t.totalFns, t.filters, t.sort], [1, 2, { 1: 'sum' }, {}, { col: 1, dir: 'asc' }], 'what was on the deleted column is gone, the rest moved left');
t = table();
eq(shiftTable(t, 'col', 1, -3), false, 'every column deleted: no table');
t = table();
eq(shiftTable(t, 'row', 0, -1), false, 'the header row deleted: no table');
t = table();
eq(shiftTable(t, 'row', 5, -1), true, 'the total row deleted');
eq([t.r1, t.r2, t.totals, t.totalFns], [0, 4, false, {}], 'totals switched off, data kept');
t = table();
eq(shiftTable(t, 'row', 1, -4), true, 'every data row deleted');
eq([t.r1, t.r2, t.totals], [0, 2, true], 'a header, one empty data row and the total row remain');
t = table();
eq(shiftTable(t, 'row', 5, 2), true, 'rows inserted above the total row');
eq([t.r1, t.r2], [0, 7], 'they join the data');
t = table();
eq(shiftTable(t, 'row', 6, 2), true, 'rows inserted under the table');
eq([t.r1, t.r2], [0, 5], 'the table is left as it was');

// Formats move with their cells.
const fm = new Formats();
fm.apply(0, { r1: 0, c1: 0, r2: 0, c2: 0 }, () => ({ b: 1 }));
fm.apply(0, { r1: 2, c1: 0, r2: 2, c2: 0 }, () => ({ i: 1 }));
fm.apply(0, { r1: 3, c1: 1, r2: 3, c2: 1 }, () => ({ u: 1 }));
let changes = fm.shift(0, 'row', 1, 2);
eq([fm.get(0, 0, 0), fm.get(0, 2, 0), fm.get(0, 4, 0), fm.get(0, 5, 1)], [{ b: 1 }, {}, { i: 1 }, { u: 1 }], 'formats below the insert moved down');
fm.undo(changes, true);
eq([fm.get(0, 2, 0), fm.get(0, 4, 0), fm.get(0, 3, 1)], [{ i: 1 }, {}, { u: 1 }], 'undo puts them back');
changes = fm.shift(0, 'row', 2, -1);
eq([fm.get(0, 2, 0), fm.get(0, 2, 1), fm.sheet(0).size], [{}, { u: 1 }, 2], 'a deleted row takes its format, the row under it moves up');
fm.undo(changes, false);
eq(fm.get(0, 2, 1), { u: 1 }, 'redo applies the after side');

// Widths and heights.
eq([...shiftKeys(new Map([[0, 50], [3, 80]]), 1, 2)], [[0, 50], [5, 80]], 'keys after the insert move');
eq([...shiftKeys(new Map([[0, 50], [1, 60], [3, 80]]), 1, -1)], [[0, 50], [2, 80]], 'a deleted key goes');

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
