// Tables, highlight rules, SUBTOTAL, typed dates and number formats. Run: node tests/tables.test.mjs
import { Workbook, parseInput, inputKind } from '../public/js/engine/index.js';
import { Tables, currentRegion, headerFixes, totalCells, defaultTotals, carryFormulas, hiddenRows, columnValues, sortPlan, dataEnd } from '../public/js/tables.js';
import { Rules } from '../public/js/cond.js';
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
eq(totalCells(t).map((e) => e[3]), ['Total', '', '=SUBTOTAL(109,C2:C5)'], 'total row cells');
eq(dataEnd(t), 4, 'data ends above the total row');
t.totals = false; t.r2 = 4;

// Calculated columns carry down.
eq(carryFormulas(book, { ...t, c2: 3, r2: 5 }, 5, new Set([0])), [], 'nothing above to carry');
book.set(0, 4, 3, '=C5*2');
eq(carryFormulas(book, { ...t, c2: 3, r2: 5 }, 5, new Set([0])), [[0, 5, 3, '=C6*2']], 'formula carried to a new row');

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

console.log(`${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
