// Tables, highlight rules, SUBTOTAL, typed dates and number formats. Run: node tests/tables.test.mjs
import { Workbook, parseInput, inputKind, renameTableRefs, renameSheetRefs, moveFormula, tableRefText } from '../public/js/engine/index.js';
import { Tables, currentRegion, headerFixes, totalCells, defaultTotals, carryFormulas, hiddenRows, columnValues, sortPlan, dataEnd } from '../public/js/tables.js';
import { Rules } from '../public/js/cond.js';
import { Lists, choices, matchChoice } from '../public/js/lists.js';
import { formatValue } from '../public/js/formats.js';

let passed = 0, failed = 0;
const eq = (a, b, what) => {
  if (JSON.stringify(a) === JSON.stringify(b)) passed++;
  else { failed++; console.log('FAIL', what, '\n  got     ', JSON.stringify(a), '\n  expected', JSON.stringify(b)); }
};

// Typed input → numbers and the format they suggest.
eq(parseInput('$1,234.50'), 1234.5, 'currency typed');
eq(parseInput('3/15/2024'), 45366, 'US date typed');
eq(parseInput('2024-03-15 18:00'), 45366.75, 'ISO date and time');
eq(parseInput('31/4/2024'), '31/4/2024', 'no such date stays text');
eq(inputKind('12.5%'), { nf: 'percent', dp: 1 }, 'percent kind');
eq(inputKind('Mar 15, 2024'), { nf: 'date' }, 'month-name date kind');
eq(formatValue(45366, { nf: 'longdate' }), 'March 15, 2024', 'long date');
eq(formatValue(-1234.5, { nf: 'currency' }), '-$1,234.50', 'negative currency');
eq(formatValue(0.5, { nf: 'percent' }), '50%', 'percent');

// A small sheet.
const book = new Workbook();
book.addSheet('Data');
const rows = [['Item', 'Region', 'Price', ''], ['Apples', 'North', 1.2, ''], ['Pears', 'South', 0.8, ''], ['Plums', 'North', 2.5, ''], ['Figs', '', 3, '']];
book.setMany(rows.flatMap((row, r) => row.map((v, c) => [0, r, c, String(v)])));
const g = currentRegion(book, 0, 2, 1);
eq(g, { r1: 0, c1: 0, r2: 4, c2: 2 }, 'current region from one cell');
const tables = new Tables();
const t = tables.add(0, g);
eq(t.name, 'Table1', 'first name');
eq(tables.at(0, 3, 2) === t, true, 'cell inside');
eq(tables.at(0, 5, 2), null, 'cell outside');
eq(headerFixes(book, { ...t, c2: 3 }), [[0, 0, 3, 'Column4']], 'empty header gets a name');

// Looks: header with a filter button, banded rows.
eq(tables.look(t, 0, 1).btn, 'menu', 'header button');
eq(!!tables.look(t, 2, 0)?.fill, true, 'band on the second data row');
eq(tables.look(t, 1, 0), null, 'no band on the first data row');

// Filtering by shown text.
const show = (r, c) => String(book.value(0, r, c) ?? '');
t.filters[1] = { hide: ['South', ''] };
eq(hiddenRows(t, show), [2, 4], 'rows the filter hides');
eq(columnValues(book, t, 1, show), [{ text: 'North', count: 2 }, { text: 'South', count: 1 }, { text: '', count: 1 }], 'distinct values, blanks last');
eq(tables.look(t, 0, 1).btn, 'filter', 'filtered header shows it');

// Sorting moves whole rows; blanks stay last.
book.set(0, 1, 3, '=C2*2');
const plan = sortPlan(book, { ...t, c2: 3 }, 2, 'desc');
eq(plan.order, [4, 3, 1, 2], 'sorted by price, largest first');
eq(plan.cells.find(([, r, c]) => r === 3 && c === 3)[3], '=C4*2', 'a formula moves with its row');

