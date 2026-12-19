// The spreadsheet window: a workbook, the grid, the formula bar, sheet tabs, undo and autosave.
import { Workbook, FormulaError, a1, colName, parseRange, moveFormula, isError, toText, inputKind, renameTableRefs, sheetOfKey, rowOfKey, colOfKey, MAX_ROWS, MAX_COLS } from './engine/index.js';
import { Grid } from './grid.js';
import { Formats, STYLES, SIZES, NUMBER_FORMATS, withStyle, borderChange, formatValue, decimalsOf } from './formats.js';
import { Tables, dataEnd, carryFormulas, headerFixes, totalCells, hiddenRows } from './tables.js';
import { Lists, matchChoice } from './lists.js';
import { Rules } from './cond.js';
import { setupPanels, popup, closePopup, dialog, el } from './panels.js';
import { shiftPlan, shiftRect, shiftTable } from './shift.js';
import { setupFiles } from './files.js';
import { setupFormulaHelp } from './formula.js';
import { setupAssistant } from './assistant.js';
import { DEFAULT_THEME, cleanTheme, describeTheme } from './theme.js';
import { applyTheme, setupTheme } from './theme-panel.js';

const STORE = 'xe-cell-book'; // the autosaved working copy (per viewer, this window only); files are the File menu's
const $ = (id) => document.getElementById(id);

const book = new Workbook();
const formats = new Formats();
const tables = new Tables();
const rules = new Rules();
const lists = new Lists();
let panels;
let files;
let formulaHelp;
let assistant;
let themePanel;
let theme = { ...DEFAULT_THEME }; // the book's look (theme.js); saved with it
const undo = [];
const redo = [];
let grid;

// ---- Saving (a plain list of what was typed: it rebuilds exactly, formulas included) ----

function snapshot() {
  // Only the sheets shown, in tab order: ids in the file are positions, so things on sheets are renumbered.
  const at = new Map(book.order.map((id, i) => [id, i]));
  const onSheets = (items) => items.filter((x) => at.has(x.sheet)).map((x) => ({ ...x, sheet: at.get(x.sheet) }));
  return {
    version: 4, // 4 = theme added (3 and older open as the default theme)
    theme,
    styles: formats.styles,
    tables: onSheets(tables.list),
    rules: onSheets(rules.list),
    lists: onSheets(lists.list),
    sheets: book.order.map((id) => book.sheets[id]).map((s) => {
      const cells = [];
      for (let c = 0; c <= s.maxCol; c++) {
        const col = s.cols[c];
        if (!col) continue;
        for (let r = 0; r < col.len; r++) {
          const input = book.input(s.id, r, c);
          if (input !== '') cells.push([r, c, input]);
        }
      }
      const widths = grid?.widths.get(s.id);
      const heights = grid?.heights.get(s.id);
      return { name: s.name, cells, widths: widths ? [...widths] : [], heights: heights ? [...heights] : [], formats: formats.list(s.id) };
    }),
  };
}

function restore(data) {
  for (const s of data.sheets) {
    const id = book.addSheet(s.name);
    if (s.widths?.length) grid.widths.set(id, new Map(s.widths));
    if (s.heights?.length) grid.heights.set(id, new Map(s.heights));
  }
  const entries = [];
  data.sheets.forEach((s, id) => { for (const [r, c, input] of s.cells) entries.push([id, r, c, input]); });
  try {
    book.setMany(entries);
  } catch {
    // A formula the engine no longer reads: load the rest one by one.
    for (const e of entries) { try { book.setMany([e]); } catch { /* skipped */ } }
  }
  if (data.styles) formats.load(data.styles, data.sheets.map((s, id) => [id, s.formats || []]));
  if (data.tables) tables.load(JSON.stringify(data.tables));
  if (data.rules) rules.load(JSON.stringify(data.rules));
  if (data.lists) lists.load(JSON.stringify(data.lists));
  theme = cleanTheme(data.theme);
  book.refreshTables(); // formulas with Table1[…] were read before the tables were there
}

/** Puts the book's theme on the page and the grid (after a load, an undo, or the system switching light/dark). */
function applyBookTheme() {
  grid.setTheme(applyTheme(theme));
}

/** Changes the book's theme (a partial theme: just the fields that change) as one undo step; returns an error or null. */
function setTheme(partial) {
  return transact((tx) => tx.theme(partial));
}

/** Empties everything (book, looks, tables, rules, lists, sizes, history) for a new or opened file. */
function resetBook() {
  grid.cancelEdit();
  closePopup();
  book.reset();
  formats.reset();
  tables.load(null);
  rules.load(null);
  lists.load(null);
  grid.widths = new Map();
  grid.heights = new Map();
  grid.hidden = new Map();
  theme = { ...DEFAULT_THEME };
  undo.length = 0;
  redo.length = 0;
}

/** Replaces the workbook with a saved one (null = a new, empty one) and shows its first sheet. */
function loadBook(data) {
  resetBook();
  if (data?.sheets?.length) restore(data); else book.addSheet('Sheet1');
  applyBookTheme();
  grid.showSheet(book.order[0]);
  refilter();
  renderTabs();
  showActive();
  scheduleSave();
}

let saveTimer = 0;
let unsaved = false;
function saveNow() {
  clearTimeout(saveTimer);
  if (!unsaved) return;
  unsaved = false;
  try { localStorage.setItem(STORE, JSON.stringify(snapshot())); } catch { status('Couldn’t save in this window.'); }
}
function scheduleSave() {
  unsaved = true;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 400);
  files?.changed();
}
// Closing or reloading the window saves what the timer hasn't yet.
window.addEventListener('pagehide', saveNow);
document.addEventListener('visibilitychange', () => { if (document.hidden) saveNow(); });

// ---- Changing things (every change goes through transact, so one undo step puts it all back) ----

/** A refusal shown to the person as is (anything else thrown is a bug). */
class UserError extends Error {}

/**
 * Runs fn(tx) as one undo step. tx.cells(entries) writes [sheet, r, c, input]; tx.looks(sheet, g, change)
 * changes formats; tables and highlight rules may be changed directly (they're compared before/after).
 * Returns an error message (and changes nothing) or null.
 */
