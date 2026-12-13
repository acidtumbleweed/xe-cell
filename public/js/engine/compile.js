// A syntax tree → a JavaScript closure that computes the formula, built once and run on every
// recalculation (no eval, no text re-reading). Also lists what the formula reads, for the dependency graph.
import { ERR, CellError, toNumber, toText, toBool, compare, isError } from './values.js';
import { MAX_ROWS, MAX_COLS, keyOf } from './address.js';

/** A rectangle of cells handed to functions (SUM(A1:B9)); reads go through the workbook. */
export class Range {
  constructor(book, sheet, r1, c1, r2, c2) {
    this.book = book;
    this.sheet = sheet;
    this.r1 = r1;
    this.c1 = c1;
    this.r2 = r2;
    this.c2 = c2;
  }

  get rows() { return this.r2 - this.r1 + 1; }
  get cols() { return this.c2 - this.c1 + 1; }

  /** The value at a row/column inside the range (from 0). */
  at(i, j) { return this.book.value(this.sheet, this.r1 + i, this.c1 + j); }

  /** Calls fn(value, row, col) for every cell, row by row, stopping at the sheet's used area. */
  each(fn) {
    const used = this.book.usedArea(this.sheet);
    const r2 = Math.min(this.r2, used.r2);
    const c2 = Math.min(this.c2, used.c2);
    for (let r = this.r1; r <= r2; r++) {
      for (let c = this.c1; c <= c2; c++) {
        if (fn(this.book.value(this.sheet, r, c), r - this.r1, c - this.c1) === false) return;
      }
    }
  }

  /** The cells that hold something, column by column (fast: skips empty space). */
  eachFilled(fn) { this.book.eachFilled(this.sheet, this.r1, this.c1, this.r2, this.c2, fn); }

  /** The same range cut down to the sheet's used area (A:A → A1:A<last row>); may be empty. */
  clamped() {
    const used = this.book.usedArea(this.sheet);
    const r2 = Math.min(this.r2, Math.max(used.r2, this.r1));
    const c2 = Math.min(this.c2, Math.max(used.c2, this.c1));
    if (r2 === this.r2 && c2 === this.c2) return this;
    return new Range(this.book, this.sheet, this.r1, this.c1, r2, c2);
  }

  /** A one-cell range as its value; a bigger one can't be a single value. */
  scalar() { return this.rows === 1 && this.cols === 1 ? this.at(0, 0) : ERR.VALUE; }
}

export const scalar = (v) => (v instanceof Range ? v.scalar() : v);

/**
 * The shape of a formula: its text with references made relative to the cell it's in, so
 * =A2*2 in B2 and =A3*2 in B3 have the same shape and share one compiled function.
 */
export function shapeOf(n, r0, c0) {
  switch (n.t) {
    case 'num': return 'n' + n.v;
    case 'str': return 's' + JSON.stringify(n.v);
    case 'bool': return n.v ? 'T' : 'F';
    case 'err': return 'e' + n.v.code;
    case 'missing': return '_';
    case 'name': return 'N' + n.name.toUpperCase();
    case 'ref': return 'R' + (n.sheet ?? '') + '!' + pos(n.r, n.absR, r0) + ',' + pos(n.c, n.absC, c0);
    case 'range': return 'G' + (n.sheet ?? '') + '!' + pos(n.r1, n.absR1, r0) + ',' + pos(n.c1, n.absC1, c0) + ':' + pos(n.r2, n.absR2, r0) + ',' + pos(n.c2, n.absC2, c0);
    case 'un': return 'u' + n.op + '(' + shapeOf(n.a, r0, c0) + ')';
    case 'pct': return 'p(' + shapeOf(n.a, r0, c0) + ')';
    case 'bin': return '(' + shapeOf(n.a, r0, c0) + n.op + shapeOf(n.b, r0, c0) + ')';
    case 'call': return n.name + '(' + n.args.map((a) => shapeOf(a, r0, c0)).join(',') + ')';
  }
  return '?';
}
const pos = (v, abs, base) => (abs ? '$' + v : '~' + (v - base));

// A row or column a reference reaches from the cell (R, C) running the formula; -1 when off the sheet.
const at = (abs, v, cur, max) => {
  const x = abs ? v : cur + v;
  return x >= 0 && x < max ? x : -1;
};

/**
 * Compile a tree for a formula in `sheet` at (r0, c0) into a shared template: { fn, refs, ranges, volatile }.
 * fn(book) runs it for the cell at book.curR/book.curC. refs/ranges list what it reads as specs that
 * `resolveRefs`/`resolveRanges` turn into real cells for one formula instance.
 */
