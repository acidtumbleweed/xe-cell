// Engine benchmark: node benchmarks/engine.mjs [rows]
import { Workbook } from '../public/js/engine/index.js';

const ROWS = Number(process.argv[2]) || 100000;
const ms = (t) => (performance.now() - t).toFixed(0) + ' ms';
const mem = () => (process.memoryUsage().heapUsed / 1048576).toFixed(0) + ' MB';

const b = new Workbook();
b.addSheet('Data');
const before = process.memoryUsage().heapUsed;
let t = performance.now();
const entries = [];
for (let r = 0; r < ROWS; r++) {
  const n = r + 1;
  entries.push([0, r, 0, String(r % 97)]); // A: numbers
  entries.push([0, r, 1, '=A' + n + '*2']); // B: depends on A
  entries.push([0, r, 2, r === 0 ? '=B1' : '=C' + r + '+B' + n]); // C: a running total, one long chain
}
entries.push([0, 0, 3, '=SUM(B:B)']);
entries.push([0, 1, 3, '=AVERAGE(A1:A' + ROWS + ')']);
entries.push([0, 2, 3, '=COUNTIF(A:A,">50")']);
b.setMany(entries);
console.log(`Load ${ROWS * 3 + 3} cells (${ROWS * 2 + 3} formulas): ${ms(t)}, heap +${((process.memoryUsage().heapUsed - before) / 1048576).toFixed(0)} MB (${mem()} total)`);

t = performance.now();
b.set(0, ROWS - 1, 0, '5');
console.log(`Edit the last A cell: ${ms(t)}, ${b.stats.evaluated} formulas recalculated`);

t = performance.now();
b.set(0, 0, 0, '5');
console.log(`Edit A1 (reaches the whole running total): ${ms(t)}, ${b.stats.evaluated} formulas recalculated`);

t = performance.now();
b.set(0, 5, 4, 'hello');
console.log(`Edit a cell nothing reads: ${ms(t)}, ${b.stats.evaluated} formulas recalculated`);

t = performance.now();
b.recalcAll();
console.log(`Recalculate everything: ${ms(t)}`);
console.log('D1 =', b.value(0, 0, 3), ' last running total =', b.value(0, ROWS - 1, 2));
