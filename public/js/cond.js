// Highlight rules (conditional formatting): a range, a test, and a look for the cells that pass, or a
// data bar / colour scale that follows the numbers. Rules are checked only for the cells being drawn;
// whatever needs the whole range (average, top 10, duplicates, min/max) is worked out once per change.
import { parseInput, compare, toText, isError } from './engine/index.js';

/** Looks a rule can give (fill + text like other spreadsheets' presets). */
export const LOOKS = {
  red: { label: 'Light red fill, dark red text', f: { fill: '#ffc7ce', color: '#9c0006' } },
  yellow: { label: 'Yellow fill, dark yellow text', f: { fill: '#ffeb9c', color: '#9c5700' } },
  green: { label: 'Green fill, dark green text', f: { fill: '#c6efce', color: '#006100' } },
  blue: { label: 'Light blue fill, dark blue text', f: { fill: '#ddebf7', color: '#1f3a68' } },
  redtext: { label: 'Red text', f: { color: '#c00000' } },
  bold: { label: 'Bold', f: { b: 1 } },
};

/** Rule kinds: label and how many values they ask for. */
export const KINDS = {
  gt: { label: 'Greater than…', args: 1 },
  lt: { label: 'Less than…', args: 1 },
  between: { label: 'Between…', args: 2 },
  eq: { label: 'Equal to…', args: 1 },
  contains: { label: 'Text that contains…', args: 1 },
  dup: { label: 'Duplicate values', args: 0 },
  unique: { label: 'Unique values', args: 0 },
  top: { label: 'Top 10…', args: 1, dflt: ['10'] },
  bottom: { label: 'Bottom 10…', args: 1, dflt: ['10'] },
  above: { label: 'Above average', args: 0 },
  below: { label: 'Below average', args: 0 },
  blank: { label: 'Blank cells', args: 0 },
  bar: { label: 'Data bars', args: 0, visual: true },
  scale: { label: 'Colour scale', args: 0, visual: true },
};

export const BAR_COLORS = { blue: '#5b8bd6', green: '#63be7b', red: '#f8696b', orange: '#ffb628', purple: '#9f6cd6' };
export const SCALES = {
  gyr: { label: 'Green – yellow – red', stops: ['#63be7b', '#ffeb84', '#f8696b'] },
  ryg: { label: 'Red – yellow – green', stops: ['#f8696b', '#ffeb84', '#63be7b'] },
  wb: { label: 'White – blue', stops: ['#ffffff', '#9ec5ea', '#5a8ac6'] },
  wr: { label: 'White – red', stops: ['#ffffff', '#f9b2b2', '#f8696b'] },
};

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
function mix(a, b, t) {
  const x = hex(a);
  const y = hex(b);
  return '#' + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('');
}

// Only like with like: text is never "greater than 5".
const cmp = (a, b) => (typeof a === typeof b ? compare(a, b) : NaN);
const key = (v) => (typeof v === 'string' ? 's' + v.toLowerCase() : typeof v + String(v));

export class Rules {
  constructor() {
    this.list = []; // { sheet, r1, c1, r2, c2, kind, args, look | bar | scale }
    this.version = 0; // bump when cell values change; stats are worked out again
    this.stats = new Map();
  }

  add(rule) { this.list.push(rule); this.stats.clear(); }
  save() { return JSON.stringify(this.list); }
  load(json) { this.list = json ? JSON.parse(json) : []; this.stats.clear(); }
  changed() { this.version++; }

  /** Takes rules off every cell of a rectangle (rules only partly inside lose just that part when they're one column or row wide; others go). */
  clear(sheet, g) {
    this.list = this.list.filter((r) => r.sheet !== sheet || g.r2 < r.r1 || g.r1 > r.r2 || g.c2 < r.c1 || g.c1 > r.c2);
    this.stats.clear();
  }

  on(sheet) { return this.list.some((r) => r.sheet === sheet); }

