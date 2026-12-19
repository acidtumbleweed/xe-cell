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
- Tests (keep green): `php tests/run.php` (= `composer test`: every `tests/*.test.mjs` with node, every `tests/*.test.php`
  with PHP; what xe-deploy and the phpxe update run), or one suite: `node tests/engine.test.mjs`, `node tests/formats.test.mjs`, `node tests/tables.test.mjs`,
  `node tests/shift.test.mjs`, `node tests/csv.test.mjs`, `node tests/formula.test.mjs`, `node tests/theme.test.mjs`,
  `php tests/files.test.php`,
  `php tests/assistant.test.php`.
- **Releases** go through xe-deploy (never tag by hand): a `v*` tag runs `.github/workflows/release.yml` → `bin/release.sh`
  (bundled, fetched and system files, signed with the repository secret `PHPXE_SIGNING_KEY`; code packed: `build.protect`
  = pack in phpxe-desktop.json, which leaves out `bin/`, `docs/`, `tests/`, `pages/`, `benchmarks/`; the packed app runs from
  `phar://`, so never `glob()`/`realpath()` the code). phpxe releases arrive as pull requests from `.github/workflows/
  phpxe-update.yml`, merged when `composer test` passes. Listed on xe-market (`market/apps.json`); screenshots in
  `docs/screenshots/` (1200×760 at 2×, Playwright against the dev server with `/api/assistant` stubbed).
  The icon's source is `icon.svg` (a sheet: light cells, the header row and the active cell with its fill handle in green, on
  the family's dark rounded square); `icon.png` (512) is that SVG rendered (Chromium via Playwright, or any SVG renderer).
- **Files** = `src/Files.php` (`/api/file/recent|open|save|forget` in public/index.php; POSTs need header
  `X-Xe-Cell: 1` and a loopback Host; `Handle()` routes; dialogs through `Phpxe\Desktop\Desktop` only when
  `IsDesktop()`, else open/save take a path the page already has; `Check()` = absolute, `.cells`/`.csv` only (`OLDER`:
  `.xecell` reads as kind `cells` and saves back under its name; new files get `.cells`),
  `WriteAtomic`; the recent list in `recent.json` in `Desktop::DataDir()` or storage/) + `public/js/files.js`
  (`setupFiles(app)`: the File ▾ menu, Ctrl+O/S/Shift+S, dirty = `app.undoTop() !== savedTop`, the title, the
  current file in localStorage `xe-cell-file` beside the autosaved book; `?open=<path>` at start = manifest
  `install.openUrl`; a browser without `window.phpxe` picks files with `<input type=file>` and downloads saves) +
  `public/js/csv.js` (`parseCsv/toCsv/sniffSeparator`). A new file = `loadBook(data|null)` in app.js (`resetBook`:
  `book.reset()`, `formats.reset()`, tables/rules/lists cleared, grid sizes and history dropped, then `restore`).
  The `.cells` format IS `snapshot()` (version 4 = 3 + `theme`): changing it means reading older versions in `restore`.
