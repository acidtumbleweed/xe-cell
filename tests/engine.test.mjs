// Engine tests: node tests/engine.test.mjs
import { Workbook, FormulaError, ERR, parseA1, a1, colName, colIndex, parse, toText, moveFormula, unparse } from '../public/js/engine/index.js';

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
  } catch (e) {
    failed++;
    console.log('FAIL ' + name + '\n  ' + (e.stack || e).toString().split('\n').slice(0, 3).join('\n  '));
  }
}
function eq(a, b, msg = '') {
  if (a !== b && !(Number.isNaN(a) && Number.isNaN(b))) throw new Error(msg + ' expected ' + JSON.stringify(b) + ', got ' + JSON.stringify(a instanceof Object ? String(a) : a));
}
function near(a, b) { if (Math.abs(a - b) > 1e-9) throw new Error('expected ' + b + ', got ' + a); }

// A small helper: a book with one sheet, cells set by A1 name.
function book(cells = {}) {
  const b = new Workbook();
  b.addSheet('Sheet1');
  const entries = Object.entries(cells).map(([ref, v]) => { const p = parseA1(ref); return [0, p.r, p.c, v]; });
  if (entries.length) b.setMany(entries);
  return {
    b,
    set(ref, v) { const p = parseA1(ref); return b.set(0, p.r, p.c, v); },
    get(ref) { const p = parseA1(ref); return b.value(0, p.r, p.c); },
  };
}
const calc = (formula, cells = {}) => { const t = book({ ...cells, Z99: formula }); return t.get('Z99'); };

test('addresses', () => {
  eq(colName(0), 'A'); eq(colName(25), 'Z'); eq(colName(26), 'AA'); eq(colName(16383), 'XFD');
  eq(colIndex('xfd'), 16383); eq(colIndex('XFE'), -1);
  eq(a1(2, 1), 'B3');
  const p = parseA1('$C$10'); eq(p.r, 9); eq(p.c, 2); eq(p.absR, true);
});

test('typed values', () => {
  const t = book({ A1: '12', A2: 'hello', A3: 'TRUE', A4: '40%', A5: '1,234.5', A6: "'007", A7: '#N/A' });
  eq(t.get('A1'), 12); eq(t.get('A2'), 'hello'); eq(t.get('A3'), true); eq(t.get('A4'), 0.4);
  eq(t.get('A5'), 1234.5); eq(t.get('A6'), '007'); eq(t.get('A7'), ERR.NA);
});

test('arithmetic and precedence', () => {
  eq(calc('=1+2*3'), 7); eq(calc('=(1+2)*3'), 9); eq(calc('=2^3^2'), 64); eq(calc('=-2^2'), 4);
  eq(calc('=10%'), 0.1); eq(calc('=5/0'), ERR.DIV0); eq(calc('="a"&1&TRUE'), 'a1TRUE');
  eq(calc('=1/2'), 0.5); eq(calc('="3"+4'), 7); eq(calc('="x"+1'), ERR.VALUE);
});

test('comparisons', () => {
  eq(calc('=1<2'), true); eq(calc('="abc"="ABC"'), true); eq(calc('="b">"a"'), true);
  eq(calc('=1<"a"'), true); eq(calc('=TRUE>"z"'), true); eq(calc('=A1=0'), true); eq(calc('=A1=""'), true);
});

test('references and recalculation', () => {
  const t = book({ A1: '2', A2: '=A1*10', A3: '=A2+A1' });
  eq(t.get('A2'), 20); eq(t.get('A3'), 22);
  const changed = t.set('A1', '5');
  eq(t.get('A2'), 50); eq(t.get('A3'), 55); eq(changed.length, 3);
  eq(t.get('B1'), null); eq(calc('=B7'), 0, 'empty reads as 0');
});

test('only what depends on a change recalculates', () => {
  const t = book({ A1: '1', B1: '1' });
  const entries = [];
  for (let r = 1; r < 100; r++) { entries.push([0, r, 0, '=A' + r + '+1']); entries.push([0, r, 1, '=B' + r + '+1']); }
  t.b.setMany(entries);
  t.set('A1', '10');
  eq(t.b.stats.evaluated, 99); eq(t.get('A100'), 109); eq(t.get('B100'), 100);
});

