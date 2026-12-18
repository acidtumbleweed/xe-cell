// Formula text as people type it (incomplete formulas included): a tolerant scanner for colouring, the function
// and argument at the caret, suggestions for a half-typed name, where a clicked cell may go, the references a
// formula names, and a nested layout for reading a long one. Nothing here touches the page: formula.js draws it.
import { parse, unparse, tokenize } from './engine/parser.js';
import { HELP } from './engine/help.js';

const STR = /^"(?:[^"]|"")*(?:"|$)/;
const ERR = /^#(?:DIV\/0!|VALUE!|REF!|NAME\?|NUM!|N\/A|NULL!|CIRC!)/i;
const SHEET = /^(?:'(?:[^']|'')+'|[A-Za-z_][A-Za-z0-9_.]*)!/;
const REF = /^(?:\$?[A-Za-z]{1,3}\$?\d+(?::\$?[A-Za-z]{1,3}\$?\d+)?|\$?[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}|\$?\d+:\$?\d+)(?![A-Za-z0-9_(])/;
const NUM = /^(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/i;
const IDENT = /^[A-Za-z_][A-Za-z0-9_.]*/;
const OP = /^(?:<=|>=|<>|[-+*/^&=<>%])/;
const SPACE = /^\s+/;

/** The end of a [...] (one level of nesting inside), or the text's end when it's never closed. */
function bracketEnd(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '[') depth++;
    else if (text[i] === ']' && --depth === 0) return i + 1;
  }
  return text.length;
}

/**
 * Splits formula text (with its "=") into tokens covering every character: { k, text, at } with k one of
 * eq, str, num, err, fn, ref, table, name, op, open, close, sep, space, bad. Brackets carry `depth` (0 = outermost);
 * an open bracket never closed is `unmatched`, a close without an open is `bad`. Nothing throws: an unclosed
 * string runs to the end.
 */
export function scan(text) {
  const out = [];
  let i = 0;
  const depths = [];
  if (text[0] === '=') { out.push({ k: 'eq', text: '=', at: 0 }); i = 1; }
  while (i < text.length) {
    const rest = text.slice(i);
    const ch = text[i];
    let m;
    let tok;
    if ((m = SPACE.exec(rest))) tok = { k: 'space', text: m[0] };
    else if (ch === '"') tok = { k: 'str', text: STR.exec(rest)[0] };
    else if (ch === '#') tok = (m = ERR.exec(rest)) ? { k: 'err', text: m[0] } : { k: 'bad', text: ch };
    else if (ch === '[' || ((m = IDENT.exec(rest)) && rest[m[0].length] === '[')) {
      const name = ch === '[' ? '' : m[0];
      tok = { k: 'table', text: text.slice(i, bracketEnd(text, i + name.length)) };
    } else if ((m = SHEET.exec(rest)) && REF.test(rest.slice(m[0].length))) tok = { k: 'ref', text: m[0] + REF.exec(rest.slice(m[0].length))[0] };
    else if ((m = REF.exec(rest))) tok = { k: 'ref', text: m[0] };
    else if ((m = NUM.exec(rest))) tok = { k: 'num', text: m[0] };
    else if ((m = IDENT.exec(rest))) tok = { k: /^\s*\(/.test(rest.slice(m[0].length)) ? 'fn' : 'name', text: m[0] };
    else if ((m = OP.exec(rest))) tok = { k: 'op', text: m[0] };
    else if (ch === '(') { tok = { k: 'open', text: ch, depth: depths.length }; depths.push(out.length); }
    else if (ch === ')') { tok = depths.length ? { k: 'close', text: ch, depth: depths.length - 1 } : { k: 'bad', text: ch }; depths.pop(); }
    else if (ch === ',' || ch === ';') tok = { k: 'sep', text: ch };
    else tok = { k: 'bad', text: ch };
    tok.at = i;
    out.push(tok);
    i += tok.text.length;
  }
  for (const open of depths) out[open].unmatched = true; // never closed
  return out;
}

/**
 * The function call the caret is in and which argument: { name, arg, at } (the innermost named call), or null.
 * A caret right after "SUM(" is in argument 0.
 */
export function callAt(text, caret) {
  const stack = [];
  const toks = scan(text);
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.at + t.text.length > caret) break;
    if (t.k === 'open') {
      let j = i - 1;
      while (j >= 0 && toks[j].k === 'space') j--;
      stack.push(j >= 0 && toks[j].k === 'fn' ? { name: toks[j].text.toUpperCase(), arg: 0, at: toks[j].at } : null);
    } else if (t.k === 'close') stack.pop();
    else if (t.k === 'sep' && stack.length && stack[stack.length - 1]) stack[stack.length - 1].arg++;
  }
  for (let i = stack.length - 1; i >= 0; i--) if (stack[i]) return stack[i];
  return null;
}