function transact(fn) {
  const tablesBefore = tables.save();
  const rulesBefore = rules.save();
  const listsBefore = lists.save();
  const cells = new Map(); // "s,r,c" → [s, r, c, before, after]
  const looks = [];
  let renamed = null; // [sheet, old name, new name]
  const sheetsBefore = book.sheetState();
  const layoutBefore = grid.layoutState();
  const themeBefore = JSON.stringify(theme);
  const t0 = performance.now();
  let evaluated = 0;
  const tx = {
    cells(entries) {
      const changes = entries.filter(([s, r, c, v]) => book.input(s, r, c) !== v);
      if (!changes.length) return;
      const befores = changes.map(([s, r, c]) => book.input(s, r, c));
      book.setMany(changes); // a bad formula throws before anything changes
      evaluated += book.stats.evaluated;
      changes.forEach(([s, r, c, v], i) => {
        const k = s + ',' + r + ',' + c;
        const e = cells.get(k);
        if (e) e[4] = v; else cells.set(k, [s, r, c, befores[i], v]);
      });
    },
    /** Renames a sheet: formulas and dropdown sources that name it follow. */
    renameSheet(id, name) {
      const old = book.sheets[id].name;
      let entries;
      try { entries = book.renameSheet(id, name); } catch (e) { throw new UserError(e.message); }
      if (book.sheets[id].name === old) return;
      renamed = renamed ? [id, renamed[1], book.sheets[id].name] : [id, old, book.sheets[id].name];
      lists.renameSheet(old, book.sheets[id].name);
      this.cells(entries);
    },
    /** Adds a sheet (named SheetN unless a name is given) and returns its id. */
    addSheet(name) {
      let n = book.order.length + 1;
      while (!name && book.sheetId('Sheet' + n) >= 0) n++;
      try { return book.addSheet(name || 'Sheet' + n); } catch (e) { throw new UserError(e.message); }
    },
    /** Deletes a sheet with its tables, rules and dropdowns; references to it become #REF!. */
    deleteSheet(id) {
      let entries;
      try { entries = book.deleteSheet(id); } catch (e) { throw new UserError(e.message); }
      tables.list = tables.list.filter((t) => t.sheet !== id);
      rules.load(JSON.stringify(rules.list.filter((x) => x.sheet !== id)));
      lists.list = lists.list.filter((x) => x.sheet !== id);
      this.cells(entries);
    },
    moveSheet(id, to) { book.moveSheet(id, to); },
    looks(sheet, g, change) {
      if ((g.r2 - g.r1 + 1) * (g.c2 - g.c1 + 1) > 500000) throw new UserError('That’s too many cells to format at once.');
      looks.push(...formats.apply(sheet, g, change));
    },
    /** Moves a sheet's formats with inserted or deleted rows or columns. */
    shiftLooks(sheet, axis, at, n) { looks.push(...formats.shift(sheet, axis, at, n)); },
    /** Changes the book's theme: the fields given over the ones it has. */
    theme(partial) { theme = cleanTheme({ ...theme, ...partial }); applyBookTheme(); },
  };
  try {
    fn(tx);
  } catch (e) {
    // Put back whatever this step had already done.
    formats.undo(looks, true);
    if (renamed) book.renameSheet(renamed[0], renamed[1]);
    book.setSheetState(sheetsBefore);
    const back = [...cells.values()].map(([s, r, c, b]) => [s, r, c, b]);
    if (back.length) { try { book.setMany(back); } catch { /* the old inputs were valid */ } }
    tables.load(tablesBefore);
    rules.load(rulesBefore);
    lists.load(listsBefore);
    if (grid.layoutState() !== layoutBefore) grid.setLayoutState(layoutBefore);
    if (JSON.stringify(theme) !== themeBefore) { theme = JSON.parse(themeBefore); applyBookTheme(); }
    if (e instanceof FormulaError) return 'That formula has a problem: ' + e.message;
    if (e instanceof UserError) return e.message;
    throw e;
  }
  const step = { cells: [...cells.values()].filter((e) => e[3] !== e[4]), looks };
  const tablesAfter = tables.save();
  const rulesAfter = rules.save();
  const listsAfter = lists.save();
  if (tablesAfter !== tablesBefore) step.tables = [tablesBefore, tablesAfter];
  if (rulesAfter !== rulesBefore) step.rules = [rulesBefore, rulesAfter];
  if (listsAfter !== listsBefore) step.lists = [listsBefore, listsAfter];
  if (renamed) step.sheet = renamed;
  const sheetsAfter = book.sheetState();
  if (JSON.stringify(sheetsAfter) !== JSON.stringify(sheetsBefore)) step.sheets = [sheetsBefore, sheetsAfter];
  const layoutAfter = grid.layoutState();
  if (layoutAfter !== layoutBefore) step.layout = [layoutBefore, layoutAfter];
  const themeAfter = JSON.stringify(theme);
  if (themeAfter !== themeBefore) step.theme = [themeBefore, themeAfter];
  if (!step.cells.length && !looks.length && !step.tables && !step.rules && !step.lists && !step.sheet && !step.sheets && !step.layout && !step.theme) return null;
  undo.push(step);
  if (undo.length > 500) undo.shift();
  redo.length = 0;
  afterChange(step);
  const ms = performance.now() - t0;
  if (evaluated) status(`Recalculated ${evaluated.toLocaleString()} formula${evaluated === 1 ? '' : 's'} in ${ms < 1 ? '<1' : Math.round(ms)} ms`);
  return null;
}

function afterChange(step) {
  if (step.cells.length) rules.changed();
  // Table1[…] references follow the tables: compile them again when a table or a header changed.
  if (step.tables || step.cells.some(([s, r, c]) => tables.list.some((t) => t.sheet === s && r === t.r1 && c >= t.c1 && c <= t.c2))) book.refreshTables();
  if (step.tables) refilter();
  if (step.sheet || step.sheets) {
    if (book.sheets[grid.sheet].deleted) grid.showSheet(book.order[0]);
    renderTabs();
  }
  grid.draw();
  showActive();
  scheduleSave();
}

function stepUndo(redoing) {
  const from = redoing ? redo : undo;
  const to = redoing ? undo : redo;
  const step = from.pop();
  if (!step) return;
  const side = redoing ? 1 : 0;
  if (step.tables) tables.load(step.tables[side]);
  if (step.rules) rules.load(step.rules[side]);
  if (step.lists) lists.load(step.lists[side]);
  if (step.sheets) book.setSheetState(step.sheets[side]); // before the cells: their texts name sheets
  if (step.sheet) book.renameSheet(step.sheet[0], step.sheet[redoing ? 2 : 1]); // before the cells: their texts name it
  if (step.layout) grid.setLayoutState(step.layout[side]);
  if (step.theme) { theme = JSON.parse(step.theme[side]); applyBookTheme(); }
  formats.undo(step.looks, !redoing);
  if (step.cells.length) book.setMany(step.cells.map(([s, r, c, b, a]) => [s, r, c, redoing ? a : b]));
  to.push(step);
  afterChange(step);
}

/** Writes what was typed, pasted or filled, with what follows from it (formats, growing tables). */
function commit(entries) {
  return transact((tx) => {
    const headers = headersTouched(entries);
    tx.cells(checkLists(entries));
    autoFormat(tx, entries);
    growTables(tx, entries);
    renamedHeaders(tx, headers);
  });
}

/**
 * Typed text in cells with a strict dropdown must be one of its choices (written in the list's own
 * spelling); anything else is refused, all or nothing.
 */
function checkLists(entries) {
  if (!lists.list.length) return entries;
  return entries.map((e) => {
    const [s, r, c, input] = e;
    const rule = lists.at(s, r, c);
    if (!rule?.strict || input.startsWith('=')) return e;
    const m = matchChoice(book, rule, r, c, input, shownText);
    if (m === null) throw new UserError(`“${input}” isn’t one of the choices for ${a1(r, c)}. Pick one from its list (Alt+↓).`);
    return [s, r, c, m];
  });
}

/** A value as its cell shows it (number format included): what dropdowns list. */
function shownText(v, sheet, r, c) {
  return formatValue(v, formats.get(sheet, r, c));
}

/** The sheet on show as rows of shown text (its used area), for a CSV export. */
function sheetRows() {
  const s = grid.sheet;
  const u = book.usedArea(s);
  const rows = [];
  for (let r = 0; r <= u.r2; r++) {
    const row = [];
    for (let c = 0; c <= u.c2; c++) row.push(book.input(s, r, c) === '' ? '' : shownText(book.value(s, r, c), s, r, c));
    rows.push(row);
  }
  return rows;
}

