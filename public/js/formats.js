// Cell formatting: bold, italic, underline, strike, size, colours, alignment and borders. Formats are
// interned: every distinct look is stored once in `styles` and a cell holds only its index, so a column
// of a thousand bold cells costs a thousand small numbers, not a thousand objects.
import { MAX_ROWS, MAX_COLS, toText, isError } from './engine/index.js';

/**
 * A format: { b, i, u, s (strike), size, color, fill, align ('left'|'center'|'right'),
 * bt, br, bb, bl (border colours: top, right, bottom, left) }. Missing = the default.
 */
export const KEYS = ['b', 'i', 'u', 's', 'size', 'color', 'fill', 'align', 'bt', 'br', 'bb', 'bl', 'nf', 'dp', 'sym'];
/** What a cell with no size or font of its own draws with when the book has no theme (theme.js sets the real one). */
export const DEFAULT_SIZE = 13;
export const DEFAULT_FAMILY = 'system-ui, -apple-system, "Segoe UI", sans-serif';
export const SIZES = [9, 10, 11, 12, 13, 14, 16, 18, 20];

// ---- Number formats: how a number is shown (the value itself never changes) ----

/** nf → label and default decimals. */
export const NUMBER_FORMATS = {
  general: { label: 'General' },
  number: { label: 'Number', dp: 2 },
  currency: { label: 'Currency', dp: 2 },
  accounting: { label: 'Accounting', dp: 2 },
  percent: { label: 'Percent', dp: 0 },
  scientific: { label: 'Scientific', dp: 2 },
  date: { label: 'Short date' },
  longdate: { label: 'Long date' },
  time: { label: 'Time' },
  datetime: { label: 'Date and time' },
};

const EPOCH = 25569;
const grouped = (n, dp) => n.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
const dateOf = (v) => new Date(Math.round((v - EPOCH) * 86400000));
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function clock(d) {
  const h = d.getUTCHours();
  const m = String(d.getUTCMinutes()).padStart(2, '0');
  return `${h % 12 || 12}:${m} ${h < 12 ? 'AM' : 'PM'}`;
}

/** Decimals a format shows (its own, else the format's default, else what the number has). */
export function decimalsOf(f, v) {
  if (f.dp !== undefined) return f.dp;
  const d = NUMBER_FORMATS[f.nf || 'general'].dp;
  if (d !== undefined) return d;
  if (typeof v !== 'number') return 0;
  const s = toText(v);
  return s.includes('e') ? 0 : (s.split('.')[1] || '').length;
}

/** A value as its cell shows it under a format. */
export function formatValue(v, f) {
  if (isError(v)) return v.code;
  if (typeof v !== 'number' || !f.nf) {
    if (typeof v === 'number' && f.dp !== undefined) return grouped(v, f.dp).replace(/,/g, '');
    return toText(v);
  }
  const dp = decimalsOf(f, v);
  switch (f.nf) {
    case 'number': return grouped(v, dp);
    case 'currency': return (v < 0 ? '-' : '') + (f.sym || '$') + grouped(Math.abs(v), dp);
    case 'accounting': return v < 0 ? `(${f.sym || '$'}${grouped(-v, dp)})` : `${f.sym || '$'}${grouped(v, dp)} `;
    case 'percent': return grouped(v * 100, dp).replace(/,/g, '') + '%';
    case 'scientific': return v.toExponential(dp).replace(/e([+-])(\d)$/, 'E$10$2').replace('e', 'E');
    case 'date': case 'longdate': case 'time': case 'datetime': {
      if (v < 0 || v > 2958465) return '#'.repeat(8); // before 1900 or after 9999
      const d = dateOf(v);
      const short = `${d.getUTCMonth() + 1}/${d.getUTCDate()}/${d.getUTCFullYear()}`;
      if (f.nf === 'date') return short;
      if (f.nf === 'longdate') return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
      if (f.nf === 'time') return clock(d);
      return short + ' ' + clock(d);
    }
    default: return toText(v);
  }
}

