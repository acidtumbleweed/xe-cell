// The built-in spreadsheet functions. Each entry: { fn(args, book), lazy?, volatile? }.
// Normal functions get evaluated arguments (a Range for references); lazy ones get the argument
// closures and evaluate only what they need (IF, IFERROR, AND, OR…). Volatile ones recalculate every time.
import { ERR, CellError, isError, toNumber, toText, toBool, compare, parseNumber } from './values.js';
import { Range, scalar } from './compile.js';

const err = (v) => v instanceof CellError;
const num = (v) => toNumber(scalar(v));
const text = (v) => toText(scalar(v));
const bool = (v) => toBool(scalar(v));
// An optional argument: left out (undefined), or given empty (null) = the default. A left-out one must never
// reach num(): num(undefined) is 0, which made INDEX(range, n) ask for column 0 (#REF!) and LEFT(x) take 0 letters.
const opt = (args, i, dflt) => (i < args.length && args[i] != null ? args[i] : dflt);

/**
 * Every number in the arguments, the SUM way: numbers inside ranges count (text, TRUE and empty
 * cells there are skipped), values typed straight in are converted. Calls add(n); returns an error or null.
 */
function eachNumber(args, add) {
  for (const a of args) {
    if (a instanceof Range) {
      let bad = null;
      a.eachFilled((v) => {
        if (typeof v === 'number') add(v);
        else if (err(v)) { bad = v; return false; }
      });
      if (bad) return bad;
    } else if (a !== null) {
      const n = toNumber(a);
      if (err(n)) return n;
      add(n);
    }
  }
  return null;
}

/** All values of the arguments, ranges flattened row by row (empty cells included). */
function flat(args) {
  const out = [];
  for (const a of args) {
    if (a instanceof Range) a.each((v) => { out.push(v); });
    else out.push(a);
  }
  return out;
}

function aggregate(fold, start, finish) {
  return {
    fn(args) {
      let acc = start();
      const e = eachNumber(args, (n) => { acc = fold(acc, n); });
      return e || finish(acc);
    },
  };
}

// Half away from zero, after trimming float noise (2.675 → 2.68 like a spreadsheet, not 2.67).
function roundTo(x, digits, mode) {
  const f = Math.pow(10, digits);
  const scaled = Number((Math.abs(x) * f).toPrecision(15));
  const r = mode === 'up' ? Math.ceil(scaled) : mode === 'down' ? Math.floor(scaled) : Math.round(scaled);
  return (Math.sign(x) * r) / f;
}

/** A COUNTIF-style criterion ("<5", ">=a", "apple*", 3) → a test for one value. */
export function criterion(c) {
  if (typeof c === 'number' || typeof c === 'boolean') return (v) => v === c;
  if (err(c)) return (v) => v === c;
  const s = c === null ? '' : String(c);
  const m = /^(<=|>=|<>|=|<|>)?(.*)$/s.exec(s);
  const op = m[1] || '=';
  const rest = m[2];
  const n = parseNumber(rest.trim());
  const target = n !== null ? n : rest.toUpperCase() === 'TRUE' ? true : rest.toUpperCase() === 'FALSE' ? false : rest;
  if (typeof target === 'string' && (op === '=' || op === '<>')) {
    if (target === '') return op === '=' ? (v) => v === null || v === '' : (v) => !(v === null || v === '');
    const re = new RegExp('^' + target.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/~\*/g, '\u0001').replace(/~\?/g, '\u0002')
      .replace(/\*/g, '.*').replace(/\?/g, '.').replace(/\u0001/g, '\\*').replace(/\u0002/g, '\\?') + '$', 'is');
    const hit = (v) => typeof v === 'string' && re.test(v);
    return op === '=' ? hit : (v) => !hit(v);
  }
  return (v) => {
    if (v === null || err(v)) return op === '<>';
    // Numbers only compare with numbers, text with text.
    if (typeof target === 'number' && typeof v !== 'number') return op === '<>';
    if (typeof target === 'string' && typeof v !== 'string') return op === '<>';
    const k = compare(v, target);
    switch (op) {
      case '=': return k === 0;
      case '<>': return k !== 0;
      case '<': return k < 0;
      case '>': return k > 0;
      case '<=': return k <= 0;
      default: return k >= 0;
    }
  };
}