// SUBTOTAL skips hidden rows; the total row.
book.rowHidden = (s, r) => r === 2 || r === 4;
book.set(0, 6, 2, '=SUBTOTAL(109,C2:C5)');
eq(book.value(0, 6, 2), 3.7, 'SUBTOTAL over shown rows');
book.set(0, 7, 2, '=SUBTOTAL(9,C2:C7)');
eq(book.value(0, 7, 2), 3.7, 'SUBTOTAL leaves other SUBTOTALs out');
book.rowHidden = null;
book.setMany([[0, 6, 2, ''], [0, 7, 2, '']]);
t.totals = true; t.r2 = 5;
t.totalFns = defaultTotals(book, t);
eq(t.totalFns, { 2: 'sum' }, 'sum under the last numeric column');
eq(totalCells(t, book).map((e) => e[3]), ['Total', '', '=SUBTOTAL(109,Table1[Price])'], 'total row cells use the table');
eq(dataEnd(t), 4, 'data ends above the total row');
t.totals = false; t.r2 = 4;

// Calculated columns carry down.
eq(carryFormulas(book, { ...t, c2: 3, r2: 5 }, 5, new Set([0])), [], 'nothing above to carry');
book.set(0, 4, 3, '=C5*2');
eq(carryFormulas(book, { ...t, c2: 3, r2: 5 }, 5, new Set([0])), [[0, 5, 3, '=C6*2']], 'formula carried to a new row');
book.set(0, 5, 3, '=SUBTOTAL(109,Table1[Price])');
eq(carryFormulas(book, { ...t, c2: 3, r2: 5 }, 5, new Set([0])), [], 'a cell in use isn’t written over');
eq(carryFormulas(book, { ...t, c2: 3, r2: 5 }, 5, new Set([0]), true), [[0, 5, 3, '=C6*2']], 'a fresh row (where the total row was) takes the formula');
eq(carryFormulas(book, { ...t, c2: 3, r2: 5 }, 5, new Set([0, 3]), true), [], 'a typed column is left alone');
book.set(0, 5, 3, '');

// Highlight rules.
const rules = new Rules();
rules.add({ sheet: 0, r1: 1, c1: 2, r2: 4, c2: 2, kind: 'gt', args: ['2'], look: 'green' });
eq(rules.lookFor(0, 3, 2, 2.5, book), { fill: '#c6efce', color: '#006100' }, 'greater than');
eq(rules.lookFor(0, 1, 2, 1.2, book), null, 'not greater');
eq(rules.lookFor(0, 1, 0, 'Apples', book), null, 'outside the range');
rules.add({ sheet: 0, r1: 1, c1: 2, r2: 4, c2: 2, kind: 'top', args: ['1'], look: 'bold' });
eq(rules.lookFor(0, 4, 2, 3, book).b, 1, 'top 1');
rules.add({ sheet: 0, r1: 1, c1: 1, r2: 4, c2: 1, kind: 'dup', args: [], look: 'red' });
eq(!!rules.lookFor(0, 1, 1, 'North', book), true, 'duplicate');
eq(rules.lookFor(0, 2, 1, 'South', book), null, 'not a duplicate');
rules.add({ sheet: 0, r1: 1, c1: 2, r2: 4, c2: 2, kind: 'bar', color: 'blue' });
eq(rules.lookFor(0, 4, 2, 3, book).bar.pct, 1, 'longest bar on the largest');
rules.clear(0, { r1: 0, c1: 2, r2: 10, c2: 2 });
eq(rules.list.length, 1, 'clearing a column keeps other rules');

