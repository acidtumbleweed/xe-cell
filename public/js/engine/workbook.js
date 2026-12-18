// The workbook: sheets of cells in compact column storage, formulas compiled once, a dependency
// graph, and recalculation of only what a change reaches (in dependency order, cycles = #CIRC!).
import { keyOf, sheetOfKey, rowOfKey, colOfKey, MAX_COLS } from './address.js';
import { ERR, parseInput } from './values.js';
import { parse, FormulaError, renameSheetRefs, dropSheetRefs } from './parser.js';
import { compile, shapeOf, resolveRefs, resolveRanges } from './compile.js';
import { FUNCTIONS } from './functions.js';

export { FormulaError };

// Whether a tree has table references (or names, which may be a table: =SUM(Table1)).
function hasTableRefs(n) {
  if (n.t === 'table' || n.t === 'name') return true;
  return (n.a && hasTableRefs(n.a)) || (n.b && hasTableRefs(n.b)) || (n.args && n.args.some(hasTableRefs)) || false;
}

// Kinds in a column's kind array.
const EMPTY = 0;
const NUMBER = 1; // the value is in the Float64Array
const OTHER = 2; // text, boolean or error, in the column's map

/**
 * One column: numbers in a Float64Array (8 bytes a cell), a kind byte per row, everything
 * else in a small map. Arrays grow by doubling up to the last row used.
 */
class Column {
  constructor() {
    this.len = 0; // rows 0 … len-1 may hold something
    this.num = new Float64Array(0);
    this.kind = new Uint8Array(0);
    this.other = new Map();
    this.filled = 0;
  }

  get(r) {
    if (r >= this.len) return null;
    const k = this.kind[r];
    return k === NUMBER ? this.num[r] : k === OTHER ? this.other.get(r) : null;
  }

  set(r, v) {
    if (v === null) {
      if (r < this.len && this.kind[r] !== EMPTY) {
        if (this.kind[r] === OTHER) this.other.delete(r);
        this.kind[r] = EMPTY;
        this.filled--;
      }
      return;
    }
    if (r >= this.num.length) this.grow(r + 1);
    if (r >= this.len) this.len = r + 1;
    const was = this.kind[r];
    if (was === EMPTY) this.filled++;
    if (typeof v === 'number') {
      if (was === OTHER) this.other.delete(r);
      this.kind[r] = NUMBER;
      this.num[r] = v;
    } else {
      this.kind[r] = OTHER;
      this.other.set(r, v);
    }
  }

  grow(need) {
    let size = Math.max(16, this.num.length);
    while (size < need) size *= 2;
    const num = new Float64Array(size);
    num.set(this.num);
    const kind = new Uint8Array(size);
    kind.set(this.kind);
    this.num = num;
    this.kind = kind;
  }
}

class Sheet {
  constructor(id, name) {
    this.id = id;
    this.name = name;
    this.cols = []; // Column per column index, made on first write
    this.maxRow = -1;
    this.maxCol = -1;
    this.deleted = false;
  }
}

/**
 * A formula in a cell: its text, the shared compiled template it runs, and the cells and
 * ranges it reads from where it is (placed once, for the dependency graph).
 */
class Formula {
  constructor(key, source, template, refs, ranges) {
    this.key = key;
    this.source = source; // without the "="
    this.template = template;
    this.refs = refs; // cell keys it reads
    this.ranges = ranges; // [{ sheet, r1, c1, r2, c2 }]
    this.entries = null; // its range entries in the graph, to unregister
  }
}

