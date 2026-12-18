// The formula builder's text side: scanning, the call at the caret, suggestions, references, the nested layout.
// Run: node tests/formula.test.mjs
import { scan, callAt, wordAt, suggest, refsIn, prettyFormula, canPointAt } from '../public/js/formula-text.js';
import { HELP, signature } from '../public/js/engine/help.js';
import { FUNCTIONS } from '../public/js/engine/functions.js';

let passed = 0;
let failed = 0;
function eq(got, want, what) {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g === w) { passed++; return; }
  failed++;
  console.log(`FAIL ${what}\n  got:  ${g}\n  want: ${w}`);
}
const kinds = (text) => scan(text).map((t) => t.k + ':' + t.text);

// Scanning covers every character and tells the kinds apart.
eq(kinds('=SUM(A1:B2, "x", 3)*2'), ['eq:=', 'fn:SUM', 'open:(', 'ref:A1:B2', 'sep:,', 'space: ', 'str:"x"', 'sep:,', 'space: ', 'num:3', 'close:)', 'op:*', 'num:2'], 'a plain formula');
eq(kinds("='My sheet'!A1+Sheet2!$B$3:C4"), ['eq:=', "ref:'My sheet'!A1", 'op:+', 'ref:Sheet2!$B$3:C4'], 'sheet-qualified references');
eq(kinds('=A:A+3:5'), ['eq:=', 'ref:A:A', 'op:+', 'ref:3:5'], 'whole columns and rows');
eq(kinds('=LOG10(2)'), ['eq:=', 'fn:LOG10', 'open:(', 'num:2', 'close:)'], 'a function that reads like a cell');
eq(kinds('=Table1[Price]*[@Qty]'), ['eq:=', 'table:Table1[Price]', 'op:*', 'table:[@Qty]'], 'table references');
eq(kinds('=IF(A1>1,"yes'), ['eq:=', 'fn:IF', 'open:(', 'ref:A1', 'op:>', 'num:1', 'sep:,', 'str:"yes'], 'unfinished: the string runs to the end');
eq(scan('=IF(A1>1,"yes').find((t) => t.text === '(').unmatched, true, 'an open bracket never closed is marked');
eq(scan('=(1+2)').find((t) => t.text === '(').unmatched, undefined, 'a closed one isn’t');
eq(scan('=(1+(2*3))').filter((t) => t.k === 'open' || t.k === 'close').map((t) => t.depth), [0, 1, 1, 0], 'bracket depths');
eq(kinds('=1)'), ['eq:=', 'num:1', 'bad:)'], 'a stray close');
eq(kinds('#REF!'), ['err:#REF!'], 'an error value');
eq(kinds('hello world'), ['name:hello', 'space: ', 'name:world'], 'plain text scans too');

// The call at the caret.
eq(callAt('=SUM(A1,', 8), { name: 'SUM', arg: 1, at: 1 }, 'second argument of SUM');
eq(callAt('=SUM(', 5), { name: 'SUM', arg: 0, at: 1 }, 'right after the bracket');
eq(callAt('=IF(SUM(A1,A2)>3,', 17), { name: 'IF', arg: 1, at: 1 }, 'back out of a closed inner call');
eq(callAt('=IF(SUM(A1,', 11), { name: 'SUM', arg: 1, at: 4 }, 'inside the inner call');
eq(callAt('=(1+2', 5), null, 'plain brackets are no call');
eq(callAt('=SUM(A1)', 8), null, 'after the call ends');

// A name being typed, and what to suggest.
eq(wordAt('=su', 3), { prefix: 'su', start: 1 }, 'a prefix at the end');
eq(wordAt('=1+co', 5), { prefix: 'co', start: 3 }, 'a prefix after an operator');
eq(wordAt('=SUM(', 5), null, 'a finished name');
eq(wordAt('=A1', 3), null, 'a reference isn’t a name');
eq(wordAt('su', 2), null, 'not a formula');
eq(suggest('su'), ['SUBSTITUTE', 'SUBTOTAL', 'SUM', 'SUMIF', 'SUMIFS', 'SUMPRODUCT'], 'names starting with the prefix, A–Z');
eq(suggest('count', 3), ['COUNT', 'COUNTA', 'COUNTBLANK'], 'at most max');
eq(suggest('if').slice(0, 4), ['IF', 'IFERROR', 'IFNA', 'IFS'], 'starts first');
eq(suggest('tot'), ['SUBTOTAL'], 'then names containing it');
eq(suggest(''), [], 'nothing for nothing');

// Where a clicked cell goes while writing a formula.
eq(canPointAt('=', 1), true, 'right after =');
eq(canPointAt('=SUM(', 5), true, 'after an opening bracket');
eq(canPointAt('=SUM(A1, ', 9), true, 'after a comma and a space');
eq(canPointAt('=A1+', 4), true, 'after an operator');
eq(canPointAt('=A1', 3), false, 'right after a reference: a click moves on');
eq(canPointAt('=SUM(A1)', 8), false, 'after a closing bracket');
eq(canPointAt('=SU', 3), false, 'after a half-typed name');
eq(canPointAt('=SUM(A1', 6), false, 'inside a reference');
eq(canPointAt('A1', 2), false, 'not a formula');

// References named by a formula (for the coloured outlines).
eq(refsIn('=A1+SUM(B2:C3)+a1+Sheet2!D4'), [{ text: 'A1', sheet: null, r1: 0, c1: 0, r2: 0, c2: 0 }, { text: 'B2:C3', sheet: null, r1: 1, c1: 1, r2: 2, c2: 2 }, { text: 'Sheet2!D4', sheet: 'Sheet2', r1: 3, c1: 3, r2: 3, c2: 3 }], 'each reference once, with its sheet');
eq(refsIn('=SUM(A:A)')[0].r2, 1048575, 'a whole column');

// The nested layout.
eq(prettyFormula('=1+2'), { text: '=1 + 2', nested: false }, 'operators get spaces');
eq(prettyFormula('=SUM(A1:A3)'), { text: '=SUM(A1:A3)', nested: false }, 'a short call stays on one line');
eq(prettyFormula('=IF(SUM(A1:A3)>10,"big",IF(A1>1,"mid","small"))').text, '=IF(\n  SUM(A1:A3) > 10,\n  "big",\n  IF(A1 > 1, "mid", "small")\n)', 'nested calls go on their own lines');
eq(prettyFormula('=IF(A1,').error, 'The formula ends too soon.', 'an unfinished formula says so');
eq(prettyFormula('hello'), { text: 'hello' }, 'plain text passes through');
eq(prettyFormula('=(1+2)*3'), { text: '=(1 + 2) * 3', nested: false }, 'brackets kept where they matter');

// Every function has help, and only functions do.
eq(Object.keys(FUNCTIONS).filter((n) => !HELP[n]), [], 'every function has help');
eq(Object.keys(HELP).filter((n) => !FUNCTIONS[n]), [], 'help names only functions');
eq(signature('SUMIF'), 'SUMIF(range, criteria, [sum_range])', 'a signature');

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
