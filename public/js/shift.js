// Inserting and deleting rows and columns: the plans that move everything along (cells and formulas on
// every sheet, formats, the rectangles of tables, highlight rules and dropdown lists). app.js turns them
// into one undoable change.
import { keyOf, sheetOfKey, rowOfKey, colOfKey, shiftRefs, MAX_ROWS, MAX_COLS } from './engine/index.js';

/**
 * A rectangle { r1, c1, r2, c2 } after `n` rows (axis 'row') or columns ('col') were inserted (n > 0) or
 * deleted (n < 0) at index `at`: the same object when nothing moved, a new one when it did, or null when
 * all of it was deleted. A whole column or row keeps its width.
 */
export function shiftRect(g, axis, at, n) {
  const rows = axis === 'row';
  const lo = rows ? g.r1 : g.c1;
  const hi = rows ? g.r2 : g.c2;
  const max = rows ? MAX_ROWS : MAX_COLS;
  if (!n || hi < at || (lo === 0 && hi === max - 1)) return g;
  let a;
  let b;
  if (n > 0) {
    if (lo >= at && lo + n >= max) return null;
    a = lo < at ? lo : lo + n;
    b = Math.min(max - 1, hi + n);
  } else {
    const end = at - n;
    if (lo >= at && hi < end) return null;
    a = lo < at ? lo : lo < end ? at : lo + n;
    b = hi < at ? hi : hi < end ? at - 1 : hi + n;
  }
  if (a === lo && b === hi) return g;
  return rows ? { ...g, r1: a, r2: b } : { ...g, c1: a, c2: b };
}

/**
 * Moves a table (in place) with inserted or deleted rows or columns; false when the table is gone (every
 * column deleted, or its header row): its cells stay as plain data. Rows inserted inside a table join it;
 * a deleted total row switches totals off; filters, totals and the sort stay with their columns.
 */
export function shiftTable(t, axis, at, n) {
  const g = shiftRect(t, axis, at, n);
  if (g === null) return false;
  if (axis === 'row') {
    if (n < 0 && t.r1 >= at && t.r1 < at - n) return false;
    if (n < 0 && t.totals && t.r2 >= at && t.r2 < at - n) { t.totals = false; t.totalFns = {}; }
    t.r1 = g.r1;
    t.r2 = g.r2;
    const least = t.r1 + 1 + (t.totals ? 1 : 0); // a header, one data row (and the total row)
    if (t.r2 < least) t.r2 = least;
    return true;
  }
  // Columns: what's kept per column is keyed by its place in the table.
  const place = (k) => {
    const c = t.c1 + k;
    if (c < at) return c - g.c1;
    if (n < 0 && c < at - n) return null;
    return c + n - g.c1;
  };
  const remap = (obj) => {
    const out = {};
    for (const [k, v] of Object.entries(obj || {})) { const to = place(Number(k)); if (to !== null) out[to] = v; }
    return out;
  };
  t.filters = remap(t.filters);
  t.totalFns = remap(t.totalFns);
  if (t.sort) { const to = place(t.sort.col); t.sort = to === null ? null : { ...t.sort, col: to }; }
  t.c1 = g.c1;
  t.c2 = g.c2;
  return true;
}

/**
 * The cell changes for inserting (n > 0) or deleting (n < 0) rows (axis 'row') or columns ('col') at
 * index `at` of a sheet: every cell from `at` on moves, and formulas on every sheet that refer to moved
 * cells follow them (references to deleted cells become #REF!). Returns { entries } for tx.cells, or
 * { error } when the sheet's last rows or columns are in use and there's no room.
 */
export function shiftPlan(book, sheet, axis, at, n) {
  const rows = axis === 'row';
  const used = book.usedArea(sheet);
  const last = rows ? used.r2 : used.c2;
  const max = rows ? MAX_ROWS : MAX_COLS;
  if (n > 0 && last >= at && last + n >= max) return { error: `There’s no room: the sheet’s last ${rows ? 'rows' : 'columns'} are in use.` };
  const target = book.sheets[sheet].name;
  const key = target.toUpperCase();
  // Every formula that may point at the moved cells, with its references moved.
  const texts = new Map();
  for (const [k, f] of book.formulas) {
    const s = sheetOfKey(k);
    if (s !== sheet && !f.source.toUpperCase().includes(key)) continue;
    const next = shiftRefs('=' + f.source, book.sheets[s].name, target, axis, at, n);
    if (next !== '=' + f.source) texts.set(k, next);
  }
  const out = new Map();
  const put = (s, r, c, v) => out.set(s + ',' + r + ',' + c, [s, r, c, v]);
  // Cells on the sheet from `at` on: cleared where they were, written where they land.
  const moved = [];
  book.eachFilled(sheet, 0, 0, used.r2, used.c2, (v, r, c) => {
    const x = rows ? r : c;
    const k = keyOf(sheet, r, c);
    const input = texts.get(k) ?? book.input(sheet, r, c);
    if (x < at) { if (texts.has(k)) put(sheet, r, c, input); return; }
    put(sheet, r, c, '');
    const to = n > 0 ? x + n : x < at - n ? null : x + n;
    if (to !== null && to < max) moved.push(rows ? [to, c, input] : [r, to, input]);
  });
  for (const [r, c, input] of moved) put(sheet, r, c, input);
  // Formulas on other sheets that named the moved cells.
  for (const [k, next] of texts) if (sheetOfKey(k) !== sheet) put(sheetOfKey(k), rowOfKey(k), colOfKey(k), next);
  return { entries: [...out.values()] };
}

/** A Map keyed by row or column index (widths, heights) after a shift: a new Map. */
export function shiftKeys(map, at, n) {
  const out = new Map();
  for (const [k, v] of map) {
    if (k < at) out.set(k, v);
    else if (n > 0) out.set(k + n, v);
    else if (k >= at - n) out.set(k + n, v);
  }
  return out;
}
