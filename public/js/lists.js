// Dropdown lists (data validation): cells that offer a choice from a list. The list comes from
// a source written like a formula: =Table1[Item], =Lists!A2:A20, =Products (a whole table's first
// column), or plain choices "Yes, No, Maybe". Strict lists refuse anything else typed in.
import { Range, isError, toText, parseInput, renameTableRefs, renameSheetRefs } from './engine/index.js';

const MAX_CHOICES = 2000;

export class Lists {
  constructor() {
    this.list = []; // { sheet, r1, c1, r2, c2, source, strict }
  }

  save() { return JSON.stringify(this.list); }
  load(json) { this.list = json ? JSON.parse(json) : []; }
  on(sheet) { return this.list.some((x) => x.sheet === sheet); }

  /** Puts a list on a rectangle (replacing lists already on those cells). */
  add(rule) { this.clear(rule.sheet, rule); this.list.push(rule); }

  /** Takes lists off a rectangle; a list partly inside keeps the part outside when it's one column or row. */
  clear(sheet, g) {
    const out = [];
    for (const x of this.list) {
      if (x.sheet !== sheet || g.r2 < x.r1 || g.r1 > x.r2 || g.c2 < x.c1 || g.c1 > x.c2) { out.push(x); continue; }
      if (x.c1 === x.c2 && g.c1 <= x.c1 && g.c2 >= x.c2) {
        if (x.r1 < g.r1) out.push({ ...x, r2: g.r1 - 1 });
        if (x.r2 > g.r2) out.push({ ...x, r1: g.r2 + 1 });
      } else if (x.r1 === x.r2 && g.r1 <= x.r1 && g.r2 >= x.r2) {
        if (x.c1 < g.c1) out.push({ ...x, c2: g.c1 - 1 });
        if (x.c2 > g.c2) out.push({ ...x, c1: g.c2 + 1 });
      }
    }
    this.list = out;
  }

  at(sheet, r, c) {
    for (let i = this.list.length - 1; i >= 0; i--) {
      const x = this.list[i];
      if (x.sheet === sheet && r >= x.r1 && r <= x.r2 && c >= x.c1 && c <= x.c2) return x;
    }
    return null;
  }

  /** Points sources at a renamed sheet. */
  renameSheet(from, to) {
    for (const x of this.list) if (x.source.startsWith('=')) x.source = renameSheetRefs(x.source, from, to);
  }

  /** Rewrites table references in sources (a table or a column was renamed); true when any changed. */
  rename(fn) {
    let changed = false;
    for (const x of this.list) {
      if (!x.source.startsWith('=')) continue;
      const next = renameTableRefs(x.source, fn);
      if (next !== x.source) { x.source = next; changed = true; }
    }
    return changed;
  }
}

/** The choices a list offers in a cell: the source's shown values, once each, blanks and errors left out. */
export function choices(book, rule, r, c, show = (v) => toText(v)) {
  const src = rule.source.trim();
  if (!src.startsWith('=')) return unique(src.split(',').map((s) => s.trim()));
  let v;
  try { v = book.evaluateText(rule.sheet, r, c, src); } catch { return []; }
  if (!(v instanceof Range)) return isError(v) || v === null ? [] : [toText(v)];
  // A whole table (=Products) offers its first column.
  const g = v.cols > 1 && /^=\s*[A-Za-z_][\w.]*\s*$/.test(src) ? new Range(book, v.sheet, v.r1, v.c1, v.r2, v.c1) : v;
  const out = [];
  g.clamped().each((x, i, j) => {
    if (x !== null && x !== '' && !isError(x)) out.push(show(x, g.sheet, g.r1 + i, g.c1 + j));
    return out.length < MAX_CHOICES * 4;
  });
  return unique(out);
}

function unique(items) {
  const seen = new Set();
  const out = [];
  for (const s of items) {
    const k = s.toLowerCase();
    if (!s || seen.has(k)) continue;
    seen.add(k);
    out.push(s);
    if (out.length >= MAX_CHOICES) break;
  }
  return out;
}

/** For a strict list: the choice the typed text matches (in the list's own spelling), '' for empty, or null. */
export function matchChoice(book, rule, r, c, input, show) {
  if (input === '') return '';
  const t = input.trim().toLowerCase();
  const all = choices(book, rule, r, c, show);
  const hit = all.find((s) => s.toLowerCase() === t);
  if (hit !== undefined) return hit;
  // Numbers match by value: 1.2 picks "$1.20", 50% picks "0.5".
  const n = parseInput(input);
  if (typeof n !== 'number') return null;
  return all.find((s) => parseInput(s) === n) ?? null;
}
