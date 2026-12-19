// Formats: interning, borders, undo, saving. Run: node tests/formats.test.mjs
import { Formats, borderChange, withStyle, clean } from '../public/js/formats.js';

let passed = 0, failed = 0;
const eq = (a, b, what) => {
  if (JSON.stringify(a) === JSON.stringify(b)) passed++;
  else { failed++; console.log('FAIL', what, '\n  got     ', JSON.stringify(a), '\n  expected', JSON.stringify(b)); }
};

const f = new Formats();
const changes = f.apply(0, { r1: 0, c1: 0, r2: 99, c2: 9 }, (x) => ({ ...x, b: 1 }));
eq(changes.length, 1000, 'every cell changed');
eq(f.styles.length, 2, 'one look stored once');
eq(f.get(0, 50, 5), { b: 1 }, 'a cell reads its look');
eq(f.get(0, 100, 0), {}, 'outside is plain');
eq(f.sheet(1), null, 'a sheet with no formats');

eq(clean({ b: 0, size: 0, color: '', align: 'middle', i: 1 }), { i: 1 }, 'clean drops defaults and nonsense');
eq(clean({ size: 13 }), { size: 13 }, 'a size is kept even at 13: the theme may set another default');
eq(withStyle({ b: 1, bt: '#000', fill: '#fff' }, 'good'), { bt: '#000', color: '#1e6b34', fill: '#d4efdc' }, 'a style keeps borders');

const g = { r1: 1, c1: 1, r2: 2, c2: 2 };
f.apply(0, g, borderChange('outside', '#f00', g));
eq(f.get(0, 1, 1), { b: 1, bt: '#f00', bl: '#f00' }, 'outside: top-left corner');
eq(f.get(0, 2, 2), { b: 1, br: '#f00', bb: '#f00' }, 'outside: bottom-right corner');
const none = f.apply(0, g, borderChange('none', 1, g));
eq(f.get(0, 1, 1), { b: 1 }, 'no borders');
f.undo(none, true);
eq(f.get(0, 1, 1).bt, '#f00', 'undo puts borders back');

const copy = new Formats();
copy.load(f.styles, [[0, f.list(0)]]);
eq(copy.get(0, 2, 2), f.get(0, 2, 2), 'saved and loaded');
eq(copy.list(0).length, 1000, 'every formatted cell saved');

console.log(`${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
