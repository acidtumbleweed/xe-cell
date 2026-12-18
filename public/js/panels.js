// Pop-ups for tables and highlight rules: the table menu, a column's filter / sort menu, the total
// row's function picker, the Highlight menu and its small dialog. Every change goes through
// app.transact, so undo covers it.
import { TABLE_STYLES, TOTALS, dataEnd, columnValues, sortPlan, defaultTotals, currentRegion, headerFixes } from './tables.js';
import { KINDS, LOOKS, BAR_COLORS, SCALES } from './cond.js';
import { MAX_ROWS, MAX_COLS, toText, tableRefText } from './engine/index.js';
import { choices } from './lists.js';

/** A small element builder: el('button', { class: 'item', onclick }, 'text', child…). */
export function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k in e && k !== 'list') e[k] = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid !== null && kid !== undefined && kid !== false) e.append(kid.nodeType ? kid : String(kid));
  return e;
}

let open = null; // the pop-up showing now

/** Shows a pop-up under a rectangle (or a button). Closes on Escape or a click outside. */
export function popup(anchor, content, cls = '') {
  closePopup();
  const box = el('div', { class: 'menu popup ' + cls, role: 'menu' }, content);
  document.body.append(box);
  const r = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : anchor;
  const w = box.offsetWidth;
  const h = box.offsetHeight;
  box.style.left = Math.max(4, Math.min(r.left, innerWidth - w - 4)) + 'px';
  // Below the anchor if it fits, else above, else as high as it goes (it scrolls when taller than the window).
  const top = r.bottom + 4 + h <= innerHeight ? r.bottom + 4 : r.top - h - 4 >= 4 ? r.top - h - 4 : Math.max(4, innerHeight - h - 4);
  box.style.top = top + 'px';
  open = { box, anchor };
  return box;
}

export function closePopup() {
  if (!open) return;
  open.box.remove();
  open = null;
}

document.addEventListener('mousedown', (e) => {
  if (open && !open.box.contains(e.target) && !(open.anchor.contains && open.anchor.contains(e.target))) closePopup();
}, true);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && open) { closePopup(); e.stopPropagation(); } }, true);

/** A small modal: fields = [{ label, value, type }] and optional selects; resolves to the values or null. */
export function dialog(title, fields, ok = 'OK') {
  return new Promise((resolve) => {
    const inputs = fields.map((f) => (f.options
      ? el('select', {}, Object.entries(f.options).map(([k, v]) => el('option', { value: k, selected: k === f.value }, v)))
      : f.type === 'checkbox' ? el('input', { type: 'checkbox', checked: !!f.value })
      : el('input', { type: f.type || 'text', value: f.value ?? '', spellcheck: false, placeholder: f.placeholder || '' })));
    const done = (v) => { back.remove(); resolve(v); };
    const form = el('form', { class: 'dialog', onsubmit: (e) => { e.preventDefault(); done(inputs.map((i) => (i.type === 'checkbox' ? i.checked : i.value))); } },
      el('h2', {}, title),
      fields.map((f, i) => el('label', { class: f.type === 'checkbox' ? 'check' : '' }, el('span', {}, f.label), inputs[i], f.help ? el('small', {}, f.help) : null)),
      el('div', { class: 'dialog-buttons' },
        el('button', { type: 'button', onclick: () => done(null) }, 'Cancel'),
        el('button', { type: 'submit', class: 'primary' }, ok)));
    const back = el('div', { class: 'dialog-back', onmousedown: (e) => { if (e.target === back) done(null); }, onkeydown: (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(null); } } }, form);
    document.body.append(back);
    (inputs[0] || form.querySelector('.primary')).focus();
    inputs[0]?.select?.();
  });
}

const item = (label, run, extra = {}) => el('button', { type: 'button', class: 'item', onclick: () => { closePopup(); run(); }, ...extra }, label);