/** The tables whose header cells these entries write, with each header as it was. */
function headersTouched(entries) {
  const out = [];
  for (const [s, r, c] of entries) {
    const t = tables.list.find((x) => x.sheet === s && r === x.r1 && c >= x.c1 && c <= x.c2);
    if (t) out.push({ t, c, before: toText(book.value(s, r, c)) });
  }
  return out;
}

/**
 * After headers were typed over: empty or repeated ones get a name again (Column3), and formulas
 * that named the old column (Table1[Price], [@Price]) are rewritten to the new name.
 */
function renamedHeaders(tx, touched) {
  if (!touched.length) return;
  for (const t of new Set(touched.map((x) => x.t))) tx.cells(headerFixes(book, t));
  for (const { t, c, before } of touched) {
    const after = toText(book.value(t.sheet, t.r1, c));
    if (!before || before.toLowerCase() === after.toLowerCase()) continue;
    lists.rename((n) => (n.table && tables.byName(n.table) === t && !n.bare ? renameCols(n, before, after) : null));
    tx.cells(rewriteTableRefs((n, s, r, cc) => {
      const owner = n.table ? tables.byName(n.table) : tables.at(s, r, cc);
      return owner === t && !n.bare ? renameCols(n, before, after) : null;
    }));
  }
}

/** The changed column names of a reference when a header went from before to after, or null. */
function renameCols(n, before, after) {
  const same = (a) => a !== null && a.toLowerCase() === before.toLowerCase();
  const to = {};
  if (same(n.col1)) to.col1 = after;
  if (same(n.col2)) to.col2 = after;
  return Object.keys(to).length ? to : null;
}

/** Formulas with table references rewritten by match(ref, sheet, r, c) → changed fields or null. */
function rewriteTableRefs(match) {
  const out = [];
  for (const key of [...book.tableFormulas]) {
    const s = sheetOfKey(key);
    const r = rowOfKey(key);
    const c = colOfKey(key);
    const text = book.formula(s, r, c);
    if (!text) continue;
    const next = renameTableRefs(text, (n) => match(n, s, r, c));
    if (next !== text) out.push([s, r, c, next]);
  }
  return out;
}

/** "$12.50", "15%", "3/14/2025": the cell takes that number format if it has none yet. */
function autoFormat(tx, entries) {
  if (entries.length > 5000) return;
  for (const [s, r, c, input] of entries) {
    const kind = inputKind(input);
    if (!kind || formats.get(s, r, c).nf) continue;
    tx.looks(s, { r1: r, c1: c, r2: r, c2: c }, (f) => ({ ...f, ...kind }));
  }
}

/**
 * Typing just under a table adds a row (its calculated columns carry their formulas down; under a total
 * row, the total row moves down and the typed row takes its place), typing just right of it adds a
 * column, and a formula typed into an empty table column fills the whole column.
 */
function growTables(tx, entries) {
  const typed = entries.filter((e) => e[3] !== '');
  if (!typed.length) return;
  const at = new Set(typed.map(([s, r, c]) => s + ',' + r + ',' + c));
  const has = (s, r, c) => at.has(s + ',' + r + ',' + c);
  for (const t of tables.list) {
    const extra = [];
    const oldEnd = dataEnd(t);
    const oldC2 = t.c2;
    const oldR2 = t.r2;
    const totalsLook = t.totals ? rowLook(t, t.r2) : null;
    // Down: rows typed right under the table (each row is written at once, so the next one carries its formulas).
    while (true) {
      const r = t.r2 + 1;
      let hit = false;
      const cols = new Set();
      for (let c = t.c1; c <= t.c2; c++) if (has(t.sheet, r, c)) { hit = true; cols.add(c); }
      if (!hit || r >= MAX_ROWS - 1) break;
      if (!t.totals) {
        t.r2 = r;
        tx.cells(carryFormulas(book, t, r, cols));
        continue;
      }
      // The typed cells move up into the total row's place; the total row is written again one lower.
      const data = t.r2;
      const look = rowLook(t, r);
      const typed = new Map();
      for (const c of cols) typed.set(c, book.input(t.sheet, r, c));
      t.r2 = r;
      grid.typedMoved(t.sheet, r, data);
      tx.cells(newRowCells(t, data, typed));
      tx.looks(t.sheet, { r1: data, c1: t.c1, r2: data, c2: t.c2 }, (f, rr, c) => formats.styles[look[c - t.c1]]);
    }
    if (t.totals && t.r2 !== oldR2) tx.looks(t.sheet, { r1: t.r2, c1: t.c1, r2: t.r2, c2: t.c2 }, (f, rr, c) => formats.styles[totalsLook[c - t.c1]]);
    // Right: a column typed right beside the table.
    while (true) {
      const c = t.c2 + 1;
      let hit = false;
      for (let r = t.r1; r <= t.r2; r++) if (has(t.sheet, r, c)) hit = true;
      if (!hit) break;
      t.c2 = c;
      extra.push(...headerFixes(book, t));
    }
    // Highlight rules that covered the whole data area follow it down.
    if (dataEnd(t) !== oldEnd) {
      for (const rule of rules.list) {
        if (rule.sheet === t.sheet && rule.r1 === t.r1 + 1 && rule.r2 === oldEnd && rule.c1 >= t.c1 && rule.c2 <= t.c2) rule.r2 = dataEnd(t);
      }
      rules.stats.clear();
    }
    // Calculated columns: a formula typed into an otherwise empty column fills it.
    for (const [s, r, c, input] of typed) {
      if (s !== t.sheet || r <= t.r1 || r > dataEnd(t) || c < t.c1 || c > t.c2 || !String(input).startsWith('=')) continue;
      let others = 0;
      book.eachFilled(s, t.r1 + 1, c, dataEnd(t), c, (v, i) => { if (t.r1 + 1 + i !== r) others++; });
      if (others) continue;
      for (let rr = t.r1 + 1; rr <= dataEnd(t); rr++) {
        if (rr === r) continue;
        try { extra.push([s, rr, c, moveFormula(input, rr - r, 0)]); } catch { /* left empty */ }
      }
    }
    if (extra.length) tx.cells(extra);
    if (t.totals && (t.c2 !== oldC2 || t.r2 !== oldR2)) writeTotals(tx, t);
  }
}

/** The format ids of a table's cells in one row (to move a row's looks with it). */
function rowLook(t, r) {
  const out = [];
  for (let c = t.c1; c <= t.c2; c++) out.push(formats.idAt(t.sheet, r, c));
  return out;
}

/**
 * Every cell of a table's new data row at `row` (a row whose cells are being replaced, e.g. where the
 * total row was): what was typed (`typed`: column → input), else the formula the column carries down, else empty.
 */
function newRowCells(t, row, typed) {
  const carried = new Map(carryFormulas(book, t, row, new Set(typed.keys()), true).map((e) => [e[2], e[3]]));
  const out = [];
  for (let c = t.c1; c <= t.c2; c++) out.push([t.sheet, row, c, typed.has(c) ? typed.get(c) : carried.get(c) ?? '']);
  return out;
}

/**
 * Adds an empty data row at the end of a table (Tab from its last cell): calculated columns carry their
 * formulas down, the new row takes the looks of the row above it, a total row moves down. Throws a
 * UserError when the row under the table is in use.
 */
