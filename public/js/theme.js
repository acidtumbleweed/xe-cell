// A workbook's theme: the font and text size the cells use, how roomy the rows are, a colour palette and whether the
// window is light or dark. It's saved in the file (snapshot `theme`), so a book looks the same wherever it opens.
// This module is pure (no DOM): the page applies a theme with theme-panel.js, and tests run it in node.

/** Font families the cells can use: system stacks only (the desktop app is offline), each with a fallback. */
export const FONTS = {
  system: { label: 'System', stack: 'system-ui, -apple-system, "Segoe UI", sans-serif' },
  humanist: { label: 'Humanist', stack: '"Segoe UI", "Helvetica Neue", Helvetica, Arial, "Liberation Sans", sans-serif' },
  rounded: { label: 'Rounded', stack: 'ui-rounded, "SF Pro Rounded", Nunito, Quicksand, "Varela Round", system-ui, sans-serif' },
  narrow: { label: 'Narrow', stack: '"Roboto Condensed", "Arial Narrow", "Liberation Sans Narrow", "Helvetica Neue", sans-serif' },
  serif: { label: 'Serif', stack: 'Georgia, "Times New Roman", "Liberation Serif", Times, serif' },
  book: { label: 'Book serif', stack: 'Charter, "Iowan Old Style", Palatino, "Palatino Linotype", "Book Antiqua", Georgia, serif' },
  mono: { label: 'Monospace', stack: 'ui-monospace, SFMono-Regular, Menlo, Consolas, "DejaVu Sans Mono", "Liberation Mono", monospace' },
  typewriter: { label: 'Typewriter', stack: '"Courier New", Courier, "Liberation Mono", monospace' },
};

/**
 * Colour palettes: a hue and saturation for the neutral surfaces (the window, the grid's headers and lines) and an
 * accent (hsl) for selection, buttons and links. Every other colour is worked out from them, light and dark.
 */
export const PALETTES = {
  paper: { label: 'Paper', hue: 40, sat: 28, accent: [221, 83, 53] },
  slate: { label: 'Slate', hue: 215, sat: 16, accent: [215, 65, 46] },
  ocean: { label: 'Ocean', hue: 195, sat: 32, accent: [192, 85, 30] },
  forest: { label: 'Forest', hue: 140, sat: 20, accent: [142, 64, 30] },
  plum: { label: 'Plum', hue: 285, sat: 18, accent: [271, 70, 46] },
  ember: { label: 'Ember', hue: 25, sat: 38, accent: [18, 85, 44] },
  rose: { label: 'Rose', hue: 345, sat: 26, accent: [336, 72, 42] },
  ink: { label: 'Ink', hue: 220, sat: 4, accent: [220, 12, 32] },
};

/** Text sizes the cells can default to (a cell's own size, set in the ribbon, always wins). */
export const SIZES = [11, 12, 13, 14, 15, 16, 18];

/** How tall a row is for its text: the default height = size × rows, rounded. */
export const DENSITIES = {
  compact: { label: 'Compact', rows: 1.55 },
  normal: { label: 'Normal', rows: 1.85 },
  roomy: { label: 'Roomy', rows: 2.3 },
};

export const SCHEMES = { auto: 'Match the system', light: 'Light', dark: 'Dark' };

export const DEFAULT_THEME = Object.freeze({ font: 'system', size: 13, density: 'normal', palette: 'paper', scheme: 'auto', lines: true });

/** Ready-made looks: a whole theme each. */
export const PRESETS = {
  paper: { label: 'Paper', about: 'The default: warm white, the system font.', theme: { ...DEFAULT_THEME } },
  ledger: { label: 'Ledger', about: 'Monospace numbers on cool grey, compact rows.', theme: { ...DEFAULT_THEME, font: 'mono', size: 12, density: 'compact', palette: 'slate' } },
  report: { label: 'Report', about: 'A book serif on paper, roomy rows, ink accents.', theme: { ...DEFAULT_THEME, font: 'book', size: 14, density: 'roomy', palette: 'ink' } },
  night: { label: 'Night', about: 'Dark, teal accents.', theme: { ...DEFAULT_THEME, palette: 'ocean', scheme: 'dark' } },
  garden: { label: 'Garden', about: 'Green, a rounded font.', theme: { ...DEFAULT_THEME, font: 'rounded', palette: 'forest' } },
  bigprint: { label: 'Big print', about: 'Large text and tall rows.', theme: { ...DEFAULT_THEME, size: 16, density: 'roomy' } },
  plain: { label: 'Plain', about: 'No grid lines, grey accents, narrow text.', theme: { ...DEFAULT_THEME, font: 'narrow', palette: 'ink', lines: false } },
};