// Structured references: Sales[Price], [@Qty], Sales[#Totals]…
{
  const b = new Workbook();
  b.addSheet('S');
  const data = [['Item', 'Price', 'Qty', 'Total'], ['a', 2, 3, ''], ['b', 4, 5, ''], ['c', 1, 6, '']];
  b.setMany(data.flatMap((row, r) => row.map((v, c) => [0, r, c, String(v)])));
  const ts = new Tables();
  const st = ts.add(0, { r1: 0, c1: 0, r2: 3, c2: 3 });
  st.name = 'Sales';
  b.tableLookup = (name, sheet, r, c) => {
    const x = name === null ? ts.at(sheet, r, c) : ts.byName(name);
    if (!x) return null;
    const headers = [0, 1, 2, 3].map((cc) => String(b.value(0, 0, cc)));
    return { sheet: x.sheet, r1: x.r1, c1: x.c1, r2: x.r2, c2: x.c2, totals: x.totals, headers };
  };
  b.setMany([1, 2, 3].map((r) => [0, r, 3, '=[@Price]*[@Qty]']));
  eq([1, 2, 3].map((r) => b.value(0, r, 3)), [6, 20, 6], 'calculated column with [@Col]');
  b.set(0, 5, 0, '=SUM(Sales[Total])');
  eq(b.value(0, 5, 0), 32, 'SUM over a table column');
  b.set(0, 5, 1, '=ROWS(Sales)+COLUMNS(Sales[[#All],[Price]:[Qty]])');
  eq(b.value(0, 5, 1), 5, 'ROWS and COLUMNS of table areas');
  b.set(0, 5, 2, '=Sales[[#Headers],[Qty]]');
  eq(b.value(0, 5, 2), 'Qty', 'header cell');
  b.set(0, 5, 3, '=Sales[Nope]');
  eq(String(b.value(0, 5, 3)), '#REF!', 'unknown column');
  b.setMany([[0, 4, 0, 'd'], [0, 4, 1, '10'], [0, 4, 2, '1'], [0, 4, 3, '=[@Price]*[@Qty]']]);
  st.r2 = 4;
  b.refreshTables();
  eq(b.value(0, 5, 0), 42, 'the table grew and the SUM followed');
  eq(renameTableRefs('=SUM(Sales[Price])+Sales[@Qty]', (n) => (n.table === 'Sales' ? { table: 'Shop' } : null)), '=SUM(Shop[Price])+Shop[@Qty]', 'rename a table in formulas');
  eq(moveFormula('=[@Price]*2', 3, 0), '=[@Price]*2', 'table references do not move when copied');
  eq(tableRefText({ table: 'T', area: 'totals', col1: 'A b', col2: null }), 'T[[#Totals],[A b]]', 'canonical text');
}

// A table on another sheet, looked up with INDEX/MATCH (what the assistant writes for a stats table)
{
  const b = new Workbook();
  b.addSheet('Party'); b.addSheet('Stats');
  const stats = [['Class', 'HP', 'HP_Lv'], ['Mage', 28, 3], ['Knight', 40, 5]];
  b.setMany(stats.flatMap((row, r) => row.map((v, c) => [1, r, c, String(v)])));
  const party = [['Name', 'Class', 'Level', 'HP'], ['Ada', 'Knight', 3, ''], ['Bo', 'Mage', 1, '']];
  b.setMany(party.flatMap((row, r) => row.map((v, c) => [0, r, c, String(v)])));
  const ts = new Tables();
  ts.add(1, { r1: 0, c1: 0, r2: 2, c2: 2 }).name = 'ClassStats';
  ts.add(0, { r1: 0, c1: 0, r2: 2, c2: 3 }).name = 'Party';
  b.tableLookup = (name, sheet, r, c) => {
    const x = name === null ? ts.at(sheet, r, c) : ts.byName(name);
    if (!x) return null;
    const headers = []; for (let cc = x.c1; cc <= x.c2; cc++) headers.push(String(b.value(x.sheet, x.r1, cc)));
    return { sheet: x.sheet, r1: x.r1, c1: x.c1, r2: x.r2, c2: x.c2, totals: x.totals, headers };
  };
  const f = '=INDEX(ClassStats[HP],MATCH([@Class],ClassStats[Class],0))+([@Level]-1)*INDEX(ClassStats[HP_Lv],MATCH([@Class],ClassStats[Class],0))';
  b.setMany([[0, 1, 3, f], [0, 2, 3, f]]);
  eq([b.value(0, 1, 3), b.value(0, 2, 3)], [50, 28], 'INDEX/MATCH into a table on another sheet');
  b.set(1, 2, 1, '44');
  eq(b.value(0, 1, 3), 54, 'a change on the other sheet reaches the formula');
}

// Renaming sheets
{
  const b = new Workbook();
  b.addSheet('Sheet1');
  b.addSheet('Data');
  b.setMany([[1, 0, 0, '4'], [0, 0, 0, '=SUM(Data!A1:A3)*2'], [0, 1, 0, "='Q1 Data'!A1"]]);
  eq(String(b.value(0, 1, 0)), '#REF!', 'unknown sheet');
  const e = b.renameSheet(1, 'Q1 Data');
  eq(e, [[0, 0, 0, "=SUM('Q1 Data'!A1:A3)*2"]], 'formulas naming the sheet are rewritten');
  b.setMany(e);
  eq([b.value(0, 0, 0), b.value(0, 1, 0)], [8, 4], 'both formulas read the renamed sheet');
  eq(b.sheetId('q1 data'), 1, 'found by its new name');
  eq(b.sheetId('Data'), -1, 'old name gone');
  let msg = '';
  try { b.renameSheet(1, 'Sheet1'); } catch (x) { msg = x.message; }
  eq(msg, 'There is already a sheet called Sheet1.', 'names stay unique');
  eq(renameSheetRefs('=data!B2+Other!A1', 'Data', 'New'), '=New!B2+Other!A1', 'any case, only that sheet');
}

