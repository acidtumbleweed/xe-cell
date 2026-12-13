// The spreadsheet window: a workbook, the grid, the formula bar, sheet tabs, undo and autosave.
import { Workbook, FormulaError, a1, parseRange, moveFormula, isError, toText } from './engine/index.js';
import { Grid } from './grid.js';
import { Formats, STYLES, SIZES, DEFAULT_SIZE, withStyle, borderChange } from './formats.js';

const STORE = 'xe-cell-book'; // autosave until files arrive (per viewer, this window only)
const $ = (id) => document.getElementById(id);

const book = new Workbook();
const formats = new Formats();
const undo = [];
const redo = [];
let grid;

// ---- Saving (a plain list of what was typed: it rebuilds exactly, formulas included) ----

function snapshot() {
  return {
    version: 2,
    styles: formats.styles,
    sheets: book.sheets.map((s) => {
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
      return { name: s.name, cells, widths: widths ? [...widths] : [], formats: formats.list(s.id) };
    }),
  };
}

function restore(data) {
  for (const s of data.sheets) {
    const id = book.addSheet(s.name);
    if (s.widths?.length) grid.widths.set(id, new Map(s.widths));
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
}
// Closing or reloading the window saves what the timer hasn't yet.
window.addEventListener('pagehide', saveNow);
document.addEventListener('visibilitychange', () => { if (document.hidden) saveNow(); });

// ---- Changing cells (every change goes through here, so undo sees it) ----

/** Writes [sheet, r, c, input] entries; returns an error message or null. */
function commit(entries, { record = true } = {}) {
  const before = entries.map(([s, r, c]) => [s, r, c, book.input(s, r, c)]);
  const changes = entries.filter((e, i) => e[3] !== before[i][3]);
  if (!changes.length) return null;
  try {
    const t = performance.now();
    book.setMany(changes);
    const ms = performance.now() - t;
    if (record) {
      undo.push({ before: before.filter((e, i) => entries[i][3] !== e[3]), after: changes });
      if (undo.length > 500) undo.shift();
      redo.length = 0;
    }
    status(book.stats.evaluated ? `Recalculated ${book.stats.evaluated.toLocaleString()} formula${book.stats.evaluated === 1 ? '' : 's'} in ${ms < 1 ? '<1' : Math.round(ms)} ms` : '');
  } catch (e) {
    if (e instanceof FormulaError) return 'That formula has a problem: ' + e.message;
    throw e;
  }
  grid.draw();
  showActive();
  scheduleSave();
  return null;
}

function stepUndo(back) {
  const from = back ? redo : undo;
  const to = back ? undo : redo;
  const step = from.pop();
  if (!step) return;
  if (step.looks) {
    formats.undo(step.looks, !back);
    to.push(step);
    grid.draw();
    showFormat();
    scheduleSave();
    return;
  }
  commit(back ? step.after : step.before, { record: false });
  to.push(step);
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
  if ((g.r2 - g.r1 + 1) * (g.c2 - g.c1 + 1) > 500000) { status('That’s too many cells to format at once.'); return; }
  const looks = formats.apply(grid.sheet, g, change);
  if (!looks.length) return;
  undo.push({ looks });
  if (undo.length > 500) undo.shift();
  redo.length = 0;
  grid.draw();
  showFormat();
  scheduleSave();
}

/** Bold, italic…: on for every cell unless the active cell already has it. */
function toggle(key) {
  const on = !formats.get(grid.sheet, grid.sel.r, grid.sel.c)[key];
  formatCells((f) => ({ ...f, [key]: on ? 1 : 0 }));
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
  $('fmt-size').value = String(f.size || DEFAULT_SIZE);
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
  out.textContent = n ? `Average ${toText(sum / n)}   Count ${filled}   Sum ${toText(sum)}` : filled ? `Count ${filled}` : '';
}

let statusTimer = 0;
function status(text) {
  $('status').textContent = text;
  clearTimeout(statusTimer);
  if (text) statusTimer = setTimeout(() => { $('status').textContent = ''; }, 6000);
}

function renderTabs() {
  const bar = $('tabs');
  bar.textContent = '';
  for (const s of book.sheets) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tab' + (s.id === grid.sheet ? ' active' : '');
    b.textContent = s.name;
    b.addEventListener('click', () => { grid.showSheet(s.id); renderTabs(); grid.focus(); });
    bar.append(b);
  }
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'tab add';
  add.title = 'Add a sheet';
  add.textContent = '+';
  add.addEventListener('click', () => {
    let n = book.sheets.length + 1;
    while (book.sheetId('Sheet' + n) >= 0) n++;
    const id = book.addSheet('Sheet' + n);
    grid.showSheet(id);
    renderTabs();
    scheduleSave();
    grid.focus();
  });
  bar.append(add);
}

function start() {
  grid = new Grid($('grid'), book, {
    onSelect: showActive,
    onCommit: (entries) => commit(entries),
    onStatus: status,
    onUndo: (back) => stepUndo(back),
    onFill: fill,
    onLayout: scheduleSave,
    onEditing: (text) => { $('formula').value = text; },
    onFormat: toggle,
    onFormatCells: (g, change) => formatCells(change, g),
    formats,
  });

  setupFormatBar();
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(STORE) || 'null'); } catch { saved = null; }
  if (saved?.sheets?.length) restore(saved); else book.addSheet('Sheet1');
  grid.draw();
  renderTabs();
  showActive();

  // The formula bar edits the active cell too.
  const bar = $('formula');
  bar.addEventListener('focus', () => {
    // Opens the cell's editor without moving focus, so typing stays here.
    if (!grid.editing) grid.startEdit(null, { focus: false });
  });
  bar.addEventListener('input', () => { grid.editText = bar.value; });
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
  window.xeCell = { book, grid, formats }; // handy from the developer console
}

start();
export { isError };
