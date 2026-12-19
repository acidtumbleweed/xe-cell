// The grid: a canvas that draws only the cells in view, over a scroll area sized to the sheet, so
// scrolling is the browser's own and a million rows cost what one screen costs. Selection, keys,
// editing in place and column widths live here; the values come from the engine's Workbook.
import { colName, toText, isError, moveFormula, MAX_ROWS, MAX_COLS } from './engine/index.js';
import { Formats, formatValue } from './formats.js';
import { DEFAULT_THEME, metrics } from './theme.js';

const MIN_COL_W = 24;
const MIN_ROW_H = 16;
const MAX_SIZE = 2000; // a width or height someone types
const BTN_W = 16; // the filter / total button in a cell
const NONE = [];

/** Theme colours from CSS variables, read again when the colour scheme changes. */
function palette(el) {
  const s = getComputedStyle(el);
  const v = (name, dflt) => s.getPropertyValue(name).trim() || dflt;
  return {
    bg: v('--grid-bg', '#fff'),
    line: v('--grid-line', '#e3e1dc'),
    head: v('--grid-head', '#f3f1ec'),
    headText: v('--grid-head-text', '#6b675f'),
    headActive: v('--grid-head-active', '#dfe9f7'),
    text: v('--grid-text', '#1d1b18'),
    error: v('--grid-error', '#c0392b'),
    select: v('--grid-select', 'rgba(37, 99, 235, 0.12)'),
    accent: v('--accent', '#2563eb'),
  };
}