// Deleting and moving sheets
{
  const b = new Workbook();
  b.addSheet('A'); b.addSheet('B'); b.addSheet('C');
  b.setMany([[1, 0, 0, '5'], [0, 0, 0, '=B!A1*2'], [2, 0, 0, '=SUM(B!A1:A3)+1']]);
  const before = b.sheetState();
  const e = b.deleteSheet(1);
  eq(e, [[0, 0, 0, '=#REF!*2'], [2, 0, 0, '=SUM(#REF!)+1'], [1, 0, 0, '']], 'references become #REF!, its cells are emptied');
  const back = e.map(([s, r, c]) => [s, r, c, b.input(s, r, c)]);
  b.setMany(e);
  eq([b.order, b.sheetId('B')], [[0, 2], -1], 'gone from the tabs and its name is free');
  b.setSheetState(before);
  b.setMany(back);
  eq([b.order, b.value(0, 0, 0), b.value(2, 0, 0)], [[0, 1, 2], 10, 6], 'undo brings it back with its formulas');
  b.moveSheet(2, 0);
  eq(b.order, [2, 0, 1], 'move to the front');
  b.moveSheet(2, 9);
  eq(b.order, [0, 1, 2], 'move past the end = last');
  b.deleteSheet(0); b.deleteSheet(1);
  let msg = '';
  try { b.deleteSheet(2); } catch (x) { msg = x.message; }
  eq(msg, 'A workbook keeps at least one sheet.', 'the last sheet stays');
}

// Dropdown lists
{
  const b = new Workbook();
  b.addSheet('Orders');
  b.addSheet('Lists');
  b.setMany([[1, 0, 0, 'Red'], [1, 1, 0, 'Green'], [1, 2, 0, 'red'], [1, 3, 0, ''], [1, 4, 0, 'Blue']]);
  const ls = new Lists();
  ls.add({ sheet: 0, r1: 1, c1: 1, r2: 20, c2: 1, source: '=Lists!A1:A10', strict: true });
  const rule = ls.at(0, 5, 1);
  eq(choices(b, rule, 5, 1), ['Red', 'Green', 'Blue'], 'choices from another sheet, once each, no blanks');
  eq(matchChoice(b, rule, 5, 1, 'green'), 'Green', 'typed text takes the list’s spelling');
  eq(matchChoice(b, rule, 5, 1, 'Pink'), null, 'not a choice');
  eq(matchChoice(b, rule, 5, 1, ''), '', 'empty is allowed');
  eq(choices(b, { sheet: 0, source: 'Yes, No, , yes' }, 0, 0), ['Yes', 'No'], 'typed choices');
  ls.clear(0, { r1: 5, c1: 1, r2: 6, c2: 1 });
  eq(ls.list.map((x) => [x.r1, x.r2]), [[1, 4], [7, 20]], 'clearing the middle of a column splits it');
  eq(ls.at(0, 5, 1), null, 'cleared cell');
  ls.list[0].source = '=Shop[Item]';
  eq(ls.rename((n) => (n.table === 'Shop' ? { table: 'Store' } : null)), true, 'rename reports a change');
  eq(ls.list[0].source, '=Store[Item]', 'sources follow table renames');
  ls.list[0].source = '=Lists!A1:A10';
  ls.renameSheet('lists', 'My Lists');
  eq(ls.list[0].source, "='My Lists'!A1:A10", 'sources follow sheet renames');
  // Numbers listed as their cells show them, and matched by value.
  b.setMany([[1, 0, 1, '1.2'], [1, 1, 1, '0.8']]);
  const money = { sheet: 0, source: "='My Lists'!B1:B2", strict: true };
  b.renameSheet(1, 'My Lists');
  const show = (v) => (typeof v === 'number' ? '$' + v.toFixed(2) : String(v));
  eq(choices(b, money, 0, 0, show), ['$1.20', '$0.80'], 'choices in their number format');
  eq(matchChoice(b, money, 0, 0, '1.2', show), '$1.20', 'a number matches its formatted choice');
  eq(matchChoice(b, money, 0, 0, '$0.80', show), '$0.80', 'formatted text matches');
}

console.log(`${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
