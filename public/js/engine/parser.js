// Formula text (without the leading "=") → a syntax tree.
// Nodes: num, str, bool, err, ref, range, name, table (Table1[Price]), call, un (unary -/+), pct (postfix %), bin.
import { parseA1, colIndex, colName, MAX_ROWS, MAX_COLS } from './address.js';
import { errorOf } from './values.js';

/** A formula that can't be read; `at` is the character it stopped at. */
export class FormulaError extends Error {
  constructor(message, at) { super(message); this.at = at; }
}

const ERROR_LITERAL = /^#(DIV\/0!|VALUE!|REF!|NAME\?|NUM!|N\/A|NULL!|CIRC!)/i;
const SHEET_PREFIX = /^(?:'((?:[^']|'')+)'|([A-Za-z_][A-Za-z0-9_.]*))!/;
const CELL_RANGE = /^(\$?[A-Za-z]{1,3}\$?\d{1,7})(?::(\$?[A-Za-z]{1,3}\$?\d{1,7}))?/;
const COL_RANGE = /^(\$?)([A-Za-z]{1,3}):(\$?)([A-Za-z]{1,3})(?![A-Za-z0-9_(])/;
const ROW_RANGE = /^\$?(\d{1,7}):\$?(\d{1,7})(?![\d.])/;
const IDENT = /^[A-Za-z_][A-Za-z0-9_.]*/;
const NUMBER = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i;

/** Split formula text into tokens. */
export function tokenize(src) {
  const out = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') { i++; continue; }
    const rest = src.slice(i);
    const at = i;
    if (ch === '"') {
      let j = i + 1;
      let s = '';
      for (;;) {
        if (j >= src.length) throw new FormulaError('A text in quotes is never closed.', at);
        if (src[j] === '"') {
          if (src[j + 1] === '"') { s += '"'; j += 2; continue; }
          break;
        }
        s += src[j++];
      }
      out.push({ t: 'str', v: s, at });
      i = j + 1;
      continue;
    }
    if (ch === '#') {
      const m = ERROR_LITERAL.exec(rest);
      if (!m) throw new FormulaError('Unknown error value at "' + rest.slice(0, 8) + '".', at);
      out.push({ t: 'err', v: errorOf(m[0]), at });
      i += m[0].length;
      continue;
    }
    // A table reference: Table1[Price], [@Qty], Table1[[#Totals],[Price]].
    if (ch === '[' || (IDENT.test(rest) && rest[IDENT.exec(rest)[0].length] === '[')) {
      const name = ch === '[' ? null : IDENT.exec(rest)[0];
      const open = i + (name ? name.length : 0);
      const end = bracketEnd(src, open);
      if (end < 0) throw new FormulaError('A "[" is never closed.', open);
      out.push({ t: 'table', ...readStructured(name, src.slice(open + 1, end), at), text: src.slice(i, end + 1), at });
      i = end + 1;
      continue;
    }
    // A reference, optionally with a sheet in front: Sheet2!A1, 'My sheet'!A1:B4, A:A, 3:5.
    let sheet = null;
    let len = 0;
    const sp = SHEET_PREFIX.exec(rest);
    if (sp) {
      sheet = sp[1] !== undefined ? sp[1].replace(/''/g, "'") : sp[2];
      len = sp[0].length;
    }
    const body = rest.slice(len);
    const ref = readRef(body);
    // LOG10( reads like cell LOG10 but is a function.
    if (ref && !(ref.kind === 'cell' && body[ref.len] === '(')) {
      out.push({ ...ref.node, sheet, at });
      i += len + ref.len;
      continue;
    }
    if (sheet !== null) throw new FormulaError('"' + sheet + '!" must be followed by a cell or range.', at);
    let m = NUMBER.exec(rest);
    if (m) {
      out.push({ t: 'num', v: Number(m[0]), at });
      i += m[0].length;
      continue;
    }
    m = IDENT.exec(rest);
    if (m) {
      out.push({ t: 'ident', v: m[0], at });
      i += m[0].length;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (two === '<=' || two === '>=' || two === '<>') {
      out.push({ t: 'op', v: two, at });
      i += 2;
      continue;
    }
    if ('+-*/^&=<>%'.includes(ch)) { out.push({ t: 'op', v: ch, at }); i++; continue; }
    if (ch === '(' || ch === ')' || ch === ',' || ch === ';') {
      out.push({ t: ch === ';' ? ',' : ch, at });
      i++;
      continue;
    }
    throw new FormulaError('Unexpected "' + ch + '".', at);
  }
  out.push({ t: 'end', at: src.length });
  return out;
}

// A cell, cell range, column range or row range at the start of the text, or null.
function readRef(text) {
  let m = ROW_RANGE.exec(text);
  if (m) {
    const a = Number(m[1]) - 1;
    const b = Number(m[2]) - 1;
    if (a < 0 || b < 0 || a >= MAX_ROWS || b >= MAX_ROWS) return null;
    const absA = text[0] === '$';
    const absB = /:\$/.test(m[0]);
    const [lo, hi, aLo, aHi] = a <= b ? [a, b, absA, absB] : [b, a, absB, absA];
    return { kind: 'rows', len: m[0].length, node: { t: 'range', r1: lo, r2: hi, c1: 0, c2: MAX_COLS - 1, absR1: aLo, absR2: aHi, absC1: true, absC2: true } };
  }
  m = COL_RANGE.exec(text);
  if (m) {
    const a = colIndex(m[2]);
    const b = colIndex(m[4]);
    if (a < 0 || b < 0) return null;
    const [lo, hi, aLo, aHi] = a <= b ? [a, b, m[1] === '$', m[3] === '$'] : [b, a, m[3] === '$', m[1] === '$'];
    return { kind: 'cols', len: m[0].length, node: { t: 'range', r1: 0, r2: MAX_ROWS - 1, c1: lo, c2: hi, absR1: true, absR2: true, absC1: aLo, absC2: aHi } };
  }
  m = CELL_RANGE.exec(text);
  if (!m) return null;
  // "LOG10" looks like a cell; so does "A1B" not: the reference must end there.
  if (/[A-Za-z0-9_.[]/.test(text[m[0].length] || '')) return null;
  const p = parseA1(m[1]);
  if (!p) return null;
  if (m[2] === undefined) return { kind: 'cell', len: m[0].length, node: { t: 'ref', r: p.r, c: p.c, absR: p.absR, absC: p.absC } };
  const q = parseA1(m[2]);
  if (!q) return null;
  return {
    kind: 'range',
    len: m[0].length,
    node: {
      t: 'range',
      r1: Math.min(p.r, q.r), r2: Math.max(p.r, q.r), absR1: p.r <= q.r ? p.absR : q.absR, absR2: p.r <= q.r ? q.absR : p.absR,
      c1: Math.min(p.c, q.c), c2: Math.max(p.c, q.c), absC1: p.c <= q.c ? p.absC : q.absC, absC2: p.c <= q.c ? q.absC : p.absC,
    },
  };
}

// ---- Table references ----

/** Where a "[" closes (nested brackets count; ' escapes the next character), or -1. */
function bracketEnd(src, open) {
  let depth = 0;
  for (let j = open; j < src.length; j++) {
    const ch = src[j];
    if (ch === "'") { j++; continue; }
    if (ch === '[') depth++;
    else if (ch === ']' && --depth === 0) return j;
  }
  return -1;
}

const AREAS = { '#all': 'all', '#data': 'data', '#headers': 'headers', '#totals': 'totals', '#this row': 'row' };
const unescape = (s) => s.replace(/'(.)/g, '$1');

/**
 * The inside of Table1[…] → { table, area, col1, col2 }: area = data | all | headers | totals | row,
 * col1/col2 = column names (null = every column).
 */
function readStructured(table, inner, at) {
  const out = { table, area: 'data', col1: null, col2: null };
  const s = inner.trim();
  if (s === '') return out;
  if (s[0] === '@') {
    out.area = 'row';
    const rest = s.slice(1).trim();
    if (rest) out.col1 = unescape(rest[0] === '[' ? rest.slice(1, -1) : rest);
    return out;
  }
  if (s[0] !== '[') {
    const area = AREAS[s.toLowerCase()];
    if (area) out.area = area; else out.col1 = unescape(s);
    return out;
  }
  // [#Headers],[Price]  or  [Price]:[Qty]  or  [#Data],[Price]:[Qty]
  const items = [];
  let j = 0;
  while (j < s.length) {
    if (s[j] === ' ' || s[j] === ',') { j++; continue; }
    if (s[j] === ':') { items.push(':'); j++; continue; }
    if (s[j] !== '[') throw new FormulaError('Expected [ in a table reference.', at);
    const e = bracketEnd(s, j);
    if (e < 0) throw new FormulaError('A "[" is never closed.', at);
    items.push(unescape(s.slice(j + 1, e)));
    j = e + 1;
  }
  const cols = [];
  for (let k = 0; k < items.length; k++) {
    const it = items[k];
    if (it === ':') continue;
    const area = AREAS[it.toLowerCase()];
    if (area) { out.area = area; continue; }
    if (items[k + 1] === ':') { cols.push(it, items[k + 2]); k += 2; } else cols.push(it);
  }
  out.col1 = cols[0] ?? null;
  out.col2 = cols.length > 1 ? cols[cols.length - 1] : null;
  return out;
}

const escName = (s) => s.replace(/['[\]#]/g, "'$&");

/** A table reference written out the usual way (Table1[Price], [@Price], Table1[[#Totals],[Price]]). */
export function tableRefText({ table, area, col1, col2 }) {
  const name = table ?? '';
  const one = (c) => '[' + escName(c) + ']';
  const plain = (c) => /^[A-Za-z0-9_ ]+$/.test(c) && !/^ | $/.test(c);
  if (area === 'row') {
    if (!col1) return name + '[@]';
    return name + '[@' + (plain(col1) && !col1.includes(' ') ? escName(col1) : one(col1)) + ']';
  }
  const AREA = { all: '[#All]', headers: '[#Headers]', totals: '[#Totals]', data: '[#Data]' };
  if (!col1) return name + (area === 'data' ? '[]' : '[' + AREA[area].slice(1, -1) + ']');
  const cols = col2 ? one(col1) + ':' + one(col2) : null;
  if (area === 'data' && !col2) return name + '[' + escName(col1) + ']';
  if (area === 'data') return name + '[' + cols + ']';
  return name + '[' + AREA[area] + ',' + (cols || one(col1)) + ']';
}

/**
 * Formula text with its table references changed by fn(ref) → a new { table, area, col1, col2 } or
 * null (unchanged). Used when a table or a column is renamed.
 */
export function renameTableRefs(text, fn) {
  if (typeof text !== 'string' || text[0] !== '=') return text;
  let changed = false;
  const walk = (n) => {
    if (n.t === 'table') {
      const to = fn(n);
      if (to) { changed = true; return { ...n, ...to, text: tableRefText({ ...n, ...to }) }; }
      return n;
    }
    if (n.t === 'name') {
      const to = fn({ t: 'table', table: n.name, area: 'data', col1: null, col2: null, bare: true });
      if (to?.table && to.table !== n.name) { changed = true; return { ...n, name: to.table }; }
      return n;
    }
    if (n.a) n = { ...n, a: walk(n.a) };
    if (n.b) n = { ...n, b: walk(n.b) };
    if (n.args) n = { ...n, args: n.args.map(walk) };
    return n;
  };
  const tree = walk(parse(text.slice(1)));
  return changed ? '=' + unparse(tree) : text;
}

/** Formula text with references to sheet `from` (any case) pointed at sheet `to` instead. */
export function renameSheetRefs(text, from, to) {
  if (typeof text !== 'string' || text[0] !== '=') return text;
  const key = from.toUpperCase();
  let changed = false;
  const walk = (n) => {
    if ((n.t === 'ref' || n.t === 'range') && n.sheet != null && n.sheet.toUpperCase() === key) { changed = true; return { ...n, sheet: to }; }
    if (n.a) n = { ...n, a: walk(n.a) };
    if (n.b) n = { ...n, b: walk(n.b) };
    if (n.args) n = { ...n, args: n.args.map(walk) };
    return n;
  };
  const tree = walk(parse(text.slice(1)));
  return changed ? '=' + unparse(tree) : text;
}

/** Formula text with every reference to sheet `name` (any case) turned into #REF! (the sheet was deleted). */
export function dropSheetRefs(text, name) {
  if (typeof text !== 'string' || text[0] !== '=') return text;
  const key = name.toUpperCase();
  let changed = false;
  const walk = (n) => {
    if ((n.t === 'ref' || n.t === 'range') && n.sheet != null && n.sheet.toUpperCase() === key) { changed = true; return { t: 'err', v: errorOf('#REF!') }; }
    if (n.a) n = { ...n, a: walk(n.a) };
    if (n.b) n = { ...n, b: walk(n.b) };
    if (n.args) n = { ...n, args: n.args.map(walk) };
    return n;
  };
  const tree = walk(parse(text.slice(1)));
  return changed ? '=' + unparse(tree) : text;
}

/**
 * Formula text after `n` rows (axis 'row') or columns (axis 'col') were inserted (n > 0) or deleted
 * (n < 0) at index `at` of sheet `target`, as seen from a formula on sheet `home` (both names): references
 * to that sheet move with their cells, a reference into the deleted rows or columns becomes #REF! and a range
 * over them shrinks. Whole-column (A:A) and whole-row (3:5) ranges keep their width.
 */
export function shiftRefs(text, home, target, axis, at, n) {
  if (typeof text !== 'string' || text[0] !== '=' || !n) return text;
  const key = String(target).toUpperCase();
  const own = String(home).toUpperCase() === key;
  const hits = (s) => (s === null || s === undefined ? own : s.toUpperCase() === key);
  const rows = axis === 'row';
  const max = rows ? MAX_ROWS : MAX_COLS;
  let changed = false;
  // One coordinate afterwards: null = its cell is gone (deleted, or pushed off the sheet).
  const one = (x) => {
    if (x < at) return x;
    if (n > 0) return x + n < max ? x + n : null;
    return x < at - n ? null : x + n;
  };
  // A span afterwards: null = all of it was deleted.
  const span = (lo, hi) => {
    if (hi < at) return [lo, hi];
    if (n > 0) return lo >= at && lo + n >= max ? null : [lo < at ? lo : lo + n, Math.min(max - 1, hi + n)];
    const end = at - n; // the first index after the deleted band
    if (lo >= at && hi < end) return null;
    return [lo < at ? lo : lo < end ? at : lo + n, hi < at ? hi : hi < end ? at - 1 : hi + n];
  };
  const REF = { t: 'err', v: errorOf('#REF!') };
  const walk = (node) => {
    let nd = node;
    if (nd.t === 'ref' && hits(nd.sheet)) {
      const was = rows ? nd.r : nd.c;
      const x = one(was);
      if (x === null) { changed = true; return REF; }
      if (x !== was) { changed = true; nd = rows ? { ...nd, r: x } : { ...nd, c: x }; }
      return nd;
    }
    if (nd.t === 'range' && hits(nd.sheet)) {
      const whole = rows ? nd.r1 === 0 && nd.r2 === MAX_ROWS - 1 : nd.c1 === 0 && nd.c2 === MAX_COLS - 1;
      if (whole) return nd;
      const lo = rows ? nd.r1 : nd.c1;
      const hi = rows ? nd.r2 : nd.c2;
      const s = span(lo, hi);
      if (s === null) { changed = true; return REF; }
      if (s[0] !== lo || s[1] !== hi) { changed = true; nd = rows ? { ...nd, r1: s[0], r2: s[1] } : { ...nd, c1: s[0], c2: s[1] }; }
      return nd;
    }
    if (nd.a) nd = { ...nd, a: walk(nd.a) };
    if (nd.b) nd = { ...nd, b: walk(nd.b) };
    if (nd.args) nd = { ...nd, args: nd.args.map(walk) };
    return nd;
  };
  const tree = walk(parse(text.slice(1)));
  return changed ? '=' + unparse(tree) : text;
}

// Binding powers, lowest first. Excel: comparison < & < + - < * / < ^ < unary minus < %.
const BINARY = { '=': 10, '<>': 10, '<': 10, '>': 10, '<=': 10, '>=': 10, '&': 20, '+': 30, '-': 30, '*': 40, '/': 40, '^': 50 };
const UNARY = 60;
const POSTFIX = 70;

/** Formula text (no leading "=") → syntax tree. Throws FormulaError. */
export function parse(src) {
  const toks = tokenize(src);
  let pos = 0;
  const peek = () => toks[pos];
  const next = () => toks[pos++];

  function expr(minBp) {
    let left = prefix();
    for (;;) {
      const t = peek();
      if (t.t === 'op' && t.v === '%') {
        if (POSTFIX < minBp) break;
        next();
        left = { t: 'pct', a: left };
        continue;
      }
      if (t.t !== 'op' || !(t.v in BINARY)) break;
      const bp = BINARY[t.v];
      if (bp < minBp) break;
      next();
      left = { t: 'bin', op: t.v, a: left, b: expr(bp + 1) }; // left-associative, ^ included (as in Excel)
    }
    return left;
  }

  function prefix() {
    const t = next();
    switch (t.t) {
      case 'num': return { t: 'num', v: t.v };
      case 'str': return { t: 'str', v: t.v };
      case 'err': return { t: 'err', v: t.v };
      case 'ref': return { t: 'ref', sheet: t.sheet, r: t.r, c: t.c, absR: t.absR, absC: t.absC };
      case 'table': return { t: 'table', table: t.table, area: t.area, col1: t.col1, col2: t.col2, text: t.text };
      case 'range': return { t: 'range', sheet: t.sheet, r1: t.r1, c1: t.c1, r2: t.r2, c2: t.c2, absR1: t.absR1, absC1: t.absC1, absR2: t.absR2, absC2: t.absC2 };
      case '(': {
        const e = expr(0);
        if (next().t !== ')') throw new FormulaError('A "(" is never closed.', t.at);
        return e;
      }
      case 'op':
        if (t.v === '-' || t.v === '+') return { t: 'un', op: t.v, a: expr(UNARY) };
        break;
      case 'ident': {
        if (peek().t === '(') {
          next();
          const args = [];
          if (peek().t === ')') { next(); return { t: 'call', name: t.v.toUpperCase(), args }; }
          for (;;) {
            // An empty argument, as in IF(A1,,2), is a missing value.
            if (peek().t === ',' || peek().t === ')') args.push({ t: 'missing' });
            else args.push(expr(0));
            const sep = next();
            if (sep.t === ')') break;
            if (sep.t !== ',') throw new FormulaError('Expected "," or ")" in ' + t.v.toUpperCase() + '(…).', sep.at);
          }
          return { t: 'call', name: t.v.toUpperCase(), args };
        }
        const u = t.v.toUpperCase();
        if (u === 'TRUE' || u === 'FALSE') return { t: 'bool', v: u === 'TRUE' };
        return { t: 'name', name: t.v };
      }
      case 'end': throw new FormulaError('The formula ends too soon.', t.at);
    }
    throw new FormulaError('Unexpected "' + (t.v ?? t.t) + '".', t.at);
  }

  const tree = expr(0);
  if (peek().t !== 'end') throw new FormulaError('Unexpected "' + (peek().v ?? peek().t) + '".', peek().at);
  return tree;
}

// ---- Back to text ----

const PREC = { ...BINARY };

/**
 * A tree back to formula text (no "="), with relative references moved by (dr, dc): copying or
 * filling a formula. A reference pushed off the sheet becomes #REF!.
 */
export function unparse(n, dr = 0, dc = 0) {
  const sheet = (s) => (s === null || s === undefined ? '' : (/^[A-Za-z_][A-Za-z0-9_.]*$/.test(s) ? s : "'" + s.replace(/'/g, "''") + "'") + '!');
  const row = (r, abs) => { const x = abs ? r : r + dr; return x < 0 || x >= MAX_ROWS ? null : (abs ? '$' : '') + (x + 1); };
  const col = (c, abs) => { const x = abs ? c : c + dc; return x < 0 || x >= MAX_COLS ? null : (abs ? '$' : '') + colName(x); };
  const wrap = (child, bp) => {
    const s = unparse(child, dr, dc);
    return child.t === 'bin' && PREC[child.op] < bp ? '(' + s + ')' : s;
  };
  switch (n.t) {
    case 'num': return String(n.v);
    case 'str': return '"' + n.v.replace(/"/g, '""') + '"';
    case 'bool': return n.v ? 'TRUE' : 'FALSE';
    case 'err': return n.v.code;
    case 'missing': return '';
    case 'name': return n.name;
    case 'table': return n.text; // table references don't move when a formula is copied
    case 'ref': {
      const c = col(n.c, n.absC);
      const r = row(n.r, n.absR);
      return c === null || r === null ? '#REF!' : sheet(n.sheet) + c + r;
    }
    case 'range': {
      const wholeCols = n.r1 === 0 && n.r2 === MAX_ROWS - 1 && n.absR1 && n.absR2;
      const wholeRows = n.c1 === 0 && n.c2 === MAX_COLS - 1 && n.absC1 && n.absC2;
      if (wholeCols) {
        const a = col(n.c1, n.absC1);
        const b = col(n.c2, n.absC2);
        return a === null || b === null ? '#REF!' : sheet(n.sheet) + a + ':' + b;
      }
      if (wholeRows) {
        const a = row(n.r1, n.absR1);
        const b = row(n.r2, n.absR2);
        return a === null || b === null ? '#REF!' : sheet(n.sheet) + a + ':' + b;
      }
      const parts = [col(n.c1, n.absC1), row(n.r1, n.absR1), col(n.c2, n.absC2), row(n.r2, n.absR2)];
      if (parts.includes(null)) return '#REF!';
      return sheet(n.sheet) + parts[0] + parts[1] + ':' + parts[2] + parts[3];
    }
    case 'un': return n.op + wrap(n.a, UNARY);
    case 'pct': return wrap(n.a, POSTFIX) + '%';
    case 'bin': {
      const bp = PREC[n.op];
      // Left-associative: the right side needs brackets at the same level (1-(2-3)).
      const right = n.b.t === 'bin' && PREC[n.b.op] <= bp ? '(' + unparse(n.b, dr, dc) + ')' : unparse(n.b, dr, dc);
      return wrap(n.a, bp) + n.op + right;
    }
    case 'call': return n.name + '(' + n.args.map((a) => unparse(a, dr, dc)).join(',') + ')';
  }
  return '';
}

/** Formula text (with or without "=") moved by rows/cols, as when copying it; plain values come back as they are. */
export function moveFormula(text, dr, dc) {
  if (typeof text !== 'string' || text.length < 2 || text[0] !== '=') return text;
  return '=' + unparse(parse(text.slice(1)), dr, dc);
}