/** Named looks, like other spreadsheets' cell styles. A style sets the text and fill, never borders. */
export const STYLES = {
  normal: { label: 'Normal', f: {} },
  title: { label: 'Title', f: { b: 1, size: 18 } },
  heading1: { label: 'Heading 1', f: { b: 1, size: 16, color: '#1f3a68' } },
  heading2: { label: 'Heading 2', f: { b: 1, size: 14, color: '#1f3a68' } },
  total: { label: 'Total', f: { b: 1 }, borders: { bt: 1, bb: 1 } },
  good: { label: 'Good', f: { color: '#1e6b34', fill: '#d4efdc' } },
  bad: { label: 'Bad', f: { color: '#9c1c1c', fill: '#f8d7d7' } },
  neutral: { label: 'Neutral', f: { color: '#7a5a00', fill: '#fdf0c4' } },
  note: { label: 'Note', f: { i: 1, color: '#555555', fill: '#fff8d6' } },
  input: { label: 'Input', f: { color: '#3b3b98', fill: '#eef0ff' } },
};
const STYLE_KEYS = ['b', 'i', 'u', 's', 'size', 'color', 'fill'];

/** Drops empty fields and puts keys in one order, so equal looks get equal names. */
export function clean(f) {
  const out = {};
  for (const k of KEYS) {
    const v = f[k];
    if (v === undefined || v === null || v === '' || v === false || (v === 0 && k !== 'dp')) continue;
    if (k === 'size' && !(v >= 6 && v <= 200)) continue; // a size is kept even at the default: the theme's size may differ
    if (k === 'align' && !['left', 'center', 'right'].includes(v)) continue;
    if (k === 'nf' && (v === 'general' || !NUMBER_FORMATS[v])) continue;
    if (k === 'dp' && !(v >= 0 && v <= 10)) continue;
    out[k] = v;
  }
  return out;
}

/** Returns the format with a style's text/fill fields in place of its own (borders kept). */
export function withStyle(f, name) {
  const st = STYLES[name];
  if (!st) return f;
  const out = { ...f };
  for (const k of STYLE_KEYS) delete out[k];
  return Object.assign(out, st.f);
}

const cellKey = (r, c) => r * MAX_COLS + c;

export class Formats {
  constructor() {
    this.styles = [Object.freeze({})]; // index 0 = no formatting
    this.ids = new Map([['{}', 0]]);
    this.sheets = new Map(); // sheet → Map(cellKey → style index)
  }

  /** Forgets every cell's look and every style (a new or opened file). */
  reset() {
    this.styles = [Object.freeze({})];
    this.ids = new Map([['{}', 0]]);
    this.sheets = new Map();
  }

  /** The index of a look, adding it the first time. */
  intern(f) {
    const c = clean(f);
    const name = JSON.stringify(c);
    let id = this.ids.get(name);
    if (id === undefined) {
      id = this.styles.length;
      this.styles.push(Object.freeze(c));
      this.ids.set(name, id);
    }
    return id;
  }

  /** The cells of one sheet that have a format (null when none: drawing skips the work). */
  sheet(s) {
    const m = this.sheets.get(s);
    return m && m.size ? m : null;
  }

  idAt(s, r, c) { return this.sheets.get(s)?.get(cellKey(r, c)) || 0; }
  get(s, r, c) { return this.styles[this.idAt(s, r, c)]; }

  setId(s, r, c, id) {
    let m = this.sheets.get(s);
    if (!id) { m?.delete(cellKey(r, c)); return; }
    if (!m) this.sheets.set(s, (m = new Map()));
    m.set(cellKey(r, c), id);
  }

  /**
   * Changes every cell of a rectangle with change(format, r, c) → format; returns the changes as
   * [sheet, r, c, before, after] (style indexes), for undo.
   */
  apply(s, g, change) {
    const out = [];
    for (let r = g.r1; r <= g.r2; r++) {
      for (let c = g.c1; c <= g.c2; c++) {
        const before = this.idAt(s, r, c);
        const after = this.intern(change(this.styles[before], r, c));
        if (after !== before) { this.setId(s, r, c, after); out.push([s, r, c, before, after]); }
      }
    }
    return out;
  }