/** A whole, valid theme from anything (a saved one, a partial change, junk): unknown values fall back to the default. */
export function cleanTheme(t) {
  const x = t && typeof t === 'object' ? t : {};
  const size = Number(x.size);
  return {
    font: FONTS[x.font] ? x.font : DEFAULT_THEME.font,
    size: SIZES.includes(size) ? size : DEFAULT_THEME.size,
    density: DENSITIES[x.density] ? x.density : DEFAULT_THEME.density,
    palette: PALETTES[x.palette] ? x.palette : DEFAULT_THEME.palette,
    scheme: SCHEMES[x.scheme] ? x.scheme : DEFAULT_THEME.scheme,
    lines: x.lines === undefined ? DEFAULT_THEME.lines : !(x.lines === false || x.lines === 'false' || x.lines === 0 || x.lines === '0'),
  };
}

export const sameTheme = (a, b) => JSON.stringify(cleanTheme(a)) === JSON.stringify(cleanTheme(b));

/** The preset a theme is exactly, or null. */
export function presetOf(t) {
  const c = cleanTheme(t);
  return Object.keys(PRESETS).find((k) => sameTheme(PRESETS[k].theme, c)) || null;
}

/** The grid's measurements for a theme: the cells' font and the default row height, header sizes and column width. */
export function metrics(t) {
  const c = cleanTheme(t);
  const rowH = Math.round(c.size * DENSITIES[c.density].rows);
  return {
    size: c.size,
    family: FONTS[c.font].stack,
    font: `${c.size}px ${FONTS[c.font].stack}`,
    rowH,
    headH: rowH,
    headW: Math.round(c.size * 4),
    colW: Math.round(c.size * 7.7),
    lines: c.lines,
  };
}

const clamp = (v) => Math.max(0, Math.min(100, v));

/** hsl → #rrggbb. */
export function hsl(h, s, l) {
  s = clamp(s) / 100;
  l = clamp(l) / 100;
  const k = (n) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  const hex = (v) => Math.round(v * 255).toString(16).padStart(2, '0');
  return `#${hex(f(0))}${hex(f(8))}${hex(f(4))}`;
}

/**
 * The CSS variables a palette sets for a light or dark window (name → colour). The grid reads them back by name
 * (grid.js `palette()`), so every colour it draws with follows.
 */
export function colours(t, dark) {
  const c = cleanTheme(t);
  const p = PALETTES[c.palette];
  const [ah, as, al] = p.accent;
  const { hue: h, sat: s } = p;
  if (!dark) {
    const accent = hsl(ah, as, al);
    return {
      '--bg': hsl(h, s, 96),
      '--panel': hsl(h, s, 98),
      '--text': hsl(h, 10, 11),
      '--muted': hsl(h, 6, 42),
      '--border': hsl(h, s * 0.6, 86),
      '--accent': accent,
      '--grid-bg': '#ffffff',
      '--grid-line': c.lines ? hsl(h, s * 0.5, 90) : '#ffffff',
      '--grid-head': hsl(h, s * 0.7, 95),
      '--grid-head-text': hsl(h, 6, 42),
      '--grid-head-active': hsl(ah, Math.min(60, as), 92),
      '--grid-text': hsl(h, 10, 11),
      '--grid-error': '#c0392b',
      '--grid-select': `${accent}1f`,
    };
  }
  const accent = hsl(ah, Math.min(90, as + 10), Math.max(al, 70));
  return {
    '--bg': hsl(h, s * 0.5, 9),
    '--panel': hsl(h, s * 0.5, 12),
    '--text': hsl(h, 10, 91),
    '--muted': hsl(h, 6, 63),
    '--border': hsl(h, s * 0.4, 23),
    '--accent': accent,
    '--grid-bg': hsl(h, s * 0.4, 11),
    '--grid-line': c.lines ? hsl(h, s * 0.4, 19) : hsl(h, s * 0.4, 11),
    '--grid-head': hsl(h, s * 0.4, 14),
    '--grid-head-text': hsl(h, 6, 63),
    '--grid-head-active': hsl(ah, 30, 26),
    '--grid-text': hsl(h, 10, 91),
    '--grid-error': '#ff7b6b',
    '--grid-select': `${accent}29`,
  };
}

/** A few words saying what a theme is (for the assistant and the status line). */
export function describeTheme(t) {
  const c = cleanTheme(t);
  const preset = presetOf(c);
  const parts = [`${PALETTES[c.palette].label} palette`, FONTS[c.font].label.toLowerCase() + ' font', `${c.size} px`, DENSITIES[c.density].label.toLowerCase() + ' rows', c.scheme === 'auto' ? 'light or dark with the system' : c.scheme, c.lines ? '' : 'no grid lines'].filter(Boolean);
  return (preset ? `the ${PRESETS[preset].label} theme: ` : '') + parts.join(', ');
}