// SUMIFS / COUNTIFS / AVERAGEIFS: pairs of (range, criterion), every pair must hold.
function ifs(sumRange, pairs, finish) {
  // Whole columns (A:A) only need the rows in use; every range is cut to the same size.
  const size = pairs[0] instanceof Range ? pairs[0].clamped() : null;
  const cut = (r) => (size && r instanceof Range ? new Range(r.book, r.sheet, r.r1, r.c1, r.r1 + size.rows - 1, r.c1 + size.cols - 1) : r);
  if (size && sumRange) {
    if (sumRange.rows !== pairs[0].rows || sumRange.cols !== pairs[0].cols) return ERR.VALUE;
    sumRange = cut(sumRange);
  }
  pairs = pairs.map((p, i) => (i % 2 === 0 && p instanceof Range && p.rows === pairs[0].rows && p.cols === pairs[0].cols ? cut(p) : p));
  const tests = [];
  for (let i = 0; i + 1 < pairs.length; i += 2) {
    const r = pairs[i];
    if (!(r instanceof Range)) return ERR.VALUE;
    if (sumRange && (r.rows !== sumRange.rows || r.cols !== sumRange.cols)) return ERR.VALUE;
    tests.push([r, criterion(scalar(pairs[i + 1]))]);
  }
  if (!tests.length) return ERR.VALUE;
  const first = tests[0][0];
  let sum = 0;
  let count = 0;
  for (let i = 0; i < first.rows; i++) {
    for (let j = 0; j < first.cols; j++) {
      if (!tests.every(([r, t]) => t(r.at(i, j)))) continue;
      if (sumRange) {
        const v = sumRange.at(i, j);
        if (typeof v === 'number') { sum += v; count++; }
      } else count++;
    }
  }
  return finish(sum, count);
}

// Excel day numbers: 1 = 1900-01-01 (with its 1900 leap-year quirk), so 1970-01-01 = 25569.
const EPOCH = 25569;
const DAY_MS = 86400000;
const serialOf = (ms) => ms / DAY_MS + EPOCH;
const dateOf = (serial) => new Date(Math.round((serial - EPOCH) * DAY_MS));

function lookupIndex(range, v, exact) {
  range = range.clamped();
  const n = range.rows === 1 ? range.cols : range.rows;
  const at = (i) => (range.rows === 1 ? range.at(0, i) : range.at(i, 0));
  if (exact) {
    const test = typeof v === 'string' && /[*?]/.test(v) ? criterion(v) : (x) => x !== null && compare(x, v) === 0;
    for (let i = 0; i < n; i++) if (test(at(i))) return i;
    return -1;
  }
  // Sorted ascending: the last one ≤ v.
  let lo = 0;
  let hi = n - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const x = at(mid);
    if (x !== null && compare(x, v) <= 0) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return found;
}