export class Workbook {
  constructor() {
    this.sheets = []; // by id; ids never change (a deleted sheet stays here, marked deleted)
    this.order = []; // ids of the sheets shown, in tab order
    this.byName = new Map();
    this.formulas = new Map(); // cell key → Formula
    this.cellDeps = new Map(); // cell key → the formula key reading that one cell, or a Set when several do
    this.rangeDeps = new Map(); // sheet * MAX_COLS + col → Set of { r1, r2, f } reading rows of that column
    this.volatiles = new Set(); // formula keys that recalculate every time
    this.rowHidden = null; // (sheet, r) → true for rows a filter hides (SUBTOTAL skips them)
    // Tables for Table1[Price] references: (name or null for "the table this cell is in", sheet, r, c) →
    // { sheet, r1, c1, r2, c2, totals, headers: [names] } or null. Set by the app.
    this.tableLookup = null;
    this.tableFormulas = new Set(); // formula keys with table references (compiled again when tables change)
    this.functions = new Map(Object.entries(FUNCTIONS));
    this.names = new Map(); // defined names → value (later: ranges and formulas)
    this.stats = { evaluated: 0 }; // formulas evaluated by the last recalculation
    this.templates = new Map(); // sheet + shape → compiled template, shared by formulas of the same shape
    this.curR = 0; // the cell a formula is running for (templates read these)
    this.curC = 0;
  }

  /** Empties the workbook (a new or opened file); what the app set (functions, rowHidden, tableLookup) stays. */
  reset() {
    const keep = { functions: this.functions, rowHidden: this.rowHidden, tableLookup: this.tableLookup };
    Object.assign(this, new Workbook(), keep);
  }

  // ---- Sheets ----

  /** Adds a sheet and returns its id. */
  addSheet(name = 'Sheet' + (this.sheets.length + 1)) {
    if (this.byName.has(name.toUpperCase())) throw new Error('There is already a sheet called ' + name + '.');
    const id = this.sheets.length;
    this.sheets.push(new Sheet(id, name));
    this.order.push(id);
    this.byName.set(name.toUpperCase(), id);
    return id;
  }

  /** Checks a sheet name (throws Error with a message for people); '' when it's fine. */
  static checkSheetName(name) {
    if (!name.trim()) throw new Error('A sheet needs a name.');
    if (name.length > 31) throw new Error('Sheet names are at most 31 characters.');
    if (/[\\/?*:\[\]]/.test(name)) throw new Error('Sheet names can’t contain \\ / ? * : [ or ].');
    if (/^'|'$/.test(name)) throw new Error('Sheet names can’t start or end with an apostrophe.');
  }

  /**
   * Renames a sheet and returns the formula changes it needs, as [sheet, r, c, newText] entries
   * (references to the old name, on every sheet). Formulas that already named the new name (they were
   * #REF!) are compiled again now. The caller writes the entries (app.js: tx.cells, so undo covers them).
   */
  renameSheet(id, name) {
    name = name.trim();
    const old = this.sheets[id].name;
    if (name === old) return [];
    Workbook.checkSheetName(name);
    const other = this.sheetId(name);
    if (other >= 0 && other !== id) throw new Error('There is already a sheet called ' + name + '.');
    const entries = [];
    const again = [];
    const oldKey = old.toUpperCase();
    const newKey = name.toUpperCase();
    for (const [key, f] of this.formulas) {
      const up = f.source.toUpperCase();
      if (up.includes(oldKey)) {
        const next = renameSheetRefs('=' + f.source, old, name);
        if (next !== '=' + f.source) { entries.push([sheetOfKey(key), rowOfKey(key), colOfKey(key), next]); continue; }
      }
      if (up.includes(newKey)) again.push([sheetOfKey(key), rowOfKey(key), colOfKey(key), '=' + f.source]);
    }
    this.byName.delete(oldKey);
    this.byName.set(newKey, id);
    this.sheets[id].name = name;
    this.templates.clear(); // templates compiled while a name was unknown hold #REF! for it
    if (again.length) this.setMany(again);
    return entries;
  }

  /**
   * Deletes a sheet and returns the cell changes that go with it, for the caller to write (app.js: tx.cells,
   * so undo covers them): its own cells emptied, and references to it elsewhere turned into #REF!.
   * The sheet keeps its id (hidden); sheetState()/setSheetState() bring it back.
   */
  deleteSheet(id) {
    const s = this.sheets[id];
    if (s.deleted) return [];
    if (this.order.length < 2) throw new Error('A workbook keeps at least one sheet.');
    const entries = [];
    const key = s.name.toUpperCase();
    for (const [k, f] of this.formulas) {
      const sh = sheetOfKey(k);
      if (sh === id || !f.source.toUpperCase().includes(key)) continue;
      const next = dropSheetRefs('=' + f.source, s.name);
      if (next !== '=' + f.source) entries.push([sh, rowOfKey(k), colOfKey(k), next]);
    }
    for (let c = 0; c <= s.maxCol; c++) {
      const col = s.cols[c];
      if (!col) continue;
      for (let r = 0; r < col.len; r++) if (this.input(id, r, c) !== '') entries.push([id, r, c, '']);
    }
    this.setSheetState({ order: this.order.filter((x) => x !== id), deleted: [...this.deletedIds(), id] });
    return entries;
  }

