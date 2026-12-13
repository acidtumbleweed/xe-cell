// Cell addresses: column letters, A1 text, and the one number that keys a cell everywhere.

export const MAX_ROWS = 1048576; // 2^20, like Excel
export const MAX_COLS = 16384; // 2^14 (A to XFD)

/** 0 → "A", 25 → "Z", 26 → "AA". */
export function colName(c) {
  let s = '';
  let n = c + 1;
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** "A" → 0, "aa" → 26; -1 when it isn't column letters within the sheet. */
export function colIndex(name) {
  let n = 0;
  const s = name.toUpperCase();
  if (!/^[A-Z]{1,3}$/.test(s)) return -1;
  for (let i = 0; i < s.length; i++) n = n * 26 + (s.charCodeAt(i) - 64);
  return n - 1 < MAX_COLS ? n - 1 : -1;
}

/** Row and column (from 0) as "B3". */
export const a1 = (r, c) => colName(c) + (r + 1);

/** "B3" or "$B$3" → { r, c, absR, absC }, or null. */
export function parseA1(text) {
  const m = /^(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})$/.exec(text);
  if (!m) return null;
  const c = colIndex(m[2]);
  const r = Number(m[4]) - 1;
  if (c < 0 || r < 0 || r >= MAX_ROWS) return null;
  return { r, c, absC: m[1] === '$', absR: m[3] === '$' };
}

/** "A1:C9" (either corner first) → { r1, c1, r2, c2 } with r1 ≤ r2, c1 ≤ c2; a single cell works too. */
export function parseRange(text) {
  const [a, b = a] = text.split(':');
  const p = parseA1(a);
  const q = parseA1(b);
  if (!p || !q) return null;
  return { r1: Math.min(p.r, q.r), c1: Math.min(p.c, q.c), r2: Math.max(p.r, q.r), c2: Math.max(p.c, q.c) };
}

// One number per cell across the workbook: sheet, row and column packed (fits a double exactly).
const ROW_MUL = MAX_COLS;
const SHEET_MUL = MAX_ROWS * MAX_COLS;
export const keyOf = (sheet, r, c) => sheet * SHEET_MUL + r * ROW_MUL + c;
export const sheetOfKey = (k) => Math.floor(k / SHEET_MUL);
export const rowOfKey = (k) => Math.floor((k % SHEET_MUL) / ROW_MUL);
export const colOfKey = (k) => k % ROW_MUL;
