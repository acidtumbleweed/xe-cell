// The formula builder on the page: the formula bar's text coloured by kind (functions, references in the colours
// of their outlines on the grid, strings, matching brackets), a panel under the bar while a formula is written
// (function names to finish a half-typed one, the arguments of the function the caret is in, a nested layout of
// a long formula), clicking cells to put references in, and the fx button's function picker. The text work
// lives in formula-text.js; this file only draws and wires.
import { scan, callAt, wordAt, suggest, refsIn, prettyFormula, canPointAt } from './formula-text.js';
import { HELP, CATEGORIES, signature } from './engine/help.js';
import { a1 } from './engine/address.js';
import { el, popup, closePopup } from './panels.js';

const REF_COLORS = 6; // --ref0 … --ref5 in app.css
const MONO = 'ui-monospace, SFMono-Regular, Menlo, monospace';

/** The reference colours from the stylesheet (they change with the colour scheme). */
function refPalette() {
  const cs = getComputedStyle(document.documentElement);
  return Array.from({ length: REF_COLORS }, (_, i) => cs.getPropertyValue('--ref' + i).trim() || '#2563eb');
}

/** Formula text as coloured spans: the kinds from scan(), references numbered like their outlines. */
export function colored(text, refIndex) {
  const out = [];
  for (const t of scan(text)) {
    let cls = 't-' + t.k;
    if (t.k === 'ref') { const i = refIndex.get(t.text.toUpperCase().replace(/\$/g, '')); if (i !== undefined) cls += ' c' + (i % REF_COLORS); }
    if (t.k === 'open' || t.k === 'close') cls += ' p' + (t.depth % 3);
    if (t.unmatched) cls += ' t-bad';
    out.push(el('span', { class: cls }, t.text));
  }
  return out;
}

/** Which colour each reference in a formula has: its text without $ (any case) → its index. */
function refIndexOf(text) {
  const map = new Map();
  refsIn(text).forEach((ref, i) => map.set(ref.text.toUpperCase().replace(/\$/g, ''), i));
  return map;
}

/**
 * Wires the builder: `bar` is the formula input, `grid` the Grid (its editor is the other place a formula is typed),
 * `book` the Workbook, `fx` the fx button. The app calls `refresh()` whenever the bar's text or the edited cell
 * changes; `point()` is the grid's onPoint hook.
 */
