# xe-cell backlog

What's left before a release, in the order it came up. Tick items off as they ship.

- [x] **Right-click menu.** A context menu on cells, rows and columns: copy, cut, paste, insert and delete rows and
  columns, resize them. Today columns and rows can't be deleted or resized at all. *(Shipped: the menu, Ctrl++ /
  Ctrl+−, row heights with drag and dialogs, everything moving along with inserted/deleted rows and columns.)*
- [x] **File menu.** Open, save, save as, close, recent files. *(Shipped: File ▾ with New, Open…, Recent, Save, Save as…,
  Export the sheet as CSV…, Close; `.cells` files (and CSV in; the older `.xecell` still opens), the OS dialogs in the desktop
  app, double-clicking a `.cells` file opens it, the title shows the file and a `*` for unsaved changes, leaving a changed book asks.)*
- [x] **Growing tables.** Typing into the row directly under a table and pressing Enter adds that row to the table and
  styles it (same for the column beside it). Table tools to resize a table by hand. *(Shipped: typing under a total
  row too (the total row moves down and the cursor follows), Tab from the last cell adds a row, Enter from the last
  row lands under the table, Resize the table… in the table menu, a drag handle at the table's corner.)*
- [x] **Formula builder.** Help writing formulas: nesting shown clearly, the formula text highlighted and formatted
  as it's typed, arguments explained. *(Shipped: the formula bar colours functions, strings, matching brackets and
  each reference in the colour of its outline on the grid; typing a name lists functions to finish it (↑ ↓, Tab or
  Enter); inside a call the arguments are shown with the one being typed marked and a line about the function;
  clicking or dragging cells puts references in; a formula with calls inside calls is laid out nested under the cell;
  the fx button opens a searchable picker of every function by category.)*
- [x] **xe-agent.** Switch the assistant on and let it do everything a person can do in a sheet: read, write, build
  formulas and tables, format. *(Shipped: 💬 Ask / Ctrl+K opens a drawer beside the grid; asks go through xe-agent
  with the sheet on show, the tables, the selection and the function list; the assistant can read other cells first,
  then its changes run in the page through the same code as the buttons (cells and formulas, formats, tables, rows
  and columns, sheets, sizes, highlight rules, dropdowns), each an undo step, with an Undo for the whole reply.)*
- [x] **`.cells` files and a theme per workbook.** The main file type is `.cells`; each document has a theme (font, text size,
  row density, colour palette, light/dark, grid lines) with presets, saved in the file. *(Shipped: Theme ▾ on the ribbon,
  seven presets, eight palettes, eight system font families, sizes 11–18 with the grid scaling along, undoable, and a
  `theme` action for the assistant.)*