  /**
   * Moves a sheet's formats with inserted (n > 0) or deleted (n < 0) rows (axis 'row') or columns ('col')
   * at index `at`: formats of deleted cells go, the rest follow their cells. Returns the changes like apply().
   */
  shift(s, axis, at, n) {
    const m = this.sheets.get(s);
    if (!m || !m.size || !n) return [];
    const rows = axis === 'row';
    const max = rows ? MAX_ROWS : MAX_COLS;
    const next = new Map();
    for (const [k, id] of m) {
      const r = Math.floor(k / MAX_COLS);
      const c = k % MAX_COLS;
      const x = rows ? r : c;
      if (x < at) { next.set(k, id); continue; }
      if (n < 0 && x < at - n) continue; // deleted
      const y = x + n;
      if (y >= max) continue;
      next.set(rows ? cellKey(y, c) : cellKey(r, y), id);
    }
    const out = [];
    for (const [k, id] of m) if ((next.get(k) || 0) !== id) out.push([s, Math.floor(k / MAX_COLS), k % MAX_COLS, id, next.get(k) || 0]);
    for (const [k, id] of next) if (!m.has(k)) out.push([s, Math.floor(k / MAX_COLS), k % MAX_COLS, 0, id]);
    this.sheets.set(s, next);
    return out;
  }

  /** Puts back one side of a list of changes (back = the "before" values). */
  undo(changes, back) {
    // Backwards when undoing, so a cell changed twice in one step ends at its first "before".
    if (back) for (let i = changes.length - 1; i >= 0; i--) { const [s, r, c, before] = changes[i]; this.setId(s, r, c, before); }
    else for (const [s, r, c, , after] of changes) this.setId(s, r, c, after);
  }

  /** Every formatted cell of a sheet as [r, c, index] (for saving). */
  list(s) {
    const out = [];
    for (const [k, id] of this.sheets.get(s) || []) out.push([Math.floor(k / MAX_COLS), k % MAX_COLS, id]);
    return out;
  }

  /** Loads saved styles and cells: styles = a list of formats, cells = { sheet: [[r, c, index]] }. */
  load(styles, cells) {
    const map = styles.map((f) => this.intern(f || {}));
    for (const [s, list] of cells) for (const [r, c, id] of list) if (map[id]) this.setId(s, r, c, map[id]);
  }

  /** The font a format draws with: its own size over the base (the theme's size and family). */
  static font(f, base = { size: DEFAULT_SIZE, family: DEFAULT_FAMILY }) {
    return `${f.i ? 'italic ' : ''}${f.b ? 'bold ' : ''}${f.size || base.size}px ${base.family}`;
  }
}

/**
 * Border changes for a selection: which = all | outside | inside | top | bottom | left | right | none.
 * Returns change(format, r, c) for Formats.apply.
 */
export function borderChange(which, color, g) {
  return (f, r, c) => {
    const out = { ...f };
    const set = (k, on) => { if (on) out[k] = color; };
    if (which === 'none') { delete out.bt; delete out.br; delete out.bb; delete out.bl; return out; }
    const top = r === g.r1, bottom = r === g.r2, left = c === g.c1, right = c === g.c2;
    switch (which) {
      case 'all': set('bt', 1); set('bb', 1); set('bl', 1); set('br', 1); break;
      case 'outside': set('bt', top); set('bb', bottom); set('bl', left); set('br', right); break;
      case 'inside': set('bt', !top); set('bb', !bottom); set('bl', !left); set('br', !right); break;
      case 'top': set('bt', top); break;
      case 'bottom': set('bb', bottom); break;
      case 'left': set('bl', left); break;
      case 'right': set('br', right); break;
    }
    return out;
  };
}