export class Grid {
  /**
   * @param {HTMLElement} host  an empty element the grid fills
   * @param {import('./engine/index.js').Workbook} book
   * @param {object} hooks  onSelect(), onCommit(entries) → error message or null, onStatus(text)
   */
  constructor(host, book, hooks = {}) {
    this.book = book;
    this.sheet = 0;
    this.hooks = hooks;
    this.formats = hooks.formats || new Formats(); // cell looks (formats.js)
    this.hidden = new Map(); // sheet → sorted rows a filter hides
    this.widths = new Map(); // sheet → Map(col → width)
    this.heights = new Map(); // sheet → Map(row → height)
    this.sel = { r: 0, c: 0, r2: 0, c2: 0 }; // active cell (r, c) and the other corner (r2, c2)
    this.editing = null; // { r, c, input }
    this.marks = []; // cells a formula being written names: { sheet, r1, c1, r2, c2, color }
    this.host = host;
    this.setTheme(metrics(DEFAULT_THEME), false);

    host.classList.add('grid');
    host.innerHTML = '';
    this.wrap = document.createElement('div');
    this.wrap.className = 'grid-scroll';
    this.wrap.tabIndex = 0;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'grid-canvas';
    this.spacer = document.createElement('div');
    this.spacer.className = 'grid-spacer';
    this.wrap.append(this.canvas, this.spacer);
    host.append(this.wrap);
    this.ctx = this.canvas.getContext('2d');
    this.colors = palette(host);

    this.wrap.addEventListener('scroll', () => this.draw(), { passive: true });
    this.wrap.addEventListener('mousedown', (e) => this.onMouseDown(e));
    this.wrap.addEventListener('dblclick', (e) => this.onDoubleClick(e));
    this.wrap.addEventListener('contextmenu', (e) => this.onContextMenu(e));
    this.wrap.addEventListener('mousemove', (e) => this.onHover(e));
    this.wrap.addEventListener('keydown', (e) => this.onKey(e));
    this.wrap.addEventListener('copy', (e) => this.onCopy(e));
    this.wrap.addEventListener('cut', (e) => { this.onCopy(e); this.clearSelection(); });
    this.wrap.addEventListener('paste', (e) => this.onPaste(e));
    new ResizeObserver(() => this.resize()).observe(this.wrap);
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { this.colors = palette(host); this.draw(); });
    this.resize();
  }

  /**
   * Takes the theme's measurements (theme.js `metrics`): the cells' font and default size, the default row height,
   * header sizes and column width; the colours are read again from the page's variables. Custom widths and heights
   * stay as they are (pixels).
   */
  setTheme(m, redraw = true) {
    this.rowH = m.rowH;
    this.headH = m.headH;
    this.headW = m.headW;
    this.colW = m.colW;
    this.font = m.font;
    this.base = { size: m.size, family: m.family }; // what a cell without a size of its own draws with
    if (!redraw) return;
    this.colors = palette(this.host);
    this.fitEditor();
    this.draw();
  }

  // ---- Geometry ----

  width(c) {
    const w = this.widths.get(this.sheet);
    return (w && w.get(c)) || this.colW;
  }

  height(r) {
    const h = this.heights.get(this.sheet);
    return (h && h.get(r)) || this.rowH;
  }

  /** The rows of this sheet with a height of their own, in order (few: people set them by hand). */
  customRows() {
    const h = this.heights.get(this.sheet);
    return h && h.size ? [...h.keys()].sort((a, b) => a - b) : NONE;
  }

  /** Widths and heights of every sheet as text (compared and restored by undo). */
  layoutState() {
    const pack = (m) => [...m].filter(([, v]) => v.size).map(([s, v]) => [s, [...v]]);
    return JSON.stringify({ w: pack(this.widths), h: pack(this.heights) });
  }

  setLayoutState(json) {
    const { w, h } = JSON.parse(json);
    this.widths = new Map(w.map(([s, v]) => [s, new Map(v)]));
    this.heights = new Map(h.map(([s, v]) => [s, new Map(v)]));
    this.draw();
  }

  /** Moves a sheet's column widths (axis 'col') or row heights ('row') with inserted (n > 0) or deleted (n < 0) ones at `at`. */
  shiftLayout(sheet, axis, at, n) {
    const maps = axis === 'row' ? this.heights : this.widths;
    const m = maps.get(sheet);
    if (!m) return;
    const out = new Map();
    for (const [k, v] of m) {
      if (k < at) out.set(k, v);
      else if (n > 0) out.set(k + n, v);
      else if (k >= at - n) out.set(k + n, v);
    }
    maps.set(sheet, out);
  }

  /** How many rows and columns the scroll area offers: what's used plus room to grow. */
  extent() {
    const used = this.book.usedArea(this.sheet);
    const rows = Math.min(MAX_ROWS, Math.max(1000, used.r2 + 200, this.sel.r + 50, this.sel.r2 + 50));
    const cols = Math.min(MAX_COLS, Math.max(52, used.c2 + 20, this.sel.c + 10, this.sel.c2 + 10));
    return { rows, cols };
  }

  /** Left edge of a column (sheet coordinates, after the row header). Custom widths are few, so this sums them. */
  colX(c) {
    let x = c * this.colW;
    const w = this.widths.get(this.sheet);
    if (w) for (const [k, v] of w) if (k < c) x += v - this.colW;
    return x;
  }

  /** The column at a sheet x (after the header). */
  colAt(x) {
    const w = this.widths.get(this.sheet);
    if (!w || !w.size) return Math.max(0, Math.floor(x / this.colW));
    let c = 0;
    let left = 0;
    // Jump over runs of default width, stepping only through the custom ones.
    const custom = [...w.keys()].sort((a, b) => a - b);
    for (const k of custom) {
      const runEnd = left + (k - c) * this.colW;
      if (x < runEnd) return c + Math.floor((x - left) / this.colW);
      left = runEnd;
      c = k;
      if (x < left + this.width(k)) return k;
      left += this.width(k);
      c = k + 1;
    }
    return c + Math.floor((x - left) / this.colW);
  }

  resize() {
    const dpr = window.devicePixelRatio || 1;
    const w = this.wrap.clientWidth;
    const h = this.wrap.clientHeight;
    this.view = { w, h };
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.canvas.style.width = w + 'px';
    this.canvas.style.height = h + 'px';
    this.canvas.style.marginBottom = -h + 'px';
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.draw();
  }

  // ---- Drawing ----

  /** Redraws what's in view (cheap: only visible cells are touched). */
  draw() {
    const { ctx, colors } = this;
    const { w, h } = this.view;
    const { rows, cols } = this.extent();
    this.spacer.style.width = this.headW + this.colX(cols) + 'px';
    this.spacer.style.height = this.headH + this.rowY(rows) + 'px';
    const sx = this.wrap.scrollLeft;
    const sy = this.wrap.scrollTop;
    // The rows in view, skipping the ones a filter hides.
    const list = [];
    for (let r = this.rowAt(sy), y = this.rowY(r); r < rows && y < sy + h - this.headH; r++) {
      if (this.isHidden(r)) continue;
      list.push(r);
      y += this.height(r);
    }
    const c0 = this.colAt(sx);
    let c1 = c0;
    while (c1 < cols - 1 && this.colX(c1 + 1) < sx + w - this.headW) c1++;
    const r0 = list[0] ?? 0;
    const r1 = list[list.length - 1] ?? 0;
    this.visible = { r0, r1, c0, c1 };

    ctx.fillStyle = colors.bg;
    ctx.fillRect(0, 0, w, h);
    ctx.font = this.font;
    ctx.textBaseline = 'middle';

    const xOf = (c) => this.headW + this.colX(c) - sx;
    const yOf = (r) => this.headH + this.rowY(r) - sy;
    const yEnd = (r) => yOf(r) + (this.isHidden(r) ? 0 : this.height(r));
    const sel = this.range();

    // Each visible cell's look: its own format, under the table and highlight layers (hooks.look).
    const fm = this.formats.sheet(this.sheet);
    const styles = this.formats.styles;
    const layer = this.hooks.look?.(this.sheet) || null;
    const ncols = c1 - c0 + 1;
    const looks = new Array(list.length * ncols);
    const plain = styles[0];
    let anyLook = false;
    list.forEach((r, i) => {
      for (let c = c0; c <= c1; c++) {
        let f = fm ? styles[fm.get(r * MAX_COLS + c) || 0] : plain;
        if (layer) f = layer(r, c, f);
        if (f !== plain) anyLook = true;
        looks[i * ncols + (c - c0)] = f;
      }
    });
    const lookAt = (i, c) => looks[i * ncols + (c - c0)];
    this.lookAt = (r, c) => {
      const i = list.indexOf(r);
      if (i >= 0 && c >= c0 && c <= c1) return lookAt(i, c);
      let f = fm ? styles[fm.get(r * MAX_COLS + c) || 0] : plain;
      return layer ? layer(r, c, f) : f;
    };

    // Cell backgrounds and data bars.
    if (anyLook) {
      list.forEach((r, i) => {
        const rh = this.height(r);
        for (let c = c0; c <= c1; c++) {
          const f = lookAt(i, c);
          if (f.fill) { ctx.fillStyle = f.fill; ctx.fillRect(xOf(c), yOf(r), this.width(c), rh); }
          if (f.bar) {
            ctx.globalAlpha = 0.55;
            ctx.fillStyle = f.bar.color;
            ctx.fillRect(xOf(c) + 2, yOf(r) + 4, Math.max(0, (this.width(c) - 4) * f.bar.pct), rh - 8);
            ctx.globalAlpha = 1;
          }
        }
      });
    }

    // Selection fill under the text.
    const fx = xOf(sel.c1);
    const fy = yOf(sel.r1);
    const fw = xOf(sel.c2 + 1) - fx;
    const fh = yEnd(sel.r2) - fy;
    if (sel.r1 !== sel.r2 || sel.c1 !== sel.c2) {
      ctx.fillStyle = colors.select;
      ctx.fillRect(fx, fy, fw, fh);
    }

    // Cells.
    for (let c = c0; c <= c1; c++) {
      const x = xOf(c);
      const cw = this.width(c);
      list.forEach((r, i) => {
        const v = this.book.value(this.sheet, r, c);
        if (v === null || v === '') return;
        this.drawValue(v, x, yOf(r), cw, lookAt(i, c), this.height(r));
      });
    }

    // Grid lines.
    ctx.strokeStyle = colors.line;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let c = c0; c <= c1 + 1; c++) {
      const x = Math.round(xOf(c)) + 0.5;
      ctx.moveTo(x, this.headH);
      ctx.lineTo(x, h);
    }
    for (const r of list) {
      const y = Math.round(yOf(r)) + 0.5;
      ctx.moveTo(this.headW, y);
      ctx.lineTo(w, y);
    }
    if (list.length) { const y = Math.round(yEnd(r1)) + 0.5; ctx.moveTo(this.headW, y); ctx.lineTo(w, y); }
    ctx.stroke();

    // Cell borders over the grid lines, then header buttons (filters, total pickers).
    if (anyLook) {
      ctx.lineWidth = 1;
      const line = (color, x1, y1, x2, y2) => {
        ctx.strokeStyle = color === 1 ? colors.text : color;
        ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      };
      list.forEach((r, i) => {
        const y = Math.round(yOf(r)) + 0.5;
        const y2 = Math.round(yEnd(r)) + 0.5;
        for (let c = c0; c <= c1; c++) {
          const f = lookAt(i, c);
          if (f.btn) this.drawButton(f.btn, xOf(c), yOf(r), this.width(c), this.height(r));
          if (f.corner) this.drawCorner(xOf(c + 1), yEnd(r));
          if (!(f.bt || f.br || f.bb || f.bl)) continue;
          const x = Math.round(xOf(c)) + 0.5;
          const x2 = Math.round(xOf(c + 1)) + 0.5;
          if (f.bt) line(f.bt, x - 0.5, y, x2 + 0.5, y);
          if (f.bb) line(f.bb, x - 0.5, y2, x2 + 0.5, y2);
          if (f.bl) line(f.bl, x, y - 0.5, x, y2 + 0.5);
          if (f.br) line(f.br, x2, y - 0.5, x2, y2 + 0.5);
        }
      });
    }

    // Selection border and the active cell.
    ctx.strokeStyle = colors.accent;
    ctx.lineWidth = 2;
    ctx.strokeRect(Math.round(fx) + 1, Math.round(fy) + 1, Math.round(fw) - 1, Math.round(fh) - 1);
    if ((sel.r1 !== sel.r2 || sel.c1 !== sel.c2) && !this.isHidden(this.sel.r)) {
      const ax = xOf(this.sel.c);
      const ay = yOf(this.sel.r);
      const af = this.lookAt(this.sel.r, this.sel.c);
      const ah = this.height(this.sel.r);
      ctx.fillStyle = af.fill || colors.bg;
      ctx.fillRect(ax + 2, ay + 2, this.width(this.sel.c) - 3, ah - 3);
      const v = this.book.value(this.sheet, this.sel.r, this.sel.c);
      if (v !== null && v !== '') this.drawValue(v, ax, ay, this.width(this.sel.c), af, ah);
      if (af.btn) this.drawButton(af.btn, ax, ay, this.width(this.sel.c), ah);
      if (af.corner) this.drawCorner(xOf(this.sel.c + 1), ay + ah);
    }
    // A table being resized by its corner: the outline it will have.
    if (this.tableDrag) {
      const d = this.tableDrag;
      ctx.strokeStyle = colors.accent;
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 3]);
      ctx.strokeRect(Math.round(xOf(d.c1)) + 1, Math.round(yOf(d.r1)) + 1, Math.round(xOf(d.c2 + 1) - xOf(d.c1)) - 1, Math.round(yEnd(d.r2) - yOf(d.r1)) - 1);
      ctx.setLineDash([]);
    }
    // The cells a formula being written refers to, in the formula bar's colours (whole columns and rows run
    // past the edges of the view).
    for (const m of this.marks) {
      if (m.sheet !== this.sheet) continue;
      const mr1 = Math.max(m.r1, r0);
      const mr2 = Math.min(m.r2, r1);
      const mc1 = Math.max(m.c1, c0);
      const mc2 = Math.min(m.c2, c1);
      if (mr1 > mr2 || mc1 > mc2) continue;
      let x = Math.round(xOf(mc1)) + 1;
      let y = Math.round(yOf(mr1)) + 1;
      let mw = Math.round(xOf(mc2 + 1) - xOf(mc1)) - 1;
      let mh = Math.round(yEnd(mr2) - yOf(mr1)) - 1;
      if (m.r1 < r0) { y -= 8; mh += 8; }
      if (m.r2 > r1) mh += 8;
      if (m.c1 < c0) { x -= 8; mw += 8; }
      if (m.c2 > c1) mw += 8;
      ctx.fillStyle = m.color + '22';
      ctx.fillRect(x, y, mw, mh);
      ctx.strokeStyle = m.color;
      ctx.lineWidth = 2;
      ctx.strokeRect(x, y, mw, mh);
    }
    // The fill handle in the corner.
    ctx.fillStyle = colors.accent;
    ctx.fillRect(Math.round(fx + fw) - 3, Math.round(fy + fh) - 3, 6, 6);

    // Headers on top (they stay put while the cells scroll).
    ctx.font = this.font;
    ctx.fillStyle = colors.head;
    ctx.fillRect(0, 0, w, this.headH);
    ctx.fillRect(0, 0, this.headW, h);
    ctx.fillStyle = colors.headActive;
    ctx.fillRect(Math.max(this.headW, fx), 0, Math.min(fw, w), this.headH);
    ctx.fillRect(0, Math.max(this.headH, fy), this.headW, Math.min(fh, h));
    ctx.textAlign = 'center';
    ctx.fillStyle = colors.headText;
    for (let c = c0; c <= c1; c++) ctx.fillText(colName(c), xOf(c) + this.width(c) / 2, this.headH / 2);
    // Row numbers next to filtered-out rows turn blue, as a hint that some are hidden.
    for (const r of list) {
      ctx.fillStyle = (r > 0 && this.isHidden(r - 1)) || this.isHidden(r + 1) ? colors.accent : colors.headText;
      ctx.fillText(String(r + 1), this.headW / 2, yOf(r) + this.height(r) / 2);
    }
    ctx.strokeStyle = colors.line;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let c = c0; c <= c1 + 1; c++) {
      const x = Math.round(xOf(c)) + 0.5;
      if (x > this.headW) { ctx.moveTo(x, 0); ctx.lineTo(x, this.headH); }
    }
    for (const r of list) {
      const y = Math.round(yOf(r)) + 0.5;
      if (y > this.headH) { ctx.moveTo(0, y); ctx.lineTo(this.headW, y); }
    }
    ctx.moveTo(0, this.headH + 0.5); ctx.lineTo(w, this.headH + 0.5);
    ctx.moveTo(this.headW + 0.5, 0); ctx.lineTo(this.headW + 0.5, h);
    ctx.stroke();
    ctx.fillStyle = colors.head;
    ctx.fillRect(0, 0, this.headW, this.headH);
    this.placeEditor();
  }

  /** The little button at the right of a cell: ▾ (menu), a funnel when filtered, ↑/↓ when sorted. */
  /** Opens the active cell's button (dropdown list, filter menu) as if it were clicked. */
  openCellButton() {
    const { r, c } = this.sel;
    if (!this.lookAt?.(r, c)?.btn) return;
    this.scrollTo(r, c);
    const rect = this.wrap.getBoundingClientRect();
    const right = rect.left + this.headW + this.colX(c + 1) - this.wrap.scrollLeft;
    const top = rect.top + this.headH + this.rowY(r) - this.wrap.scrollTop;
    this.hooks.onCellButton?.(r, c, { left: right - BTN_W - 3, top, bottom: top + this.height(r), right });
  }

  /** The mark at a table's bottom-right corner (drag it to resize the table): a small triangle. */
  drawCorner(right, bottom) {
    const { ctx, colors } = this;
    ctx.fillStyle = colors.accent;
    ctx.beginPath();
    ctx.moveTo(right - 1, bottom - 8);
    ctx.lineTo(right - 1, bottom - 1);
    ctx.lineTo(right - 8, bottom - 1);
    ctx.closePath();
    ctx.fill();
  }

  drawButton(kind, x, y, cw, rh = this.rowH) {
    const { ctx, colors } = this;
    const bx = x + cw - BTN_W - 2;
    ctx.fillStyle = colors.bg;
    ctx.strokeStyle = colors.line;
    ctx.lineWidth = 1;
    ctx.fillRect(bx, y + 3, BTN_W, rh - 6);
    ctx.strokeRect(Math.round(bx) + 0.5, Math.round(y + 3) + 0.5, BTN_W - 1, rh - 7);
    ctx.fillStyle = kind === 'menu' ? colors.headText : colors.accent;
    ctx.font = this.font;
    ctx.textAlign = 'center';
    const glyph = { menu: '▾', filter: '⧩', asc: '↑', desc: '↓' }[kind] || '▾';
    ctx.fillText(glyph, bx + BTN_W / 2, y + rh / 2 + 1);
  }

  // One value in its cell: numbers to the right, text to the left, TRUE/FALSE and errors centred.
  drawValue(v, x, y, cw, f = this.formats.styles[0], rh = this.rowH) {
    const { ctx, colors } = this;
    const s = f.nf || f.dp !== undefined ? formatValue(v, f) : isError(v) ? v.code : toText(v);
    let align = 'left';
    if (typeof v === 'number') align = 'right';
    else if (typeof v === 'boolean' || isError(v)) align = 'center';
    if (f.align) align = f.align;
    ctx.font = f === this.formats.styles[0] ? this.font : Formats.font(f, this.base);
    ctx.fillStyle = isError(v) ? colors.error : f.color || colors.text;
    const room = cw - (f.btn ? BTN_W + 4 : 0);
    ctx.save();
    ctx.beginPath();
    ctx.rect(x + 1, y, room - 2, rh);
    ctx.clip();
    let text = s;
    // A number too wide for its column shows ### rather than a misleading part of it.
    if (typeof v === 'number' && ctx.measureText(s).width > room - 8) text = '#'.repeat(Math.max(1, Math.floor((room - 8) / ctx.measureText('#').width)));
    ctx.textAlign = align;
    const tx = align === 'left' ? x + 4 : align === 'right' ? x + room - 4 : x + room / 2;
    const mid = y + rh / 2;
    ctx.fillText(text, tx, mid + 1);
    if (f.u || f.s) {
      const tw = ctx.measureText(text).width;
      const left = align === 'left' ? tx : align === 'right' ? tx - tw : tx - tw / 2;
      const size = f.size || this.base.size;
      ctx.fillRect(left, Math.round(f.s ? mid + 1 : mid + size / 2 + 1), tw, Math.max(1, Math.round(size / 13)));
      if (f.u && f.s) ctx.fillRect(left, Math.round(mid + size / 2 + 1), tw, 1);
    }
    ctx.restore();
  }

  // ---- Rows a filter hides (a sorted list per sheet; hidden rows take no space) ----

  /** Sets the hidden rows of a sheet (a sorted array of row numbers). */
  setHidden(sheet, rows) {
    if (rows.length) this.hidden.set(sheet, rows); else this.hidden.delete(sheet);
    if (sheet === this.sheet) {
      if (this.isHidden(this.sel.r)) this.sel = { r: this.stepRow(this.sel.r, 1), c: this.sel.c, r2: this.stepRow(this.sel.r, 1), c2: this.sel.c };
      this.draw();
    }
  }

  get hid() { return this.hidden.get(this.sheet) || NONE; }

  /** Whether a row of any sheet is hidden (for SUBTOTAL). */
  hiddenOn(sheet, r) {
    const a = this.hidden.get(sheet);
    if (!a) return false;
    let lo = 0;
    let hi = a.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] < r) lo = m + 1; else hi = m; }
    return a[lo] === r;
  }

  /** How many hidden rows lie above row r. */
  hiddenBefore(r) {
    const a = this.hid;
    let lo = 0;
    let hi = a.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] < r) lo = m + 1; else hi = m; }
    return lo;
  }

  isHidden(r) {
    const a = this.hid;
    if (!a.length) return false;
    const i = this.hiddenBefore(r);
    return a[i] === r;
  }

  /** Top of row r in sheet coordinates (below the header): the rows above it that show, at their heights. */
  rowY(r) {
    let y = (r - this.hiddenBefore(r)) * this.rowH;
    for (const k of this.customRows()) {
      if (k >= r) break;
      if (!this.isHidden(k)) y += this.height(k) - this.rowH;
    }
    return y;
  }

  /** The row at a sheet y: runs of default-height rows are jumped over, custom heights stepped through. */
  rowAt(y) {
    let left = 0; // where the current run of default-height rows starts
    let vis = 0; // the place of its first row among the rows that show
    for (const k of this.customRows()) {
      if (this.isHidden(k)) continue;
      const vk = k - this.hiddenBefore(k);
      const run = (vk - vis) * this.rowH;
      if (y < left + run) return this.nthVisible(vis + Math.floor((y - left) / this.rowH));
      left += run;
      if (y < left + this.height(k)) return k;
      left += this.height(k);
      vis = vk + 1;
    }
    return this.nthVisible(vis + Math.max(0, Math.floor((y - left) / this.rowH)));
  }

  /** The i-th row (from 0) among those no filter hides. */
  nthVisible(i) {
    let r = Math.max(0, i);
    for (const h of this.hid) { if (h <= r) r++; else break; }
    return Math.min(r, MAX_ROWS - 1);
  }

  /** The next row from r going dr (±1) that isn't hidden; r itself at the edge. */
  stepRow(r, dr) {
    let n = r + dr;
    while (n >= 0 && n < MAX_ROWS && this.isHidden(n)) n += dr;
    if (n < 0 || n >= MAX_ROWS) return this.isHidden(r) ? this.stepRow(r, -dr) : r;
    return n;
  }

  // ---- Selection ----

  /** The selected rectangle, corners in order. */
  range() {
    const s = this.sel;
    return { r1: Math.min(s.r, s.r2), c1: Math.min(s.c, s.c2), r2: Math.max(s.r, s.r2), c2: Math.max(s.c, s.c2) };
  }

  select(r, c, extend = false) {
    r = Math.max(0, Math.min(MAX_ROWS - 1, r));
    c = Math.max(0, Math.min(MAX_COLS - 1, c));
    if (!extend && this.isHidden(r)) r = this.stepRow(r, r >= this.sel.r ? 1 : -1);
    if (extend) { this.sel.r2 = r; this.sel.c2 = c; } else this.sel = { r, c, r2: r, c2: c };
    this.scrollTo(extend ? r : this.sel.r, extend ? c : this.sel.c);
    this.draw();
    this.hooks.onSelect?.();
  }

  /** Scrolls just enough to show a cell. */
  scrollTo(r, c) {
    const { w, h } = this.view;
    const x = this.colX(c);
    const y = this.rowY(r);
    const cw = this.width(c);
    if (x < this.wrap.scrollLeft) this.wrap.scrollLeft = x;
    else if (x + cw > this.wrap.scrollLeft + w - this.headW) this.wrap.scrollLeft = x + cw - (w - this.headW);
    const rh = this.height(r);
    if (y < this.wrap.scrollTop) this.wrap.scrollTop = y;
    else if (y + rh > this.wrap.scrollTop + h - this.headH) this.wrap.scrollTop = y + rh - (h - this.headH);
  }

  /** Where a mouse event lands: { r, c } (-1 in a header), a column edge (edge) or row edge (redge) to drag. */
  hit(e) {
    const rect = this.wrap.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const sx = x - this.headW + this.wrap.scrollLeft;
    const sy = y - this.headH + this.wrap.scrollTop;
    const r = y < this.headH ? -1 : this.rowAt(sy);
    const c = x < this.headW ? -1 : this.colAt(sx);
    let edge = -1;
    if (y < this.headH && c >= 0) {
      const right = this.colX(c + 1);
      const left = this.colX(c);
      if (Math.abs(sx - right) < 5) edge = c;
      else if (Math.abs(sx - left) < 5 && c > 0) edge = c - 1;
    }
    let redge = -1;
    if (x < this.headW && r >= 0) {
      const top = this.rowY(r);
      if (Math.abs(sy - (top + this.height(r))) < 4) redge = r;
      else if (Math.abs(sy - top) < 4 && r > 0) redge = this.stepRow(r, -1);
    }
    // A table's corner mark: the bottom-right 9 px of its last cell.
    let corner = false;
    if (r >= 0 && c >= 0 && this.lookAt?.(r, c)?.corner) {
      corner = sx > this.colX(c + 1) - 9 && sy > this.rowY(r) + this.height(r) - 9;
    }
    return { r, c, edge, redge, corner, x, y };
  }

  onHover(e) {
    if (this.dragging) return;
    const h = this.hit(e);
    this.wrap.style.cursor = h.edge >= 0 ? 'col-resize' : h.redge >= 0 ? 'row-resize' : h.corner ? 'nwse-resize' : '';
  }

  /** The right-click menu: the click picks what it's about (a cell outside the selection selects it first). */
  onContextMenu(e) {
    if (e.target !== this.wrap && e.target !== this.canvas) return;
    const h = this.hit(e);
    if (h.x > this.view.w || h.y > this.view.h) return;
    e.preventDefault();
    this.commitEdit();
    this.wrap.focus();
    const g = this.range();
    const wholeRows = g.c1 === 0 && g.c2 === MAX_COLS - 1;
    const wholeCols = g.r1 === 0 && g.r2 === MAX_ROWS - 1;
    let kind = 'cell';
    if (h.r < 0 && h.c < 0) {
      kind = 'all';
      this.sel = { r: 0, c: 0, r2: MAX_ROWS - 1, c2: MAX_COLS - 1 };
    } else if (h.r < 0) {
      kind = 'col';
      if (!(wholeCols && h.c >= g.c1 && h.c <= g.c2)) this.sel = { r: 0, c: h.c, r2: MAX_ROWS - 1, c2: h.c };
    } else if (h.c < 0) {
      kind = 'row';
      if (!(wholeRows && h.r >= g.r1 && h.r <= g.r2)) this.sel = { r: h.r, c: 0, r2: h.r, c2: MAX_COLS - 1 };
    } else if (h.r < g.r1 || h.r > g.r2 || h.c < g.c1 || h.c > g.c2) {
      this.sel = { r: h.r, c: h.c, r2: h.r, c2: h.c };
    }
    this.draw();
    this.hooks.onSelect?.();
    this.hooks.onMenu?.({ kind, r: h.r, c: h.c, x: e.clientX, y: e.clientY });
  }

  onMouseDown(e) {
    this.tabFrom = null;
    if (e.button !== 0 || e.target !== this.wrap && e.target !== this.canvas) return;
    const h = this.hit(e);
    // Clicks on the scrollbars land outside the drawn area.
    if (h.x > this.view.w || h.y > this.view.h) return;
    // Writing a formula and clicking a cell puts a reference to it in (dragging makes it a range); the editor keeps focus.
    if (this.editing && h.r >= 0 && h.c >= 0 && h.edge < 0 && h.redge < 0 && !h.corner && this.hooks.onPoint?.(h.r, h.c, h.r, h.c)) {
      e.preventDefault();
      return this.dragPoint(e, h.r, h.c);
    }
    this.commitEdit();
    e.preventDefault();
    this.wrap.focus();
    if (h.edge >= 0) return this.dragWidth(e, h.edge);
    if (h.redge >= 0) return this.dragHeight(e, h.redge);
    if (h.corner) return this.dragTable(e, h.r, h.c);
    // A cell's button (a table's filter arrow, a total picker).
    if (h.r >= 0 && h.c >= 0 && this.lookAt) {
      const f = this.lookAt(h.r, h.c);
      const right = this.headW + this.colX(h.c + 1) - this.wrap.scrollLeft;
      if (f.btn && h.x >= right - BTN_W - 3 && h.x <= right) {
        this.select(h.r, h.c);
        const rect = this.wrap.getBoundingClientRect();
        const top = rect.top + this.headH + this.rowY(h.r) - this.wrap.scrollTop;
        this.hooks.onCellButton?.(h.r, h.c, { left: rect.left + right - BTN_W - 3, top, bottom: top + this.height(h.r), right: rect.left + right });
        return;
      }
    }
    if (h.r < 0 && h.c < 0) {
      this.sel = { r: 0, c: 0, r2: MAX_ROWS - 1, c2: MAX_COLS - 1 };
    } else if (h.r < 0) {
      if (e.shiftKey) { this.sel.c2 = h.c; this.sel.r = 0; this.sel.r2 = MAX_ROWS - 1; } else this.sel = { r: 0, c: h.c, r2: MAX_ROWS - 1, c2: h.c };
    } else if (h.c < 0) {
      if (e.shiftKey) { this.sel.r2 = h.r; this.sel.c = 0; this.sel.c2 = MAX_COLS - 1; } else this.sel = { r: h.r, c: 0, r2: h.r, c2: MAX_COLS - 1 };
    } else {
      this.select(h.r, h.c, e.shiftKey);
    }
    this.draw();
    this.hooks.onSelect?.();
    // Drag to extend.
    const kind = h.r < 0 ? 'col' : h.c < 0 ? 'row' : 'cell';
    this.dragging = true;
    const move = (ev) => {
      const m = this.hit(ev);
      if (kind !== 'row' && m.c >= 0) this.sel.c2 = m.c;
      if (kind !== 'col' && m.r >= 0) this.sel.r2 = m.r;
      this.draw();
      this.hooks.onSelect?.();
    };
    const up = () => {
      this.dragging = false;
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  }

  /**
   * A change of widths or heights: hooks.onLayout(apply) runs it as an undo step (the app's transaction);
   * without the hook it's applied here.
   */
  layoutChange(apply) {
    if (this.hooks.onLayout) this.hooks.onLayout(apply); else apply();
  }

  dragWidth(e, c) {
    const start = e.clientX;
    const was = this.width(c);
    this.dragging = true;
    const move = (ev) => this.setWidth(c, Math.max(MIN_COL_W, was + ev.clientX - start));
    const up = () => {
      this.dragging = false;
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      const now = this.width(c);
      if (now === was) return;
      this.setWidth(c, was);
      this.layoutChange(() => this.setWidth(c, now));
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  }

  /** Dragging a table's corner mark: the outline follows the pointer, the table takes that size on release. */
  /** Dragging after a click put a reference into the formula being written: the reference grows into a range. */
  dragPoint(e, r0, c0) {
    this.dragging = true;
    const move = (ev) => {
      const m = this.hit(ev);
      if (m.r < 0 || m.c < 0) return;
      this.hooks.onPoint?.(Math.min(r0, m.r), Math.min(c0, m.c), Math.max(r0, m.r), Math.max(c0, m.c));
    };
    const up = () => {
      this.dragging = false;
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  }

  dragTable(e, r, c) {
    const t = this.hooks.onTableGrab?.(r, c);
    if (!t) return;
    this.dragging = true;
    this.tableDrag = { r1: t.r1, c1: t.c1, r2: t.r2, c2: t.c2 };
    const move = (ev) => {
      const m = this.hit(ev);
      if (m.r < 0 || m.c < 0) return;
      this.tableDrag.r2 = Math.max(t.least, m.r);
      this.tableDrag.c2 = Math.max(t.c1, m.c);
      this.draw();
    };
    const up = () => {
      this.dragging = false;
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      const d = this.tableDrag;
      this.tableDrag = null;
      this.draw();
      if (d.r2 !== t.r2 || d.c2 !== t.c2) this.hooks.onTableResize?.(r, c, { r1: d.r1, c1: d.c1, r2: d.r2, c2: d.c2 });
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  }

  dragHeight(e, r) {
    const start = e.clientY;
    const was = this.height(r);
    this.dragging = true;
    const move = (ev) => this.setHeight(r, Math.max(MIN_ROW_H, was + ev.clientY - start));
    const up = () => {
      this.dragging = false;
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      const now = this.height(r);
      if (now === was) return;
      this.setHeight(r, was);
      this.layoutChange(() => this.setHeight(r, now));
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  }

  setWidth(c, px) {
    if (!this.widths.has(this.sheet)) this.widths.set(this.sheet, new Map());
    const w = this.widths.get(this.sheet);
    px = Math.round(Math.max(MIN_COL_W, Math.min(MAX_SIZE, px)));
    if (px === this.colW) w.delete(c); else w.set(c, px);
    this.draw();
  }

  setHeight(r, px) {
    if (!this.heights.has(this.sheet)) this.heights.set(this.sheet, new Map());
    const h = this.heights.get(this.sheet);
    px = Math.round(Math.max(MIN_ROW_H, Math.min(MAX_SIZE, px)));
    if (px === this.rowH) h.delete(r); else h.set(r, px);
    this.draw();
  }

  onDoubleClick(e) {
    const h = this.hit(e);
    if (h.edge >= 0) return this.layoutChange(() => this.autoWidth(h.edge));
    if (h.redge >= 0) return this.layoutChange(() => this.autoHeight(h.redge));
    if (h.r >= 0 && h.c >= 0) this.startEdit(null);
  }

  /** Fits a column to its widest value (the first 5,000 rows). */
  autoWidth(c) {
    const { ctx } = this;
    let best = MIN_COL_W;
    const used = this.book.usedArea(this.sheet);
    const last = Math.min(used.r2, 5000);
    for (let r = 0; r <= last; r++) {
      const v = this.book.value(this.sheet, r, c);
      if (v === null || v === '') continue;
      const f = this.formats.get(this.sheet, r, c);
      ctx.font = f === this.formats.styles[0] ? this.font : Formats.font(f, this.base);
      best = Math.max(best, ctx.measureText(isError(v) ? v.code : formatValue(v, f)).width + 12);
    }
    this.setWidth(c, best);
  }

  /** Fits a row to the largest text size in it (the default height when nothing is bigger). */
  autoHeight(r) {
    let best = this.rowH;
    const used = this.book.usedArea(this.sheet);
    for (let c = 0; c <= used.c2; c++) {
      const size = this.formats.get(this.sheet, r, c).size || this.base.size;
      if (size > this.base.size) best = Math.max(best, Math.round(size * 1.5) + 6);
    }
    this.setHeight(r, best);
  }

  // ---- Keys ----

  onKey(e) {
    if (this.editing) return;
    const mod = e.ctrlKey || e.metaKey;
    const { r, c } = this.sel;
    const ext = e.shiftKey;
    const at = ext ? { r: this.sel.r2, c: this.sel.c2 } : { r, c };
    const page = Math.max(1, Math.floor((this.view.h - this.headH) / this.rowH) - 1);
    const jump = (dr, dc) => (mod ? this.edge(at.r, at.c, dr, dc) : { r: dr ? this.stepRow(at.r, dr) : at.r, c: at.c + dc });
    let to = null;
    if (e.altKey && e.key === 'ArrowDown') { e.preventDefault(); this.openCellButton(); return; }
    switch (e.key) {
      case 'ArrowUp': to = jump(-1, 0); break;
      case 'ArrowDown': to = jump(1, 0); break;
      case 'ArrowLeft': to = jump(0, -1); break;
      case 'ArrowRight': to = jump(0, 1); break;
      case 'PageUp': to = { r: at.r - page, c: at.c }; break;
      case 'PageDown': to = { r: at.r + page, c: at.c }; break;
      case 'Home': to = mod ? { r: 0, c: 0 } : { r: at.r, c: 0 }; break;
      case 'End': { const u = this.book.usedArea(this.sheet); to = mod ? { r: Math.max(0, u.r2), c: Math.max(0, u.c2) } : { r: at.r, c: Math.max(0, u.c2) }; break; }
      case 'Tab': e.preventDefault(); this.tab(r, c, e.shiftKey); return;
      case 'Enter': e.preventDefault(); this.enter(r, e.shiftKey); return;
      case 'F2': e.preventDefault(); this.startEdit(null); return;
      case 'Delete': case 'Backspace': e.preventDefault(); this.clearSelection(); return;
      case 'Escape': this.select(r, c); return;
      default:
        if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); this.sel = { r: 0, c: 0, r2: MAX_ROWS - 1, c2: MAX_COLS - 1 }; this.draw(); this.hooks.onSelect?.(); return; }
        if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); this.hooks.onUndo?.(e.shiftKey); return; }
        if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); this.hooks.onUndo?.(true); return; }
        if (mod && !e.shiftKey && ['b', 'i', 'u', '5'].includes(e.key.toLowerCase())) { e.preventDefault(); this.hooks.onFormat?.(e.key === '5' ? 's' : e.key.toLowerCase()); return; }
        if (mod && e.key.toLowerCase() === 't') { e.preventDefault(); this.hooks.onTable?.(); return; }
        if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); this.hooks.onFill?.('down'); return; }
        if (mod && e.key.toLowerCase() === 'r') { e.preventDefault(); this.hooks.onFill?.('right'); return; }
        if (mod && (e.key === '+' || e.key === '=')) { e.preventDefault(); this.hooks.onInsert?.(); return; }
        if (mod && e.key === '-') { e.preventDefault(); this.hooks.onDelete?.(); return; }
        // Typing a character starts editing with it (replacing what was there).
        if (e.key.length === 1 && !mod && !e.altKey) { e.preventDefault(); this.startEdit(e.key); }
        return;
    }
    e.preventDefault();
    this.select(to.r, to.c, ext);
  }

  /** Tab moves right (Shift: left) and remembers where a row of typing began; at a table's end it may add a row. */
  tab(r, c, back) {
    if (!back) {
      const to = this.hooks.onTab?.(r, c);
      if (to) { this.tabFrom = { r: to.r, c: to.c }; this.select(to.r, to.c); return; }
    }
    if (this.tabFrom?.r !== r) this.tabFrom = { r, c };
    this.select(r, c + (back ? -1 : 1));
    this.tabFrom = { r, c: this.tabFrom.c };
  }

  /** Enter moves down (Shift: up), back to the column a run of Tabs started in; the app may send it elsewhere (past a total row). */
  enter(r, up) {
    const c = this.tabFrom?.r === r ? this.tabFrom.c : this.sel.c;
    this.tabFrom = null;
    const to = up ? null : this.hooks.onEnter?.(r, c);
    if (to) { this.select(to.r, to.c); return; }
    this.select(r + (up ? -1 : 1), c);
  }

  /** Ctrl+arrow: the edge of the block of filled cells, or the next filled cell. */
  edge(r, c, dr, dc) {
    const filled = (rr, cc) => { const v = this.book.value(this.sheet, rr, cc); return v !== null && v !== ''; };
    const inside = (rr, cc) => rr >= 0 && cc >= 0 && rr < MAX_ROWS && cc < MAX_COLS;
    const used = this.book.usedArea(this.sheet);
    let rr = r + dr;
    let cc = c + dc;
    if (!inside(rr, cc)) return { r, c };
    if (filled(r, c) && filled(rr, cc)) {
      while (inside(rr + dr, cc + dc) && filled(rr + dr, cc + dc)) { rr += dr; cc += dc; }
      return { r: rr, c: cc };
    }
    while (inside(rr, cc) && !filled(rr, cc)) {
      // Past the used area there's nothing more: stop at the sheet's edge in that direction.
      if ((dr > 0 && rr > used.r2) || (dc > 0 && cc > used.c2)) return { r: dr > 0 ? MAX_ROWS - 1 : rr, c: dc > 0 ? MAX_COLS - 1 : cc };
      rr += dr; cc += dc;
    }
    return inside(rr, cc) ? { r: rr, c: cc } : { r: Math.max(0, Math.min(MAX_ROWS - 1, rr)), c: Math.max(0, Math.min(MAX_COLS - 1, cc)) };
  }

  // ---- Editing ----

  /** Opens the editor on the active cell: with `text` to start fresh, or null to edit what's there. */
  startEdit(text, { focus = true } = {}) {
    const { r, c } = this.sel;
    const input = document.createElement('input');
    input.className = 'grid-editor';
    input.spellcheck = false;
    input.value = text === null ? this.book.input(this.sheet, r, c) : text;
    this.editing = { r, c, input };
    this.wrap.parentElement.append(input);
    this.placeEditor();
    if (focus) {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); const at = this.commitEdit(); if (at) this.enter(at.r, e.shiftKey); }
      else if (e.key === 'Tab') { e.preventDefault(); const at = this.commitEdit(); if (at) this.tab(at.r, at.c, e.shiftKey); }
      else if (e.key === 'Escape') { e.preventDefault(); this.cancelEdit(); }
    });
    input.addEventListener('input', () => { this.fitEditor(); this.hooks.onEditing?.(input.value); });
    this.fitEditor();
    // Leaving for the formula bar keeps editing; leaving anywhere else saves.
    input.addEventListener('blur', (e) => {
      if (this.keepEditor || (e.relatedTarget && e.relatedTarget.dataset && 'keepsEdit' in e.relatedTarget.dataset)) return;
      if (this.editing && this.editing.input === input) this.commitEdit();
    });
    this.hooks.onEditing?.(input.value);
  }

  /** The editor grows with its text (to the right edge of the view), so a long formula stays in view while it's typed. */
  fitEditor() {
    if (!this.editing) return;
    const { c, input } = this.editing;
    this.ctx.font = this.font;
    const room = this.view.w - (this.headW + this.colX(c) - this.wrap.scrollLeft) - 4;
    input.style.width = Math.max(this.width(c) + 1, Math.min(room, Math.ceil(this.ctx.measureText(input.value).width) + 14)) + 'px';
  }

  placeEditor() {
    if (!this.editing) return;
    const { r, c, input } = this.editing;
    const x = this.headW + this.colX(c) - this.wrap.scrollLeft;
    const y = this.headH + this.rowY(r) - this.wrap.scrollTop;
    input.style.left = this.wrap.offsetLeft + x + 'px';
    input.style.top = this.wrap.offsetTop + y + 'px';
    input.style.minWidth = this.width(c) + 1 + 'px';
    input.style.height = this.height(r) + 1 + 'px';
  }

  /** The text being typed, so the formula bar can follow it (or set it). */
  get editText() { return this.editing ? this.editing.input.value : null; }
  set editText(v) { if (this.editing) { this.editing.input.value = v; this.fitEditor(); } }

  /** Saves what's in the editor. False (editor stays open) when the formula can't be read. */
  /**
   * Saves what's being typed. Returns false when it was refused, else where the typed cell is now: the app
   * may have moved the row (typing under a table's total row makes a data row of it, see typedMoved).
   */
  commitEdit() {
    if (!this.editing) return { r: this.sel.r, c: this.sel.c };
    const { r, c, input } = this.editing;
    this.moved = null;
    const error = this.hooks.onCommit?.([[this.sheet, r, c, input.value]]);
    if (error) {
      this.hooks.onStatus?.(error);
      input.focus();
      return false;
    }
    this.closeEditor();
    const m = this.moved;
    this.moved = null;
    if (m && m.sheet === this.sheet && m.from === r) { this.select(m.to, c); return { r: m.to, c }; }
    return { r, c };
  }

  /** The app says the row being typed moved from one row to another while saving: the cursor follows it. */
  typedMoved(sheet, from, to) { this.moved = { sheet, from, to }; }

  cancelEdit() {
    this.closeEditor();
    this.hooks.onSelect?.();
  }

  /** Outlines for the cells a formula names (the formula builder sets them while editing; closing the editor clears them). */
  setMarks(marks) {
    this.marks = marks;
    this.draw();
  }

  closeEditor() {
    if (!this.editing) return;
    const { input } = this.editing;
    this.editing = null;
    this.marks = [];
    input.remove();
    this.wrap.focus();
    this.draw();
  }

  clearSelection() {
    const g = this.range();
    const used = this.book.usedArea(this.sheet);
    const entries = [];
    for (let r = g.r1; r <= Math.min(g.r2, used.r2); r++) {
      for (let c = g.c1; c <= Math.min(g.c2, used.c2); c++) {
        if (this.book.input(this.sheet, r, c) !== '') entries.push([this.sheet, r, c, '']);
      }
    }
    if (entries.length) this.hooks.onCommit?.(entries);
  }

  // ---- Clipboard (tab-separated text, so it pastes into and from other spreadsheets) ----

  /** The selection as tab-separated text, remembering it for a paste back into the app. */
  copyText() {
    const g = this.range();
    const used = this.book.usedArea(this.sheet);
    const lines = [];
    for (let r = g.r1; r <= Math.min(g.r2, used.r2); r++) {
      if (this.isHidden(r)) continue; // only what a filter shows, like other spreadsheets
      const row = [];
      for (let c = g.c1; c <= Math.min(g.c2, used.c2); c++) row.push(this.book.input(this.sheet, r, c));
      lines.push(row.join('\t'));
    }
    const text = lines.join('\n');
    const looks = [];
    for (let r = g.r1; r <= Math.min(g.r2, Math.max(used.r2, g.r1)); r++) {
      for (let c = g.c1; c <= Math.min(g.c2, Math.max(used.c2, g.c1)); c++) looks.push(this.formats.idAt(this.sheet, r, c));
    }
    const width = Math.min(g.c2, Math.max(used.c2, g.c1)) - g.c1 + 1;
    // Pasting it here again moves its formulas and looks (not when a filter left rows out: they wouldn't line up).
    this.copied = this.hiddenBefore(g.r2 + 1) > this.hiddenBefore(g.r1) ? null : { text, r: g.r1, c: g.c1, looks, width };
    this.hooks.onStatus?.('Copied ' + (g.r2 - g.r1 + 1) * (g.c2 - g.c1 + 1) + ' cells.');
    return text;
  }

  onCopy(e) {
    if (this.editing) return;
    e.clipboardData.setData('text/plain', this.copyText());
    e.preventDefault();
  }

  /** Copy from a menu: the system clipboard when the page may write it, and the app's own copy either way. */
  async copy() {
    const text = this.copyText();
    try { await navigator.clipboard.writeText(text); } catch { /* the app's own copy still pastes here */ }
  }

  async cut() {
    await this.copy();
    this.clearSelection();
  }

  /** Paste from a menu: the system clipboard when the page may read it, else what was copied in the app. */
  async paste() {
    let text = '';
    // A page that may not read the clipboard is refused at once, or asked and left waiting: don't wait long.
    const wait = new Promise((done) => setTimeout(() => done(''), 600));
    try { text = await Promise.race([navigator.clipboard.readText().catch(() => ''), wait]); } catch { text = ''; }
    if (!text && this.copied) text = this.copied.text;
    if (!text) { this.hooks.onStatus?.('Nothing to paste here: press Ctrl+V to paste from another app.'); return; }
    this.pasteText(text);
  }

  onPaste(e) {
    if (this.editing) return;
    const text = e.clipboardData.getData('text/plain');
    if (!text) return;
    e.preventDefault();
    this.pasteText(text);
  }

  /** Writes tab-separated text at the selection's top left (formulas copied in the app move with it). */
  pasteText(text) {
    const rows = text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n').map((l) => l.split('\t'));
    const { r1, c1 } = this.range();
    const entries = [];
    const own = this.copied && this.copied.text === text.replace(/\r\n?/g, '\n').replace(/\n$/, '');
    const move = (v) => { if (!own) return v; try { return moveFormula(v, r1 - this.copied.r, c1 - this.copied.c); } catch { return v; } };
    rows.forEach((row, i) => row.forEach((v, j) => entries.push([this.sheet, r1 + i, c1 + j, move(v)])));
    const error = this.hooks.onCommit?.(entries);
    if (!error && own && this.copied.looks.some(Boolean)) {
      const { looks, width } = this.copied;
      const g = { r1, c1, r2: r1 + looks.length / width - 1, c2: c1 + width - 1 };
      this.hooks.onFormatCells?.(g, (f, r, c) => this.formats.styles[looks[(r - r1) * width + (c - c1)]]);
    }
    if (error) this.hooks.onStatus?.(error);
    else this.sel = { r: r1, c: c1, r2: r1 + rows.length - 1, c2: c1 + Math.max(...rows.map((x) => x.length)) - 1 };
    this.draw();
  }

  /** Shows another sheet. */
  showSheet(id) {
    this.commitEdit();
    this.sheet = id;
    this.sel = { r: 0, c: 0, r2: 0, c2: 0 };
    this.wrap.scrollTop = 0;
    this.wrap.scrollLeft = 0;
    this.draw();
    this.hooks.onSelect?.();
  }

  focus() { this.wrap.focus(); }
}
