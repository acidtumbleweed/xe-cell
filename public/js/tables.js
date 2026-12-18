// Tables: a named block with a header row that styles itself (banded rows), grows when you type next
// to it, filters and sorts by column, and can carry a total row. The model is plain data; app.js turns
// its plans (cells to write, rows to hide) into undoable changes.
import { compare, isError, moveFormula, toText, tableRefText } from './engine/index.js';

export const TABLE_STYLES = {
  blue: { label: 'Blue', head: '#2f5597', band: '#dae3f3', total: '#b4c6e7' },
  green: { label: 'Green', head: '#4e7a32', band: '#e2efda', total: '#c6e0b4' },
  orange: { label: 'Orange', head: '#c55a11', band: '#fbe5d6', total: '#f8cbad' },
  purple: { label: 'Purple', head: '#6a2c91', band: '#ece2f4', total: '#d9c4ea' },
  gray: { label: 'Gray', head: '#525252', band: '#ededed', total: '#d6d6d6' },
};

/** Total row choices → SUBTOTAL codes (101–111 skip filtered rows). */
export const TOTALS = {
  none: { label: 'None' },
  sum: { label: 'Sum', code: 109 },
  average: { label: 'Average', code: 101 },
  count: { label: 'Count', code: 103 },
  countnums: { label: 'Count numbers', code: 102 },
  min: { label: 'Min', code: 105 },
  max: { label: 'Max', code: 104 },
  stdev: { label: 'StdDev', code: 107 },
};

/** The last data row (the total row, when there is one, comes after it). */
export const dataEnd = (t) => (t.totals ? t.r2 - 1 : t.r2);

export class Tables {
  constructor() {
    this.list = [];
  }

  /** A new table over g (its first row = the headers). */
  add(sheet, g, style = 'blue') {
    let n = 1;
    while (this.byName('Table' + n)) n++;
    const t = { name: 'Table' + n, sheet, r1: g.r1, c1: g.c1, r2: g.r2, c2: g.c2, style, banded: true, buttons: true, totals: false, totalFns: {}, filters: {}, sort: null };
    this.list.push(t);
    return t;
  }

  byName(name) { return this.list.find((t) => t.name.toLowerCase() === String(name).toLowerCase()) || null; }

  /** The table a cell is in (header and total rows included). */
  at(sheet, r, c) {
    for (const t of this.list) if (t.sheet === sheet && r >= t.r1 && r <= t.r2 && c >= t.c1 && c <= t.c2) return t;
    return null;
  }

  /** Tables that overlap a rectangle. */
  overlapping(sheet, g) {
    return this.list.filter((t) => t.sheet === sheet && !(g.r2 < t.r1 || g.r1 > t.r2 || g.c2 < t.c1 || g.c1 > t.c2));
  }

  remove(t) { this.list = this.list.filter((x) => x !== t); }

  /** Undo keeps whole copies (tables are few and small). */
  save() { return JSON.stringify(this.list); }
  load(json) { this.list = json ? JSON.parse(json) : []; }

  /** The look a table gives a cell (under the cell's own format), or null. active = the selected cell. */
  look(t, r, c, active) {
    const st = TABLE_STYLES[t.style] || TABLE_STYLES.blue;
    if (r === t.r1) {
      const k = c - t.c1;
      let btn = null;
      if (t.buttons) btn = t.filters[k]?.hide?.length ? 'filter' : t.sort?.col === k ? t.sort.dir : 'menu';
      return { b: 1, color: '#ffffff', fill: st.head, btn };
    }
    // The fills are fixed light colours, so the text is dark whatever the colour scheme (a cell's own colour still wins).
    if (t.totals && r === t.r2) return { b: 1, color: '#1d1b18', fill: st.total, bt: st.head, btn: active ? 'menu' : null };
    if (t.banded && (r - t.r1) % 2 === 0) return { color: '#1d1b18', fill: st.band };
    return null;
  }
}

/**
 * The block of filled cells around a cell (what Ctrl+T turns into a table when only one cell is
 * selected): grows while any cell along an edge, or just past it, holds something.
 */
export function currentRegion(book, sheet, r, c) {
  const filled = (rr, cc) => rr >= 0 && cc >= 0 && book.input(sheet, rr, cc) !== '';
  const g = { r1: r, c1: c, r2: r, c2: c };
  let grew = true;
  while (grew) {
    grew = false;
    const rowHas = (rr) => { for (let cc = g.c1 - 1; cc <= g.c2 + 1; cc++) if (filled(rr, cc)) return true; return false; };
    const colHas = (cc) => { for (let rr = g.r1 - 1; rr <= g.r2 + 1; rr++) if (filled(rr, cc)) return true; return false; };
    if (g.r1 > 0 && rowHas(g.r1 - 1)) { g.r1--; grew = true; }
    if (rowHas(g.r2 + 1)) { g.r2++; grew = true; }
    if (g.c1 > 0 && colHas(g.c1 - 1)) { g.c1--; grew = true; }
    if (colHas(g.c2 + 1)) { g.c2++; grew = true; }
  }
  return g;
}