export function setupFormulaHelp({ bar, grid, book, fx }) {
  const wrap = el('div', { class: 'formula-wrap' });
  bar.parentElement.insertBefore(wrap, bar);
  const colors = el('pre', { class: 'formula-colors', 'aria-hidden': 'true' });
  wrap.append(colors, bar);
  const panel = el('div', { class: 'formula-panel', hidden: true, onmousedown: (e) => e.preventDefault() });
  document.body.append(panel);

  let names = []; // suggestions on show
  let pick = 0; // the highlighted one
  let dismissed = null; // the prefix whose suggestions Escape closed
  let pointed = null; // { start, end } of the reference the last click put in
  let lastMarks = '';
  let palette = refPalette();
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { palette = refPalette(); lastMarks = ''; refresh(); });

  /** The input a formula is being typed in: the bar when it has focus, else the grid's editor. */
  const active = () => (grid.editing ? (document.activeElement === bar ? bar : grid.editing.input) : null);
  const caretOf = (input) => input.selectionStart ?? input.value.length;
  const sheetId = (name) => book.order.find((id) => book.sheets[id].name.toUpperCase() === name.toUpperCase()) ?? null;

  function paint(text) {
    colors.replaceChildren(...colored(text, refIndexOf(text)));
    colors.scrollLeft = bar.scrollLeft;
  }

  function marks(text) {
    const list = [];
    refsIn(text).forEach((ref, i) => {
      const sheet = ref.sheet === null ? grid.sheet : sheetId(ref.sheet);
      if (sheet !== null) list.push({ sheet, r1: ref.r1, c1: ref.c1, r2: ref.r2, c2: ref.c2, color: palette[i % REF_COLORS] });
    });
    const key = JSON.stringify(list);
    if (key !== lastMarks) { lastMarks = key; grid.setMarks(list); }
  }

  /** Redraws the colours, the outlines and the panel from the bar's text and the caret. */
  function refresh() {
    const text = bar.value;
    paint(text);
    const input = active();
    if (!input || text[0] !== '=') { hide(); return; }
    marks(text);
    const caret = caretOf(input);
    const word = wordAt(text, caret);
    names = word && word.prefix !== dismissed ? suggest(word.prefix) : [];
    if (pick >= names.length) pick = 0;
    const parts = [];
    if (names.length) {
      parts.push(el('div', { class: 'fx-suggest' }, names.map((n, i) => el('div', { class: 'fx-row' + (i === pick ? ' is-active' : ''), onclick: () => accept(n) },
        el('b', {}, n), el('span', { class: 'fx-about' }, HELP[n].about)))));
    } else {
      const call = callAt(text, caret);
      if (call) parts.push(argHelp(call));
    }
    const pretty = prettyFormula(text);
    if (pretty.nested) parts.push(el('pre', { class: 'fx-structure' }, colored(pretty.text, refIndexOf(pretty.text))));
    else if (pretty.error && !/ends too soon/.test(pretty.error) && scan(text).some((t) => t.k === 'bad' || t.unmatched || t.k === 'op' || t.k === 'close')) parts.push(el('div', { class: 'fx-note' }, pretty.error));
    if (!parts.length) { hide(); return; }
    panel.replaceChildren(...parts);
    panel.hidden = false;
    place();
  }

  /** The signature of the function the caret is in, with the argument being typed marked, and what it does. */
  function argHelp({ name, arg }) {
    const h = HELP[name];
    if (!h) return el('div', { class: 'fx-note' }, name + ' isn’t a function xe-cell knows.');
    const last = h.args.length - 1;
    const current = arg <= last ? arg : (/…/.test(h.args[last]) ? last : -1);
    return el('div', { class: 'fx-help' },
      el('div', { class: 'fx-sig' }, name, '(', h.args.flatMap((a, i) => [i ? ', ' : null, el('span', { class: i === current ? 'is-current' : '' }, a)]), ')'),
      el('div', { class: 'fx-about' }, h.about));
  }

  /** Under the cell being edited (so it rarely covers the cells being pointed at), or under the bar when typing there. */
  function place() {
    const input = active();
    const r = (input === bar ? wrap : input).getBoundingClientRect();
    const width = Math.max(320, Math.min(input === bar ? r.width : 560, innerWidth - 8));
    const left = Math.max(4, Math.min(r.left, innerWidth - width - 4));
    panel.style.width = width + 'px';
    panel.style.left = left + 'px';
    const h = panel.offsetHeight;
    panel.style.top = (r.bottom + 4 + h <= innerHeight || r.top - h - 4 < 4 ? r.bottom + 4 : r.top - h - 4) + 'px';
  }

  function hide() {
    panel.hidden = true;
    names = [];
    if (!grid.editing && lastMarks !== '') { lastMarks = ''; grid.setMarks([]); }
  }

  /** Puts text into both places a formula shows, with the caret at `caret` in the one being typed in. */
  function setText(text, caret) {
    bar.value = text;
    if (grid.editing) grid.editText = text;
    const input = active();
    if (input) input.setSelectionRange(caret, caret);
    dismissed = null;
    refresh();
  }

  /** Finishes the half-typed name with a function (and its bracket, unless one is already there). */
  function accept(name) {
    const input = active();
    if (!input) return;
    const text = input.value;
    const caret = caretOf(input);
    const w = wordAt(text, caret);
    if (!w) return;
    const after = text.slice(caret);
    const insert = name + (after.startsWith('(') ? '' : '(');
    pointed = null;
    setText(text.slice(0, w.start) + insert + after, w.start + insert.length);
  }

  /** The grid's onPoint hook: a clicked cell (or dragged range) goes in at the caret when a reference fits there. */
  function point(r1, c1, r2, c2) {
    const input = active();
    if (!input) return false;
    const text = input.value;
    const caret = caretOf(input);
    let start = caret;
    if (pointed && pointed.end === caret && pointed.start <= caret) start = pointed.start;
    else if (!canPointAt(text, caret)) return false;
    const ref = r1 === r2 && c1 === c2 ? a1(r1, c1) : a1(r1, c1) + ':' + a1(r2, c2);
    pointed = { start, end: start + ref.length };
    setText(text.slice(0, start) + ref + text.slice(caret), pointed.end);
    return true;
  }

  /** Puts =NAME( into the cell being edited (or starts editing with it). */
  function insertFunction(name) {
    if (!grid.editing) {
      grid.startEdit('=' + name + '(');
      refresh();
      return;
    }
    const input = active();
    const text = input.value;
    const caret = caretOf(input);
    if (text[0] !== '=') { setText('=' + name + '(', name.length + 2); }
    else { pointed = null; setText(text.slice(0, caret) + name + '(' + text.slice(input.selectionEnd ?? caret), caret + name.length + 1); }
    input.focus();
  }

  /** The fx button: every function by category, with a search box; a click puts it in. */
  function picker() {
    const search = el('input', { type: 'search', class: 'fx-search', placeholder: 'Find a function…', spellcheck: false, 'data-keeps-edit': true });
    const list = el('div', { class: 'fx-list' });
    const row = (n) => el('button', { type: 'button', class: 'item fx-item', 'data-keeps-edit': true, title: signature(n), onclick: () => { closePopup(); insertFunction(n); } },
      el('b', {}, n), el('span', { class: 'fx-about' }, HELP[n].about));
    const fill = () => {
      const q = search.value.trim().toUpperCase();
      if (q) {
        // Searching: one list, names that start with the words first, then names containing them, then descriptions.
        const all = Object.keys(HELP).sort();
        const rank = (n) => (n.startsWith(q) ? 0 : n.includes(q) ? 1 : HELP[n].about.toUpperCase().includes(q) ? 2 : 3);
        const found = all.filter((n) => rank(n) < 3).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
        list.replaceChildren(el('div', { class: 'fx-group' }, found.length ? found.map(row) : el('div', { class: 'menu-note' }, 'No function matches.')));
        return;
      }
      list.replaceChildren(...Object.entries(CATEGORIES).map(([cat, label]) =>
        el('div', { class: 'fx-group' }, el('div', { class: 'menu-note' }, label), Object.keys(HELP).filter((n) => HELP[n].cat === cat).sort().map(row))));
    };
    fill();
    search.addEventListener('input', fill);
    search.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      list.querySelector('.fx-item')?.click();
    });
    popup(fx, [search, list], 'fx-picker');
    search.focus();
  }
  fx.addEventListener('click', picker);

  // Keys for the suggestions (before the editor sees them): ↑ ↓ choose, Tab or Enter take one, Escape closes them.
  document.addEventListener('keydown', (e) => {
    if (panel.hidden || !names.length) return;
    const input = active();
    if (!input || document.activeElement !== input) return;
    if (e.key === 'ArrowDown') pick = (pick + 1) % names.length;
    else if (e.key === 'ArrowUp') pick = (pick + names.length - 1) % names.length;
    else if (e.key === 'Tab' || e.key === 'Enter') { accept(names[pick]); e.preventDefault(); e.stopPropagation(); return; }
    else if (e.key === 'Escape') { dismissed = wordAt(input.value, caretOf(input))?.prefix ?? null; }
    else return;
    e.preventDefault();
    e.stopPropagation();
    refresh();
  }, true);
  // Typing after a clicked-in reference leaves it alone (the next click starts a new one).
  document.addEventListener('input', (e) => { if (e.target === bar || e.target === grid.editing?.input) pointed = null; }, true);
  // The caret moving (arrows, clicks) changes which argument the help is about.
  document.addEventListener('selectionchange', () => { if (grid.editing) refresh(); });
  bar.addEventListener('scroll', () => { colors.scrollLeft = bar.scrollLeft; });
  window.addEventListener('resize', () => { if (!panel.hidden) place(); });

  return { refresh, point, insertFunction, picker };
}
