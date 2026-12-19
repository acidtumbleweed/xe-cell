// The assistant: a drawer beside the grid (💬 Ask, or Ctrl+K). A question goes with the workbook's state to
// /api/assistant, which asks xe-agent (the local AI gateway every xe app shares); the answer comes back as a
// reply and actions. The workbook lives here, so this file carries the actions out through the same functions
// as the page's own buttons (each one an undo step; the reply's Undo takes them all back) and runs the look-ups
// (`read`), sending what it found back for the next round. The conversation lives in sessionStorage.
import { a1, colName, colIndex, parseA1, moveFormula, MAX_ROWS, MAX_COLS } from './engine/index.js';
import { HELP, signature } from './engine/help.js';
import { el } from './panels.js';
import { FONTS, PALETTES, SIZES as THEME_SIZES, DENSITIES, SCHEMES, PRESETS } from './theme.js';
import { STYLES, NUMBER_FORMATS, SIZES, withStyle, borderChange } from './formats.js';
import { TABLE_STYLES, TOTALS, dataEnd, headerFixes, defaultTotals, sortPlan, currentRegion } from './tables.js';
import { KINDS, LOOKS, BAR_COLORS, SCALES } from './cond.js';

const KEY = 'xe-cell.assistant';
const OPEN_KEY = 'xe-cell.assistant.open';
const MAX_ROUNDS = 4; // the server's MAX_STEPS
const CONTEXT_ROWS = 200;
const CONTEXT_CHARS = 30000;
const READ_CELLS = 2000;
const MAX_CELLS = 20000; // cells one action may write
const COLOR = /^#[0-9a-f]{6}$/i;

/** "B:C" → columns, "3:5" → rows, "A1:C9" / "A1" → cells; an optional Sheet! or 'My sheet'! in front. Null when it isn't one. */
export function parseAnyRange(text) {
  let s = String(text || '').trim().replace(/\$/g, '');
  let sheet = null;
  const m = /^(?:'((?:[^']|'')+)'|([A-Za-z_][A-Za-z0-9_.]*))!(.+)$/.exec(s);
  if (m) { sheet = m[1] !== undefined ? m[1].replace(/''/g, "'") : m[2]; s = m[3]; }
  const [p, q = p] = s.split(':');
  let g = null;
  if (/^[A-Za-z]{1,3}$/.test(p) && /^[A-Za-z]{1,3}$/.test(q)) {
    const c1 = colIndex(p); const c2 = colIndex(q);
    if (c1 >= 0 && c2 >= 0 && c1 < MAX_COLS && c2 < MAX_COLS) g = { r1: 0, c1: Math.min(c1, c2), r2: MAX_ROWS - 1, c2: Math.max(c1, c2) };
  } else if (/^\d{1,7}$/.test(p) && /^\d{1,7}$/.test(q)) {
    const r1 = Number(p) - 1; const r2 = Number(q) - 1;
    if (r1 >= 0 && r2 >= 0 && r1 < MAX_ROWS && r2 < MAX_ROWS) g = { r1: Math.min(r1, r2), c1: 0, r2: Math.max(r1, r2), c2: MAX_COLS - 1 };
  } else {
    const a = parseA1(p); const b = parseA1(q);
    if (a && b) g = { r1: Math.min(a.r, b.r), c1: Math.min(a.c, b.c), r2: Math.max(a.r, b.r), c2: Math.max(a.c, b.c) };
  }
  return g ? { ...g, sheet } : null;
}

const rangeText = (g) => (g.r1 === g.r2 && g.c1 === g.c2 ? a1(g.r1, g.c1) : a1(g.r1, g.c1) + ':' + a1(g.r2, g.c2));
const truthy = (v) => /^(true|yes|on|1)$/i.test(String(v ?? '').trim());

/**
 * Wires the drawer. app = { book, grid, tables, rules, lists, formats, transact, commit, shiftSheet, writeTotals,
 * resizeTable, status, renderTabs, showActive, shownText, UserError, undoDepth, undoOnce }.
 */