function addTableRow(tx, t) {
  if (t.r2 + 1 >= MAX_ROWS) throw new UserError('The sheet has no more rows.');
  for (let c = t.c1; c <= t.c2; c++) {
    if (book.input(t.sheet, t.r2 + 1, c) !== '') throw new UserError('The row under the table is in use: move that out of the way first.');
  }
  const data = t.totals ? t.r2 : t.r2 + 1;
  const above = rowLook(t, data - 1);
  const totalsLook = t.totals ? rowLook(t, t.r2) : null;
  t.r2++;
  tx.cells(newRowCells(t, data, new Map()));
  if (data - 1 > t.r1) tx.looks(t.sheet, { r1: data, c1: t.c1, r2: data, c2: t.c2 }, (f, rr, c) => formats.styles[above[c - t.c1]]);
  if (t.totals) {
    tx.looks(t.sheet, { r1: t.r2, c1: t.c1, r2: t.r2, c2: t.c2 }, (f, rr, c) => formats.styles[totalsLook[c - t.c1]]);
    writeTotals(tx, t);
  }
}

/** Enter from a table's last data row skips its total row: the row under the table is where the next row is typed. */
function enterIn(r, c) {
  const t = tables.at(grid.sheet, r, c);
  return t && t.totals && r === dataEnd(t) ? { r: t.r2 + 1, c } : null;
}

/** Tab from the last cell of a table's last data row adds a row and lands on it; otherwise null (an ordinary Tab). */
function tabIn(r, c) {
  const t = tables.at(grid.sheet, r, c);
  if (!t || r !== dataEnd(t) || c !== t.c2 || r <= t.r1) return null;
  const err = transact((tx) => addTableRow(tx, t));
  if (err) { status(err); return null; }
  return { r: r + 1, c: t.c1 };
}

/**
 * Gives a table new bounds (the header row stays where it is): cells outside stay as they are, new columns
 * get header names, filters and totals keep to their columns and a total row is written at the new end.
 */
function resizeTable(t, g) {
  const err = transact((tx) => {
    if (g.r1 !== t.r1) throw new UserError(`The header row stays where it is: start the range at row ${t.r1 + 1}.`);
    const least = t.r1 + 1 + (t.totals ? 1 : 0);
    if (g.r2 < least) throw new UserError('A table keeps its header row and at least one data row.');
    if (tables.overlapping(t.sheet, g).some((x) => x !== t)) throw new UserError('Tables can’t overlap another table.');
    if (t.totals) {
      // The total row lands on row g.r2: every cell there must be free, apart from the old total row's own.
      for (let c = g.c1; c <= g.c2; c++) {
        const old = g.r2 === t.r2 && c >= t.c1 && c <= t.c2;
        if (!old && book.input(t.sheet, g.r2, c) !== '') throw new UserError(`Row ${g.r2 + 1} holds data where the total row would go: move it, or delete those rows, first.`);
      }
      const clear = [];
      for (let c = t.c1; c <= t.c2; c++) clear.push([t.sheet, t.r2, c, '']);
      tx.cells(clear);
    }
    const place = (k) => { const c = t.c1 + k; return c >= g.c1 && c <= g.c2 ? c - g.c1 : null; };
    const remap = (obj) => { const out = {}; for (const [k, v] of Object.entries(obj || {})) { const to = place(Number(k)); if (to !== null) out[to] = v; } return out; };
    t.filters = remap(t.filters);
    t.totalFns = remap(t.totalFns);
    if (t.sort) { const to = place(t.sort.col); t.sort = to === null ? null : { ...t.sort, col: to }; }
    t.c1 = g.c1;
    t.c2 = g.c2;
    t.r2 = g.r2;
    tx.cells(headerFixes(book, t));
    if (t.totals) writeTotals(tx, t);
  });
  if (err) status(err); else status(`${t.name} is now ${a1(t.r1, t.c1)}:${a1(t.r2, t.c2)}.`);
  return err || null;
}

/** The Resize dialog of the table menu. */
async function askTableSize(t) {
  const v = await dialog('Resize the table', [{ label: 'The table’s cells (headers in the first row)', value: `${a1(t.r1, t.c1)}:${a1(t.r2, t.c2)}`, help: 'Cells left outside stay as they are; new columns get header names. Drag the corner mark at the table’s bottom right to do the same with the mouse.' }], 'Resize');
  grid.focus();
  if (!v) return;
  const g = parseRange(v[0].trim().replace(/\$/g, ''));
  if (!g) { status('“' + v[0] + '” isn’t a range like A1:D10.'); return; }
  resizeTable(t, g);
}

/** Writes a table's total row; each total takes its column's number format (a sum of prices shows as money). */
function writeTotals(tx, t) {
  tx.cells(totalCells(t, book));
  for (let c = t.c1; c <= t.c2; c++) {
    const col = formats.get(t.sheet, t.r1 + 1, c);
    const own = formats.get(t.sheet, t.r2, c);
    if (own.nf || !col.nf) continue;
    tx.looks(t.sheet, { r1: t.r2, c1: c, r2: t.r2, c2: c }, (f) => ({ ...f, nf: col.nf, dp: col.dp, sym: col.sym }));
  }
}

/** Works out the rows every table's filters hide and hands them to the grid (and SUBTOTAL). */
function refilter() {
  const bySheet = new Map();
  for (const t of tables.list) {
    const rows = hiddenRows(t, (r, c) => display(t.sheet, r, c));
    if (!rows.length) continue;
    if (!bySheet.has(t.sheet)) bySheet.set(t.sheet, new Set());
    for (const r of rows) bySheet.get(t.sheet).add(r);
  }
  for (const s of book.sheets) {
    const set = bySheet.get(s.id);
    grid.setHidden(s.id, set ? [...set].sort((a, b) => a - b) : []);
  }
  book.recalc([]); // SUBTOTALs count only what shows
}

/** A cell's text as it's shown (number format included): what filters list and match. */
function display(sheet, r, c) {
  const v = book.value(sheet, r, c);
  if (v === null || v === '') return '';
  return formatValue(v, formats.get(sheet, r, c));
}

/** Ctrl+D / Ctrl+R: copies the first row (column) of the selection over the rest, moving formulas. */
function fill(dir) {
  const g = grid.range();
  const used = book.usedArea(grid.sheet);
  const entries = [];
  if (dir === 'down') {
    const src = g.r1 === g.r2 ? g.r1 - 1 : g.r1;
    if (src < 0) return;
    for (let c = g.c1; c <= Math.min(g.c2, used.c2); c++) {
      const input = book.input(grid.sheet, src, c);
      for (let r = src + 1; r <= g.r2; r++) entries.push([grid.sheet, r, c, moveFormula(input, r - src, 0)]);
    }
  } else {
    const src = g.c1 === g.c2 ? g.c1 - 1 : g.c1;
    if (src < 0) return;
    for (let r = g.r1; r <= Math.min(g.r2, used.r2); r++) {
      const input = book.input(grid.sheet, r, src);
      for (let c = src + 1; c <= g.c2; c++) entries.push([grid.sheet, r, c, moveFormula(input, 0, c - src)]);
    }
  }
  const error = commit(entries);
  if (error) status(error);
}

// ---- Rows and columns ----