  /** Moves a sheet to a position in the tab order (0 = first). */
  moveSheet(id, to) {
    const order = this.order.filter((x) => x !== id);
    order.splice(Math.max(0, Math.min(to, order.length)), 0, id);
    this.order = order;
  }

  deletedIds() { return this.sheets.filter((s) => s.deleted).map((s) => s.id); }

  /** Tab order and deleted sheets, for undo. */
  sheetState() { return { order: [...this.order], deleted: this.deletedIds() }; }

  setSheetState({ order, deleted }) {
    const gone = new Set(deleted);
    for (const s of this.sheets) {
      s.deleted = gone.has(s.id);
      if (s.deleted) { if (this.byName.get(s.name.toUpperCase()) === s.id) this.byName.delete(s.name.toUpperCase()); }
      else this.byName.set(s.name.toUpperCase(), s.id);
    }
    this.order = [...order];
    this.templates.clear(); // templates compiled for a name that came or went
  }

  /** A sheet's id by name (any case), or -1. */
  sheetId(name) {
    const id = this.byName.get(String(name).toUpperCase());
    return id === undefined ? -1 : id;
  }

  /** The rectangle from A1 to the last row and column used on a sheet. */
  usedArea(sheet) {
    const s = this.sheets[sheet];
    return { r1: 0, c1: 0, r2: s ? s.maxRow : -1, c2: s ? s.maxCol : -1 };
  }

  // ---- Reading ----

  /** A cell's value (a formula's last result), or null when empty. */
  value(sheet, r, c) {
    const s = this.sheets[sheet];
    if (!s) return ERR.REF;
    const col = s.cols[c];
    return col ? col.get(r) : null;
  }

  /** A cell's formula text with its "=", or null when it holds a plain value. */
  formula(sheet, r, c) {
    const f = this.formulas.get(keyOf(sheet, r, c));
    return f ? '=' + f.source : null;
  }

  /** What to show when a cell is edited: the formula, or the value as typed. */
  input(sheet, r, c) {
    const f = this.formula(sheet, r, c);
    if (f) return f;
    const v = this.value(sheet, r, c);
    return v === null ? '' : typeof v === 'string' && v.startsWith('=') ? "'" + v : String(v);
  }

  /** Calls fn(value, row, col) for each non-empty cell in a rectangle, column by column. */
  eachFilled(sheet, r1, c1, r2, c2, fn) {
    const s = this.sheets[sheet];
    if (!s) return;
    const cEnd = Math.min(c2, s.maxCol);
    for (let c = c1; c <= cEnd; c++) {
      const col = s.cols[c];
      if (!col || !col.filled) continue;
      const rEnd = Math.min(r2, col.len - 1);
      const kind = col.kind;
      const nums = col.num;
      for (let r = r1; r <= rEnd; r++) {
        const k = kind[r];
        if (k === EMPTY) continue;
        if (fn(k === NUMBER ? nums[r] : col.other.get(r), r - r1, c - c1) === false) return;
      }
    }
  }

  /** The value of a defined name, or #NAME? (named ranges come later). */
  nameValue(name) {
    return this.names.has(name) ? this.names.get(name) : ERR.NAME;
  }

  // ---- Writing ----

  /**
   * Sets one cell from what a person typed ("=SUM(A1:A3)", "12", "hello", "" to clear) and
   * recalculates what depends on it. Returns the keys of every cell whose value changed.
   * Throws FormulaError for a formula that can't be read (nothing changes then).
   */
  set(sheet, r, c, input) {
    return this.setMany([[sheet, r, c, input]]);
  }

