// Theme tests: node tests/theme.test.mjs
import { FONTS, PALETTES, SIZES, DENSITIES, SCHEMES, PRESETS, DEFAULT_THEME, cleanTheme, sameTheme, presetOf, metrics, colours, hsl, describeTheme } from '../public/js/theme.js';

let passed = 0;
let failed = 0;
function eq(a, b, what = '') {
  const sa = JSON.stringify(a);
  const sb = JSON.stringify(b);
  if (sa === sb) { passed++; return; }
  failed++;
  console.error(`FAIL ${what}\n  expected ${sb}\n  got      ${sa}`);
}

// Cleaning: anything becomes a whole theme; junk falls back to the default.
eq(cleanTheme(null), DEFAULT_THEME, 'nothing = the default');
eq(cleanTheme({ font: 'nope', size: 99, density: 'huge', palette: 'neon', scheme: 'sepia', lines: 'maybe' }), { ...DEFAULT_THEME, lines: true }, 'junk falls back field by field');
eq(cleanTheme({ size: '14', lines: 'false', palette: 'ocean' }), { ...DEFAULT_THEME, size: 14, lines: false, palette: 'ocean' }, 'texts are read (sizes as numbers, false as false)');
eq(cleanTheme({ lines: 0 }).lines, false, '0 = no lines');
eq(sameTheme({}, DEFAULT_THEME), true, 'sameTheme cleans both sides');
eq(presetOf({}), 'paper', 'the default is the Paper preset');
eq(presetOf({ palette: 'rose' }), null, 'a changed theme is no preset');
for (const [k, p] of Object.entries(PRESETS)) eq(presetOf(p.theme), k, `preset ${k} is recognised as itself`);
for (const p of Object.values(PRESETS)) eq(cleanTheme(p.theme), p.theme, `preset ${p.label} is a valid theme`);

// Measurements: the default theme measures what the grid always used (24 px rows, 52 px row numbers, 100 px columns).
eq(metrics(DEFAULT_THEME), { size: 13, family: FONTS.system.stack, font: '13px ' + FONTS.system.stack, rowH: 24, headH: 24, headW: 52, colW: 100, lines: true }, 'the default measurements');
eq(metrics({ size: 16, density: 'roomy' }).rowH, 37, 'bigger text and roomy rows = taller rows');
eq(metrics({ density: 'compact' }).rowH < 24, true, 'compact rows are shorter');
eq(metrics({ font: 'mono' }).font.includes('monospace'), true, 'the font follows the family');
for (const k of Object.keys(FONTS)) eq(typeof metrics({ font: k }).family, 'string', `font ${k} has a stack`);
eq(Object.keys(DENSITIES), ['compact', 'normal', 'roomy']);
eq(Object.keys(SCHEMES), ['auto', 'light', 'dark']);
eq(SIZES.includes(DEFAULT_THEME.size), true, 'the default size is on the list');

// Colours: every variable the grid reads, as hex, for every palette in both schemes; light and dark differ.
eq(hsl(0, 0, 100), '#ffffff'); eq(hsl(0, 0, 0), '#000000'); eq(hsl(221, 83, 53), '#2463eb');
const NAMES = ['--bg', '--panel', '--text', '--muted', '--border', '--accent', '--grid-bg', '--grid-line', '--grid-head', '--grid-head-text', '--grid-head-active', '--grid-text', '--grid-error', '--grid-select'];
for (const k of Object.keys(PALETTES)) {
  for (const dark of [false, true]) {
    const c = colours({ palette: k }, dark);
    eq(Object.keys(c), NAMES, `palette ${k} ${dark ? 'dark' : 'light'} sets every variable`);
    eq(Object.values(c).every((v) => /^#[0-9a-f]{6}([0-9a-f]{2})?$/.test(v)), true, `palette ${k} ${dark ? 'dark' : 'light'} is all hex`);
  }
  eq(colours({ palette: k }, false)['--bg'] !== colours({ palette: k }, true)['--bg'], true, `palette ${k} differs light and dark`);
}
eq(colours({ palette: 'paper', lines: false }, false)['--grid-line'], '#ffffff', 'no grid lines = lines in the grid’s colour');
eq(colours({ palette: 'paper' }, false)['--grid-bg'], '#ffffff', 'a light grid is white');
eq(colours('paper', false)['--accent'], '#2463eb', 'Paper’s accent is the blue the app always had');

// Words.
eq(describeTheme(DEFAULT_THEME).startsWith('the Paper theme: '), true, 'a preset is named');
eq(describeTheme({ palette: 'rose', lines: false }).includes('no grid lines'), true, 'a changed theme is described');

console.log(`${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
