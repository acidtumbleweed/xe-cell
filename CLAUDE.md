# xe-cell: notes for Claude

A spreadsheet app on phpxe-desktop (an Excel alternative). PHP 8.2+ for files, storage and the desktop; the
calculation engine, the grid and macros are plain ES modules in public/js (no build step, no packages).
Macros will be JavaScript run in a Web Worker with only an `xe` API (never PHP: a macro in a shared file
must not reach the disk).

- **Engine** (`public/js/engine/`, `index.js` exports it): `values.js` (number/text/bool/null/CellError,
  coercion, `compare`, `parseInput` for typed text), `address.js` (A1, columns, one number key per cell:
  `keyOf(sheet, r, c)`), `parser.js` (text → tree, `FormulaError` with `at`), `compile.js` (tree → closures,
  `Range`, `shapeOf`), `functions.js` (`FUNCTIONS`: { fn, lazy?, volatile? }), `workbook.js`.
- **Performance is the point.** Columns store numbers in Float64Arrays (`Column`); formulas of the same
  *shape* (`shapeOf`: references relative to their cell) share one compiled template, which reads the cell
  it runs for from `book.curR/curC`; recalculation only runs what a change reaches (`recalc`: dependents via
  `cellDeps` (a number, or a Set when shared) and `rangeDeps` per column, Kahn's order, leftovers = #CIRC!).
  Functions that walk ranges use `eachFilled` or `clamped()` so A:A costs the used rows, never 1M.
  Rerun `node benchmarks/engine.mjs` after changing the engine and update README's numbers.
- A new function = an entry in `FUNCTIONS` (lazy when it may skip arguments, volatile when it changes by
  itself) + a test. Errors are values (`ERR.*`) that flow on; a function never throws for bad input.
- Tests (keep green): `node tests/engine.test.mjs` and `node tests/formats.test.mjs`.
- **Grid** (`public/js/grid.js`: canvas, selection, keys, editor, clipboard) + `public/js/app.js` (undo, formula
  bar, tabs, autosave: debounced, and on `pagehide`). Formats = `public/js/formats.js` (interned looks per
  cell, `apply` returns undo changes; a new format field = `KEYS` + drawing in `Grid.draw/drawValue` + the toolbar).
  pages/ changed = rebuild: `vendor/bin/phpxe build pages build --config=phpxe.json --format=php`. Browser check:
  `php -S 127.0.0.1:8200 -t public public/index.php` + Playwright.