  /** What the whole range says (numbers, average, cut-offs, counts), cached per version. */
  statsOf(rule, book) {
    const hit = this.stats.get(rule);
    if (hit && hit.version === this.version) return hit;
    const nums = [];
    const counts = new Map();
    book.eachFilled(rule.sheet, rule.r1, rule.c1, rule.r2, rule.c2, (v) => {
      if (v === null || v === '' || isError(v)) return;
      if (typeof v === 'number') nums.push(v);
      const k = key(v);
      counts.set(k, (counts.get(k) || 0) + 1);
    });
    const sorted = [...nums].sort((a, b) => a - b);
    const n = Math.max(1, Math.trunc(Number(rule.args?.[0]) || 10));
    const st = {
      version: this.version,
      counts,
      min: sorted[0] ?? 0,
      max: sorted[sorted.length - 1] ?? 0,
      mid: sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : 0,
      avg: nums.length ? nums.reduce((s, x) => s + x, 0) / nums.length : 0,
      topCut: sorted.length ? sorted[Math.max(0, sorted.length - n)] : Infinity,
      bottomCut: sorted.length ? sorted[Math.min(sorted.length - 1, n - 1)] : -Infinity,
    };
    this.stats.set(rule, st);
    return st;
  }

  /** The look rules add to a cell (later rules on top), or null. */
  lookFor(sheet, r, c, v, book) {
    let out = null;
    for (const rule of this.list) {
      if (rule.sheet !== sheet || r < rule.r1 || r > rule.r2 || c < rule.c1 || c > rule.c2) continue;
      const add = this.test(rule, v, book);
      if (add) out = out ? { ...out, ...add } : add;
    }
    return out;
  }

  test(rule, v, book) {
    const empty = v === null || v === '';
    const look = (LOOKS[rule.look] || LOOKS.red).f;
    const arg = (i) => parseInput(rule.args?.[i] ?? '');
    switch (rule.kind) {
      case 'blank': return empty ? look : null;
      case 'gt': return !empty && cmp(v, arg(0)) > 0 ? look : null;
      case 'lt': return !empty && cmp(v, arg(0)) < 0 ? look : null;
      case 'eq': return !empty && cmp(v, arg(0)) === 0 ? look : null;
      case 'between': {
        if (empty) return null;
        let a = arg(0);
        let b = arg(1);
        if (cmp(a, b) > 0) [a, b] = [b, a];
        return cmp(v, a) >= 0 && cmp(v, b) <= 0 ? look : null;
      }
      case 'contains': {
        const needle = String(rule.args?.[0] ?? '').toLowerCase();
        return !empty && needle && toText(v).toLowerCase().includes(needle) ? look : null;
      }
    }
    if (empty || isError(v)) return null;
    const st = this.statsOf(rule, book);
    switch (rule.kind) {
      case 'dup': return st.counts.get(key(v)) > 1 ? look : null;
      case 'unique': return st.counts.get(key(v)) === 1 ? look : null;
    }
    if (typeof v !== 'number') return null;
    switch (rule.kind) {
      case 'top': return v >= st.topCut ? look : null;
      case 'bottom': return v <= st.bottomCut ? look : null;
      case 'above': return v > st.avg ? look : null;
      case 'below': return v < st.avg ? look : null;
      case 'bar': {
        const lo = Math.min(0, st.min);
        const span = st.max - lo || 1;
        return { bar: { pct: Math.max(0, Math.min(1, (v - lo) / span)), color: BAR_COLORS[rule.color] || BAR_COLORS.blue } };
      }
      case 'scale': {
        const stops = (SCALES[rule.scale] || SCALES.gyr).stops;
        if (st.max === st.min) return { fill: stops[1] };
        const t = v <= st.mid ? (st.mid === st.min ? 0 : (v - st.min) / (st.mid - st.min) / 2) : 0.5 + (v - st.mid) / (st.max - st.mid) / 2;
        return { fill: t <= 0.5 ? mix(stops[0], stops[1], t * 2) : mix(stops[1], stops[2], (t - 0.5) * 2) };
      }
    }
    return null;
  }
}
