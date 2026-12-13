// Cell formatting: bold, italic, underline, strike, size, colours, alignment and borders. Formats are
// interned: every distinct look is stored once in `styles` and a cell holds only its index, so a column
// of a thousand bold cells costs a thousand small numbers, not a thousand objects.
import { MAX_COLS } from './engine/index.js';

/**
 * A format: { b, i, u, s (strike), size, color, fill, align ('left'|'center'|'right'),
 * bt, br, bb, bl (border colours: top, right, bottom, left) }. Missing = the default.
 */
export const KEYS = ['b', 'i', 'u', 's', 'size', 'color', 'fill', 'align', 'bt', 'br', 'bb', 'bl'];
export const DEFAULT_SIZE = 13;
export const SIZES = [9, 10, 11, 12, 13, 14, 16, 18, 20];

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
    if (v === undefined || v === null || v === '' || v === 0 || v === false) continue;
    if (k === 'size' && v === DEFAULT_SIZE) continue;
    if (k === 'align' && !['left', 'center', 'right'].includes(v)) continue;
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

  /** Puts back one side of a list of changes (back = the "before" values). */
  undo(changes, back) {
    for (const [s, r, c, before, after] of changes) this.setId(s, r, c, back ? before : after);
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

  /** The font a format draws with. */
  static font(f) {
    return `${f.i ? 'italic ' : ''}${f.b ? 'bold ' : ''}${f.size || DEFAULT_SIZE}px system-ui, -apple-system, "Segoe UI", sans-serif`;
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