/**
 * Inserts (n > 0) or deletes (n < 0) rows (axis 'row') or columns ('col') at index `at` of the current
 * sheet, as one undo step: cells and formulas on every sheet, formats, tables, highlight rules, dropdown
 * lists and widths or heights all move along.
 */
function shiftSheet(axis, at, n) {
  const sheet = grid.sheet;
  const g = grid.range();
  const err = transact((tx) => {
    const plan = shiftPlan(book, sheet, axis, at, n);
    if (plan.error) throw new UserError(plan.error);
    const widened = [];
    tables.list = tables.list.filter((t) => {
      if (t.sheet !== sheet) return true;
      const c1 = t.c1;
      const c2 = t.c2;
      if (!shiftTable(t, axis, at, n)) return false;
      if (axis === 'col' && (t.c1 !== c1 || t.c2 !== c2)) widened.push(t);
      return true;
    });
    const move = (list) => list.map((x) => (x.sheet === sheet ? shiftRect(x, axis, at, n) : x)).filter(Boolean);
    rules.load(JSON.stringify(move(rules.list)));
    lists.list = move(lists.list);
    tx.cells(plan.entries);
    tx.shiftLooks(sheet, axis, at, n);
    grid.shiftLayout(sheet, axis, at, n);
    // New table columns get header names; a total row is written again over its new columns.
    for (const t of widened) {
      tx.cells(headerFixes(book, t));
      if (t.totals) writeTotals(tx, t);
    }
  });
  if (err) { status(err); grid.focus(); return err; }
  const count = Math.max(1, n);
  if (axis === 'row') grid.sel = { r: at, c: g.c1, r2: Math.min(MAX_ROWS - 1, at + count - 1), c2: g.c2 };
  else grid.sel = { r: g.r1, c: at, r2: g.r2, c2: Math.min(MAX_COLS - 1, at + count - 1) };
  grid.draw();
  showActive();
  grid.focus();
  const what = axis === 'row' ? 'row' : 'column';
  status(n > 0 ? `Inserted ${n} ${what}${n === 1 ? '' : 's'}.` : `Deleted ${-n} ${what}${n === -1 ? '' : 's'}. Ctrl+Z brings ${n === -1 ? 'it' : 'them'} back.`);
  return null;
}

/** Ctrl+plus: rows above the selection, or columns to its left when whole columns are selected. */
function insertAtSelection() {
  const g = grid.range();
  if (g.r1 === 0 && g.r2 === MAX_ROWS - 1) { if (g.c2 - g.c1 < MAX_COLS - 1) shiftSheet('col', g.c1, g.c2 - g.c1 + 1); return; }
  if (g.r2 - g.r1 < MAX_ROWS - 1) shiftSheet('row', g.r1, g.r2 - g.r1 + 1);
}

/** Ctrl+minus: the selected rows, or the selected columns when whole columns are selected. */
function deleteAtSelection() {
  const g = grid.range();
  if (g.r1 === 0 && g.r2 === MAX_ROWS - 1) { if (g.c2 - g.c1 < MAX_COLS - 1) shiftSheet('col', g.c1, -(g.c2 - g.c1 + 1)); return; }
  if (g.r2 - g.r1 < MAX_ROWS - 1) shiftSheet('row', g.r1, -(g.r2 - g.r1 + 1));
}

/** The selected rows and columns cut down to what's used (a whole column's rows end at the data). */
function sizeArea() {
  const g = grid.range();
  const used = book.usedArea(grid.sheet);
  const v = grid.visible || { r1: 0, c1: 0 };
  return { r1: g.r1, c1: g.c1, r2: Math.min(g.r2, Math.max(g.r1, used.r2, v.r1)), c2: Math.min(g.c2, Math.max(g.c1, used.c2, v.c1)) };
}

async function askWidth() {
  const g = sizeArea();
  const v = await dialog('Column width', [{ label: `Width in pixels (${g.c1 === g.c2 ? 'column ' + colName(g.c1) : 'columns ' + colName(g.c1) + '–' + colName(g.c2)})`, value: String(grid.width(grid.sel.c)), type: 'number' }], 'Set');
  grid.focus();
  if (!v) return;
  const px = Number(v[0]);
  if (!(px > 0)) { status('A width is a number of pixels.'); return; }
  const err = transact(() => { for (let c = g.c1; c <= g.c2; c++) grid.setWidth(c, px); });
  if (err) status(err);
}

async function askHeight() {
  const g = sizeArea();
  const v = await dialog('Row height', [{ label: `Height in pixels (${g.r1 === g.r2 ? 'row ' + (g.r1 + 1) : 'rows ' + (g.r1 + 1) + '–' + (g.r2 + 1)})`, value: String(grid.height(grid.sel.r)), type: 'number' }], 'Set');
  grid.focus();
  if (!v) return;
  const px = Number(v[0]);
  if (!(px > 0)) { status('A height is a number of pixels.'); return; }
  const err = transact(() => { for (let r = g.r1; r <= g.r2; r++) grid.setHeight(r, px); });
  if (err) status(err);
}

/** The right-click menu for cells, row headers, column headers and the corner. */
function contextMenu({ kind, x, y }) {
  const g = grid.range();
  const rows = g.r2 - g.r1 + 1;
  const cols = g.c2 - g.c1 + 1;
  const allRows = rows === MAX_ROWS;
  const allCols = cols === MAX_COLS;
  const s = (k) => (k === 1 ? '' : 's');
  const rowsLabel = rows === 1 ? `row ${g.r1 + 1}` : `rows ${g.r1 + 1}–${g.r2 + 1}`;
  const colsLabel = cols === 1 ? `column ${colName(g.c1)}` : `columns ${colName(g.c1)}–${colName(g.c2)}`;
  const it = (label, run, key = null, disabled = false) => el('button', { type: 'button', class: 'item', disabled, onclick: () => { closePopup(); run(); } }, el('span', { class: 'grow' }, label), key ? el('kbd', {}, key) : null);
  const hr = () => el('hr');
  const items = [
    it('Cut', () => grid.cut(), 'Ctrl+X'),
    it('Copy', () => grid.copy(), 'Ctrl+C'),
    it('Paste', () => grid.paste(), 'Ctrl+V'),
    hr(),
  ];
  if (kind !== 'col' && kind !== 'all' && !allRows) {
    items.push(it(`Insert ${rows} row${s(rows)} above`, () => shiftSheet('row', g.r1, rows), kind === 'row' ? 'Ctrl++' : null));
    items.push(it(`Insert ${rows} row${s(rows)} below`, () => shiftSheet('row', g.r2 + 1, rows)));
  }
  if (kind !== 'row' && kind !== 'all' && !allCols) {
    items.push(it(`Insert ${cols} column${s(cols)} left`, () => shiftSheet('col', g.c1, cols), kind === 'col' ? 'Ctrl++' : null));
    items.push(it(`Insert ${cols} column${s(cols)} right`, () => shiftSheet('col', g.c2 + 1, cols)));
  }
  if (kind !== 'col' && kind !== 'all' && !allRows) items.push(it(`Delete ${rowsLabel}`, () => shiftSheet('row', g.r1, -rows), kind === 'row' ? 'Ctrl+−' : null));
  if (kind !== 'row' && kind !== 'all' && !allCols) items.push(it(`Delete ${colsLabel}`, () => shiftSheet('col', g.c1, -cols), kind === 'col' ? 'Ctrl+−' : null));
  if (kind !== 'all') items.push(hr());
  items.push(it('Clear contents', () => grid.clearSelection(), 'Delete'));
  items.push(it('Clear formatting', () => formatCells(() => ({}))));
  if (kind !== 'all') {
    items.push(hr());
    if (kind !== 'col') items.push(it('Row height…', askHeight));
    if (kind !== 'row') {
      items.push(it('Column width…', askWidth));
      items.push(it(`Fit column${s(Math.min(cols, sizeArea().c2 - g.c1 + 1))} to contents`, () => {
        const a = sizeArea();
        const err = transact(() => { for (let c = a.c1; c <= a.c2; c++) grid.autoWidth(c); });
        if (err) status(err);
      }));
    }
  }
  if (kind === 'cell') {
    items.push(hr());
    const t = tables.at(grid.sheet, grid.sel.r, grid.sel.c);
    items.push(t ? it('Table options…', () => panels.tableMenu({ getBoundingClientRect: () => ({ left: x, right: x, top: y, bottom: y }) })) : it('Format as table', () => panels.makeTable(), 'Ctrl+T'));
    items.push(it('Highlight cells…', () => panels.highlightMenu({ getBoundingClientRect: () => ({ left: x, right: x, top: y, bottom: y }) })));
  }
  popup({ left: x, right: x, top: y, bottom: y }, items, 'context-menu');
}