export function setupAssistant(app) {
  const { book, grid, tables, rules, lists, formats, UserError } = app;
  const drawer = document.getElementById('assist');
  const thread = document.getElementById('assist-thread');
  const form = document.getElementById('assist-form');
  const input = document.getElementById('assist-input');
  const note = document.getElementById('assist-note');
  const button = document.getElementById('assist-btn');
  let chat = read();
  let busy = false;
  let state = null; // GET /api/assistant

  function read() {
    try { const v = JSON.parse(sessionStorage.getItem(KEY) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
  }
  function keep() {
    try { sessionStorage.setItem(KEY, JSON.stringify(chat.slice(-40).map(({ ask, reply, did, error }) => ({ ask, reply, did, error })))); } catch { chat = chat.slice(-10); }
  }

  async function api(method, body) {
    const r = await fetch('api/assistant', { method, headers: method === 'POST' ? { 'Content-Type': 'application/json', 'X-Xe-Cell': '1' } : {}, body: body ? JSON.stringify(body) : undefined });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || `The assistant failed (${r.status}).`);
    return data;
  }

  // region the drawer

  function open(on = drawer.hidden) {
    drawer.hidden = !on;
    button.setAttribute('aria-pressed', String(on));
    try { localStorage.setItem(OPEN_KEY, on ? '1' : '0'); } catch { /* fine */ }
    if (on) { render(); check(); input.focus(); } else grid.focus();
  }

  async function check() {
    try { state = await api('GET'); } catch (e) { state = { available: false, message: e.message }; }
    note.textContent = state.available ? '' : state.message;
    note.hidden = state.available;
  }

  function render() {
    thread.replaceChildren(...chat.flatMap((turn) => [
      el('div', { class: 'msg me' }, turn.ask),
      turn.pending ? el('div', { class: 'msg them pending' }, turn.pending) : el('div', { class: turn.error ? 'msg err' : 'msg them' },
        turn.error || turn.reply || (turn.did?.length ? 'Done.' : '…'),
        turn.did?.length ? el('ul', { class: 'did' }, turn.did.map((d) => el('li', { class: d.startsWith('✗') ? 'failed' : '' }, d))) : null,
        turn.undo && app.undoDepth() === turn.undo.after ? el('button', { type: 'button', class: 'plain undo', onclick: () => undoTurn(turn) }, `Undo ${turn.undo.count === 1 ? 'it' : 'these ' + turn.undo.count + ' changes'}`) : null),
    ]));
    if (!chat.length) thread.append(el('div', { class: 'msg hint' }, 'Ask about this sheet, or say what to do: “total each row in a new column”, “make this a table with a total row”, “why is C4 #VALUE!?”, “a sheet for March like this one”.'));
    thread.scrollTop = thread.scrollHeight;
  }

  function undoTurn(turn) {
    if (app.undoDepth() !== turn.undo.after) return;
    for (let i = 0; i < turn.undo.count; i++) app.undoOnce();
    turn.undo = null;
    render();
    grid.draw();
    app.showActive();
  }

  // endregion

  // region the state sent along

  /** What the agent gets: the sheets, the sheet on show and its cells (formulas with what they show), the selection. */
  function context() {
    const sheets = book.order.map((id) => {
      const used = book.usedArea(id);
      return {
        name: book.sheets[id].name,
        used: used.r2 < 0 ? 'empty' : 'A1:' + a1(used.r2, used.c2),
        tables: tables.list.filter((t) => t.sheet === id).map((t) => ({
          name: t.name, range: rangeText(t), totals: t.totals,
          columns: Array.from({ length: t.c2 - t.c1 + 1 }, (_, k) => app.shownText(book.value(id, t.r1, t.c1 + k), id, t.r1, t.c1 + k)),
        })),
      };
    });
    const s = grid.sheet;
    const g = grid.range();
    const used = book.usedArea(s);
    const rows = [];
    let chars = 0;
    let truncated = '';
    for (let r = 0; r <= used.r2; r++) {
      const row = cellsOfRow(s, r, 0, Math.min(used.c2, 63));
      if (!row) continue;
      row.n = r + 1;
      const line = JSON.stringify(row);
      if (rows.length >= CONTEXT_ROWS || chars + line.length > CONTEXT_CHARS) { truncated = `Rows ${r + 1}–${used.r2 + 1} left out: read them if you need them.`; break; }
      rows.push(row);
      chars += line.length;
    }
    const { r, c } = grid.sel;
    return {
      sheets,
      sheet: book.sheets[s].name,
      selection: rangeText(g),
      active: { cell: a1(r, c), text: book.input(s, r, c), shown: app.shownText(book.value(s, r, c), s, r, c) },
      theme: app.theme(),
      rows,
      ...(truncated ? { truncated } : {}),
      functions: Object.keys(HELP).sort().map(signature),
    };
  }

  /** A row's filled cells by column letter: the text as typed, and for a formula what it shows. Null when empty. */
  function cellsOfRow(s, r, c1, c2) {
    let out = null;
    for (let c = c1; c <= c2; c++) {
      const text = book.input(s, r, c);
      if (text === '') continue;
      out ??= {};
      const shown = app.shownText(book.value(s, r, c), s, r, c);
      out[colName(c)] = text[0] === '=' ? `${text} → ${shown}` : text;
    }
    return out;
  }

  // endregion

  // region carrying actions out

  const sheetOf = (name) => {
    if (!name) return grid.sheet;
    const id = book.order.find((i) => book.sheets[i].name.toLowerCase() === name.toLowerCase());
    if (id === undefined) throw new UserError(`There’s no sheet called ${name}.`);
    return id;
  };
  /** The action's range on its sheet (a Sheet! in the range wins over `sheet`). */
  const where = (a, what = 'cells') => {
    const g = parseAnyRange(a.range);
    if (!g) throw new UserError(a.range ? `“${a.range}” isn’t a range of ${what}.` : `The ${what} to work on are missing.`);
    return { ...g, sheet: sheetOf(g.sheet ?? a.sheet) };
  };
  /** A whole column or row stops at the used cells (and covers at least the top-left cell). */
  const clamp = (g) => {
    const used = book.usedArea(g.sheet);
    return { ...g, r2: Math.min(g.r2, Math.max(g.r1, used.r2)), c2: Math.min(g.c2, Math.max(g.c1, used.c2)) };
  };
  const tableOf = (a) => {
    const t = (a.text && tables.byName(a.text)) || (a.range && (() => { const g = where(a); return tables.at(g.sheet, g.r1, g.c1); })());
    if (!t) throw new UserError(a.text ? `There’s no table called ${a.text}.` : 'Which table? Name it.');
    return t;
  };
  const headerIndex = (t, name) => {
    const want = String(name).trim().toLowerCase();
    for (let k = 0; k <= t.c2 - t.c1; k++) {
      if (app.shownText(book.value(t.sheet, t.r1, t.c1 + k), t.sheet, t.r1, t.c1 + k).toLowerCase() === want || colName(t.c1 + k).toLowerCase() === want) return k;
    }
    throw new UserError(`${t.name} has no column called ${name}.`);
  };
  const run = (err) => { if (err) throw new UserError(err); };
  const show = (sheet) => { if (grid.sheet !== sheet) grid.showSheet(sheet); };
  const words = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;

  const DO = {
    read(a) {
      const g = clamp(where(a));
      const cells = {};
      let n = 0;
      let cut = '';
      outer: for (let r = g.r1; r <= g.r2; r++) {
        for (let c = g.c1; c <= g.c2; c++) {
          const text = book.input(g.sheet, r, c);
          if (text === '') continue;
          if (++n > READ_CELLS) { cut = `Only the first ${READ_CELLS} filled cells: read a smaller range.`; break outer; }
          const shown = app.shownText(book.value(g.sheet, r, c), g.sheet, r, c);
          cells[a1(r, c)] = text[0] === '=' || shown !== text ? `${text} → ${shown}` : text;
        }
      }
      return { found: { sheet: book.sheets[g.sheet].name, range: rangeText(g), cells, ...(cut ? { truncated: cut } : {}) }, did: `Read ${book.sheets[g.sheet].name}!${rangeText(g)}` };
    },
    set(a) {
      const g = clamp(where(a));
      const entries = [];
      for (let r = g.r1; r <= g.r2; r++) for (let c = g.c1; c <= g.c2; c++) {
        if (entries.length >= MAX_CELLS) throw new UserError(`That’s more than ${MAX_CELLS} cells at once.`);
        entries.push([g.sheet, r, c, moveFormula(a.text, r - g.r1, c - g.c1)]);
      }
      show(g.sheet);
      run(app.commit(entries));
      return `Set ${rangeText(g)} to ${a.text === '' ? 'empty' : a.text}`;
    },
    rows(a) {
      const g = where(a);
      const entries = [];
      a.rows.forEach((row, i) => row.forEach((text, j) => {
        if (g.r1 + i >= MAX_ROWS || g.c1 + j >= MAX_COLS) throw new UserError('That block runs off the sheet.');
        entries.push([g.sheet, g.r1 + i, g.c1 + j, text]);
      }));
      if (!entries.length) throw new UserError('The block has no cells.');
      show(g.sheet);
      run(app.commit(entries));
      const wide = Math.max(...a.rows.map((r) => r.length));
      return `Wrote ${words(a.rows.length, 'row')} at ${a1(g.r1, g.c1)}${wide > 1 || a.rows.length > 1 ? ':' + a1(g.r1 + a.rows.length - 1, g.c1 + wide - 1) : ''}`;
    },
    clear(a) {
      const g = clamp(where(a));
      const entries = [];
      for (let r = g.r1; r <= g.r2; r++) for (let c = g.c1; c <= g.c2; c++) if (book.input(g.sheet, r, c) !== '') entries.push([g.sheet, r, c, '']);
      show(g.sheet);
      run(app.transact((tx) => tx.cells(entries)));
      return `Cleared ${rangeText(g)}`;
    },
    format(a) {
      const g = clamp(where(a));
      const o = a.options;
      const changes = [];
      const flag = (name, key) => { if (name in o) changes.push((f) => ({ ...f, [key]: truthy(o[name]) ? 1 : 0 })); };
      flag('bold', 'b'); flag('italic', 'i'); flag('underline', 'u'); flag('strike', 's');
      for (const key of ['color', 'fill']) {
        if (!(key in o)) continue;
        const v = String(o[key]).trim().toLowerCase();
        if (v !== '' && !COLOR.test(v)) throw new UserError(`A ${key} is #rrggbb, not “${o[key]}”.`);
        changes.push((f) => { const out = { ...f }; if (v === '') delete out[key]; else out[key] = v; return out; });
      }
      if ('align' in o) { const v = String(o.align).toLowerCase(); if (!['left', 'center', 'right'].includes(v)) throw new UserError('align is left, center or right.'); changes.push((f) => ({ ...f, align: v })); }
      if ('size' in o) { const n = Number(o.size); if (!SIZES.includes(n)) throw new UserError(`size is one of ${SIZES.join(', ')}.`); changes.push((f) => ({ ...f, size: n })); }
      if ('style' in o) {
        const st = STYLES[String(o.style).toLowerCase()];
        if (!st) throw new UserError(`There’s no style called ${o.style}.`);
        changes.push((f, r) => { const out = withStyle(f, String(o.style).toLowerCase()); if (st.borders && r === g.r1) out.bt = 1; if (st.borders && r === g.r2) out.bb = 1; return out; });
      }
      if ('number_format' in o) { const v = String(o.number_format).toLowerCase(); if (!NUMBER_FORMATS[v]) throw new UserError(`There’s no number format called ${o.number_format}.`); changes.push((f) => { const out = { ...f }; if (v === 'general') { delete out.nf; delete out.dp; delete out.sym; } else out.nf = v; return out; }); }
      if ('decimals' in o) { const n = Number(o.decimals); if (!(n >= 0 && n <= 10)) throw new UserError('decimals is 0 to 10.'); changes.push((f) => ({ ...f, dp: n })); }
      if ('symbol' in o) { const v = String(o.symbol).slice(0, 4); changes.push((f) => ({ ...f, sym: v })); }
      if ('borders' in o) { const v = String(o.borders).toLowerCase(); if (!['all', 'outside', 'inside', 'top', 'bottom', 'left', 'right', 'none'].includes(v)) throw new UserError(`borders can’t be “${o.borders}”.`); changes.push(borderChange(v, '#000000', g)); }
      if (!changes.length) throw new UserError('No formatting was named.');
      show(g.sheet);
      run(app.transact((tx) => { for (const ch of changes) tx.looks(g.sheet, g, ch); }));
      return `Formatted ${rangeText(g)} (${Object.keys(o).join(', ')})`;
    },
    table(a) {
      let g = where(a);
      if (g.r1 === g.r2 && g.c1 === g.c2) g = { ...currentRegion(book, g.sheet, g.r1, g.c1), sheet: g.sheet };
      g = clamp(g);
      if (g.r2 === g.r1) g.r2++;
      if (tables.overlapping(g.sheet, g).length) throw new UserError('Tables can’t overlap another table.');
      const style = a.options.style ? String(a.options.style).toLowerCase() : 'blue';
      if (!TABLE_STYLES[style]) throw new UserError(`There’s no table style called ${a.options.style}.`);
      const name = a.text.trim();
      if (name && !/^[A-Za-z_][A-Za-z0-9_.]*$/.test(name)) throw new UserError('A table name starts with a letter and has no spaces.');
      if (name && tables.byName(name)) throw new UserError(`There’s already a table called ${name}.`);
      let t;
      show(g.sheet);
      run(app.transact((tx) => {
        t = tables.add(g.sheet, g, style);
        if (name) t.name = name;
        tx.cells(headerFixes(book, t));
        if (truthy(a.options.totals)) totalsOn(tx, t);
      }));
      return `Made ${t.name} over ${rangeText(t)}`;
    },
    table_totals(a) {
      const t = tableOf(a);
      const o = { ...a.options };
      const want = 'totals' in o ? truthy(o.totals) : true;
      delete o.totals;
      const fns = Object.entries(o).map(([h, fn]) => { const k = headerIndex(t, h); const f = String(fn).toLowerCase(); if (!TOTALS[f]) throw new UserError(`There’s no total called ${fn}.`); return [k, f]; });
      show(t.sheet);
      run(app.transact((tx) => {
        if (!want && t.totals) {
          const clear = [];
          for (let c = t.c1; c <= t.c2; c++) clear.push([t.sheet, t.r2, c, '']);
          tx.cells(clear);
          t.totals = false;
          t.r2--;
          return;
        }
        if (want && !t.totals) totalsOn(tx, t);
        if (fns.length) {
          for (const [k, f] of fns) { if (f === 'none') delete t.totalFns[k]; else t.totalFns[k] = f; }
          app.writeTotals(tx, t);
        }
      }));
      return want ? `${t.name}: total row ${fns.length ? 'set (' + fns.map(([k, f]) => colName(t.c1 + k) + ' ' + f).join(', ') + ')' : 'on'}` : `${t.name}: total row off`;
    },
    table_sort(a) {
      const t = tableOf(a);
      if (!a.options.column) throw new UserError('Which column to sort by?');
      const k = headerIndex(t, a.options.column);
      const dir = /^desc/i.test(String(a.options.direction || '')) ? 'desc' : 'asc';
      const first = t.r1 + 1;
      const last = dataEnd(t);
      if (last < first) throw new UserError(`${t.name} has no rows to sort.`);
      show(t.sheet);
      run(app.transact((tx) => {
        const plan = sortPlan(book, t, k, dir);
        const w = t.c2 - t.c1 + 1;
        const ids = [];
        for (const from of plan.order) for (let c = t.c1; c <= t.c2; c++) ids.push(formats.idAt(t.sheet, from, c));
        tx.cells(plan.cells);
        tx.looks(t.sheet, { r1: first, c1: t.c1, r2: last, c2: t.c2 }, (f, r, c) => formats.styles[ids[(r - first) * w + (c - t.c1)]]);
        t.sort = { col: k, dir };
      }));
      return `Sorted ${t.name} by ${a.options.column} ${dir === 'desc' ? 'Z→A' : 'A→Z'}`;
    },
    resize_table(a) {
      const t = tableOf({ text: a.text });
      const g = where(a);
      if (g.sheet !== t.sheet) throw new UserError(`${t.name} is on ${book.sheets[t.sheet].name}.`);
      show(t.sheet);
      run(app.resizeTable(t, g));
      return `${t.name} is now ${rangeText(t)}`;
    },
    insert_rows(a) { return shift(a, 'row', 1); },
    delete_rows(a) { return shift(a, 'row', -1); },
    insert_cols(a) { return shift(a, 'col', 1); },
    delete_cols(a) { return shift(a, 'col', -1); },
    add_sheet(a) {
      let id;
      run(app.transact((tx) => { id = tx.addSheet(a.text.trim() || undefined); }));
      grid.showSheet(id);
      app.renderTabs();
      return `Added the sheet ${book.sheets[id].name}`;
    },
    rename_sheet(a) {
      const id = sheetOf(a.sheet);
      const old = book.sheets[id].name;
      if (!a.text.trim()) throw new UserError('What should the sheet be called?');
      run(app.transact((tx) => tx.renameSheet(id, a.text.trim())));
      app.renderTabs();
      return `Renamed ${old} to ${book.sheets[id].name}`;
    },
    delete_sheet(a) {
      const id = sheetOf(a.sheet);
      const name = book.sheets[id].name;
      run(app.transact((tx) => tx.deleteSheet(id)));
      if (grid.sheet === id || !book.order.includes(grid.sheet)) grid.showSheet(book.order[0]);
      app.renderTabs();
      return `Deleted the sheet ${name}`;
    },
    column_width(a) {
      const g = where(a, 'columns');
      const px = Number(a.text);
      if (!(px > 0)) throw new UserError('A width is a number of pixels.');
      if (g.c2 - g.c1 > 1000) throw new UserError('That’s too many columns at once.');
      show(g.sheet);
      run(app.transact(() => { for (let c = g.c1; c <= g.c2; c++) grid.setWidth(c, px); }));
      return `Columns ${colName(g.c1)}${g.c2 > g.c1 ? '–' + colName(g.c2) : ''}: ${grid.width(g.c1)} px wide`;
    },
    row_height(a) {
      const g = where(a, 'rows');
      const px = Number(a.text);
      if (!(px > 0)) throw new UserError('A height is a number of pixels.');
      if (g.r2 - g.r1 > 10000) throw new UserError('That’s too many rows at once.');
      show(g.sheet);
      run(app.transact(() => { for (let r = g.r1; r <= g.r2; r++) grid.setHeight(r, px); }));
      return `Rows ${g.r1 + 1}${g.r2 > g.r1 ? '–' + (g.r2 + 1) : ''}: ${grid.height(g.r1)} px tall`;
    },
    theme(a) {
      const o = a.options;
      const partial = {};
      if (o.preset) {
        const p = PRESETS[String(o.preset).toLowerCase()];
        if (!p) throw new UserError(`The presets are ${Object.keys(PRESETS).join(', ')}.`);
        Object.assign(partial, p.theme);
      }
      const choices = { font: FONTS, palette: PALETTES, density: DENSITIES, scheme: SCHEMES };
      for (const [k, table] of Object.entries(choices)) {
        if (o[k] === undefined || o[k] === '') continue;
        const v = String(o[k]).toLowerCase();
        if (!table[v]) throw new UserError(`${k} is one of ${Object.keys(table).join(', ')}.`);
        partial[k] = v;
      }
      if (o.size !== undefined && o.size !== '') {
        const n = Number(o.size);
        if (!THEME_SIZES.includes(n)) throw new UserError(`Text sizes are ${THEME_SIZES.join(', ')}.`);
        partial.size = n;
      }
      if (o.lines !== undefined && o.lines !== '') partial.lines = !/^(false|no|off|0)$/i.test(String(o.lines).trim());
      if (!Object.keys(partial).length) throw new UserError('Which part of the theme? preset, font, palette, size, density, scheme or lines.');
      run(app.setTheme(partial));
      return `Theme: ${app.describeTheme(app.theme())}`;
    },
    highlight(a) {
      const g = clamp(where(a));
      const kind = String(a.options.kind || '').toLowerCase();
      const def = KINDS[kind];
      if (!def) throw new UserError(`There’s no highlight kind called ${a.options.kind || '(none)'}.`);
      let rule;
      if (kind === 'bar') {
        const color = String(a.options.color || 'blue').toLowerCase();
        if (!BAR_COLORS[color]) throw new UserError(`Bars come in ${Object.keys(BAR_COLORS).join(', ')}.`);
        rule = { sheet: g.sheet, r1: g.r1, c1: g.c1, r2: g.r2, c2: g.c2, kind, color };
      } else if (kind === 'scale') {
        const scale = String(a.options.scale || 'gyr').toLowerCase();
        if (!SCALES[scale]) throw new UserError(`Scales are ${Object.keys(SCALES).join(', ')}.`);
        rule = { sheet: g.sheet, r1: g.r1, c1: g.c1, r2: g.r2, c2: g.c2, kind, scale };
      } else {
        const args = [a.options.value1, a.options.value2].slice(0, def.args).map((v) => String(v ?? '').trim());
        if (args.some((v) => v === '')) throw new UserError(`${def.label.replace('…', '')} needs ${words(def.args, 'value')}.`);
        const look = String(a.options.look || 'red').toLowerCase();
        if (!LOOKS[look]) throw new UserError(`Looks are ${Object.keys(LOOKS).join(', ')}.`);
        rule = { sheet: g.sheet, r1: g.r1, c1: g.c1, r2: g.r2, c2: g.c2, kind, args, look };
      }
      show(g.sheet);
      run(app.transact(() => { rules.add(rule); }));
      return `Highlight on ${rangeText(g)}: ${def.label.replace('…', rule.args ? ' ' + rule.args.join(' and ') : '')}`;
    },
    dropdown(a) {
      const g = clamp(where(a));
      const source = a.text.trim();
      if (!source) throw new UserError('What are the choices?');
      show(g.sheet);
      run(app.transact(() => { lists.add({ sheet: g.sheet, r1: g.r1, c1: g.c1, r2: g.r2, c2: g.c2, source, strict: truthy(a.options.strict) }); }));
      return `Dropdown on ${rangeText(g)}: ${source}`;
    },
    select(a) {
      const g = where(a);
      show(g.sheet);
      grid.select(g.r1, g.c1);
      if (g.r2 !== g.r1 || g.c2 !== g.c1) grid.select(Math.min(g.r2, book.usedArea(g.sheet).r2 + 50), Math.min(g.c2, book.usedArea(g.sheet).c2 + 20), true);
      return `Showing ${rangeText(g)}`;
    },
  };

  function totalsOn(tx, t) {
    for (let c = t.c1; c <= t.c2; c++) if (book.input(t.sheet, t.r2 + 1, c) !== '') throw new UserError('The row under the table needs to be empty for a total row.');
    t.totals = true;
    t.r2++;
    t.totalFns = defaultTotals(book, t);
    app.writeTotals(tx, t);
  }

  function shift(a, axis, sign) {
    const g = where(a, axis === 'row' ? 'rows' : 'columns');
    const at = axis === 'row' ? g.r1 : g.c1;
    const n = (axis === 'row' ? g.r2 - g.r1 : g.c2 - g.c1) + 1;
    if (n > 1000) throw new UserError(`That’s too many ${axis === 'row' ? 'rows' : 'columns'} at once.`);
    show(g.sheet);
    run(app.shiftSheet(axis, at, sign * n));
    const what = axis === 'row' ? `row${n > 1 ? 's' : ''} ${g.r1 + 1}${n > 1 ? '–' + (g.r1 + n) : ''}` : `column${n > 1 ? 's' : ''} ${colName(g.c1)}${n > 1 ? '–' + colName(g.c1 + n - 1) : ''}`;
    return sign > 0 ? `Inserted ${words(n, axis === 'row' ? 'row' : 'column')} at ${what}` : `Deleted ${what}`;
  }

  /** Runs the changes in order, each as its own undo step: ["✓ what it did" | "✗ type: why not"]. */
  function carryOut(actions) {
    const did = [];
    for (const a of actions) {
      if (a.type === 'read') continue;
      try { did.push('✓ ' + DO[a.type](a)); } catch (e) {
        if (!(e instanceof UserError) && !(e?.name === 'FormulaError') && !(e instanceof Error)) throw e;
        did.push(`✗ ${a.type}${a.range ? ' ' + a.range : ''}: ${e.message}`);
      }
    }
    return did;
  }

  // endregion

  // region asking

  async function ask(text) {
    text = text.trim();
    if (!text || busy) return;
    busy = true;
    form.classList.add('busy');
    input.value = '';
    const turn = { ask: text, pending: 'Thinking…' };
    chat.push(turn);
    render();
    const history = chat.slice(-8, -1).filter((t) => t.reply).map((t) => ({ ask: t.ask, reply: t.reply }));
    const before = app.undoDepth();
    try {
      const steps = [];
      let r;
      for (let round = 1; round <= MAX_ROUNDS; round++) {
        r = await api('POST', { prompt: text, history, context: context(), steps });
        if (!r.reads) break;
        turn.pending = 'Looking at the cells…';
        render();
        const found = [];
        for (const a of r.actions) {
          if (a.type !== 'read') continue;
          try { found.push({ looked: a.range, ...DO.read(a).found }); } catch (e) { found.push({ looked: a.range, error: e.message }); }
        }
        steps.push({ answer: r.answer, found });
      }
      delete turn.pending;
      turn.reply = r.reply;
      turn.did = carryOut(r.actions);
      const count = app.undoDepth() - before;
      if (count > 0) turn.undo = { after: app.undoDepth(), count };
      if (r.cost_usd) turn.did.push(`${r.effort ? r.effort + ' effort, ' : ''}$${r.cost_usd.toFixed(3)}`);
    } catch (e) {
      delete turn.pending;
      turn.error = e.message;
      const count = app.undoDepth() - before;
      if (count > 0) turn.undo = { after: app.undoDepth(), count };
    }
    busy = false;
    form.classList.remove('busy');
    keep();
    render();
    grid.draw();
    app.showActive();
    if (!drawer.hidden) input.focus();
  }

  form.addEventListener('submit', (e) => { e.preventDefault(); ask(input.value); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(input.value); }
    if (e.key === 'Escape') { e.preventDefault(); open(false); }
  });
  button.addEventListener('click', () => open());
  document.getElementById('assist-close').addEventListener('click', () => open(false));
  document.getElementById('assist-clear').addEventListener('click', () => { chat = []; keep(); render(); input.focus(); });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); open(); }
  }, true);
  let wasOpen = false;
  try { wasOpen = localStorage.getItem(OPEN_KEY) === '1'; } catch { /* fine */ }
  if (wasOpen) open(true);

  // endregion

  return { open, ask, context, carryOut, parseAnyRange, DO };
}
