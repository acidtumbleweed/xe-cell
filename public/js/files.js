// The File menu: new, open, recent files, save, save as, export the sheet as CSV, close; the file's name in the title.
// In the desktop app, files are chosen with the OS's dialogs through PHP (/api/file/*); in a browser, Open takes a
// file from the computer and Save downloads one. Either way the autosave in this window keeps working underneath.
import { el, popup, closePopup } from './panels.js';
import { parseCsv, toCsv, sniffSeparator } from './csv.js';

const FILE_KEY = 'xe-cell-file'; // which file the autosaved copy belongs to, and whether it has unsaved changes
const UNSAVED = {}; // a stand-in "saved step" that never matches: the book is dirty whatever its history

/**
 * app = { snapshot(), loadBook(data|null), undoTop(), sheetRows(), sheetName(), status(text), focus(), commit() }.
 * Returns { menu(anchor), open(path), save(as), changed(), name(), dirty(), init() }.
 */
export function setupFiles(app) {
  const desktop = !!window.phpxe;
  let current = null; // { path, name, kind } (path null for a file from the browser)
  let savedTop = null; // the undo step on top when the book was last saved or opened (null = none)

  const name = () => current?.name || 'Book1';
  const stem = () => name().replace(/\.(cells|xecell|csv)$/i, '');
  const dirty = () => app.undoTop() !== savedTop;

  function title() {
    const t = `${name()}${dirty() ? '*' : ''} — xe-cell`;
    document.title = t;
    window.phpxe?.window?.setTitle?.(t).catch?.(() => {});
    try { localStorage.setItem(FILE_KEY, JSON.stringify({ path: current?.path || null, name: current?.name || null, kind: current?.kind || null, dirty: dirty() })); } catch { /* no storage here */ }
  }

  function markSaved() { savedTop = app.undoTop(); title(); }

  async function api(path, body) {
    let res;
    try {
      res = await fetch('/api/file/' + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Xe-Cell': '1' }, body: JSON.stringify(body) } : {});
    } catch {
      throw new Error('The app didn’t answer.');
    }
    const data = await res.json().catch(() => ({ error: 'The app didn’t answer.' }));
    if (data.error) throw new Error(data.error);
    return data;
  }

  /** A question with three answers; resolves to 'save', 'discard' or 'cancel'. */
  function ask(message) {
    return new Promise((resolve) => {
      const done = (v) => { back.remove(); document.removeEventListener('keydown', onKey, true); resolve(v); app.focus(); };
      const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); done('cancel'); } };
      const btn = (label, v, cls = '') => el('button', { type: 'button', class: cls, onclick: () => done(v) }, label);
      const back = el('div', { class: 'dialog-back' }, el('div', { class: 'dialog', role: 'dialog', 'aria-modal': 'true' },
        el('h2', {}, 'Save your changes?'),
        el('p', { class: 'dialog-text' }, message),
        el('div', { class: 'dialog-buttons' }, btn('Don’t save', 'discard'), btn('Cancel', 'cancel'), btn('Save', 'save', 'primary'))));
      document.body.append(back);
      document.addEventListener('keydown', onKey, true);
      back.querySelector('.primary').focus();
    });
  }

  /** True when it's fine to replace the book: it's clean, or the person saved or let the changes go. */
  async function settled() {
    if (!dirty()) return true;
    const answer = await ask(`${name()} has changes that aren’t saved.`);
    if (answer === 'cancel') return false;
    if (answer === 'discard') return true;
    return save(false);
  }

  function loadText(path, fileName, kind, text) {
    let data;
    if (kind === 'csv') {
      const rows = parseCsv(text, sniffSeparator(text));
      const cells = [];
      rows.forEach((row, r) => row.forEach((v, c) => { if (v !== '') cells.push([r, c, v]); }));
      data = { version: 3, sheets: [{ name: 'Sheet1', cells }] };
    } else {
      try { data = JSON.parse(text); } catch { throw new Error(`${fileName} isn’t an xe-cell workbook.`); }
      if (!Array.isArray(data?.sheets) || !data.sheets.length) throw new Error(`${fileName} isn’t an xe-cell workbook.`);
    }
    app.loadBook(data);
    current = { path, name: fileName, kind };
    markSaved();
    app.status(`Opened ${fileName}.`);
  }

  /** Opens a file: the path given (a recent file, a file the app was started with), else one the person picks. */
  async function open(path = null) {
    closePopup();
    if (!(await settled())) return false;
    try {
      if (path || desktop) {
        const f = await api('open', { path: path || '' });
        if (f.cancelled) return false;
        loadText(f.path, f.name, f.kind, f.text);
        return true;
      }
      const file = await pickFile();
      if (!file) return false;
      loadText(null, file.name, /\.csv$/i.test(file.name) ? 'csv' : 'cells', await file.text());
      return true;
    } catch (e) {
      app.status(e.message);
      return false;
    }
  }

  /** A file from the computer, through the browser's own chooser. */
  function pickFile() {
    return new Promise((resolve) => {
      const input = el('input', { type: 'file', accept: '.cells,.xecell,.csv,application/json,text/csv', hidden: true });
      input.addEventListener('change', () => { resolve(input.files[0] || null); input.remove(); });
      input.addEventListener('cancel', () => { resolve(null); input.remove(); });
      document.body.append(input);
      input.click();
    });
  }

  /** Saves the workbook: to its file (an older .xecell keeps its name), or (as = true, no file yet, a CSV) where the person says. */
  async function save(as = false) {
    closePopup();
    app.commit(); // what's being typed goes in too
    const text = JSON.stringify(app.snapshot());
    const toFile = !as && current?.path && current.kind === 'cells';
    try {
      if (toFile || desktop) {
        const f = await api('save', { path: toFile ? current.path : '', name: stem() + '.cells', kind: 'cells', text });
        if (f.cancelled) return false;
        current = { path: f.path, name: f.name, kind: 'cells' };
      } else {
        download(stem() + '.cells', text, 'application/json');
        current = { path: null, name: stem() + '.cells', kind: 'cells' };
      }
      markSaved();
      app.status(`Saved ${current.name}.`);
      return true;
    } catch (e) {
      app.status(e.message);
      return false;
    }
  }

  /** Writes the sheet on show as comma-separated text (what the cells show, not their formulas). */
  async function exportCsv() {
    closePopup();
    const text = toCsv(app.sheetRows());
    const fileName = app.sheetName().replace(/[\\/:*?"<>|]+/g, ' ').trim() + '.csv';
    try {
      if (desktop) {
        const f = await api('save', { path: '', name: fileName, kind: 'csv', text });
        if (f.cancelled) return;
        app.status(`Exported ${f.name}.`);
      } else {
        download(fileName, text, 'text/csv');
        app.status(`Exported ${fileName}.`);
      }
    } catch (e) {
      app.status(e.message);
    }
  }

  function download(fileName, text, type) {
    const a = el('a', { href: URL.createObjectURL(new Blob([text], { type })), download: fileName });
    document.body.append(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  async function fresh(message) {
    closePopup();
    if (!(await settled())) return;
    app.loadBook(null);
    current = null;
    markSaved();
    app.status(message);
  }

  async function recent() {
    try { return (await api('recent')).recent; } catch { return []; }
  }

  async function forget(path) {
    try { await api('forget', { path: path || '' }); } catch (e) { app.status(e.message); }
  }

  /** The File menu under its button. */
  async function menu(anchor) {
    const list = await recent();
    const item = (label, fn, kbd = '', opts = {}) => el('button', { type: 'button', class: 'item', disabled: !!opts.disabled, title: opts.title || '', onclick: () => { closePopup(); fn(); } },
      el('span', { class: 'grow' }, label), kbd ? el('kbd', {}, kbd) : null);
    const items = [
      item('New', () => fresh('A new workbook.')),
      item('Open…', () => open(), 'Ctrl+O'),
    ];
    if (list.length) {
      items.push(el('div', { class: 'menu-head' }, 'Recent'));
      for (const f of list.slice(0, 8)) {
        items.push(el('div', { class: 'item recent-item', title: f.path }, el('button', { type: 'button', class: 'grow plain', onclick: () => open(f.path) }, f.name),
          el('button', { type: 'button', class: 'plain small', title: 'Take it off the list', onclick: async () => { await forget(f.path); menu(anchor); } }, '×')));
      }
      items.push(item('Clear the list', () => forget('')));
    }
    items.push(el('hr'),
      item('Save', () => save(false), 'Ctrl+S'),
      item('Save as…', () => save(true), 'Ctrl+Shift+S'),
      item('Export the sheet as CSV…', () => exportCsv()),
      el('hr'),
      item('Close', () => fresh(`Closed ${name()}.`)),
      el('div', { class: 'menu-note' }, current?.path || (current ? current.name : 'Not saved as a file yet. Your work stays in this window either way.')));
    popup(anchor, items, 'file-menu');
  }

  /** Called whenever the book changes (the title shows a * while there's something to save). */
  function changed() { title(); }

  /** At start: open the file the app was asked to open (?open=), else carry on with the autosaved copy's file. */
  async function init() {
    const asked = new URLSearchParams(location.search).get('open');
    let stored = null;
    try { stored = JSON.parse(localStorage.getItem(FILE_KEY) || 'null'); } catch { stored = null; }
    if (stored?.name) {
      current = { path: stored.path || null, name: stored.name, kind: stored.kind === 'csv' ? 'csv' : 'cells' };
      savedTop = stored.dirty ? UNSAVED : app.undoTop();
    }
    title();
    if (asked) {
      history.replaceState(null, '', location.pathname);
      await open(asked);
    }
  }

  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'o' && !e.shiftKey) { e.preventDefault(); open(); } else if (k === 's') { e.preventDefault(); save(e.shiftKey); }
  }, true);

  return { menu, open, save, changed, name, dirty, init, exportCsv, fresh };
}