export const FUNCTIONS = {
  // Maths
  // SUBTOTAL(code, ranges…): 1–11 / 101–111 = AVERAGE, COUNT, COUNTA, MAX, MIN, PRODUCT, STDEV, STDEVP,
  // SUM, VAR, VARP over the rows a filter shows, leaving out other SUBTOTALs (so totals don't count twice).
  SUBTOTAL: { volatile: true, fn: subtotal },
  ROWS: { fn: ([a]) => (a instanceof Range ? a.rows : err(a) ? a : 1) },
  COLUMNS: { fn: ([a]) => (a instanceof Range ? a.cols : err(a) ? a : 1) },
  ROW: { fn: ([a], b) => (a === undefined ? b.curR + 1 : a instanceof Range ? a.r1 + 1 : ERR.VALUE) },
  COLUMN: { fn: ([a], b) => (a === undefined ? b.curC + 1 : a instanceof Range ? a.c1 + 1 : ERR.VALUE) },
  SUM: aggregate((a, n) => a + n, () => 0, (a) => a),
  PRODUCT: aggregate((a, n) => a * n, () => 1, (a) => a),
  MIN: aggregate((a, n) => (n < a ? n : a), () => Infinity, (a) => (a === Infinity ? 0 : a)),
  MAX: aggregate((a, n) => (n > a ? n : a), () => -Infinity, (a) => (a === -Infinity ? 0 : a)),
  COUNT: { fn: (args) => { let k = 0; for (const a of args) { if (a instanceof Range) a.eachFilled((v) => { if (typeof v === 'number') k++; }); else if (typeof a === 'number' || (a !== null && !err(toNumber(a)) && typeof a !== 'boolean')) k++; } return k; } },
  COUNTA: { fn: (args) => { let k = 0; for (const a of args) { if (a instanceof Range) a.eachFilled((v) => { if (v !== null) k++; }); else if (a !== null) k++; } return k; } },
  COUNTBLANK: { fn: ([r]) => { if (!(r instanceof Range)) return ERR.VALUE; let k = 0; r.each((v) => { if (v === null || v === '') k++; }); return k + Math.max(0, r.rows * r.cols - countVisited(r)); } },
  AVERAGE: { fn(args) { let s = 0; let k = 0; const e = eachNumber(args, (n) => { s += n; k++; }); return e || (k ? s / k : ERR.DIV0); } },
  MEDIAN: { fn(args) { const xs = []; const e = eachNumber(args, (n) => xs.push(n)); if (e) return e; if (!xs.length) return ERR.NUM; xs.sort((a, b) => a - b); const m = xs.length >> 1; return xs.length % 2 ? xs[m] : (xs[m - 1] + xs[m]) / 2; } },
  SUMPRODUCT: { fn(args) { let rs = args.filter((a) => a instanceof Range); if (rs.length !== args.length || !rs.length) return ERR.VALUE; if (rs.some((r) => r.rows !== rs[0].rows || r.cols !== rs[0].cols)) return ERR.VALUE; const cl = rs[0].clamped(); rs = rs.map((r) => new Range(r.book, r.sheet, r.r1, r.c1, r.r1 + cl.rows - 1, r.c1 + cl.cols - 1)); const { rows, cols } = cl; let s = 0; for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) { let p = 1; for (const r of rs) { const v = r.at(i, j); if (err(v)) return v; p *= typeof v === 'number' ? v : 0; } s += p; } return s; } },
  ABS: { fn: ([a]) => { const x = num(a); return err(x) ? x : Math.abs(x); } },
  SIGN: { fn: ([a]) => { const x = num(a); return err(x) ? x : Math.sign(x); } },
  INT: { fn: ([a]) => { const x = num(a); return err(x) ? x : Math.floor(x); } },
  SQRT: { fn: ([a]) => { const x = num(a); return err(x) ? x : x < 0 ? ERR.NUM : Math.sqrt(x); } },
  POWER: { fn: ([a, b]) => { const x = num(a); const y = num(b); if (err(x)) return x; if (err(y)) return y; const r = Math.pow(x, y); return Number.isNaN(r) ? ERR.NUM : r; } },
  MOD: { fn: ([a, b]) => { const x = num(a); const y = num(b); if (err(x)) return x; if (err(y)) return y; if (y === 0) return ERR.DIV0; return x - y * Math.floor(x / y); } },
  ROUND: { fn: ([a, d]) => { const x = num(a); const k = num(opt([a, d], 1, 0)); if (err(x)) return x; if (err(k)) return k; return roundTo(x, Math.trunc(k), 'near'); } },
  ROUNDUP: { fn: ([a, d]) => { const x = num(a); const k = num(opt([a, d], 1, 0)); if (err(x)) return x; if (err(k)) return k; return roundTo(x, Math.trunc(k), 'up'); } },
  ROUNDDOWN: { fn: ([a, d]) => { const x = num(a); const k = num(opt([a, d], 1, 0)); if (err(x)) return x; if (err(k)) return k; return roundTo(x, Math.trunc(k), 'down'); } },
  PI: { fn: () => Math.PI },
  RAND: { fn: () => Math.random(), volatile: true },
  RANDBETWEEN: { fn: ([a, b]) => { const x = num(a); const y = num(b); if (err(x)) return x; if (err(y)) return y; const lo = Math.ceil(x); const hi = Math.floor(y); return lo > hi ? ERR.NUM : lo + Math.floor(Math.random() * (hi - lo + 1)); }, volatile: true },
  SUMIF: { fn: ([r, c, s]) => { if (!(r instanceof Range)) return ERR.VALUE; const sum = s instanceof Range ? new Range(s.book, s.sheet, s.r1, s.c1, s.r1 + r.rows - 1, s.c1 + r.cols - 1) : r; return ifs(sum, [r, c], (t) => t); } },
  SUMIFS: { fn: ([s, ...p]) => (s instanceof Range ? ifs(s, p, (t) => t) : ERR.VALUE) },
  COUNTIF: { fn: ([r, c]) => ifs(null, [r, c], (_, k) => k) },
  COUNTIFS: { fn: (p) => ifs(null, p, (_, k) => k) },
  AVERAGEIF: { fn: ([r, c, s]) => { if (!(r instanceof Range)) return ERR.VALUE; const avg = s instanceof Range ? new Range(s.book, s.sheet, s.r1, s.c1, s.r1 + r.rows - 1, s.c1 + r.cols - 1) : r; return ifs(avg, [r, c], (t, k) => (k ? t / k : ERR.DIV0)); } },
  AVERAGEIFS: { fn: ([s, ...p]) => (s instanceof Range ? ifs(s, p, (t, k) => (k ? t / k : ERR.DIV0)) : ERR.VALUE) },

  // Logic (lazy: only the branch that's needed runs)
  IF: { lazy: true, fn([c, y, n], b) { const t = bool(c(b)); if (err(t)) return t; if (t) return y ? y(b) : true; return n ? n(b) : false; } },
  IFS: { lazy: true, fn(args, b) { for (let i = 0; i + 1 < args.length; i += 2) { const t = bool(args[i](b)); if (err(t)) return t; if (t) return args[i + 1](b); } return ERR.NA; } },
  IFERROR: { lazy: true, fn([v, alt], b) { const x = scalar(v(b)); return err(x) ? (alt ? alt(b) : null) : x; } },
  IFNA: { lazy: true, fn([v, alt], b) { const x = scalar(v(b)); return x === ERR.NA ? (alt ? alt(b) : null) : x; } },
  AND: { fn: (args) => logical(args, true) },
  OR: { fn: (args) => logical(args, false) },
  NOT: { fn: ([a]) => { const t = bool(a); return err(t) ? t : !t; } },
  TRUE: { fn: () => true },
  FALSE: { fn: () => false },

  // Information
  ISBLANK: { fn: ([a]) => scalar(a) === null },
  ISNUMBER: { fn: ([a]) => typeof scalar(a) === 'number' },
  ISTEXT: { fn: ([a]) => typeof scalar(a) === 'string' },
  ISLOGICAL: { fn: ([a]) => typeof scalar(a) === 'boolean' },
  ISERROR: { fn: ([a]) => err(scalar(a)) },
  ISNA: { fn: ([a]) => scalar(a) === ERR.NA },
  NA: { fn: () => ERR.NA },

  // Text
  LEN: { fn: ([a]) => { const s = text(a); return err(s) ? s : s.length; } },
  UPPER: { fn: ([a]) => { const s = text(a); return err(s) ? s : s.toUpperCase(); } },
  LOWER: { fn: ([a]) => { const s = text(a); return err(s) ? s : s.toLowerCase(); } },
  TRIM: { fn: ([a]) => { const s = text(a); return err(s) ? s : s.trim().replace(/ {2,}/g, ' '); } },
  LEFT: { fn: ([a, n]) => { const s = text(a); const k = num(opt([a, n], 1, 1)); if (err(s)) return s; if (err(k)) return k; return k < 0 ? ERR.VALUE : s.slice(0, k); } },
  RIGHT: { fn: ([a, n]) => { const s = text(a); const k = num(opt([a, n], 1, 1)); if (err(s)) return s; if (err(k)) return k; return k < 0 ? ERR.VALUE : k === 0 ? '' : s.slice(-k); } },
  MID: { fn: ([a, p, n]) => { const s = text(a); const i = num(p); const k = num(n); if (err(s)) return s; if (err(i)) return i; if (err(k)) return k; if (i < 1 || k < 0) return ERR.VALUE; return s.substr(i - 1, k); } },
  CONCAT: { fn: (args) => { let out = ''; for (const v of flat(args)) { const s = toText(v); if (err(s)) return s; out += s; } return out; } },
  CONCATENATE: { fn: (args) => { let out = ''; for (const a of args) { const s = text(a); if (err(s)) return s; out += s; } return out; } },
  TEXTJOIN: { fn: ([d, skip, ...rest]) => { const sep = text(d); const sk = bool(skip); if (err(sep)) return sep; if (err(sk)) return sk; const parts = []; for (const v of flat(rest)) { const s = toText(v); if (err(s)) return s; if (sk && s === '') continue; parts.push(s); } return parts.join(sep); } },
  REPT: { fn: ([a, n]) => { const s = text(a); const k = num(n); if (err(s)) return s; if (err(k)) return k; return k < 0 ? ERR.VALUE : s.repeat(Math.floor(k)); } },
  EXACT: { fn: ([a, b]) => { const x = text(a); const y = text(b); if (err(x)) return x; if (err(y)) return y; return x === y; } },
  SUBSTITUTE: { fn: ([a, o, n]) => { const s = text(a); const f = text(o); const t = text(n); for (const v of [s, f, t]) if (err(v)) return v; return f === '' ? s : s.split(f).join(t); } },
  FIND: { fn: ([f, a, p]) => { const n = text(f); const s = text(a); const i = num(opt([f, a, p], 2, 1)); for (const v of [n, s, i]) if (err(v)) return v; const k = s.indexOf(n, i - 1); return k < 0 ? ERR.VALUE : k + 1; } },
  SEARCH: { fn: ([f, a, p]) => { const n = text(f); const s = text(a); const i = num(opt([f, a, p], 2, 1)); for (const v of [n, s, i]) if (err(v)) return v; const k = s.toLowerCase().indexOf(n.toLowerCase(), i - 1); return k < 0 ? ERR.VALUE : k + 1; } },
  VALUE: { fn: ([a]) => { const v = scalar(a); return typeof v === 'number' ? v : toNumber(v === null ? '' : String(v)); } },

  // Lookup
  VLOOKUP: { fn([v, r, col, approx]) { const x = scalar(v); if (err(x)) return x; if (!(r instanceof Range)) return ERR.VALUE; const k = num(col); if (err(k)) return k; if (k < 1 || k > r.cols) return ERR.REF; const ap = approx === undefined || approx === null ? true : bool(approx); if (err(ap)) return ap; const i = lookupIndex(new Range(r.book, r.sheet, r.r1, r.c1, r.r2, r.c1), x, !ap); return i < 0 ? ERR.NA : r.at(i, Math.trunc(k) - 1); } },
  HLOOKUP: { fn([v, r, row, approx]) { const x = scalar(v); if (err(x)) return x; if (!(r instanceof Range)) return ERR.VALUE; const k = num(row); if (err(k)) return k; if (k < 1 || k > r.rows) return ERR.REF; const ap = approx === undefined || approx === null ? true : bool(approx); if (err(ap)) return ap; const i = lookupIndex(new Range(r.book, r.sheet, r.r1, r.c1, r.r1, r.c2), x, !ap); return i < 0 ? ERR.NA : r.at(Math.trunc(k) - 1, i); } },
  MATCH: { fn([v, r, type]) { const x = scalar(v); if (err(x)) return x; if (!(r instanceof Range) || (r.rows > 1 && r.cols > 1)) return ERR.NA; const t = type === undefined || type === null ? 1 : num(type); if (err(t)) return t; const i = lookupIndex(r, x, t === 0); return i < 0 ? ERR.NA : i + 1; } },
  INDEX: { fn([r, row, col]) { if (!(r instanceof Range)) return ERR.VALUE; let i = num(opt([r, row], 1, 1)); let j = num(opt([r, row, col], 2, 1)); if (err(i)) return i; if (err(j)) return j; if (r.rows === 1 && (col === undefined || col === null)) { j = i; i = 1; } if (i < 1 || j < 1 || i > r.rows || j > r.cols) return ERR.REF; return r.at(Math.trunc(i) - 1, Math.trunc(j) - 1); } },
  XLOOKUP: { fn([v, look, ret, missing]) { const x = scalar(v); if (err(x)) return x; if (!(look instanceof Range) || !(ret instanceof Range)) return ERR.VALUE; const i = lookupIndex(look, x, true); if (i < 0) return missing === undefined ? ERR.NA : scalar(missing); return look.rows === 1 ? ret.at(0, i) : ret.at(i, 0); } },

  // Dates (day numbers, like other spreadsheets)
  TODAY: { fn: () => Math.floor(serialOf(Date.now() - new Date().getTimezoneOffset() * 60000)), volatile: true },
  NOW: { fn: () => serialOf(Date.now() - new Date().getTimezoneOffset() * 60000), volatile: true },
  DATE: { fn: ([y, m, d]) => { const a = num(y); const b = num(m); const c = num(d); for (const v of [a, b, c]) if (err(v)) return v; return serialOf(Date.UTC(Math.trunc(a), Math.trunc(b) - 1, Math.trunc(c))); } },
  YEAR: { fn: ([a]) => { const x = num(a); return err(x) ? x : dateOf(x).getUTCFullYear(); } },
  MONTH: { fn: ([a]) => { const x = num(a); return err(x) ? x : dateOf(x).getUTCMonth() + 1; } },
  DAY: { fn: ([a]) => { const x = num(a); return err(x) ? x : dateOf(x).getUTCDate(); } },
};