// ---- Formatting ----

/** The selection, cut down to what's worth touching: a whole column formats its used rows (and the view). */
function formatArea() {
  const g = grid.range();
  const used = book.usedArea(grid.sheet);
  const v = grid.visible || { r1: 0, c1: 0 };
  return {
    r1: g.r1, c1: g.c1,
    r2: Math.min(g.r2, Math.max(g.r1, used.r2, v.r1)),
    c2: Math.min(g.c2, Math.max(g.c1, used.c2, v.c1)),
  };
}

/** Changes the looks of a rectangle (default: the selection) as one undo step. */
function formatCells(change, g = formatArea()) {
  const error = transact((tx) => tx.looks(grid.sheet, g, change));
  if (error) status(error);
}

/** Bold, italic…: on for every cell unless the active cell already has it. */
function toggle(key) {
  const on = !formats.get(grid.sheet, grid.sel.r, grid.sel.c)[key];
  formatCells((f) => ({ ...f, [key]: on ? 1 : 0 }));
}

/** More or fewer decimals, starting from what the active cell shows. */
function decimals(step) {
  const f = formats.get(grid.sheet, grid.sel.r, grid.sel.c);
  const dp = Math.max(0, Math.min(10, decimalsOf(f, book.value(grid.sheet, grid.sel.r, grid.sel.c)) + step));
  formatCells((x) => ({ ...x, dp }));
}

const SWATCHES = ['#000000', '#434343', '#666666', '#999999', '#cccccc', '#ffffff',
  '#c0392b', '#e67e22', '#f1c40f', '#27ae60', '#2980b9', '#8e44ad',
  '#f8d7d7', '#fde5cc', '#fdf0c4', '#d4efdc', '#d6e6f7', '#e8daf2',
  '#7f1d1d', '#7c3f00', '#7a5a00', '#1e6b34', '#1f3a68', '#4c1d6b'];
const last = { color: '#c0392b', fill: '#fdf0c4', border: '#000000' };

const BORDERS = [['all', '▦ All borders'], ['outside', '□ Outside'], ['inside', '╋ Inside'], ['top', '▔ Top'],
  ['bottom', '▁ Bottom'], ['left', '▏ Left'], ['right', '▕ Right'], ['none', '⬚ No borders']];

/** The colour / border pop-up under a toolbar button. */
function openMenu(kind, button) {
  const menu = $('fmt-menu');
  if (!menu.hidden && menu.dataset.kind === kind) { closeMenu(); return; }
  menu.dataset.kind = kind;
  menu.textContent = '';
  const add = (label, run, cls = 'item') => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.textContent = label;
    b.addEventListener('click', () => { run(); closeMenu(); grid.focus(); });
    menu.append(b);
    return b;
  };
  const pickColour = (c) => {
    last[kind] = c;
    if (kind !== 'border') formatCells((f) => ({ ...f, [kind]: c }));
    showSwatches();
  };
  if (kind === 'border') {
    for (const [which, label] of BORDERS) add(label, () => { const g = formatArea(); formatCells(borderChange(which, last.border, g), g); });
    const h = document.createElement('div');
    h.className = 'menu-head';
    h.textContent = 'Border colour';
    menu.append(h);
  } else {
    add(kind === 'fill' ? 'No fill' : 'Automatic', () => formatCells((f) => ({ ...f, [kind]: '' })));
  }
  const grid6 = document.createElement('div');
  grid6.className = 'swatches';
  for (const c of SWATCHES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'sw' + (c === last[kind] ? ' on' : '');
    b.style.background = c;
    b.title = c;
    b.addEventListener('click', () => {
      pickColour(c);
      if (kind === 'border') { grid6.querySelectorAll('.sw').forEach((x) => x.classList.toggle('on', x === b)); return; }
      closeMenu(); grid.focus();
    });
    grid6.append(b);
  }
  menu.append(grid6);
  const more = document.createElement('label');
  more.className = 'item';
  more.textContent = 'Other colour… ';
  const input = document.createElement('input');
  input.type = 'color';
  input.value = last[kind];
  input.addEventListener('change', () => { pickColour(input.value); if (kind !== 'border') { closeMenu(); grid.focus(); } });
  more.append(input);
  menu.append(more);
  const r = button.getBoundingClientRect();
  menu.style.left = r.left + 'px';
  menu.style.top = r.bottom + 4 + 'px';
  menu.hidden = false;
}
function closeMenu() { $('fmt-menu').hidden = true; }

function showSwatches() {
  $('color-swatch').style.background = last.color;
  $('fill-swatch').style.background = last.fill;
  $('border-swatch').style.background = last.border;
}

/** Shows the active cell's looks in the toolbar. */
function showFormat() {
  const f = formats.get(grid.sheet, grid.sel.r, grid.sel.c);
  for (const b of document.querySelectorAll('[data-fmt]')) b.setAttribute('aria-pressed', f[b.dataset.fmt] ? 'true' : 'false');
  for (const b of document.querySelectorAll('[data-align]')) b.setAttribute('aria-pressed', f.align === b.dataset.align ? 'true' : 'false');
  $('fmt-size').value = String(f.size || theme.size);
  $('fmt-number').value = f.nf || 'general';
  $('table-btn').setAttribute('aria-pressed', tables.at(grid.sheet, grid.sel.r, grid.sel.c) ? 'true' : 'false');
  const match = Object.entries(STYLES).find(([, st]) => Object.keys(st.f).length && Object.entries(st.f).every(([k, v]) => f[k] === v));
  $('fmt-style').value = match ? match[0] : 'normal';
}

