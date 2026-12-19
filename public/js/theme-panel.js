// The theme in the page: applying one to the window and the grid, and the Theme ▾ panel that changes it (presets,
// then the font, text size, row density, palette, light/dark and grid lines). Every change goes through
// app.setTheme, one undo step each, and the theme is saved with the book.
import { el, popup, closePopup } from './panels.js';
import { FONTS, PALETTES, SIZES, DENSITIES, SCHEMES, PRESETS, cleanTheme, presetOf, metrics, colours, sameTheme } from './theme.js';

const dark = matchMedia('(prefers-color-scheme: dark)');

/** Whether a theme shows dark right now (auto = what the system says). */
export const isDark = (t) => (t.scheme === 'auto' ? dark.matches : t.scheme === 'dark');

/**
 * Puts a theme on the page: the palette's colours as CSS variables on <html> (the grid reads them back), the colour
 * scheme, and the cells' font for the in-place editor. Returns the grid's measurements for it (grid.setTheme).
 */
export function applyTheme(theme) {
  const t = cleanTheme(theme);
  const root = document.documentElement;
  root.dataset.scheme = isDark(t) ? 'dark' : 'light';
  for (const [name, value] of Object.entries(colours(t, isDark(t)))) root.style.setProperty(name, value);
  const m = metrics(t);
  root.style.setProperty('--cell-font', m.family);
  root.style.setProperty('--cell-size', m.size + 'px');
  return m;
}

/**
 * app = { theme() → the book's theme, setTheme(partial) → an error or null }.
 * Returns { menu(anchor) } and keeps an auto theme in step with the system's light/dark switch.
 */
export function setupTheme(app) {
  dark.addEventListener('change', () => { if (app.theme().scheme === 'auto') app.applyTheme(); });

  const change = (partial) => { const err = app.setTheme(partial); if (err) app.status(err); };

  /** A row of the panel: a label and a select. */
  function pick(label, value, options, onPick) {
    const sel = el('select', { class: 'theme-pick', 'aria-label': label, onchange: () => onPick(sel.value) },
      Object.entries(options).map(([k, v]) => el('option', { value: k, selected: k === value }, v)));
    return el('label', { class: 'theme-row' }, el('span', {}, label), sel);
  }

  /**
   * The panel under the Theme button; it redraws itself after each change so it always shows the book's theme.
   * `used` = the label of the select that was just changed, which keeps the keyboard.
   */
  function menu(anchor, used = null) {
    const t = app.theme();
    const current = presetOf(t);
    const presets = el('div', { class: 'theme-presets' }, Object.entries(PRESETS).map(([k, p]) => {
      const m = metrics(p.theme);
      const c = colours(p.theme, p.theme.scheme === 'dark' || (p.theme.scheme === 'auto' && dark.matches));
      return el('button', {
        type: 'button', class: 'theme-preset' + (k === current ? ' on' : ''), title: p.about,
        style: `--p-bg:${c['--bg']};--p-head:${c['--grid-head']};--p-accent:${c['--accent']};--p-text:${c['--text']};--p-line:${c['--grid-line']};font-family:${m.family}`,
        onclick: () => { change(p.theme); menu(anchor); },
      }, el('span', { class: 'theme-sample', 'aria-hidden': 'true' }, el('i'), el('i'), el('i'), el('b'), el('i'), el('i')), el('span', { class: 'theme-name' }, p.label));
    }));
    const swatches = el('div', { class: 'swatches palette-swatches' }, Object.entries(PALETTES).map(([k, p]) => {
      const c = colours({ ...t, palette: k }, isDark(t));
      return el('button', {
        type: 'button', class: 'sw' + (k === t.palette ? ' on' : ''), title: p.label, 'aria-label': p.label,
        style: `background: linear-gradient(135deg, ${c['--grid-head']} 50%, ${c['--accent']} 50%)`,
        onclick: () => { change({ palette: k }); menu(anchor); },
      });
    }));
    const fontOptions = Object.fromEntries(Object.entries(FONTS).map(([k, f]) => [k, f.label]));
    const items = [
      el('div', { class: 'menu-head' }, 'Theme'),
      presets,
      el('hr'),
      pick('Font', t.font, fontOptions, (v) => { change({ font: v }); menu(anchor, 'Font'); }),
      pick('Text size', String(t.size), Object.fromEntries(SIZES.map((n) => [String(n), n + ' px'])), (v) => { change({ size: Number(v) }); menu(anchor, 'Text size'); }),
      pick('Rows', t.density, Object.fromEntries(Object.entries(DENSITIES).map(([k, d]) => [k, d.label])), (v) => { change({ density: v }); menu(anchor, 'Rows'); }),
      pick('Appearance', t.scheme, SCHEMES, (v) => { change({ scheme: v }); menu(anchor, 'Appearance'); }),
      el('div', { class: 'menu-head' }, 'Colours'),
      swatches,
      el('label', { class: 'item' }, el('input', { type: 'checkbox', checked: t.lines, onchange: (e) => { change({ lines: e.target.checked }); menu(anchor); } }), 'Grid lines'),
      el('hr'),
      el('button', { type: 'button', class: 'item', disabled: sameTheme(t, PRESETS.paper.theme), onclick: () => { closePopup(); change(PRESETS.paper.theme); } }, 'Back to the default'),
      el('div', { class: 'menu-note' }, 'The theme is saved with this workbook. Cells keep their own sizes and colours.'),
    ];
    const box = popup(anchor, items, 'theme-menu');
    if (used) box.querySelector(`.theme-pick[aria-label="${used}"]`)?.focus({ preventScroll: true });
    return box;
  }

  return { menu };
}