// How many cells each() visits (it stops at the used area); the rest of a range is empty.
function subtotal([code, ...ranges]) {
  const n = num(code);
  if (err(n)) return n;
  const op = Math.trunc(n) % 100;
  if (op < 1 || op > 11 || ranges.length === 0) return ERR.VALUE;
  const nums = [];
  let filled = 0;
  for (const a of ranges) {
    if (!(a instanceof Range)) return ERR.VALUE;
    const book = a.book;
    let bad = null;
    a.eachFilled((v, r, c) => {
      if (bad) return;
      const row = a.r1 + r;
      if (book.rowHidden && book.rowHidden(a.sheet, row)) return;
      const f = book.formula(a.sheet, row, a.c1 + c);
      if (f && /^=\s*SUBTOTAL\s*\(/i.test(f)) return;
      if (v === null || v === '') return;
      if (err(v)) { bad = v; return; }
      filled++;
      if (typeof v === 'number') nums.push(v);
    });
    if (bad) return bad;
  }
  const k = nums.length;
  const sum = nums.reduce((s, x) => s + x, 0);
  const mean = k ? sum / k : 0;
  const ss = nums.reduce((s, x) => s + (x - mean) ** 2, 0);
  switch (op) {
    case 1: return k ? mean : ERR.DIV0;
    case 2: return k;
    case 3: return filled;
    case 4: return k ? Math.max(...nums) : 0;
    case 5: return k ? Math.min(...nums) : 0;
    case 6: return nums.reduce((s, x) => s * x, 1);
    case 7: return k > 1 ? Math.sqrt(ss / (k - 1)) : ERR.DIV0;
    case 8: return k ? Math.sqrt(ss / k) : ERR.DIV0;
    case 9: return sum;
    case 10: return k > 1 ? ss / (k - 1) : ERR.DIV0;
    default: return k ? ss / k : ERR.DIV0;
  }
}

function countVisited(r) {
  const used = r.book.usedArea(r.sheet);
  const rows = Math.max(0, Math.min(r.r2, used.r2) - r.r1 + 1);
  const cols = Math.max(0, Math.min(r.c2, used.c2) - r.c1 + 1);
  return rows * cols;
}

function logical(args, all) {
  let seen = false;
  let out = all;
  for (const a of args) {
    if (a instanceof Range) {
      let bad = null;
      a.eachFilled((v) => {
        if (err(v)) { bad = v; return false; }
        if (typeof v === 'number' || typeof v === 'boolean') {
          seen = true;
          const t = typeof v === 'boolean' ? v : v !== 0;
          if (all ? !t : t) out = !all;
        }
      });
      if (bad) return bad;
    } else if (a !== null) {
      const t = toBool(a);
      if (isError(t)) return t;
      seen = true;
      if (all ? !t : t) out = !all;
    }
  }
  return seen ? out : ERR.VALUE;
}