  /** Sets many cells at once with one recalculation: entries are [sheet, row, col, input]. */
  setMany(entries) {
    // Parse everything first, so one bad formula changes nothing.
    const prepared = entries.map(([sheet, r, c, input]) => {
      if (!this.sheets[sheet]) throw new Error('No sheet ' + sheet + '.');
      const text = input === null || input === undefined ? '' : String(input);
      if (text.length > 1 && text[0] === '=') return { sheet, r, c, tree: parse(text.slice(1)), source: text.slice(1).trim() };
      return { sheet, r, c, value: parseInput(text) };
    });
    const touched = [];
    for (const p of prepared) {
      const key = keyOf(p.sheet, p.r, p.c);
      this.dropFormula(key);
      if (p.tree) {
        const f = this.makeFormula(key, p);
        this.formulas.set(key, f);
        this.link(f);
      } else {
        this.store(p.sheet, p.r, p.c, p.value);
      }
      touched.push(key);
    }
    return this.recalc(touched);
  }

  // A formula for a cell: the template for its shape (compiled the first time), placed at the cell.
  makeFormula(key, p) {
    let tree = p.tree;
    if (hasTableRefs(tree)) {
      this.tableFormulas.add(key);
      tree = this.resolveTables(tree, p.sheet, p.r, p.c);
    }
    const shape = p.sheet + '|' + shapeOf(tree, p.r, p.c);
    let t = this.templates.get(shape);
    if (!t) {
      t = compile(tree, this, p.sheet, this.functions, p.r, p.c);
      this.templates.set(shape, t);
    }
    return new Formula(key, p.source, t, resolveRefs(t.refs, p.r, p.c), resolveRanges(t.ranges, p.r, p.c));
  }

  /**
   * Table references → ordinary ranges and cells, as the tables stand now: Table1[Price] = the
   * column's data rows (absolute), [@Price] = this row's cell (relative row, so a calculated column
   * shares one template). Unknown tables or columns are #REF!.
   */
  resolveTables(tree, sheet, r, c) {
    const REF = { t: 'err', v: ERR.REF };
    const walk = (n) => {
      if (n.t === 'name') {
        const tb = this.tableLookup?.(n.name, sheet, r, c);
        return tb ? walk({ t: 'table', table: n.name, area: 'data', col1: null, col2: null }) : n;
      }
      if (n.t === 'table') {
        const tb = this.tableLookup?.(n.table, sheet, r, c);
        if (!tb) return REF;
        const find = (name) => tb.headers.findIndex((h) => h.toLowerCase() === String(name).toLowerCase());
        let k1 = 0;
        let k2 = tb.c2 - tb.c1;
        if (n.col1 !== null) { k1 = find(n.col1); k2 = n.col2 !== null ? find(n.col2) : k1; }
        if (k1 < 0 || k2 < 0) return REF;
        if (k1 > k2) [k1, k2] = [k2, k1];
        const c1 = tb.c1 + k1;
        const c2 = tb.c1 + k2;
        const dataEnd = tb.totals ? tb.r2 - 1 : tb.r2;
        const sheetName = tb.sheet === sheet ? null : this.sheets[tb.sheet].name;
        let r1;
        let r2;
        switch (n.area) {
          case 'all': r1 = tb.r1; r2 = tb.r2; break;
          case 'headers': r1 = r2 = tb.r1; break;
          case 'totals': if (!tb.totals) return REF; r1 = r2 = tb.r2; break;
          case 'row':
            if (tb.sheet !== sheet || r <= tb.r1 || r > dataEnd) return { t: 'err', v: ERR.VALUE };
            if (c1 === c2) return { t: 'ref', sheet: null, r, c: c1, absR: false, absC: true };
            return { t: 'range', sheet: null, r1: r, r2: r, c1, c2, absR1: false, absR2: false, absC1: true, absC2: true };
          default: r1 = tb.r1 + 1; r2 = Math.max(r1, dataEnd);
        }
        return { t: 'range', sheet: sheetName, r1, r2, c1, c2, absR1: true, absR2: true, absC1: true, absC2: true };
      }
      if (n.a) n = { ...n, a: walk(n.a) };
      if (n.b) n = { ...n, b: walk(n.b) };
      if (n.args) n = { ...n, args: n.args.map(walk) };
      return n;
    };
    return walk(tree);
  }

