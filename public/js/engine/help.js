// What each function is for, for the formula builder: its arguments (optional ones in brackets) and one line about it.
// Keep it in step with FUNCTIONS (a test checks both ways).

export const CATEGORIES = {
  math: 'Maths',
  stats: 'Statistics',
  logic: 'Logic',
  info: 'Information',
  text: 'Text',
  lookup: 'Lookup and reference',
  date: 'Date and time',
};

/** name → { cat, args: [names], about } */
export const HELP = {
  SUM: { cat: 'math', args: ['number1', '[number2, …]'], about: 'Adds up numbers and the numbers in ranges.' },
  PRODUCT: { cat: 'math', args: ['number1', '[number2, …]'], about: 'Multiplies numbers together.' },
  SUMPRODUCT: { cat: 'math', args: ['range1', 'range2', '[range3, …]'], about: 'Multiplies matching cells of equal-sized ranges and adds the products.' },
  SUMIF: { cat: 'math', args: ['range', 'criteria', '[sum_range]'], about: 'Adds the cells that meet a condition (">10", "Apples", "<>0").' },
  SUMIFS: { cat: 'math', args: ['sum_range', 'criteria_range1', 'criteria1', '[criteria_range2, criteria2, …]'], about: 'Adds the cells that meet every condition.' },
  SUBTOTAL: { cat: 'math', args: ['function_code', 'range1', '[range2, …]'], about: 'A total that skips rows a filter hides: 9 = SUM, 1 = AVERAGE, 2 = COUNT, 3 = COUNTA, 4 = MAX, 5 = MIN (101–111 also skip rows hidden by hand).' },
  ABS: { cat: 'math', args: ['number'], about: 'The number without its sign.' },
  SIGN: { cat: 'math', args: ['number'], about: '1 for a positive number, −1 for a negative one, 0 for zero.' },
  INT: { cat: 'math', args: ['number'], about: 'Rounds down to the nearest whole number.' },
  SQRT: { cat: 'math', args: ['number'], about: 'The square root.' },
  POWER: { cat: 'math', args: ['number', 'power'], about: 'A number raised to a power (the same as number^power).' },
  MOD: { cat: 'math', args: ['number', 'divisor'], about: 'The remainder after dividing (with the divisor’s sign).' },
  ROUND: { cat: 'math', args: ['number', '[digits]'], about: 'Rounds to a number of decimal places (negative digits round to tens, hundreds…).' },
  ROUNDUP: { cat: 'math', args: ['number', '[digits]'], about: 'Rounds away from zero.' },
  ROUNDDOWN: { cat: 'math', args: ['number', '[digits]'], about: 'Rounds towards zero.' },
  PI: { cat: 'math', args: [], about: 'The number π (3.14159…).' },
  RAND: { cat: 'math', args: [], about: 'A random number from 0 up to 1, new on every recalculation.' },
  RANDBETWEEN: { cat: 'math', args: ['bottom', 'top'], about: 'A random whole number between two numbers (both included).' },

  MIN: { cat: 'stats', args: ['number1', '[number2, …]'], about: 'The smallest number.' },
  MAX: { cat: 'stats', args: ['number1', '[number2, …]'], about: 'The largest number.' },
  COUNT: { cat: 'stats', args: ['value1', '[value2, …]'], about: 'How many cells hold numbers.' },
  COUNTA: { cat: 'stats', args: ['value1', '[value2, …]'], about: 'How many cells aren’t empty.' },
  COUNTBLANK: { cat: 'stats', args: ['range'], about: 'How many cells in a range are empty.' },
  AVERAGE: { cat: 'stats', args: ['number1', '[number2, …]'], about: 'The mean of the numbers.' },
  MEDIAN: { cat: 'stats', args: ['number1', '[number2, …]'], about: 'The middle number when they’re sorted.' },
  COUNTIF: { cat: 'stats', args: ['range', 'criteria'], about: 'How many cells meet a condition (">10", "Apples", "A*").' },
  COUNTIFS: { cat: 'stats', args: ['criteria_range1', 'criteria1', '[criteria_range2, criteria2, …]'], about: 'How many rows meet every condition.' },
  AVERAGEIF: { cat: 'stats', args: ['range', 'criteria', '[average_range]'], about: 'The mean of the cells that meet a condition.' },
  AVERAGEIFS: { cat: 'stats', args: ['average_range', 'criteria_range1', 'criteria1', '[criteria_range2, criteria2, …]'], about: 'The mean of the cells that meet every condition.' },

  IF: { cat: 'logic', args: ['test', '[value_if_true]', '[value_if_false]'], about: 'One value when the test is true, another when it isn’t.' },
  IFS: { cat: 'logic', args: ['test1', 'value1', '[test2, value2, …]'], about: 'The value of the first test that is true (#N/A when none is).' },
  IFERROR: { cat: 'logic', args: ['value', '[value_if_error]'], about: 'The value, or something else when it is an error.' },
  IFNA: { cat: 'logic', args: ['value', '[value_if_na]'], about: 'The value, or something else when it is #N/A.' },
  AND: { cat: 'logic', args: ['logical1', '[logical2, …]'], about: 'TRUE when every argument is true.' },
  OR: { cat: 'logic', args: ['logical1', '[logical2, …]'], about: 'TRUE when any argument is true.' },
  NOT: { cat: 'logic', args: ['logical'], about: 'TRUE becomes FALSE and FALSE becomes TRUE.' },
  TRUE: { cat: 'logic', args: [], about: 'The value TRUE.' },
  FALSE: { cat: 'logic', args: [], about: 'The value FALSE.' },

  ISBLANK: { cat: 'info', args: ['value'], about: 'TRUE for an empty cell.' },
  ISNUMBER: { cat: 'info', args: ['value'], about: 'TRUE for a number.' },
  ISTEXT: { cat: 'info', args: ['value'], about: 'TRUE for text.' },
  ISLOGICAL: { cat: 'info', args: ['value'], about: 'TRUE for TRUE or FALSE.' },
  ISERROR: { cat: 'info', args: ['value'], about: 'TRUE for any error value.' },
  ISNA: { cat: 'info', args: ['value'], about: 'TRUE for #N/A.' },
  NA: { cat: 'info', args: [], about: 'The error #N/A (not available).' },

  LEN: { cat: 'text', args: ['text'], about: 'How many characters a text has.' },
  UPPER: { cat: 'text', args: ['text'], about: 'The text in capitals.' },
  LOWER: { cat: 'text', args: ['text'], about: 'The text in small letters.' },
  TRIM: { cat: 'text', args: ['text'], about: 'The text without spaces at the ends or doubled inside.' },
  LEFT: { cat: 'text', args: ['text', '[count]'], about: 'The first characters of a text.' },
  RIGHT: { cat: 'text', args: ['text', '[count]'], about: 'The last characters of a text.' },
  MID: { cat: 'text', args: ['text', 'start', 'count'], about: 'Characters from the middle of a text (start counts from 1).' },
  CONCAT: { cat: 'text', args: ['text1', '[text2, …]'], about: 'Joins texts, ranges included.' },
  CONCATENATE: { cat: 'text', args: ['text1', '[text2, …]'], about: 'Joins texts (the older name; & does the same).' },
  TEXTJOIN: { cat: 'text', args: ['separator', 'skip_empty', 'text1', '[text2, …]'], about: 'Joins texts with a separator between them.' },
  REPT: { cat: 'text', args: ['text', 'times'], about: 'The text repeated.' },
  EXACT: { cat: 'text', args: ['text1', 'text2'], about: 'TRUE when two texts are exactly the same (case matters).' },
  SUBSTITUTE: { cat: 'text', args: ['text', 'old', 'new'], about: 'Replaces every occurrence of one text with another.' },
  FIND: { cat: 'text', args: ['find', 'within', '[start]'], about: 'Where a text starts inside another (case matters; #VALUE! when it isn’t there).' },
  SEARCH: { cat: 'text', args: ['find', 'within', '[start]'], about: 'Where a text starts inside another, ignoring case.' },
  VALUE: { cat: 'text', args: ['text'], about: 'A number written as text, as a number.' },

  VLOOKUP: { cat: 'lookup', args: ['value', 'table', 'column', '[approximate]'], about: 'Finds a value in the first column of a range and returns the cell in another column of that row.' },
  HLOOKUP: { cat: 'lookup', args: ['value', 'table', 'row', '[approximate]'], about: 'Finds a value in the first row of a range and returns the cell in another row of that column.' },
  MATCH: { cat: 'lookup', args: ['value', 'range', '[match_type]'], about: 'The position of a value in a row or column (0 = exact match).' },
  INDEX: { cat: 'lookup', args: ['range', 'row', '[column]'], about: 'The cell at a row and column of a range.' },
  XLOOKUP: { cat: 'lookup', args: ['value', 'lookup_range', 'return_range', '[if_missing]'], about: 'Finds a value in one range and returns the matching cell of another.' },
  ROWS: { cat: 'lookup', args: ['range'], about: 'How many rows a range has.' },
  COLUMNS: { cat: 'lookup', args: ['range'], about: 'How many columns a range has.' },
  ROW: { cat: 'lookup', args: ['[reference]'], about: 'The row number of a cell (this cell’s without one).' },
  COLUMN: { cat: 'lookup', args: ['[reference]'], about: 'The column number of a cell (this cell’s without one).' },

  TODAY: { cat: 'date', args: [], about: 'Today’s date.' },
  NOW: { cat: 'date', args: [], about: 'The date and time now.' },
  DATE: { cat: 'date', args: ['year', 'month', 'day'], about: 'A date from its parts.' },
  YEAR: { cat: 'date', args: ['date'], about: 'The year of a date.' },
  MONTH: { cat: 'date', args: ['date'], about: 'The month of a date (1–12).' },
  DAY: { cat: 'date', args: ['date'], about: 'The day of the month of a date.' },
};

/** "SUM(number1, [number2, …])" */
export function signature(name) {
  const h = HELP[name];
  return h ? name + '(' + h.args.join(', ') + ')' : name + '(…)';
}