/**
 * A name being typed at the caret: { prefix, start } (letters right before the caret that aren't a reference or
 * a function that already has its bracket), else null.
 */
export function wordAt(text, caret) {
  if (text[0] !== '=') return null;
  for (const t of scan(text)) {
    if (t.at < caret && t.at + t.text.length >= caret && t.k === 'name') return { prefix: text.slice(t.at, caret), start: t.at };
  }
  return null;
}

const POINT_AFTER = new Set(['eq', 'op', 'open', 'sep']);

/**
 * Whether a cell clicked while writing this formula should be put in at the caret: true right after "=", an
 * operator, an opening bracket or a comma (spaces in between don't matter), never inside or right after a value.
 */
export function canPointAt(text, caret) {
  if (text[0] !== '=' || caret < 1) return false;
  let last = null;
  for (const t of scan(text)) {
    if (t.at >= caret) break;
    if (t.k === 'space') continue;
    if (t.at + t.text.length > caret) return false;
    last = t;
  }
  return last !== null && POINT_AFTER.has(last.k);
}

/** Functions matching a typed prefix: the ones starting with it first, then the ones containing it; at most `max`. */
export function suggest(prefix, max = 8) {
  const p = prefix.toUpperCase();
  if (!p) return [];
  const names = Object.keys(HELP).sort();
  const starts = names.filter((n) => n.startsWith(p));
  const within = names.filter((n) => !n.startsWith(p) && n.includes(p));
  return [...starts, ...within].slice(0, max);
}

/**
 * The cell references a formula names, in order, each once: [{ text, sheet, r1, c1, r2, c2 }] (sheet = a name or
 * null for the formula's own). Table references aren't cells until the tables are known: left out here.
 */
export function refsIn(text) {
  const out = [];
  const seen = new Set();
  for (const t of scan(text)) {
    if (t.k !== 'ref') continue;
    const key = t.text.toUpperCase().replace(/\$/g, '');
    if (seen.has(key)) continue;
    let node;
    try { node = tokenize(t.text)[0]; } catch { continue; }
    if (!node) continue;
    seen.add(key);
    if (node.t === 'ref') out.push({ text: t.text, sheet: node.sheet ?? null, r1: node.r, c1: node.c, r2: node.r, c2: node.c });
    else if (node.t === 'range') out.push({ text: t.text, sheet: node.sheet ?? null, r1: node.r1, c1: node.c1, r2: node.r2, c2: node.c2 });
  }
  return out;
}

const BINARY = { '=': 1, '<': 1, '>': 1, '<=': 1, '>=': 1, '<>': 1, '&': 2, '+': 3, '-': 3, '*': 4, '/': 4, '^': 5 };
const SHORT = 40;

function hasCall(n) {
  if (!n || typeof n !== 'object') return false;
  if (n.t === 'call') return true;
  return ['a', 'b'].some((k) => hasCall(n[k])) || (n.args || []).some(hasCall);
}

function layout(n, depth) {
  const pad = (d) => '  '.repeat(d);
  const wrap = (child, bp) => {
    const s = layout(child, depth);
    return child.t === 'bin' && BINARY[child.op] < bp ? '(' + s + ')' : s;
  };
  switch (n.t) {
    case 'call': {
      const args = n.args.map((a) => layout(a, depth + 1));
      const flat = n.name + '(' + args.join(', ') + ')';
      if (!args.length || (!n.args.some(hasCall) && flat.length <= SHORT && !flat.includes('\n'))) return flat;
      return n.name + '(\n' + args.map((a) => pad(depth + 1) + a).join(',\n') + '\n' + pad(depth) + ')';
    }
    case 'bin': {
      const bp = BINARY[n.op];
      const right = n.b.t === 'bin' && BINARY[n.b.op] <= bp ? '(' + layout(n.b, depth) + ')' : layout(n.b, depth);
      return wrap(n.a, bp) + ' ' + n.op + ' ' + right;
    }
    case 'un': return n.op + wrap(n.a, 6);
    case 'pct': return wrap(n.a, 7) + '%';
    default: return unparse(n);
  }
}

/**
 * A formula laid out for reading: nested calls on their own lines, indented by depth, operators spaced.
 * { text } (with its "="), or { error, at } when it doesn't parse yet (the message says what's missing).
 */
export function prettyFormula(text) {
  if (text[0] !== '=') return { text };
  try {
    const laid = layout(parse(text.slice(1)), 0);
    return { text: '=' + laid, nested: laid.includes('\n') };
  } catch (e) {
    return { error: e.message, at: (e.at ?? 0) + 1 };
  }
}