  /**
   * Works out a formula that lives in no cell (a dropdown's source, a rule's condition) as if it were
   * at sheet/r/c: a value, or a Range for a reference. A bad formula throws FormulaError.
   */
  evaluateText(sheet, r, c, text) {
    let tree = parse(text.replace(/^=/, ''));
    if (hasTableRefs(tree)) tree = this.resolveTables(tree, sheet, r, c);
    const t = compile(tree, this, sheet, this.functions, r, c);
    const [R, C] = [this.curR, this.curC];
    this.curR = r;
    this.curC = c;
    try { return t.raw(this); } catch { return ERR.VALUE; } finally { this.curR = R; this.curC = C; }
  }

  /** Compiles formulas with table references again (after a table moved, grew or was renamed). */
  refreshTables() {
    if (!this.tableFormulas.size) return [];
    const entries = [];
    for (const key of this.tableFormulas) {
      const f = this.formulas.get(key);
      if (f) entries.push([sheetOfKey(key), rowOfKey(key), colOfKey(key), '=' + f.source]);
    }
    return entries.length ? this.setMany(entries) : [];
  }

  /** Adds or replaces a function for formulas (custom functions, macros): fn(args, book) → value. */
  defineFunction(name, fn, options = {}) {
    const key = String(name).toUpperCase();
    if (!/^[A-Z_][A-Z0-9_.]*$/.test(key)) throw new Error('A function name is letters, digits, _ and dots: ' + name);
    this.functions.set(key, { fn, lazy: !!options.lazy, volatile: !!options.volatile });
    // Formulas compiled before now saw #NAME? there: compile them again.
    this.templates.clear();
    const all = [...this.formulas.values()];
    for (const f of all) {
      const sheet = sheetOfKey(f.key);
      this.dropFormula(f.key);
      const g = this.makeFormula(f.key, { sheet, r: rowOfKey(f.key), c: colOfKey(f.key), tree: parse(f.source), source: f.source });
      this.formulas.set(f.key, g);
      this.link(g);
    }
    if (all.length) this.recalc(all.map((f) => f.key));
  }

  // Writes a value into storage and keeps the used area.
  store(sheet, r, c, v) {
    const s = this.sheets[sheet];
    let col = s.cols[c];
    if (!col) {
      if (v === null) return;
      col = s.cols[c] = new Column();
    }
    col.set(r, v);
    if (v !== null) {
      if (r > s.maxRow) s.maxRow = r;
      if (c > s.maxCol) s.maxCol = c;
    }
  }

  // ---- The dependency graph ----

  link(f) {
    // Most cells are read by one formula: keep a plain number then, a Set only when it's shared.
    for (const k of f.refs) {
      const had = this.cellDeps.get(k);
      if (had === undefined) this.cellDeps.set(k, f.key);
      else if (typeof had === 'number') { if (had !== f.key) this.cellDeps.set(k, new Set([had, f.key])); }
      else had.add(f.key);
    }
    if (f.ranges.length) f.entries = [];
    for (const rg of f.ranges) {
      // A column range (A:A) reaches every row; storing it per column keeps lookups to one column's list.
      const entry = { r1: rg.r1, r2: rg.r2, f: f.key };
      f.entries.push(entry);
      for (let c = rg.c1; c <= rg.c2; c++) {
        const k = rg.sheet * MAX_COLS + c;
        let set = this.rangeDeps.get(k);
        if (!set) this.rangeDeps.set(k, (set = new Set()));
        set.add(entry);
      }
    }
    if (f.template.volatile) this.volatiles.add(f.key);
  }

