// Comma-separated text: reading and writing. Run: node tests/csv.test.mjs
import { parseCsv, toCsv, sniffSeparator } from '../public/js/csv.js';

let passed = 0;
let failed = 0;
function eq(got, want, what) {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g === w) { passed++; return; }
  failed++;
  console.log(`FAIL ${what}\n  got:  ${g}\n  want: ${w}`);
}

eq(parseCsv('a,b,c\n1,2,3\n'), [['a', 'b', 'c'], ['1', '2', '3']], 'plain rows, trailing newline adds nothing');
eq(parseCsv('a,b\r\n1,2'), [['a', 'b'], ['1', '2']], 'CRLF and no final newline');
eq(parseCsv('"x, y","he said ""hi""","two\nlines"'), [['x, y', 'he said "hi"', 'two\nlines']], 'quotes: separators, doubled quotes, newlines');
eq(parseCsv('a,,c\n,,\n'), [['a', '', 'c'], ['', '', '']], 'empty fields and rows');
eq(parseCsv('\ufeffa;b\n1;2', ';'), [['a', 'b'], ['1', '2']], 'a byte-order mark and another separator');
eq(parseCsv(''), [], 'empty text');
eq(sniffSeparator('a;b;c\n1;2;3'), ';', 'semicolons');
eq(sniffSeparator('a\tb\n1\t2'), '\t', 'tabs');
eq(sniffSeparator('a,b;c'), ',', 'commas win a tie-break by count');
eq(toCsv([['a', 'b'], ['1', 'x, y'], ['"q"', 'two\nlines']]), 'a,b\r\n1,"x, y"\r\n"""q""","two\nlines"\r\n', 'writing quotes what needs it');
eq(toCsv([]), '', 'nothing to write');
eq(parseCsv(toCsv([['a b', ' lead', 'trail ', '12.5', '']])), [['a b', ' lead', 'trail ', '12.5', '']], 'a round trip keeps spaces');

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