test('ranges and whole columns', () => {
  const t = book({ A1: '1', A2: '2', A3: 'text', A4: '4', B1: '=SUM(A1:A4)', C1: '=SUM(A:A)', D1: '=COUNT(A:A)', E1: '=COUNTA(A1:A10)' });
  eq(t.get('B1'), 7); eq(t.get('C1'), 7); eq(t.get('D1'), 3); eq(t.get('E1'), 4);
  t.set('A100', '93');
  eq(t.get('C1'), 100, 'column range sees a new row'); eq(t.get('B1'), 7);
  t.set('A2', '');
  eq(t.get('B1'), 5);
});

test('cycles show #CIRC! and recover', () => {
  const t = book({ A1: '=B1+1', B1: '=A1+1', C1: '=A1' });
  eq(t.get('A1'), ERR.CIRC); eq(t.get('B1'), ERR.CIRC); eq(t.get('C1'), ERR.CIRC);
  t.set('B1', '5');
  eq(t.get('A1'), 6); eq(t.get('C1'), 6);
  eq(calc('=Z99'), ERR.CIRC, 'a cell reading itself');
});

test('errors flow through', () => {
  const t = book({ A1: '=1/0', A2: '=A1+1', A3: '=SUM(A1:A2)', A4: '=IFERROR(A2,"bad")', A5: '=ISERROR(A1)' });
  eq(t.get('A2'), ERR.DIV0); eq(t.get('A3'), ERR.DIV0); eq(t.get('A4'), 'bad'); eq(t.get('A5'), true);
  eq(calc('=NOSUCH(1)'), ERR.NAME); eq(calc('=undefinedname'), ERR.NAME);
});

test('sheets', () => {
  const b = new Workbook();
  b.addSheet('Sheet1'); b.addSheet('My data');
  b.set(1, 0, 0, '7');
  b.set(0, 0, 0, "='My data'!A1*2");
  eq(b.value(0, 0, 0), 14);
  b.set(1, 0, 0, '8');
  eq(b.value(0, 0, 0), 16);
  b.set(0, 1, 0, '=Nope!A1');
  eq(b.value(0, 1, 0), ERR.REF);
  b.setMany([[1, 1, 0, 'Knight'], [1, 1, 1, '40'], [1, 2, 0, 'Mage'], [1, 2, 1, '28']]);
  b.set(0, 2, 0, "=INDEX('My data'!B2:B3,MATCH(\"Mage\",'My data'!A2:A3,0))");
  eq(b.value(0, 2, 0), 28, 'INDEX/MATCH over another sheet');
});

test('bad formulas throw and change nothing', () => {
  const t = book({ A1: '1' });
  for (const f of ['=1+', '=SUM(1,2', '="open', '=1 2', '=)', '=#BOGUS']) {
    let threw = false;
    try { t.set('A1', f); } catch (e) { threw = e instanceof FormulaError; }
    eq(threw, true, f);
  }
  eq(t.get('A1'), 1);
});

test('parser details', () => {
  eq(parse('LOG10(1)').t, 'call', 'LOG10( is a function, not a cell');
  eq(parse('A1:B2').t, 'range'); eq(parse('$A$1').absR, true);
  eq(parse("'It''s'!A1").sheet, "It's");
  eq(parse('3:5').r1, 2); eq(parse('B:D').c2, 3);
  eq(parse('IF(A1,,2)').args[1].t, 'missing');
});

test('maths functions', () => {
  const cells = { A1: '3', A2: '1', A3: '4', A4: '1', A5: '5' };
  eq(calc('=SUM(A1:A5,10)', cells), 24); eq(calc('=AVERAGE(A1:A5)', cells), 2.8);
  eq(calc('=MIN(A1:A5)', cells), 1); eq(calc('=MAX(A1:A5)', cells), 5); eq(calc('=MEDIAN(A1:A5)', cells), 3);
  eq(calc('=PRODUCT(A1:A3)', cells), 12); eq(calc('=AVERAGE(B1:B3)'), ERR.DIV0);
  eq(calc('=ROUND(2.675,2)'), 2.68); eq(calc('=ROUND(-2.5,0)'), -3); eq(calc('=ROUND(1234,-2)'), 1200);
  eq(calc('=ROUNDUP(1.01,1)'), 1.1); eq(calc('=ROUNDDOWN(1.99,0)'), 1);
  eq(calc('=MOD(-7,3)'), 2); eq(calc('=INT(-1.5)'), -2); eq(calc('=SQRT(-1)'), ERR.NUM); eq(calc('=ABS(-3)'), 3);
  eq(calc('=SUMPRODUCT(A1:A2,A3:A4)', cells), 13);
  near(calc('=PI()'), Math.PI);
});