/** Header cells a new table needs filled in (empty or repeated headers → Column1, Column2…). */
export function headerFixes(book, t) {
  const out = [];
  const seen = new Set();
  for (let c = t.c1; c <= t.c2; c++) {
    let h = String(book.value(t.sheet, t.r1, c) ?? '').trim();
    let name = h;
    let n = c - t.c1 + 1;
    while (!name || seen.has(name.toLowerCase())) name = 'Column' + n++;
    seen.add(name.toLowerCase());
    if (name !== h || book.formula(t.sheet, t.r1, c)) out.push([t.sheet, t.r1, c, name]);
  }
  return out;
}

/**
 * The total row's cells for a table: "Total" in the first column, =SUBTOTAL(109,Table1[Price]) where a
 * function is set (a table reference, so it follows the table as it grows).
 */
export function totalCells(t, book) {
  const out = [];
  for (let c = t.c1; c <= t.c2; c++) {
    const fn = TOTALS[t.totalFns[c - t.c1]];
    let input = '';
    if (fn?.code) input = `=SUBTOTAL(${fn.code},${tableRefText({ table: t.name, area: 'data', col1: toText(book.value(t.sheet, t.r1, c)), col2: null })})`;
    else if (c === t.c1) input = 'Total';
    out.push([t.sheet, t.r2, c, input]);
  }
  return out;
}

/** Sensible totals when the row is first switched on: a sum under the last column that has numbers. */
export function defaultTotals(book, t) {
  for (let c = t.c2; c > t.c1; c--) {
    let numbers = false;
    book.eachFilled(t.sheet, t.r1 + 1, c, dataEnd(t), c, (v) => { if (typeof v === 'number') numbers = true; return !numbers; });
    if (numbers) return { [c - t.c1]: 'sum' };
  }
  return {};
}

/**
 * The formulas a new data row takes from the row above (a "calculated column"): for each column
 * whose last row holds a formula and whose new cell is empty, the formula moved down a row.
 * fresh = the row's cells are being cleared in the same step (a total row that moves away), so
 * whatever is in them now doesn't count.
 */
export function carryFormulas(book, t, newRow, typed, fresh = false) {
  const out = [];
  const above = newRow - 1;
  if (above <= t.r1) return out;
  for (let c = t.c1; c <= t.c2; c++) {
    if (typed.has(c)) continue;
    const f = book.formula(t.sheet, above, c);
    if (f && (fresh || book.input(t.sheet, newRow, c) === '')) {
      try { out.push([t.sheet, newRow, c, moveFormula(f, 1, 0)]); } catch { /* left empty */ }
    }
  }
  return out;
}

/** Rows a table's filters hide. display(r, c) = the cell's text as shown. */
export function hiddenRows(t, display) {
  const keys = Object.keys(t.filters).filter((k) => t.filters[k]?.hide?.length);
  if (!keys.length) return [];
  const sets = keys.map((k) => [t.c1 + Number(k), new Set(t.filters[k].hide)]);
  const out = [];
  for (let r = t.r1 + 1; r <= dataEnd(t); r++) {
    for (const [c, hide] of sets) if (hide.has(display(r, c))) { out.push(r); break; }
  }
  return out;
}

/** The distinct shown values of a column with how often each appears (blanks as ''), sorted. */
export function columnValues(book, t, k, display) {
  const counts = new Map();
  const sample = new Map();
  const c = t.c1 + k;
  for (let r = t.r1 + 1; r <= dataEnd(t); r++) {
    const s = display(r, c);
    counts.set(s, (counts.get(s) || 0) + 1);
    if (!sample.has(s)) sample.set(s, book.value(t.sheet, r, c));
  }
  return [...counts.keys()]
    .sort((a, b) => (a === '' ? 1 : b === '' ? -1 : compare(sample.get(a), sample.get(b))))
    .map((s) => ({ text: s, count: counts.get(s) }));
}

/**
 * Sorting a table by one column: returns the cells to write (formulas moved with their rows) and
 * order[i] = the old row that lands at data row i. Blanks and errors stay at the bottom either way.
 */
export function sortPlan(book, t, k, dir) {
  const first = t.r1 + 1;
  const last = dataEnd(t);
  const c = t.c1 + k;
  const rows = [];
  for (let r = first; r <= last; r++) rows.push(r);
  const rank = (v) => (v === null || v === '' ? 2 : isError(v) ? 1 : 0);
  const sign = dir === 'desc' ? -1 : 1;
  rows.sort((a, b) => {
    const va = book.value(t.sheet, a, c);
    const vb = book.value(t.sheet, b, c);
    const ra = rank(va);
    const rb = rank(vb);
    if (ra || rb) return ra - rb || a - b;
    return sign * compare(va, vb) || a - b;
  });
  const cells = [];
  rows.forEach((from, i) => {
    const to = first + i;
    for (let cc = t.c1; cc <= t.c2; cc++) {
      let input = book.input(t.sheet, from, cc);
      if (from !== to && input.startsWith('=')) { try { input = moveFormula(input, to - from, 0); } catch { /* as is */ } }
      cells.push([t.sheet, to, cc, input]);
    }
  });
  return { cells, order: rows };
}
