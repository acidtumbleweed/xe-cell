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
  // A currency sign before the number ($12, -$12, $-12) is only how it's shown.
  const cur = /^([+-]?)[$€£¥]\s?([+-]?)(.*)$/.exec(s);
  if (cur) { if (cur[1] && cur[2]) return null; s = (cur[1] || cur[2]) + cur[3]; }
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
  const d = parseDate(trimmed);
  if (d !== null) return d;
  const u = trimmed.toUpperCase();
  if (u === 'TRUE') return true;
  if (u === 'FALSE') return false;
  const e = errorOf(u);
  if (e) return e;
  return t;
}

// ---- Dates and times typed into a cell become serial numbers (days since 1899-12-30, like other spreadsheets) ----

const EPOCH = 25569; // the serial number of 1970-01-01
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const TIME = String.raw`(\d{1,2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?\s*([ap]\.?m\.?)?`;
const RE = {
  iso: new RegExp(String.raw`^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T]${TIME})?$`, 'i'),
  us: new RegExp(String.raw`^(\d{1,2})/(\d{1,2})/(\d{2}|\d{4})(?:\s+${TIME})?$`, 'i'),
  mdy: new RegExp(String.raw`^([a-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})(?:\s+${TIME})?$`, 'i'),
  dmy: new RegExp(String.raw`^(\d{1,2})\s+([a-z]{3,9})\.?,?\s+(\d{4})(?:\s+${TIME})?$`, 'i'),
  time: new RegExp(String.raw`^${TIME}$`, 'i'),
};

function monthOf(name) {
  const i = MONTHS.indexOf(name.slice(0, 3).toLowerCase());
  return i < 0 ? 0 : i + 1;
}

function serialDate(y, m, d) {
  if (y < 100) y += y < 30 ? 2000 : 1900;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const ms = Date.UTC(y, m - 1, d);
  const back = new Date(ms);
  if (back.getUTCDate() !== d) return null; // 31 April and the like
  return ms / 86400000 + EPOCH;
}

function timeFraction(h, mi, sec, ampm) {
  if (h === undefined) return 0;
  let hh = Number(h);
  const mm = Number(mi);
  const ss = sec ? Number(sec) : 0;
  if (ampm) {
    if (hh < 1 || hh > 12) return null;
    const pm = ampm[0].toLowerCase() === 'p';
    hh = (hh % 12) + (pm ? 12 : 0);
  }
  if (hh > 23 || mm > 59 || ss >= 60) return null;
  return (hh * 3600 + mm * 60 + ss) / 86400;
}

/** What kind of date/time some text is ('date' | 'datetime' | 'time') and its serial, or null. */
export function readDate(t) {
  let m;
  let date = null;
  let rest;
  if ((m = RE.iso.exec(t))) { date = serialDate(+m[1], +m[2], +m[3]); rest = m.slice(4); }
  else if ((m = RE.us.exec(t))) { date = serialDate(+m[3], +m[1], +m[2]); rest = m.slice(4); }
  else if ((m = RE.mdy.exec(t)) && monthOf(m[1])) { date = serialDate(+m[3], monthOf(m[1]), +m[2]); rest = m.slice(4); }
  else if ((m = RE.dmy.exec(t)) && monthOf(m[2])) { date = serialDate(+m[3], monthOf(m[2]), +m[1]); rest = m.slice(4); }
  else if ((m = RE.time.exec(t))) {
    const f = timeFraction(m[1], m[2], m[3], m[4]);
    return f === null ? null : { kind: 'time', value: f };
  }
  if (date === null) return null;
  const f = timeFraction(...rest);
  if (f === null) return null;
  return { kind: rest[0] === undefined ? 'date' : 'datetime', value: date + f };
}

export function parseDate(t) {
  const d = readDate(t);
  return d ? d.value : null;
}

/**
 * How typed text suggests showing its number: { nf, dp } for "$1,234.50" (currency), "12.5%"
 * (percent), "1,234" (number), dates and times; null for anything else.
 */
export function inputKind(text) {
  const t = String(text ?? '').trim();
  if (!t || t.startsWith("'") || t.startsWith('=')) return null;
  const d = readDate(t);
  if (d) return { nf: d.kind };
  if (parseNumber(t) === null) return null;
  const decimals = (/\.(\d+)/.exec(t)?.[1] || '').length;
  if (/[$€£¥]/.test(t)) return { nf: 'currency', dp: decimals || 2, sym: /[$€£¥]/.exec(t)[0] };
  if (t.endsWith('%')) return { nf: 'percent', dp: decimals };
  if (/\d,\d{3}/.test(t)) return { nf: 'number', dp: decimals };
  return null;
}