test('conditional functions', () => {
  const cells = { A1: 'apple', A2: 'banana', A3: 'apricot', A4: 'cherry', B1: '10', B2: '20', B3: '30', B4: '40' };
  eq(calc('=COUNTIF(A1:A4,"ap*")', cells), 2); eq(calc('=SUMIF(A1:A4,"ap*",B1:B4)', cells), 40);
  eq(calc('=SUMIF(B1:B4,">15")', cells), 90); eq(calc('=COUNTIF(B1:B4,"<>20")', cells), 3);
  eq(calc('=COUNTIFS(A1:A4,"a*",B1:B4,">15")', cells), 1); eq(calc('=SUMIFS(B1:B4,A1:A4,"?????",B1:B4,"<50")', cells), 10);
  eq(calc('=AVERAGEIF(B1:B4,">=20")', cells), 30); eq(calc('=COUNTIF(B1:B4,20)', cells), 1);
});

test('logic', () => {
  eq(calc('=IF(1>2,"yes","no")'), 'no'); eq(calc('=IF(TRUE,1)'), 1); eq(calc('=IF(FALSE,1)'), false);
  eq(calc('=IF(TRUE,1,1/0)'), 1, 'the other branch never runs');
  eq(calc('=AND(TRUE,1,2)'), true); eq(calc('=OR(FALSE,0)'), false); eq(calc('=NOT(0)'), true);
  eq(calc('=IFS(1>2,"a",2>1,"b")'), 'b'); eq(calc('=IFNA(NA(),"x")'), 'x');
});

test('text', () => {
  eq(calc('=LEN("hello")'), 5); eq(calc('=UPPER("a")'), 'A'); eq(calc('=TRIM("  a   b ")'), 'a b');
  eq(calc('=LEFT("hello",2)'), 'he'); eq(calc('=RIGHT("hello",3)'), 'llo'); eq(calc('=MID("hello",2,3)'), 'ell');
  eq(calc('=LEFT("hello")'), 'h', 'a left-out count is 1'); eq(calc('=RIGHT("hello")'), 'o'); eq(calc('=LEFT("hello",)'), 'h');
  eq(calc('=CONCAT("a",1,"b")'), 'a1b'); eq(calc('=SUBSTITUTE("a-b-c","-","+")'), 'a+b+c');
  eq(calc('=FIND("l","hello")'), 3); eq(calc('=SEARCH("L","hello")'), 3); eq(calc('=VALUE("12.5")'), 12.5);
  eq(calc('=TEXTJOIN(", ",TRUE,A1:A3)', { A1: 'x', A3: 'z' }), 'x, z'); eq(calc('=REPT("ab",3)'), 'ababab');
  eq(calc('="Total: "&0.1+0.2'), 'Total: 0.3', 'no float noise in text');
});

test('lookups', () => {
  const cells = { A1: '1', A2: '2', A3: '3', B1: 'one', B2: 'two', B3: 'three', D1: 'x', E1: 'y', F1: 'z' };
  eq(calc('=VLOOKUP(2,A1:B3,2,FALSE)', cells), 'two'); eq(calc('=VLOOKUP(2.5,A1:B3,2)', cells), 'two');
  eq(calc('=VLOOKUP(9,A1:B3,2,FALSE)', cells), ERR.NA); eq(calc('=MATCH(3,A1:A3,0)', cells), 3);
  eq(calc('=INDEX(A1:B3,3,2)', cells), 'three'); eq(calc('=INDEX(D1:F1,2)', cells), 'y');
  eq(calc('=INDEX(A1:A3,2)', cells), 2, 'INDEX of a column with a row number alone'); eq(calc('=INDEX(B1:B3,3)', cells), 'three');
  eq(calc('=INDEX(A1:B3,2)', cells), 2, 'row alone on a block = its first column'); eq(calc('=INDEX(A1:A3,4)', cells), ERR.REF);
  eq(calc('=XLOOKUP("two",B1:B3,A1:A3)', cells), 2); eq(calc('=XLOOKUP("nine",B1:B3,A1:A3,"none")', cells), 'none');
  eq(calc('=HLOOKUP("y",D1:F1,1,FALSE)', cells), 'y');
});