function setupFormatBar() {
  const style = $('fmt-style');
  for (const [k, st] of Object.entries(STYLES)) style.add(new Option(st.label, k));
  style.addEventListener('change', () => {
    const st = STYLES[style.value];
    const g = formatArea();
    formatCells((f, r, c) => {
      const out = withStyle(f, style.value);
      // Total: a line above the first row and below the last.
      if (st.borders && r === g.r1) out.bt = 1;
      if (st.borders && r === g.r2) out.bb = 1;
      return out;
    }, g);
    grid.focus();
  });
  const nf = $('fmt-number');
  for (const [k, v] of Object.entries(NUMBER_FORMATS)) nf.add(new Option(v.label, k));
  nf.addEventListener('change', () => { formatCells((f) => ({ ...f, nf: nf.value, dp: undefined, sym: undefined })); grid.focus(); });
  for (const b of document.querySelectorAll('[data-nf]')) {
    b.addEventListener('click', () => {
      const want = b.dataset.nf;
      const on = formats.get(grid.sheet, grid.sel.r, grid.sel.c).nf !== want;
      formatCells((f) => ({ ...f, nf: on ? want : '', dp: undefined, sym: undefined }));
      grid.focus();
    });
  }
  $('dp-more').addEventListener('click', () => { decimals(1); grid.focus(); });
  $('dp-less').addEventListener('click', () => { decimals(-1); grid.focus(); });
  $('table-btn').addEventListener('click', (e) => panels.tableMenu(e.currentTarget));
  $('highlight-btn').addEventListener('click', (e) => panels.highlightMenu(e.currentTarget));
  $('list-btn').addEventListener('click', (e) => panels.listMenu(e.currentTarget));
  $('theme-btn').addEventListener('click', (e) => themePanel.menu(e.currentTarget));
  const size = $('fmt-size');
  for (const n of SIZES) size.add(new Option(String(n), String(n)));
  size.addEventListener('change', () => { formatCells((f) => ({ ...f, size: Number(size.value) })); grid.focus(); });
  for (const b of document.querySelectorAll('[data-fmt]')) b.addEventListener('click', () => { toggle(b.dataset.fmt); grid.focus(); });
  for (const b of document.querySelectorAll('[data-align]')) {
    b.addEventListener('click', () => {
      const a = b.dataset.align;
      const on = formats.get(grid.sheet, grid.sel.r, grid.sel.c).align !== a;
      formatCells((f) => ({ ...f, align: on ? a : '' }));
      grid.focus();
    });
  }
  for (const b of document.querySelectorAll('[data-menu]')) b.addEventListener('click', () => openMenu(b.dataset.menu, b));
  $('fmt-clear').addEventListener('click', () => { formatCells(() => ({})); grid.focus(); });
  document.addEventListener('mousedown', (e) => { if (!e.target.closest('#fmt-menu, [data-menu]')) closeMenu(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });
  showSwatches();
}

// ---- The bar above the grid ----

function showActive() {
  const g = grid.range();
  const { r, c } = grid.sel;
  const whole = g.r2 - g.r1 + 1 > 1 || g.c2 - g.c1 + 1 > 1;
  $('name-box').value = whole ? a1(g.r1, g.c1) + ':' + a1(g.r2, g.c2) : a1(r, c);
  if (!grid.editing) $('formula').value = book.input(grid.sheet, r, c);
  formulaHelp?.refresh();
  showSummary(g, whole);
  showFormat();
}

// Sum / average / count of the selected numbers, like the status bar of other spreadsheets.
function showSummary(g, whole) {
  const out = $('summary');
  if (!whole) { out.textContent = ''; return; }
  let sum = 0;
  let n = 0;
  let filled = 0;
  book.eachFilled(grid.sheet, g.r1, g.c1, g.r2, g.c2, (v) => {
    if (v === '') return;
    filled++;
    if (typeof v === 'number') { sum += v; n++; }
  });
  // Shown the way the active cell shows numbers (currency, percent…), else rounded to 10 figures: no float noise.
  const f = formats.get(grid.sheet, grid.sel.r, grid.sel.c);
  const text = (x) => (f.nf ? formatValue(x, f) : toText(Number(x.toPrecision(10))));
  out.textContent = n ? `Average ${text(sum / n)}   Count ${filled}   Sum ${text(sum)}` : filled ? `Count ${filled}` : '';
}

let statusTimer = 0;
function status(text) {
  $('status').textContent = text;
  clearTimeout(statusTimer);
  if (text) statusTimer = setTimeout(() => { $('status').textContent = ''; }, 6000);
}

/** Turns a tab into a text box; Enter or leaving it renames the sheet (one undo step), Escape cancels. */
function renameTab(tab, id) {
  const input = document.createElement('input');
  input.className = 'tab-name';
  input.value = book.sheets[id].name;
  input.spellcheck = false;
  input.size = Math.max(6, input.value.length + 2);
  let done = false;
  const finish = (save) => {
    if (done) return;
    done = true;
    const err = save ? transact((tx) => tx.renameSheet(id, input.value)) : null;
    if (err) status(err);
    renderTabs();
    grid.focus();
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') finish(true);
    else if (e.key === 'Escape') finish(false);
  });
  input.addEventListener('input', () => { input.size = Math.max(6, input.value.length + 2); });
  input.addEventListener('blur', () => finish(true));
  tab.replaceWith(input);
  input.focus();
  input.select();
}

function renderTabs() {
  const bar = $('tabs');
  bar.textContent = '';
  book.order.forEach((id, i) => {
    const s = book.sheets[id];
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tab' + (s.id === grid.sheet ? ' active' : '');
    b.textContent = s.name;
    b.title = 'Double-click to rename, right-click for more, drag to move';
    b.draggable = true;
    b.addEventListener('click', () => { if (s.id !== grid.sheet) { grid.showSheet(s.id); renderTabs(); grid.focus(); } });
    b.addEventListener('dblclick', () => renameTab(b, s.id));
    b.addEventListener('contextmenu', (e) => { e.preventDefault(); tabMenu(b, s.id, i); });
    // Dragging a tab: drop it before or after another (by which half of the tab the pointer is over).
    b.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/x-sheet', String(id)); e.dataTransfer.effectAllowed = 'move'; b.classList.add('dragging'); });
    b.addEventListener('dragend', () => b.classList.remove('dragging'));
    b.addEventListener('dragover', (e) => {
      if (!e.dataTransfer.types.includes('text/x-sheet')) return;
      e.preventDefault();
      const after = e.offsetX > b.offsetWidth / 2;
      b.classList.toggle('drop-before', !after);
      b.classList.toggle('drop-after', after);
    });
    b.addEventListener('dragleave', () => b.classList.remove('drop-before', 'drop-after'));
    b.addEventListener('drop', (e) => {
      e.preventDefault();
      const from = Number(e.dataTransfer.getData('text/x-sheet'));
      const after = b.classList.contains('drop-after');
      b.classList.remove('drop-before', 'drop-after');
      if (from === id) return;
      const rest = book.order.filter((x) => x !== from);
      moveSheetTo(from, rest.indexOf(id) + (after ? 1 : 0));
    });
    bar.append(b);
  });
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'tab add';
  add.title = 'Add a sheet';
  add.textContent = '+';
  add.addEventListener('click', () => addSheetAt(book.order.length));
  bar.append(add);
}

/** Adds a sheet at a place in the tab order and shows it. */
function addSheetAt(pos) {
  let id = -1;
  const err = transact((tx) => { id = tx.addSheet(); tx.moveSheet(id, pos); });
  if (err) { status(err); return; }
  grid.showSheet(id);
  renderTabs();
  grid.focus();
}

