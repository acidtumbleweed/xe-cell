// Formula text (without the leading "=") → a syntax tree.
// Nodes: num, str, bool, err, ref, range, name, call, un (unary -/+), pct (postfix %), bin.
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
  if (/[A-Za-z0-9_.]/.test(text[m[0].length] || '')) return null;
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
