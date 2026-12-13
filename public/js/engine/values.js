// Cell values and how they turn into one another, the way spreadsheets do it.
// A value is a number, a string, a boolean, null (empty) or a CellError.

/** A spreadsheet error such as #DIV/0!: a value that flows through formulas. */
export class CellError {
  constructor(code) { this.code = code; }
  toString() { return this.code; }
}

const make = (code) => Object.freeze(new CellError(code));
export const ERR = Object.freeze({
  DIV0: make('#DIV/0!'),
  VALUE: make('#VALUE!'),
  REF: make('#REF!'),
  NAME: make('#NAME?'),
  NUM: make('#NUM!'),
  NA: make('#N/A'),
  NULL: make('#NULL!'),
  CIRC: make('#CIRC!'),
});

const BY_CODE = new Map(Object.values(ERR).map((e) => [e.code, e]));
/** The shared error for a code (#DIV/0! …), or null when it isn't one. */
export const errorOf = (code) => BY_CODE.get(String(code).toUpperCase()) || null;

export const isError = (v) => v instanceof CellError;

/** A value as a number, or an error: empty = 0, TRUE = 1, numeric text = its number. */
export function toNumber(v) {
  if (typeof v === 'number') return v;
  if (v === null || v === undefined) return 0;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v instanceof CellError) return v;
  if (typeof v === 'string') {
    const t = v.trim();
    if (t === '') return ERR.VALUE;
    const n = parseNumber(t);
    return n === null ? ERR.VALUE : n;
  }
  return ERR.VALUE;
}

/** Text typed into a cell as a number ("12", "-3.5e2", "40%", "1,234"), else null. */
export function parseNumber(t) {
  let s = t;
  let pct = false;
  if (s.endsWith('%')) { pct = true; s = s.slice(0, -1).trim(); }
  if (/^[+-]?\d{1,3}(,\d{3})+(\.\d*)?$/.test(s)) s = s.replace(/,/g, '');
  if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(s)) return null;
  const n = Number(s);
  return pct ? n / 100 : n;
}

/** A value as text: numbers without float noise, TRUE/FALSE, empty = "". */
export function toText(v) {
  if (typeof v === 'string') return v;
  if (v === null || v === undefined) return '';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'number') return formatNumber(v);
  if (v instanceof CellError) return v;
  return String(v);
}

/** A number the way a cell shows it by default: up to 15 significant digits. */
export function formatNumber(n) {
  if (!Number.isFinite(n)) return n > 0 ? '#NUM!' : '#NUM!';
  if (Number.isInteger(n) && Math.abs(n) < 1e15) return String(n);
  const s = Number(n.toPrecision(15)).toString();
  return s;
}

/** A value as a boolean, or an error: numbers are true unless 0, "TRUE"/"FALSE" text. */
export function toBool(v) {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  if (v === null || v === undefined) return false;
  if (v instanceof CellError) return v;
  if (typeof v === 'string') {
    const u = v.trim().toUpperCase();
    if (u === 'TRUE') return true;
    if (u === 'FALSE') return false;
  }
  return ERR.VALUE;
}

// Type order when comparing different kinds: numbers < text < booleans (empty acts as 0 or "").
const rank = (v) => (typeof v === 'number' ? 0 : typeof v === 'string' ? 1 : 2);

/** -1, 0 or 1 like a spreadsheet's = < > (text ignores case). Errors are handled by the caller. */
export function compare(a, b) {
  if (a === null || a === undefined) a = typeof b === 'string' ? '' : typeof b === 'boolean' ? false : 0;
  if (b === null || b === undefined) b = typeof a === 'string' ? '' : typeof a === 'boolean' ? false : 0;
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) return ra < rb ? -1 : 1;
  if (ra === 1) {
    const x = a.toLowerCase();
    const y = b.toLowerCase();
    return x < y ? -1 : x > y ? 1 : 0;
  }
  if (ra === 2) return a === b ? 0 : a ? 1 : -1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** What a person typed into a cell, as a value: numbers, TRUE/FALSE, error codes, else text. */
export function parseInput(text) {
  if (text === null || text === undefined) return null;
  const t = String(text);
  if (t === '') return null;
  if (t.startsWith("'")) return t.slice(1);
  const trimmed = t.trim();
  const n = parseNumber(trimmed);
  if (n !== null) return n;
  const u = trimmed.toUpperCase();
  if (u === 'TRUE') return true;
  if (u === 'FALSE') return false;
  const e = errorOf(u);
  if (e) return e;
  return t;
}