function moveSheetTo(id, pos) {
  const err = transact((tx) => tx.moveSheet(id, pos));
  if (err) status(err);
  grid.focus();
}

function deleteSheet(id) {
  const name = book.sheets[id].name;
  const err = transact((tx) => tx.deleteSheet(id));
  if (err) status(err); else status(`Deleted ${name}. Ctrl+Z brings it back.`);
  grid.focus();
}

/** A tab's right-click menu. */
function tabMenu(tab, id, i) {
  const last = book.order.length - 1;
  const it = (label, run, disabled = false) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'item';
    b.textContent = label;
    b.disabled = disabled;
    b.addEventListener('click', () => { closePopup(); run(); });
    return b;
  };
  const hr = document.createElement('hr');
  popup(tab, [
    it('Rename', () => renameTab(document.querySelectorAll('#tabs .tab')[i], id)),
    it('Insert a sheet before', () => addSheetAt(i)),
    it('Move left', () => moveSheetTo(id, i - 1), i === 0),
    it('Move right', () => moveSheetTo(id, i + 1), i === last),
    hr,
    it('Delete', () => deleteSheet(id), last === 0),
  ], 'tab-menu');
}

/**
 * What tables and highlight rules add to each cell's own format, for the grid's drawing: the table's
 * look goes under the cell's format (what you set by hand wins), highlight rules go on top.
 */
function lookLayer(sheet) {
  const ts = tables.list.filter((t) => t.sheet === sheet);
  const cf = rules.on(sheet);
  const ls = lists.on(sheet);
  if (!ts.length && !cf && !ls) return null;
  return (r, c, f) => {
    let out = f;
    if (ts.length) {
      const t = ts.find((x) => r >= x.r1 && r <= x.r2 && c >= x.c1 && c <= x.c2);
      if (t) {
        const tl = tables.look(t, r, c, r === grid.sel.r && c === grid.sel.c);
        if (tl) out = { ...tl, ...f };
        if (r === t.r2 && c === t.c2) out = { ...out, corner: 1 };
      }
    }
    if (ls && r === grid.sel.r && c === grid.sel.c && lists.at(sheet, r, c)) out = { ...out, btn: 'list' };
    if (cf) {
      const add = rules.lookFor(sheet, r, c, book.value(sheet, r, c), book);
      if (add) out = { ...out, ...add };
    }
    return out;
  };
}

/** Tables as the engine needs them for Table1[Price] references. */
function tableLookup(name, sheet, r, c) {
  const t = name === null ? tables.at(sheet, r, c) : tables.byName(name);
  if (!t) return null;
  const headers = [];
  for (let cc = t.c1; cc <= t.c2; cc++) headers.push(toText(book.value(t.sheet, t.r1, cc)));
  return { sheet: t.sheet, r1: t.r1, c1: t.c1, r2: t.r2, c2: t.c2, totals: t.totals, headers };
}

function start() {
  grid = new Grid($('grid'), book, {
    onSelect: showActive,
    onCommit: (entries) => commit(entries),
    onStatus: status,
    onUndo: (back) => stepUndo(back),
    onFill: fill,
    onLayout: (apply) => { const err = transact(() => apply()); if (err) status(err); },
    onMenu: contextMenu,
    onInsert: insertAtSelection,
    onDelete: deleteAtSelection,
    onTab: tabIn,
    onEnter: enterIn,
    onTableGrab: (r, c) => { const t = tables.at(grid.sheet, r, c); return t ? { r1: t.r1, c1: t.c1, r2: t.r2, c2: t.c2, least: t.r1 + 1 + (t.totals ? 1 : 0) } : null; },
    onTableResize: (r, c, g) => { const t = tables.at(grid.sheet, r, c); if (t) resizeTable(t, g); },
    onEditing: (text) => { $('formula').value = text; formulaHelp?.refresh(); },
    onPoint: (r1, c1, r2, c2) => formulaHelp?.point(r1, c1, r2, c2) ?? false,
    onFormat: toggle,
    onFormatCells: (g, change) => formatCells(change, g),
    onTable: () => panels.makeTable(),
    onCellButton: (r, c, rect) => panels.onCellButton(r, c, rect),
    look: lookLayer,
    formats,
  });

  book.rowHidden = (s, r) => grid.hiddenOn(s, r);
  book.tableLookup = tableLookup;
  panels = setupPanels({ book, formats, tables, rules, lists, commit, shownText, grid, transact, status, display, UserError, writeTotals, rewriteTableRefs, askTableSize });
  setupFormatBar();
  formulaHelp = setupFormulaHelp({ bar: $('formula'), grid, book, fx: $('fx') });
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(STORE) || 'null'); } catch { saved = null; }
  if (saved?.sheets?.length) restore(saved); else book.addSheet('Sheet1');
  themePanel = setupTheme({ theme: () => theme, setTheme, applyTheme: applyBookTheme, status });
  applyBookTheme();
  refilter();
  grid.draw();
  renderTabs();
  showActive();
  files = setupFiles({
    snapshot,
    loadBook,
    undoTop: () => undo[undo.length - 1] || null,
    sheetRows,
    sheetName: () => book.sheets[grid.sheet].name,
    status,
    focus: () => grid.focus(),
    commit: () => grid.commitEdit(),
  });
  $('file-btn').addEventListener('click', (e) => files.menu(e.currentTarget));
  files.init();
  assistant = setupAssistant({
    book, grid, tables, rules, lists, formats, transact, commit, shiftSheet, writeTotals, resizeTable, status, renderTabs, showActive, shownText, UserError,
    undoDepth: () => undo.length,
    undoOnce: () => stepUndo(false),
    theme: () => theme,
    setTheme,
    describeTheme,
  });

  // The formula bar edits the active cell too.
  const bar = $('formula');
  bar.addEventListener('focus', () => {
    // Opens the cell's editor without moving focus, so typing stays here.
    if (!grid.editing) grid.startEdit(null, { focus: false });
  });
  bar.addEventListener('input', () => { grid.editText = bar.value; formulaHelp.refresh(); });
  bar.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      const { r, c } = grid.sel;
      grid.editText = bar.value;
      if (grid.commitEdit()) grid.select(e.key === 'Enter' ? r + 1 : r, e.key === 'Tab' ? c + 1 : c);
    } else if (e.key === 'Escape') {
      grid.cancelEdit();
      grid.focus();
    }
  });
  bar.addEventListener('blur', () => {
    setTimeout(() => {
      const at = document.activeElement;
      if (grid.editing && at !== bar && at !== grid.editing.input && !at?.closest?.('[data-keeps-edit]')) grid.commitEdit();
    }, 0);
  });

  // The name box jumps: type B12 or A1:C9 and press Enter.
  $('name-box').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const g = parseRange(e.target.value.trim().replace(/\$/g, ''));
    if (!g) { status('“' + e.target.value + '” isn’t a cell like B12 or a range like A1:C9.'); return; }
    grid.select(g.r1, g.c1);
    grid.select(g.r2, g.c2, true);
    grid.focus();
  });

  $('undo').addEventListener('click', () => { stepUndo(false); grid.focus(); });
  $('redo').addEventListener('click', () => { stepUndo(true); grid.focus(); });
  grid.focus();
  window.xeCell = { book, grid, formats, tables, rules, lists, files, formulaHelp, assistant, theme: () => theme, setTheme }; // handy from the developer console
}

start();
export { isError };