- **Theme** = `public/js/theme.js` (pure, tested: `FONTS`, `PALETTES` (hue/sat + an hsl accent → `colours(theme, dark)` =
  every CSS variable the grid reads), `SIZES`, `DENSITIES`, `SCHEMES`, `PRESETS`, `cleanTheme` (anything → a whole valid
  theme), `metrics` (font, default row height/headers/column width: the default theme = the old constants 24/52/100))
  + `public/js/theme-panel.js` (`applyTheme` sets the variables, `data-scheme` and `--cell-font/--cell-size` on `<html>`;
  `setupTheme(app)` = the Theme ▾ panel). app.js holds `theme`, saves it in `snapshot()`, `tx.theme(partial)` in
  `transact` (compared as JSON → `step.theme`), `setTheme`/`applyBookTheme` (→ `grid.setTheme(metrics)`: the grid's
  `rowH/headH/headW/colW/font/base` are per instance, never constants; `Formats.font(f, base)`). Dark = `:root[data-scheme=
  "dark"]` in app.css (the layout's head script sets it before the first paint), never the media query alone. A cell's
  `size` is absolute (`clean` keeps 13): no size = the theme's. The assistant's `theme` action takes the same fields.
  Test: `node tests/theme.test.mjs`.
- **Formula builder** = `public/js/formula-text.js` (pure, tested: `scan` = tolerant tokens covering every character
  with bracket depths and `unmatched`; `callAt` = the innermost call and argument at the caret; `wordAt`/`suggest` =
  a half-typed name; `canPointAt` = whether a clicked cell may go in at the caret; `refsIn`; `prettyFormula` = the
  nested layout, `nested` when calls sit inside calls) + `public/js/engine/help.js` (`HELP`: every function's
  category, argument names and one line; a test checks it against `FUNCTIONS` both ways: **a new function needs an
  entry**) + `public/js/formula.js` (`setupFormulaHelp`: a coloured `<pre>` behind the bar's transparent text, the
  `.formula-panel` under the edited cell (suggestions, argument help, structure), `grid.setMarks` outlines in
  `--ref0..5`, the grid's `onPoint` hook (click/drag = a reference at the caret; `grid.dragPoint`), the fx picker).
  The app calls `refresh()` from `showActive`, `onEditing` and the bar's input. Test: `node tests/formula.test.mjs`.
- **Assistant** = `src/Assistant.php` (`/api/assistant`: GET = `State()` (is xe-agent there, allowed/pending/blocked/off),
  POST = `Ask(prompt, history, context, steps)`; the POST guard is the one `/api/file` has) + `lib/XeAgent.php` (an
  identical copy of xe-agent's `client/XeAgent.php`: keep it identical) + `src/AiError.php` (XeAgentError → status +
  message) + `public/js/assistant.js` (`setupAssistant(app)`: the drawer, `context()`, the `DO` handlers, the ask loop).
  **The workbook lives in the page**, so the PHP only talks to xe-agent: the page sends the state (the sheet on show's
  rows as typed + what formulas show, tables, selection, the function list), the answer is `{reply, actions}`
  (`Schema()`: every property required, options as name/value pairs → `Clean()` turns them into a map) and the page
  carries the actions out through the same functions as the buttons (`commit`, `transact`, `shiftSheet`, `resizeTable`,
  `writeTotals`…), each one an undo step (`turn.undo` = depth + count; the Undo button steps back while nothing else
  happened). A `read` action = a look-up round: the page answers it and asks again with `steps` (≤ `MAX_STEPS`).
  `System()` is byte-stable (cached by xe-agent); per-request facts go in the user message, the function list comes
  from the page. A new ability = a type in `READS`/`CHANGES` + its line in `System()` + a `DO` handler (throw
  `UserError` for anything wrong: it's listed as ✗ and the rest still run). Test: `php tests/assistant.test.php`.
- **Grid** (`public/js/grid.js`: canvas, selection, keys, editor, clipboard) + `public/js/app.js` (undo, formula
  bar, tabs, autosave: debounced, and on `pagehide`). Formats = `public/js/formats.js` (interned looks per
  cell, `apply` returns undo changes; a new format field = `KEYS` + drawing in `Grid.draw/drawValue` + the toolbar).
  Column widths and row heights = `grid.widths`/`grid.heights` (sheet → Map; `rowY/rowAt` add custom heights over
  the hidden-row arithmetic, so never assume row y = r × ROW_H); `grid.layoutState()` is compared in `transact`
  (`step.layout`), and drags/dialogs change sizes through `hooks.onLayout(apply)` so they're undoable.
  pages/ changed = rebuild: `vendor/bin/phpxe build pages build --config=phpxe.json --format=php`. Browser check:
  `php -S 127.0.0.1:8200 -t public public/index.php` + Playwright.
- **Right-click menu** = `grid.onContextMenu` → `hooks.onMenu({ kind: cell|row|col|all, x, y })` → `contextMenu()` in
  app.js (a `popup` at the point). **Inserting/deleting rows and columns** = `shiftSheet(axis, at, n)` (app.js): a
  `shiftPlan` (`public/js/shift.js`: every cell from `at` moves, every formula on every sheet goes through
  `shiftRefs` in parser.js, deleted → `#REF!`), `shiftTable` (filters/totals/sort keyed by column stay with their
  column; a deleted header row removes the table), `shiftRect` for rules and lists, `Formats.shift` (via
  `tx.shiftLooks`), `grid.shiftLayout`. Menu copy/paste use `grid.copy/cut/paste` (the system clipboard when the
  page may use it, else the app's own `copied`; the read waits at most 600 ms).
- **Every change goes through `transact(fn)`** in app.js (`tx.cells`, `tx.looks`; tables and rules are
  compared as JSON before/after): one undo step, and a thrown `UserError`/`FormulaError` puts everything back.
  `commit()` = typed/pasted cells + `autoFormat` (values.js `inputKind`) + `growTables`.
- **Tables** = `public/js/tables.js` (plain data + plans: `sortPlan`, `hiddenRows`, `totalCells`, `carryFormulas`);
  menus in `panels.js`. Filters hide rows: `grid.setHidden(sheet, sortedRows)` (`rowY/rowAt/stepRow` skip them;
  never assume row y = r × ROW_H) and `book.rowHidden` for `SUBTOTAL`. `refilter()` runs when tables change.
  **Growing** (app.js): `growTables` in `commit` (a row typed under a total row: the typed cells move up into
  its place via `newRowCells` + `grid.typedMoved`, so `commitEdit` returns the new position and Tab/Enter carry
  on from there; `hooks.onEnter` = `enterIn` skips a total row), `hooks.onTab` = `tabIn` → `addTableRow` (Tab
  from the last data cell), `resizeTable(t, g)` (the Resize dialog `askTableSize` in the table menu, and the
  corner mark: the look layer sets `corner` on the bottom-right cell, `grid.dragTable` → `hooks.onTableGrab/
  onTableResize`); the header row never moves, filters/totals/sort are remapped by column, `headerFixes` names
  new columns, `writeTotals` rewrites the total row.
- **Table references** (`Table1[Price]`, `[@Qty]`): the parser makes `table` nodes; `book.resolveTables` turns
  them into ranges just before compiling (`[@Col]` = relative row, so a calculated column shares one template),
  from `book.tableLookup` (app.js). Formulas using them are in `book.tableFormulas`; `book.refreshTables()`
  recompiles them when tables or headers change. Renames go through `renameTableRefs` (app.js `rewriteTableRefs`).
- **Dropdown lists** = `public/js/lists.js` (`Lists` saved with the book and compared in `transact` like rules;
  `choices()` evaluates the source with `book.evaluateText`, which runs a formula that lives in no cell and may
  return a Range). The look layer gives the active list cell `btn: 'list'`; `checkLists` in `commit` enforces strict ones.
- **Sheet renames** = `tx.renameSheet(id, name)` (app.js): `book.renameSheet` checks the name, returns the formula
  rewrites (`renameSheetRefs`) for `tx.cells`, recompiles formulas that already named the new name (clears the
  template cache); `step.sheet` = [id, old, new] is undone before the cells.
- **Sheet ids never change**: `book.sheets` is by id (a deleted sheet stays, `deleted`), `book.order` = the tabs. Loop over
  `book.order` for what's shown. `tx.addSheet/deleteSheet/moveSheet`; `book.sheetState()` is compared in `transact` and
  restored before cells on undo. Saving writes only `order`'s sheets and renumbers `sheet` on tables, rules and lists.
- **Highlight rules** = `public/js/cond.js` (`Rules.lookFor`, stats cached per `version`, bumped on cell changes).
  The grid asks `hooks.look(sheet)` per draw: table look under the cell's own format, rules on top (`bar`, `btn` keys).
- Number formats: `formats.js` `NUMBER_FORMATS`/`formatValue` (`nf`, `dp`, `sym`); filters match the shown text.