export function compile(tree, book, sheet, functions, r0 = 0, c0 = 0) {
  const refs = [];
  const ranges = [];
  let volatile = false;

  const sheetOf = (name) => (name === null || name === undefined ? sheet : book.sheetId(name));

  function node(n) {
    switch (n.t) {
      case 'num': case 'str': case 'bool': case 'err': {
        const v = n.v;
        return () => v;
      }
      case 'missing': return () => null;
      case 'ref': {
        const s = sheetOf(n.sheet);
        if (s < 0) return () => ERR.REF;
        const absR = !!n.absR;
        const absC = !!n.absC;
        const r = absR ? n.r : n.r - r0;
        const c = absC ? n.c : n.c - c0;
        refs.push({ sheet: s, absR, r, absC, c });
        // A plain reference is a one-cell range, so SUM(A1) treats text in A1 the way SUM(A1:A2) does.
        return (b) => {
          const R = at(absR, r, b.curR, MAX_ROWS);
          const C = at(absC, c, b.curC, MAX_COLS);
          return R < 0 || C < 0 ? ERR.REF : new Range(b, s, R, C, R, C);
        };
      }
      case 'range': {
        const s = sheetOf(n.sheet);
        if (s < 0) return () => ERR.REF;
        const spec = rangeSpec(n, s, r0, c0);
        ranges.push(spec);
        return (b) => {
          const g = placeRange(spec, b.curR, b.curC);
          return g ? new Range(b, s, g.r1, g.c1, g.r2, g.c2) : ERR.REF;
        };
      }
      case 'name': {
        const name = n.name.toUpperCase();
        return (b) => b.nameValue(name);
      }
      case 'un': {
        const a = node(n.a);
        if (n.op === '+') return a;
        return (b) => {
          const x = toNumber(scalar(a(b)));
          return isError(x) ? x : -x;
        };
      }
      case 'pct': {
        const a = node(n.a);
        return (b) => {
          const x = toNumber(scalar(a(b)));
          return isError(x) ? x : x / 100;
        };
      }
      case 'bin': return binary(n.op, node(n.a), node(n.b));
      case 'call': {
        const f = functions.get(n.name);
        if (!f) return () => ERR.NAME;
        if (f.volatile) volatile = true;
        const args = n.args.map(node);
        if (f.lazy) return (b) => f.fn(args, b); // gets the argument closures (IF, IFERROR, AND…)
        return (b) => {
          const vals = new Array(args.length);
          for (let i = 0; i < args.length; i++) vals[i] = args[i](b);
          return f.fn(vals, b);
        };
      }
    }
    throw new Error('Unknown node ' + n.t);
  }

  const fn = node(tree);
  // The cell shows a value, never a range: a one-cell range reads through, a bigger one is #VALUE!.
  const run = (b) => {
    const v = fn(b);
    const out = v instanceof Range ? v.scalar() : v;
    if (typeof out === 'number' && !Number.isFinite(out)) return ERR.NUM;
    // An empty cell read by a formula shows 0, as in other spreadsheets.
    return out === undefined || out === null ? 0 : out;
  };
  return { fn: run, raw: fn, refs, ranges, volatile };
}

const MATH = {
  '+': (x, y) => x + y,
  '-': (x, y) => x - y,
  '*': (x, y) => x * y,
  '/': (x, y) => (y === 0 ? ERR.DIV0 : x / y),
  '^': (x, y) => {
    if (x === 0 && y < 0) return ERR.DIV0;
    const r = Math.pow(x, y);
    return Number.isNaN(r) ? ERR.NUM : r;
  },
};

function binary(op, a, b) {
  if (op === '&') {
    return (bk) => {
      const x = toText(scalar(a(bk)));
      if (x instanceof CellError) return x;
      const y = toText(scalar(b(bk)));
      if (y instanceof CellError) return y;
      return x + y;
    };
  }
  if (op === '=' || op === '<>' || op === '<' || op === '>' || op === '<=' || op === '>=') {
    return (bk) => {
      const x = scalar(a(bk));
      if (x instanceof CellError) return x;
      const y = scalar(b(bk));
      if (y instanceof CellError) return y;
      const c = compare(x, y);
      switch (op) {
        case '=': return c === 0;
        case '<>': return c !== 0;
        case '<': return c < 0;
        case '>': return c > 0;
        case '<=': return c <= 0;
        default: return c >= 0;
      }
    };
  }
  const math = MATH[op];
  return (bk) => {
    const x = toNumber(scalar(a(bk)));
    if (x instanceof CellError) return x;
    const y = toNumber(scalar(b(bk)));
    if (y instanceof CellError) return y;
    return math(x, y);
  };
}

export { toBool };

function rangeSpec(n, sheet, r0, c0) {
  const side = (v, abs, base) => (abs ? v : v - base);
  return {
    sheet,
    absR1: !!n.absR1, r1: side(n.r1, n.absR1, r0), absC1: !!n.absC1, c1: side(n.c1, n.absC1, c0),
    absR2: !!n.absR2, r2: side(n.r2, n.absR2, r0), absC2: !!n.absC2, c2: side(n.c2, n.absC2, c0),
  };
}

/** A range spec placed for the cell (R, C): { r1, c1, r2, c2 } in order, or null when off the sheet. */
export function placeRange(g, R, C) {
  const a = at(g.absR1, g.r1, R, MAX_ROWS);
  const b = at(g.absR2, g.r2, R, MAX_ROWS);
  const x = at(g.absC1, g.c1, C, MAX_COLS);
  const y = at(g.absC2, g.c2, C, MAX_COLS);
  if (a < 0 || b < 0 || x < 0 || y < 0) return null;
  return { r1: Math.min(a, b), r2: Math.max(a, b), c1: Math.min(x, y), c2: Math.max(x, y) };
}

/** The cell keys a template's single references reach from (R, C). */
export function resolveRefs(refs, R, C) {
  const out = [];
  for (const g of refs) {
    const r = at(g.absR, g.r, R, MAX_ROWS);
    const c = at(g.absC, g.c, C, MAX_COLS);
    if (r >= 0 && c >= 0) {
      const k = keyOf(g.sheet, r, c);
      if (!out.includes(k)) out.push(k);
    }
  }
  return out;
}

/** The ranges a template reads from (R, C), placed: [{ sheet, r1, c1, r2, c2 }]. */
export function resolveRanges(ranges, R, C) {
  const out = [];
  for (const g of ranges) {
    const p = placeRange(g, R, C);
    if (p) out.push({ sheet: g.sheet, ...p });
  }
  return out;
}