test('dates', () => {
  eq(calc('=DATE(2024,1,15)'), 45306); eq(calc('=YEAR(45306)'), 2024); eq(calc('=MONTH(45306)'), 1); eq(calc('=DAY(45306)'), 15);
});

test('volatile functions recalculate on every change', () => {
  const t = book({ A1: '=RAND()' });
  const first = t.get('A1');
  t.set('B1', '1');
  if (t.get('A1') === first) throw new Error('RAND() did not change');
});

test('custom functions', () => {
  const t = book();
  t.b.defineFunction('DOUBLE', ([x]) => (typeof x?.scalar === 'function' ? x.scalar() : x) * 2);
  t.b.defineFunction('BOOM', () => { throw new Error('no'); });
  t.set('A1', '21'); t.set('A2', '=DOUBLE(A1)'); t.set('A3', '=BOOM()');
  eq(t.get('A2'), 42); eq(t.get('A3'), ERR.VALUE);
});

test('formula text and input round trip', () => {
  const t = book({ A1: '=sum( B1:B2 )', A2: '5', A3: "'=not a formula" });
  eq(t.b.input(0, 0, 0), '=sum( B1:B2 )'); eq(t.b.input(0, 1, 0), '5'); eq(t.b.input(0, 2, 0), "'=not a formula");
  eq(toText(0.1 + 0.2), '0.3');
});

test('formulas of the same shape share one compiled template', () => {
  const t = book({ A1: '1', A2: '2', A3: '3', C1: '10' });
  t.b.setMany([[0, 0, 1, '=A1*$C$1'], [0, 1, 1, '=A2*$C$1'], [0, 2, 1, '=A3*$C$1'], [0, 0, 3, '=SUM($A$1:A1)'], [0, 1, 3, '=SUM($A$1:A2)'], [0, 2, 3, '=SUM($A$1:A3)']]);
  eq(t.get('B1'), 10); eq(t.get('B2'), 20); eq(t.get('B3'), 30);
  eq(t.get('D1'), 1); eq(t.get('D2'), 3); eq(t.get('D3'), 6);
  eq(t.b.templates.size, 2, 'two shapes');
  t.set('C1', '100');
  eq(t.get('B3'), 300);
  t.set('A2', '20');
  eq(t.get('D3'), 24, 'a growing range follows its cell');
  eq(t.b.formula(0, 2, 1), '=A3*$C$1');
});

test('custom functions defined later reach formulas written before', () => {
  const t = book({ A1: '=TRIPLE(2)' });
  eq(t.get('A1'), ERR.NAME);
  t.b.defineFunction('TRIPLE', ([x]) => x * 3);
  eq(t.get('A1'), 6);
});

test('moving formulas (copy, fill)', () => {
  eq(moveFormula('=A1*$B$1+B$2+$C3', 1, 1), '=B2*$B$1+C$2+$C4');
  eq(moveFormula('=SUM(A1:A3)', 2, 0), '=SUM(A3:A5)');
  eq(moveFormula('=SUM(A:A)', 0, 1), '=SUM(B:B)');
  eq(moveFormula("='My data'!A1", 1, 0), "='My data'!A2");
  eq(moveFormula('=A1', -1, 0), '=#REF!');
  eq(moveFormula('12', 1, 1), '12');
  for (const f of ['1-(2-3)', '(1+2)*3', '-A1^2', '2^3^2', 'IF(A1,,"x""y")', '10%', 'A1&"b"', '(1+2)%']) {
    const back = unparse(parse(f));
    eq(unparse(parse(back)), back, f);
    eq(calc('=' + back), calc('=' + f), f);
  }
});

console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