export function setupPanels(app) {
  const { book, formats, tables, rules, lists, grid } = app;

  // ---- Making a table ----

  function makeTable() {
    const sheet = grid.sheet;
    let g = grid.range();
    if (g.r1 === g.r2 && g.c1 === g.c2) {
      g = currentRegion(book, sheet, g.r1, g.c1);
      if (g.r1 === g.r2 && g.c1 === g.c2 && book.input(sheet, g.r1, g.c1) === '') {
        app.status('Select the cells for the table first (headers in the top row), or click inside a block of data.');
        return;
      }
    }
    const used = book.usedArea(sheet);
    g = { r1: g.r1, c1: g.c1, r2: Math.min(g.r2, Math.max(used.r2, g.r1 + 1)), c2: Math.min(g.c2, Math.max(used.c2, g.c1)) };
    if (g.r2 === g.r1) g.r2++; // headers alone: one empty row to start
    if (tables.overlapping(sheet, g).length) { app.status('Tables can’t overlap another table.'); return; }
    let made;
    const err = app.transact((tx) => {
      made = tables.add(sheet, g);
      tx.cells(headerFixes(book, made));
    });
    if (err) { app.status(err); return; }
    grid.select(g.r1, g.c1);
    grid.select(g.r2, g.c2, true);
    app.status(`Made ${made.name}. Type under it or beside it and it grows; the ▾ on a header filters and sorts.`);
  }

  // ---- The table menu (toolbar) ----

  function tableMenu(anchor) {
    const t = tables.at(grid.sheet, grid.sel.r, grid.sel.c);
    if (!t) { makeTable(); return; }
    const change = (fn) => { const e = app.transact(fn); if (e) app.status(e); };
    const name = el('input', {
      value: t.name, spellcheck: false, class: 'menu-input',
      onchange: () => {
        const v = name.value.trim();
        if (!/^[A-Za-z_][A-Za-z0-9_.]*$/.test(v)) { app.status('A table name starts with a letter and has no spaces.'); name.value = t.name; return; }
        if (tables.byName(v) && tables.byName(v) !== t) { app.status(`There’s already a table called ${v}.`); name.value = t.name; return; }
        // Formulas that name the table (Table1[Price], =SUM(Table1)) follow the new name.
        const old = t.name;
        change((tx) => {
          t.name = v;
          lists.rename((n) => (n.table && n.table.toLowerCase() === old.toLowerCase() ? { table: v } : null));
          tx.cells(app.rewriteTableRefs((n) => (n.table && n.table.toLowerCase() === old.toLowerCase() ? { table: v } : null)));
        });
      },
    });
    const check = (label, on, flip) => el('label', { class: 'item' }, el('input', { type: 'checkbox', checked: on, onchange: () => { closePopup(); flip(); } }), label);
    const filtered = Object.values(t.filters).some((f) => f?.hide?.length);
    popup(anchor, [
      el('div', { class: 'menu-head' }, 'Table name'),
      name,
      el('div', { class: 'menu-head' }, 'Style'),
      el('div', { class: 'swatches' }, Object.entries(TABLE_STYLES).map(([k, st]) => el('button', {
        type: 'button', class: 'sw' + (t.style === k ? ' on' : ''), title: st.label, style: `background:linear-gradient(${st.head} 0 40%, ${st.band} 40%)`,
        onclick: () => { closePopup(); change(() => { t.style = k; }); },
      }))),
      check('Filter buttons', t.buttons, () => change(() => { t.buttons = !t.buttons; })),
      check('Banded rows', t.banded, () => change(() => { t.banded = !t.banded; })),
      check('Total row', t.totals, () => toggleTotals(t)),
      el('hr'),
      item('Clear all filters', () => change(() => { t.filters = {}; }), { disabled: !filtered }),
      item('Resize the table…', () => app.askTableSize(t)),
      item('Remove the table (keeps the data)', () => change(() => { tables.remove(t); })),
    ], 'table-menu');
  }

  function toggleTotals(t) {
    const err = app.transact((tx) => {
      if (t.totals) {
        const clear = [];
        for (let c = t.c1; c <= t.c2; c++) clear.push([t.sheet, t.r2, c, '']);
        tx.cells(clear);
        t.totals = false;
        t.r2--;
        return;
      }
      for (let c = t.c1; c <= t.c2; c++) {
        if (book.input(t.sheet, t.r2 + 1, c) !== '') throw new app.UserError('The row under the table needs to be empty for a total row.');
      }
      t.totals = true;
      t.r2++;
      t.totalFns = defaultTotals(book, t);
      app.writeTotals(tx, t);
    });
    if (err) app.status(err);
  }

  // ---- A column's filter and sort menu ----

  function filterMenu(t, k, rect) {
    const c = t.c1 + k;
    const header = toText(book.value(t.sheet, t.r1, c)) || 'this column';
    let numbers = 0;
    let texts = 0;
    book.eachFilled(t.sheet, t.r1 + 1, c, dataEnd(t), c, (v) => { if (typeof v === 'number') numbers++; else if (v !== '') texts++; });
    const nums = numbers > texts;
    const values = columnValues(book, t, k, (r, cc) => app.display(t.sheet, r, cc));
    const hidden = new Set(t.filters[k]?.hide || []);
    const boxes = [];
    const list = el('div', { class: 'filter-list' });
    const all = el('input', { type: 'checkbox' });
    const sync = () => {
      const shown = boxes.filter((b) => b.row.style.display !== 'none');
      all.checked = shown.every((b) => b.input.checked);
      all.indeterminate = !all.checked && shown.some((b) => b.input.checked);
    };
    all.addEventListener('change', () => { for (const b of boxes) if (b.row.style.display !== 'none') b.input.checked = all.checked; sync(); });
    list.append(el('label', { class: 'filter-row all' }, all, '(Select all)'));
    for (const v of values.slice(0, 2000)) {
      const input = el('input', { type: 'checkbox', checked: !hidden.has(v.text), onchange: sync });
      const row = el('label', { class: 'filter-row' }, input, el('span', {}, v.text === '' ? '(Blanks)' : v.text), el('small', {}, String(v.count)));
      boxes.push({ input, row, text: v.text });
      list.append(row);
    }
    if (values.length > 2000) list.append(el('div', { class: 'menu-head' }, `Showing 2,000 of ${values.length.toLocaleString()} values; search to find others.`));
    sync();
    const search = el('input', {
      type: 'search', placeholder: 'Search', class: 'menu-input',
      oninput: () => {
        const q = search.value.toLowerCase();
        for (const b of boxes) b.row.style.display = !q || b.text.toLowerCase().includes(q) ? '' : 'none';
        sync();
      },
    });
    const apply = () => {
      const q = search.value.trim();
      // With a search, show only the ticked matches (like other spreadsheets); otherwise what's unticked hides.
      const hide = q
        ? boxes.filter((b) => b.row.style.display === 'none' || !b.input.checked).map((b) => b.text)
        : boxes.filter((b) => !b.input.checked).map((b) => b.text);
      closePopup();
      const err = app.transact(() => {
        if (hide.length) t.filters[k] = { hide };
        else delete t.filters[k];
      });
      if (err) app.status(err);
      else {
        const n = grid.hidden.get(t.sheet)?.length || 0;
        app.status(n ? `Showing ${(dataEnd(t) - t.r1 - countHidden(t)).toLocaleString()} of ${(dataEnd(t) - t.r1).toLocaleString()} rows.` : '');
      }
    };
    popup(rect, [
      item(nums ? 'Sort smallest to largest' : 'Sort A to Z', () => sortBy(t, k, 'asc')),
      item(nums ? 'Sort largest to smallest' : 'Sort Z to A', () => sortBy(t, k, 'desc')),
      el('hr'),
      item(`Clear filter from “${header}”`, () => { const e = app.transact(() => { delete t.filters[k]; }); if (e) app.status(e); }, { disabled: !hidden.size }),
      search,
      list,
      el('div', { class: 'dialog-buttons' },
        el('button', { type: 'button', onclick: closePopup }, 'Cancel'),
        el('button', { type: 'button', class: 'primary', onclick: apply }, 'OK')),
    ], 'filter-menu');
    search.focus();
  }

  function countHidden(t) {
    const h = grid.hidden.get(t.sheet) || [];
    return h.filter((r) => r > t.r1 && r <= dataEnd(t)).length;
  }

  function sortBy(t, k, dir) {
    const first = t.r1 + 1;
    const last = dataEnd(t);
    if (last < first) return;
    const err = app.transact((tx) => {
      const plan = sortPlan(book, t, k, dir);
      const w = t.c2 - t.c1 + 1;
      const ids = [];
      for (const from of plan.order) for (let c = t.c1; c <= t.c2; c++) ids.push(formats.idAt(t.sheet, from, c));
      tx.cells(plan.cells);
      tx.looks(t.sheet, { r1: first, c1: t.c1, r2: last, c2: t.c2 }, (f, r, c) => formats.styles[ids[(r - first) * w + (c - t.c1)]]);
      t.sort = { col: k, dir };
    });
    if (err) app.status(err);
  }

  // ---- The total row's function picker ----

  function totalMenu(t, k, rect) {
    popup(rect, Object.entries(TOTALS).map(([key, v]) => item((t.totalFns[k] || 'none') === key ? '✓ ' + v.label : '   ' + v.label, () => {
      const err = app.transact((tx) => {
        if (key === 'none') delete t.totalFns[k]; else t.totalFns[k] = key;
        app.writeTotals(tx, t);
      });
      if (err) app.status(err);
    })), 'total-menu');
  }

  function onCellButton(r, c, rect) {
    const t = tables.at(grid.sheet, r, c);
    if (!t || (r !== t.r1 && !(t.totals && r === t.r2))) {
      const rule = lists.at(grid.sheet, r, c);
      if (rule) pickMenu(rule, r, c, rect);
      return;
    }
    if (r === t.r1) filterMenu(t, c - t.c1, rect);
    else if (t.totals && r === t.r2) totalMenu(t, c - t.c1, rect);
  }

  // ---- Highlight rules ----

  /** The range a rule covers: the selection (whole columns stay whole, so new rows are covered). */
  function ruleRange() {
    const g = grid.range();
    return { r1: g.r1, c1: g.c1, r2: Math.min(g.r2, MAX_ROWS - 1), c2: Math.min(g.c2, MAX_COLS - 1) };
  }

  async function addRule(kind) {
    const k = KINDS[kind];
    const g = ruleRange();
    const sheet = grid.sheet;
    const active = toText(book.value(sheet, grid.sel.r, grid.sel.c));
    const fields = [];
    for (let i = 0; i < k.args; i++) {
      const label = kind === 'between' ? (i ? 'and' : 'Between') : kind === 'top' || kind === 'bottom' ? 'How many' : k.label.replace('…', '');
      fields.push({ label, value: k.dflt?.[i] ?? (i === 0 ? active : '') });
    }
    fields.push({ label: 'Show them with', options: Object.fromEntries(Object.entries(LOOKS).map(([key, v]) => [key, v.label])), value: kind === 'gt' || kind === 'top' || kind === 'above' || kind === 'unique' ? 'green' : 'red' });
    const v = await dialog(k.label.replace('…', ''), fields, 'Highlight');
    grid.focus();
    if (!v) return;
    const look = v.pop();
    const err = app.transact(() => { rules.add({ sheet, ...g, kind, args: v, look }); });
    if (err) app.status(err);
  }

  function addVisual(kind, option) {
    const g = ruleRange();
    const sheet = grid.sheet;
    const err = app.transact(() => { rules.add({ sheet, ...g, kind, ...(kind === 'bar' ? { color: option } : { scale: option }) }); });
    if (err) app.status(err);
  }

  function highlightMenu(anchor) {
    const plain = Object.entries(KINDS).filter(([, k]) => !k.visual);
    popup(anchor, [
      el('div', { class: 'menu-head' }, 'Highlight cells'),
      plain.map(([key, k]) => item(k.label, () => addRule(key))),
      el('hr'),
      el('div', { class: 'menu-head' }, 'Data bars'),
      el('div', { class: 'swatches' }, Object.entries(BAR_COLORS).map(([key, col]) => el('button', { type: 'button', class: 'sw bar', title: key, style: `background:linear-gradient(90deg, ${col} 65%, transparent 65%)`, onclick: () => { closePopup(); addVisual('bar', key); } }))),
      el('div', { class: 'menu-head' }, 'Colour scales'),
      el('div', { class: 'swatches' }, Object.entries(SCALES).map(([key, s]) => el('button', { type: 'button', class: 'sw', title: s.label, style: `background:linear-gradient(90deg, ${s.stops.join(',')})`, onclick: () => { closePopup(); addVisual('scale', key); } }))),
      el('hr'),
      item('Clear rules from the selection', () => { const g = grid.range(); const e = app.transact(() => rules.clear(grid.sheet, g)); if (e) app.status(e); }),
      item('Clear rules from the sheet', () => { const e = app.transact(() => rules.clear(grid.sheet, { r1: 0, c1: 0, r2: MAX_ROWS, c2: MAX_COLS })); if (e) app.status(e); }),
    ], 'highlight-menu');
  }

  // ---- Dropdown lists ----

  /** The open list under a cell: type to narrow it, arrows + Enter or a click to pick. */
  function pickMenu(rule, r, c, rect) {
    const sheet = grid.sheet;
    const all = choices(book, rule, r, c, app.shownText);
    const current = toText(book.value(sheet, r, c)).toLowerCase();
    const pick = (v) => { closePopup(); const e = app.commit([[sheet, r, c, v]]); if (e) app.status(e); grid.focus(); };
    let at = Math.max(0, all.findIndex((s) => s.toLowerCase() === current));
    let shown = all;
    const box = el('div', { class: 'pick-list' });
    const draw = () => {
      box.replaceChildren(...(shown.length ? shown.map((s, i) => el('button', { type: 'button', class: 'item' + (i === at ? ' on' : ''), onmousedown: (e) => { e.preventDefault(); pick(s); } }, s)) : [el('div', { class: 'menu-note' }, all.length ? 'Nothing matches.' : 'The list is empty: check its source.')]));
      box.children[at]?.scrollIntoView?.({ block: 'nearest' });
    };
    const keys = (e) => {
      if (e.key === 'ArrowDown') { at = Math.min(shown.length - 1, at + 1); draw(); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { at = Math.max(0, at - 1); draw(); e.preventDefault(); }
      else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); if (shown[at] !== undefined) pick(shown[at]); }
      else if (e.key === 'Escape') { closePopup(); grid.focus(); }
    };
    const find = el('input', {
      class: 'menu-input', placeholder: 'Type to find…', spellcheck: false, onkeydown: keys,
      oninput: () => { const q = find.value.trim().toLowerCase(); shown = all.filter((s) => s.toLowerCase().includes(q)); at = 0; draw(); },
    });
    draw();
    popup(rect, [all.length > 8 ? find : null, box, rule.strict ? null : el('div', { class: 'menu-note' }, 'You can also type something else.')], 'pick-menu');
    if (all.length > 8) find.focus();
    else { box.tabIndex = -1; box.addEventListener('keydown', keys); box.focus(); }
  }

  /** Puts a dropdown list on the selection (or changes the one there). */
  async function addList() {
    const sheet = grid.sheet;
    const g = ruleRange();
    const was = lists.at(sheet, grid.sel.r, grid.sel.c);
    const guess = was?.source || suggestSource(sheet);
    const v = await dialog(was ? 'Change the dropdown list' : 'Dropdown list', [
      { label: 'Choices from', value: guess, placeholder: '=Table1[Item]   or   =Sheet2!A2:A20   or   Yes, No, Maybe', help: 'A table column (=Products[Name]), cells on any sheet (=Lists!A2:A50), or choices separated by commas. A table column grows with the table.' },
      { label: 'Only allow these choices', type: 'checkbox', value: was ? was.strict : true },
    ], was ? 'Change' : 'Add');
    grid.focus();
    if (!v) return;
    const source = v[0].trim();
    if (!source) { app.status('Say where the choices come from.'); return; }
    const err = app.transact(() => {
      if (source.startsWith('=')) {
        try { book.evaluateText(sheet, g.r1, g.c1, source); } catch (e) { throw new app.UserError('That source has a problem: ' + e.message); }
      }
      lists.add({ sheet, ...g, source, strict: !!v[1] });
    });
    if (err) app.status(err);
    else app.status(`Dropdown added: ${choices(book, lists.at(sheet, g.r1, g.c1), g.r1, g.c1, app.shownText).length} choices.`);
  }

  /** A first guess for a list's source: the first column of another table, if there is one. */
  function suggestSource(sheet) {
    const here = tables.at(sheet, grid.sel.r, grid.sel.c);
    const other = tables.list.find((t) => t !== here);
    if (!other) return '';
    return '=' + tableRefText({ table: other.name, area: 'data', col1: toText(book.value(other.sheet, other.r1, other.c1)), col2: null });
  }

  function listMenu(anchor) {
    const rule = lists.at(grid.sheet, grid.sel.r, grid.sel.c);
    popup(anchor, [
      item(rule ? 'Change the dropdown list…' : 'Add a dropdown list…', addList),
      rule ? item('Open the list (Alt+↓)', () => grid.openCellButton()) : null,
      item('Remove dropdowns from the selection', () => { const g = grid.range(); const e = app.transact(() => lists.clear(grid.sheet, g)); if (e) app.status(e); }),
    ], 'list-menu');
  }

  return { makeTable, tableMenu, onCellButton, highlightMenu, listMenu };
}