  dropFormula(key) {
    const f = this.formulas.get(key);
    if (!f) return;
    this.tableFormulas.delete(key);
    for (const k of f.refs) {
      const had = this.cellDeps.get(k);
      if (had === key) this.cellDeps.delete(k);
      else if (had instanceof Set) {
        had.delete(key);
        if (had.size === 1) this.cellDeps.set(k, had.values().next().value);
      }
    }
    f.ranges.forEach((rg, i) => {
      for (let c = rg.c1; c <= rg.c2; c++) {
        const set = this.rangeDeps.get(rg.sheet * MAX_COLS + c);
        if (set) { set.delete(f.entries[i]); if (!set.size) this.rangeDeps.delete(rg.sheet * MAX_COLS + c); }
      }
    });
    this.formulas.delete(key);
    this.volatiles.delete(key);
  }

  /** Formula keys that read a cell directly or through a range. */
  dependentsOf(key, out) {
    const direct = this.cellDeps.get(key);
    if (typeof direct === 'number') out.push(direct);
    else if (direct) for (const f of direct) out.push(f);
    const sheet = sheetOfKey(key);
    const r = rowOfKey(key);
    const ranged = this.rangeDeps.get(sheet * MAX_COLS + colOfKey(key));
    if (ranged) for (const e of ranged) if (r >= e.r1 && r <= e.r2) out.push(e.f);
  }

  // ---- Recalculation ----

  /**
   * Recalculates what the changed cells reach: finds the dirty formulas, orders them so each
   * runs after what it reads (Kahn's algorithm), runs them, and marks the ones left in a loop #CIRC!.
   */
  recalc(changed) {
    const dirty = new Set();
    const edges = new Map(); // formula key → formula keys that read it
    const queue = [];
    for (const k of changed) {
      if (this.formulas.has(k) && !dirty.has(k)) { dirty.add(k); }
      queue.push(k);
    }
    for (const k of this.volatiles) if (!dirty.has(k)) { dirty.add(k); queue.push(k); }

    const seen = new Set(queue);
    const deps = [];
    while (queue.length) {
      const k = queue.pop();
      deps.length = 0;
      this.dependentsOf(k, deps);
      for (const d of deps) {
        if (this.formulas.has(k)) {
          let list = edges.get(k);
          if (!list) edges.set(k, (list = []));
          list.push(d);
        }
        dirty.add(d);
        if (!seen.has(d)) { seen.add(d); queue.push(d); }
      }
    }

    // Each dirty formula waits for the dirty formulas it reads.
    const waiting = new Map();
    for (const k of dirty) waiting.set(k, 0);
    for (const [from, list] of edges) {
      if (!dirty.has(from)) continue;
      for (const to of list) waiting.set(to, waiting.get(to) + 1);
    }
    const ready = [];
    for (const [k, n] of waiting) if (n === 0) ready.push(k);

    const changedValues = new Set(changed);
    let evaluated = 0;
    while (ready.length) {
      const k = ready.pop();
      waiting.delete(k);
      if (this.evaluate(k)) changedValues.add(k);
      evaluated++;
      const list = edges.get(k);
      if (!list) continue;
      for (const to of list) {
        const n = waiting.get(to) - 1;
        waiting.set(to, n);
        if (n === 0) ready.push(to);
      }
    }
    // What's left reads itself through a loop.
    for (const k of waiting.keys()) {
      if (this.put(k, ERR.CIRC)) changedValues.add(k);
    }
    this.stats.evaluated = evaluated;
    return [...changedValues];
  }

  // Runs one formula and stores its value; true when the value changed.
  evaluate(key) {
    const f = this.formulas.get(key);
    if (!f) return false;
    let v;
    this.curR = rowOfKey(key);
    this.curC = colOfKey(key);
    try {
      v = f.template.fn(this);
    } catch (e) {
      // A custom function that throws shows as #VALUE! rather than breaking the recalculation.
      v = ERR.VALUE;
    }
    return this.put(key, v);
  }

  put(key, v) {
    const sheet = sheetOfKey(key);
    const r = rowOfKey(key);
    const c = colOfKey(key);
    const before = this.value(sheet, r, c);
    // A formula cell always holds something, so it counts in the used area even when it shows "".
    this.store(sheet, r, c, v === null ? '' : v);
    return before !== (v === null ? '' : v);
  }

  /** Recalculates every formula (after loading a file, or on demand). */
  recalcAll() {
    return this.recalc([...this.formulas.keys()]);
  }
}
