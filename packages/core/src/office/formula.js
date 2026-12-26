// Spreadsheet formulas: tokenizing (to move references when rows are inserted) and evaluating.
//
// Evaluating gives every cell a stored result, so the file reads correctly in previews and on phones, and a
// formula that would show #REF! or #DIV/0! is found before the person opens the file. Functions outside the
// list stay in the file and are calculated by Excel or WPS when it opens.
import { dateSerial, formatValue, serialDate } from './numfmt.js';

export const columnName = index => { let name = ''; for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + (n - 1) % 26) + name; return name; };
export const columnIndex = name => [...String(name).toUpperCase()].reduce((sum, char) => sum * 26 + char.charCodeAt(0) - 64, 0) - 1;
export const cellName = (row, column) => `${columnName(column)}${row + 1}`;
export function parseCell(text) {
  const match = /^\$?([A-Z]{1,3})\$?([1-9]\d{0,6})$/i.exec(String(text ?? '').trim());
  if (!match) return null;
  const cell = { row: Number(match[2]) - 1, column: columnIndex(match[1]) };
  return cell.row < 1048576 && cell.column < 16384 ? cell : null;
}
export function parseRange(text) {
  const [a, b, extra] = String(text ?? '').replace(/^.*!/, '').split(':');
  const from = parseCell(a);
  const to = b === undefined ? from : parseCell(b);
  if (!from || !to || extra !== undefined) return null;
  return { top: Math.min(from.row, to.row), left: Math.min(from.column, to.column), bottom: Math.max(from.row, to.row), right: Math.max(from.column, to.column) };
}
export const rangeName = ({ top, left, bottom, right }) => (top === bottom && left === right ? cellName(top, left) : `${cellName(top, left)}:${cellName(bottom, right)}`);
export const quoteSheet = name => (/^[A-Za-z_\u0080-\uffff][\w.\u0080-\uffff]*$/.test(name) && !parseCell(name) ? name : `'${name.replace(/'/g, "''")}'`);

const TOKEN = /\s+|"(?:[^"]|"")*"|(?:'(?:[^']|'')+'|[A-Za-z_\u0080-\uffff][\w.\u0080-\uffff]*)!|#(?:REF!|DIV\/0!|N\/A|NAME\?|NULL!|NUM!|VALUE!)|\$?[A-Za-z]{1,3}\$?\d+(?![\w(.])|\$?[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}(?![\w(])|\$?\d+:\$?\d+|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|[A-Za-z_\u0080-\uffff\\][\w.\u0080-\uffff]*|<=|>=|<>|[-+*/^&=<>%(),:;{}[\]@!]|./gu;
export function tokenize(formula) {
  const tokens = [];
  for (const [text] of String(formula).replace(/^=/, '').matchAll(TOKEN)) {
    const type = /^\s/.test(text) ? 'space' : text[0] === '"' ? 'string' : text.length > 1 && text.endsWith('!') && text[0] !== '#' ? 'sheet' : text[0] === '#' && text.length > 1 ? 'error'
      : /^\$?[A-Za-z]{1,3}\$?\d+$/.test(text) && parseCell(text) ? 'cell' : /^\$?[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}$/.test(text) ? 'columns' : /^\$?\d+:\$?\d+$/.test(text) ? 'rows'
        : /^[\d.]/.test(text) && text !== '.' ? 'number' : /^[A-Za-z_\u0080-\uffff\\]/.test(text) ? 'name' : 'op';
    tokens.push({ type, text });
  }
  return tokens;
}
const sheetOf = token => { const raw = token.text.slice(0, -1); return raw[0] === "'" ? raw.slice(1, -1).replace(/''/g, "'") : raw; };

/** The same formula seen from another cell: relative references move, $ ones stay. */
export function translateFormula(formula, rows, columns) {
  return tokenize(formula).map(({ type, text }) => {
    if (type !== 'cell') return text;
    const [, dc, name, dr, number] = /^(\$?)([A-Za-z]+)(\$?)(\d+)$/.exec(text);
    const row = dr ? Number(number) : Number(number) + rows;
    const column = dc ? columnIndex(name) : columnIndex(name) + columns;
    return row < 1 || column < 0 ? '#REF!' : `${dc}${columnName(column)}${dr}${row}`;
  }).join('');
}

/**
 * Moves references after rows were inserted (count > 0) at 0-based `at`, or removed (count < 0) from `at` on.
 * A range that ends right above the inserted rows grows to include them, so totals stay right.
 */
export function shiftFormula(formula, { sheet, own, at, count, grow = true }) {
  const tokens = tokenize(formula);
  const out = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    let target = own;
    let sheetAt = i - 1;
    if (tokens[i - 1]?.type === 'op' && tokens[i - 1].text === ':' && tokens[i - 3]?.type === 'sheet') sheetAt = i - 3;
    if (tokens[sheetAt]?.type === 'sheet') target = sheetOf(tokens[sheetAt]);
    if (token.type !== 'cell' || target.toLowerCase() !== sheet.toLowerCase()) { out.push(token.text); continue; }
    const second = tokens[i + 1]?.text === ':' && tokens[i + 2]?.type === 'cell' ? tokens[i + 2] : null;
    if (second) {
      const range = { top: parseCell(token.text).row, bottom: parseCell(second.text).row };
      const next = shiftSpan(range, at, count, grow && range.bottom > range.top);
      out.push(...(next ? [moveRow(token.text, next.top), ':', moveRow(second.text, next.bottom)] : ['#REF!']));
      i += 2;
    } else {
      const row = shiftRow(parseCell(token.text).row, at, count);
      out.push(row === null ? '#REF!' : moveRow(token.text, row));
    }
  }
  return out.join('');
}
const moveRow = (text, row) => text.replace(/\d+$/, String(row + 1));
export function shiftRow(row, at, count) {
  if (row < at) return row;
  if (count < 0 && row < at - count) return null;
  return row + count;
}
export function shiftSpan({ top, bottom }, at, count, grow = false) {
  if (count > 0) return { top: top >= at ? top + count : top, bottom: bottom >= at || (grow && bottom === at - 1) ? bottom + count : bottom };
  const end = at - count;
  if (top >= at && bottom < end) return null;
  return { top: top < at ? top : top < end ? at : top + count, bottom: bottom < at ? bottom : bottom < end ? at - 1 : bottom + count };
}

// ---------------------------------------------------------------- evaluation

export class Unsupported extends Error {}
const fail = error => ({ error });
const isError = value => value !== null && typeof value === 'object' && !Array.isArray(value) && 'error' in value;
class Raise { constructor(value) { this.value = value; } }
const raise = error => { throw new Raise(typeof error === 'string' ? fail(error) : error); };

function parse(formula) {
  const tokens = tokenize(formula).filter(token => token.type !== 'space');
  let at = 0;
  const peek = text => tokens[at]?.type === 'op' && tokens[at].text === text;
  const take = text => (peek(text) ? tokens[at++] : null);
  const binary = (next, ops) => () => {
    let left = next();
    while (tokens[at]?.type === 'op' && ops.includes(tokens[at].text)) { const op = tokens[at++].text; left = { op, left, right: next() }; }
    return left;
  };
  function reference(sheet) {
    const token = tokens[at++];
    if (token?.type === 'cell') {
      if (peek(':') && tokens[at + 1]?.type === 'cell') { at++; return { sheet, range: parseRange(`${token.text}:${tokens[at++].text}`) }; }
      return { sheet, range: parseRange(token.text) };
    }
    if (token?.type === 'columns') { const [a, b] = token.text.replace(/\$/g, '').split(':').map(columnIndex); return { sheet, range: { top: 0, bottom: Infinity, left: Math.min(a, b), right: Math.max(a, b) } }; }
    if (token?.type === 'rows') { const [a, b] = token.text.replace(/\$/g, '').split(':').map(n => Number(n) - 1); return { sheet, range: { top: Math.min(a, b), bottom: Math.max(a, b), left: 0, right: Infinity } }; }
    throw new Unsupported('引用');
  }
  function primary() {
    const token = tokens[at];
    if (!token) throw new Error('公式不完整');
    if (take('(')) { const value = expression(); if (!take(')')) throw new Error('括号不匹配'); return value; }
    if (token.type === 'number') { at++; return { value: Number(token.text) }; }
    if (token.type === 'string') { at++; return { value: token.text.slice(1, -1).replace(/""/g, '"') }; }
    if (token.type === 'error') { at++; return { value: fail(token.text) }; }
    if (token.type === 'sheet') { at++; return reference(sheetOf(token)); }
    if (['cell', 'columns', 'rows'].includes(token.type)) return reference(null);
    if (token.type === 'name') {
      at++;
      const name = token.text.toUpperCase().replace(/^_XLFN\.(?:_XLWS\.)?/, '');
      if (name === 'TRUE' || name === 'FALSE') { if (take('(')) take(')'); return { value: name === 'TRUE' }; }
      if (!take('(')) return { name: token.text };
      const args = [];
      if (!take(')')) {
        for (;;) {
          args.push(peek(',') || peek(')') ? { value: null } : expression());
          if (take(')')) break;
          if (!take(',')) throw new Error('函数参数之间要用英文逗号分隔，并检查括号');
        }
      }
      return { call: name, args };
    }
    throw peek('{') || peek('[') || peek('@') ? new Unsupported('数组或结构化引用') : new Error(`公式里有无法识别的内容“${token.text}”`);
  }
  const percent = () => { let value = primary(); while (take('%')) value = { op: '%', left: value }; return value; };
  const unary = () => { if (take('-')) return { op: 'neg', left: unary() }; if (take('+')) return unary(); return percent(); };
  const power = binary(unary, ['^']);
  const expression = binary(binary(binary(binary(power, ['*', '/']), ['+', '-']), ['&']), ['=', '<>', '<', '>', '<=', '>=']);
  const tree = expression();
  if (at < tokens.length) throw peek(',') || peek(':') ? new Unsupported('引用运算') : new Error(`公式里有多余的内容“${tokens[at].text}”`);
  return tree;
}

const flat = values => values.flat(Infinity);
function number(value) {
  if (isError(value)) throw new Raise(value);
  if (Array.isArray(value)) return number(flat(value)[0] ?? null);
  if (value === null || value === '') return value === null ? 0 : raise('#VALUE!');
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'number') return value;
  const parsed = Number(value.replace(/,/g, ''));
  if (Number.isFinite(parsed)) return parsed;
  return dateSerial(value) ?? raise('#VALUE!');
}
function string(value) {
  if (isError(value)) throw new Raise(value);
  if (Array.isArray(value)) return string(flat(value)[0] ?? null);
  return value === null ? '' : typeof value === 'boolean' ? (value ? 'TRUE' : 'FALSE') : typeof value === 'number' ? formatValue(value) : value;
}
const truth = value => (typeof value === 'string' ? (/^true$/i.test(value) ? true : /^false$/i.test(value) ? false : raise('#VALUE!')) : number(value) !== 0);
const numbers = args => flat(args).filter(value => { if (isError(value)) throw new Raise(value); return typeof value === 'number'; });
const rank = value => (typeof value === 'number' ? 0 : typeof value === 'string' ? 1 : 2);
function compare(a, b) {
  if (a === null) a = typeof b === 'string' ? '' : typeof b === 'boolean' ? false : 0;
  if (b === null) b = typeof a === 'string' ? '' : typeof a === 'boolean' ? false : 0;
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  if (typeof a === 'string') { a = a.toLowerCase(); b = b.toLowerCase(); }
  return a < b ? -1 : a > b ? 1 : 0;
}
function criterion(test) {
  if (Array.isArray(test)) test = flat(test)[0] ?? null;
  if (typeof test !== 'string') return value => value !== null && compare(value, test) === 0;
  const [, op, raw] = /^(<=|>=|<>|=|<|>)?([\s\S]*)$/.exec(test);
  const target = raw !== '' && Number.isFinite(Number(raw)) ? Number(raw) : dateSerial(raw) ?? raw;
  if (typeof target === 'string' && (!op || op === '=' || op === '<>')) {
    const pattern = new RegExp(`^${target.replace(/~([*?~])|[.+^${}()|[\]\\]|[*?]/g, (char, literal) => (literal ? `\\${literal}` : char === '*' ? '.*' : char === '?' ? '.' : `\\${char}`))}$`, 'is');
    const match = value => (target === '' ? value === null || value === '' : typeof value === 'string' && pattern.test(value));
    return op === '<>' ? value => !match(value) : match;
  }
  const test2 = { '=': c => c === 0, '<>': c => c !== 0, '<': c => c < 0, '>': c => c > 0, '<=': c => c <= 0, '>=': c => c >= 0 }[op ?? '='];
  return value => (op === '<>' ? value === null || rank(value) !== rank(target) || test2(compare(value, target)) : value !== null && !isError(value) && rank(value) === rank(target) && test2(compare(value, target)));
}
/** Indexes where every (range, criterion) pair matches. */
function matching(pairs) {
  const tests = [];
  for (let i = 0; i < pairs.length; i += 2) tests.push([flat([pairs[i]]), criterion(pairs[i + 1])]);
  if (tests.some(([values]) => values.length !== tests[0][0].length)) raise('#VALUE!');
  return tests[0][0].map((_, i) => i).filter(i => tests.every(([values, test]) => test(values[i])));
}
const mean = list => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : raise('#DIV/0!'));
const total = list => { // Adding cents should give the cents Excel shows.
  const sum = list.reduce((a, b) => a + b, 0);
  return Number(sum.toPrecision(15));
};
const roundTo = (value, digits, how) => { const shifted = Number(`${Math.abs(value)}e${digits}`); const result = Number(`${how(Number(shifted.toPrecision(15)))}e${-digits}`); return value < 0 ? -result : result; };
const variance = list => { if (list.length < 2) raise('#DIV/0!'); const m = mean(list); return list.reduce((a, b) => a + (b - m) ** 2, 0) / (list.length - 1); };
const dateParts = value => serialDate(number(value));
const toSerial = (y, m, d) => (Date.UTC(y, m, d) - Date.UTC(1899, 11, 30)) / 86400000;
const matrix = value => (Array.isArray(value) ? value : [[value]]);
function find(value, list, mode) {
  if (mode === 0) {
    const test = typeof value === 'string' && /[*?]/.test(value) ? criterion(value) : candidate => candidate !== null && !isError(candidate) && rank(candidate) === rank(value) && compare(candidate, value) === 0;
    return list.findIndex(test);
  }
  let best = -1;
  for (let i = 0; i < list.length; i++) if (list[i] !== null && rank(list[i]) === rank(value) && (mode > 0 ? compare(list[i], value) <= 0 : compare(list[i], value) >= 0)) best = i;
  return best;
}

const FUNCTIONS = {
  SUM: (...a) => total(numbers(a)), PRODUCT: (...a) => numbers(a).reduce((x, y) => x * y, 1), AVERAGE: (...a) => mean(numbers(a)),
  MIN: (...a) => { const n = numbers(a); return n.length ? n.reduce((x, y) => Math.min(x, y)) : 0; }, MAX: (...a) => { const n = numbers(a); return n.length ? n.reduce((x, y) => Math.max(x, y)) : 0; },
  COUNT: (...a) => flat(a).filter(v => typeof v === 'number').length, COUNTA: (...a) => flat(a).filter(v => v !== null).length, COUNTBLANK: a => flat([a]).filter(v => v === null || v === '').length,
  MEDIAN: (...a) => { const n = numbers(a).sort((x, y) => x - y); return n.length ? (n[(n.length - 1) >> 1] + n[n.length >> 1]) / 2 : raise('#NUM!'); },
  'STDEV.S': (...a) => Math.sqrt(variance(numbers(a))), 'VAR.S': (...a) => variance(numbers(a)),
  LARGE: (a, k) => numbers([a]).sort((x, y) => y - x)[number(k) - 1] ?? raise('#NUM!'), SMALL: (a, k) => numbers([a]).sort((x, y) => x - y)[number(k) - 1] ?? raise('#NUM!'),
  'RANK.EQ': (v, a, order = 0) => { const n = numbers([a]); const x = number(v); return n.includes(x) ? n.filter(y => (number(order) ? y < x : y > x)).length + 1 : raise('#N/A'); },
  ROUND: (v, d = 0) => roundTo(number(v), number(d), Math.round), ROUNDUP: (v, d = 0) => roundTo(number(v), number(d), Math.ceil), ROUNDDOWN: (v, d = 0) => roundTo(number(v), number(d), Math.floor),
  INT: v => Math.floor(number(v)), ABS: v => Math.abs(number(v)), SIGN: v => Math.sign(number(v)), SQRT: v => (number(v) < 0 ? raise('#NUM!') : Math.sqrt(number(v))), POWER: (a, b) => number(a) ** number(b), EXP: v => Math.exp(number(v)), LN: v => (number(v) > 0 ? Math.log(number(v)) : raise('#NUM!')),
  MOD: (a, b) => (number(b) === 0 ? raise('#DIV/0!') : number(a) - number(b) * Math.floor(number(a) / number(b))), PI: () => Math.PI,
  CEILING: (a, b = 1) => (number(b) ? Math.ceil(number(a) / number(b)) * number(b) : 0), FLOOR: (a, b = 1) => (number(b) ? Math.floor(number(a) / number(b)) * number(b) : raise('#DIV/0!')),
  SUMPRODUCT: (...a) => { const lists = a.map(x => flat([x])); if (lists.some(l => l.length !== lists[0].length)) raise('#VALUE!'); return total(lists[0].map((_, i) => lists.reduce((p, l) => { if (isError(l[i])) throw new Raise(l[i]); return p * (typeof l[i] === 'number' ? l[i] : 0); }, 1))); },
  SUBTOTAL: (kind, ...a) => ({ 1: 'AVERAGE', 2: 'COUNT', 3: 'COUNTA', 4: 'MAX', 5: 'MIN', 9: 'SUM' }[number(kind) % 100] ? FUNCTIONS[{ 1: 'AVERAGE', 2: 'COUNT', 3: 'COUNTA', 4: 'MAX', 5: 'MIN', 9: 'SUM' }[number(kind) % 100]](...a) : raise('#VALUE!')),
  AND: (...a) => flat(a).filter(v => v !== null).every(truth), OR: (...a) => flat(a).filter(v => v !== null).some(truth), NOT: v => !truth(v), XOR: (...a) => flat(a).filter(truth).length % 2 === 1,
  COUNTIF: (r, c) => matching([r, c]).length, COUNTIFS: (...p) => matching(p).length,
  SUMIF: (r, c, s) => { const from = flat([s ?? r]); return total(numbers([matching([r, c]).map(i => from[i] ?? null)])); }, SUMIFS: (s, ...p) => { const from = flat([s]); return total(numbers([matching(p).map(i => from[i])])); },
  AVERAGEIF: (r, c, s) => { const from = flat([s ?? r]); return mean(numbers([matching([r, c]).map(i => from[i] ?? null)])); }, AVERAGEIFS: (s, ...p) => { const from = flat([s]); return mean(numbers([matching(p).map(i => from[i])])); },
  MAXIFS: (s, ...p) => { const from = flat([s]); return FUNCTIONS.MAX(matching(p).map(i => from[i])); }, MINIFS: (s, ...p) => { const from = flat([s]); return FUNCTIONS.MIN(matching(p).map(i => from[i])); },
  VLOOKUP: (v, t, c, near = true) => { const rows = matrix(t); const i = find(v, rows.map(r => r[0]), truth(near) ? 1 : 0); return i < 0 ? raise('#N/A') : number(c) > rows[0].length ? raise('#REF!') : rows[i][number(c) - 1]; },
  HLOOKUP: (v, t, r, near = true) => { const rows = matrix(t); const i = find(v, rows[0], truth(near) ? 1 : 0); return i < 0 ? raise('#N/A') : (rows[number(r) - 1] ?? raise('#REF!'))[i]; },
  MATCH: (v, a, mode = 1) => { const i = find(v, flat([a]), number(mode)); return i < 0 ? raise('#N/A') : i + 1; },
  INDEX: (a, r, c) => { const m = matrix(a); let row = number(r ?? 1); let col = number(c ?? 1); if (c === undefined && m.length === 1) { col = row; row = 1; } if (!row || !col) throw new Unsupported('INDEX'); return m[row - 1]?.[col - 1] === undefined ? raise('#REF!') : m[row - 1][col - 1]; },
  XLOOKUP: (v, a, b, none, mode = 0) => { if (number(mode) !== 0) throw new Unsupported('XLOOKUP'); const i = find(v, flat([a]), 0); return i < 0 ? none ?? raise('#N/A') : flat([b])[i] ?? raise('#VALUE!'); },
  CONCAT: (...a) => flat(a).map(string).join(''), TEXTJOIN: (s, skip, ...a) => flat(a).map(string).filter(x => !truth(skip) || x !== '').join(string(s)),
  TEXT: (v, f) => { if (typeof v === 'string') { const n = Number(v); if (v === '' || !Number.isFinite(n)) return v; v = n; } return formatValue(number(v), string(f)); }, VALUE: v => number(v),
  LEFT: (s, n = 1) => string(s).slice(0, number(n)), RIGHT: (s, n = 1) => (number(n) ? string(s).slice(-number(n)) : ''), MID: (s, a, n) => string(s).substr(number(a) - 1, number(n)), LEN: s => string(s).length,
  TRIM: s => string(s).trim().replace(/ +/g, ' '), UPPER: s => string(s).toUpperCase(), LOWER: s => string(s).toLowerCase(), SUBSTITUTE: (s, a, b, n) => { if (n !== undefined) throw new Unsupported('SUBSTITUTE'); return string(a) ? string(s).split(string(a)).join(string(b)) : string(s); }, REPT: (s, n) => string(s).repeat(Math.max(0, Math.min(1000, number(n)))),
  FIND: (a, s, from = 1) => { const i = string(s).indexOf(string(a), number(from) - 1); return i < 0 ? raise('#VALUE!') : i + 1; },
  DATE: (y, m, d) => toSerial(number(y), number(m) - 1, number(d)), YEAR: v => dateParts(v).getUTCFullYear(), MONTH: v => dateParts(v).getUTCMonth() + 1, DAY: v => dateParts(v).getUTCDate(),
  TODAY: () => { const now = new Date(); return toSerial(now.getFullYear(), now.getMonth(), now.getDate()); }, NOW: () => { const now = new Date(); return toSerial(now.getFullYear(), now.getMonth(), now.getDate()) + (now.getHours() * 60 + now.getMinutes()) / 1440; },
  EDATE: (v, n) => { const d = dateParts(v); const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + number(n) + 1, 0)).getUTCDate(); return toSerial(d.getUTCFullYear(), d.getUTCMonth() + number(n), Math.min(d.getUTCDate(), last)); }, EOMONTH: (v, n) => { const d = dateParts(v); return toSerial(d.getUTCFullYear(), d.getUTCMonth() + number(n) + 1, 0); },
  WEEKDAY: (v, kind = 1) => { const day = dateParts(v).getUTCDay(); return number(kind) === 2 ? day || 7 : number(kind) === 1 ? day + 1 : (() => { throw new Unsupported('WEEKDAY'); })(); }, DAYS: (a, b) => number(a) - number(b),
  PMT: (rate, n, pv, fv = 0, type = 0) => { const [r, p, v, f, t] = [rate, n, pv, fv, type].map(number); return r === 0 ? -(v + f) / p : -(v * (1 + r) ** p + f) * r / ((1 + r * t) * ((1 + r) ** p - 1)); },
  NPV: (rate, ...a) => numbers(a).reduce((sum, value, i) => sum + value / (1 + number(rate)) ** (i + 1), 0),
  ISBLANK: v => v === null, ISNUMBER: v => typeof v === 'number', ISTEXT: v => typeof v === 'string', NA: () => raise('#N/A'),
};
Object.assign(FUNCTIONS, { CONCATENATE: FUNCTIONS.CONCAT, STDEV: FUNCTIONS['STDEV.S'], VAR: FUNCTIONS['VAR.S'], RANK: FUNCTIONS['RANK.EQ'] });
// Newer functions carry a prefix in the file; without it Excel shows #NAME?.
const PREFIXED = /(?<![\w.])(CONCAT|TEXTJOIN|IFS|SWITCH|MAXIFS|MINIFS|XLOOKUP|XMATCH|IFNA|DAYS|STDEV\.S|STDEV\.P|VAR\.S|VAR\.P|RANK\.EQ|RANK\.AVG|MODE\.SNGL|PERCENTILE\.INC|PERCENTILE\.EXC|QUARTILE\.INC|NUMBERVALUE|XOR|LET|LAMBDA|CEILING\.MATH|FLOOR\.MATH|FORECAST\.LINEAR|NORM\.DIST|NORM\.INV)(?=\s*\()/gi;
export const DYNAMIC = /(?<![\w.])(FILTER|UNIQUE|SORT|SORTBY|SEQUENCE|RANDARRAY|TEXTSPLIT|VSTACK|HSTACK|TOCOL|TOROW|LET|LAMBDA|INDIRECT|WEBSERVICE|HYPERLINK|CALL|RTD)(?=\s*\()/i;
/** The formula as it is stored in the file. */
export const storedFormula = formula => String(formula).replace(/^=/, '').replace(/"(?:[^"]|"")*"|[^"]+/g, part => (part[0] === '"' ? part : part.replace(PREFIXED, name => `_xlfn.${name.toUpperCase()}`)));
export const shownFormula = formula => String(formula).replace(/_xlfn\.(?:_xlws\.)?/g, '');

/**
 * book: { sheets: [name], cell(sheet, row, column) → { formula } | { value }, size(sheet) → { rows, columns } }.
 * Returns value(sheet, row, column) → number | string | boolean | null | { error }; throws Unsupported or a syntax Error.
 */
export function createEvaluator(book) {
  const done = new Map();
  const running = new Set();
  let depth = 0;
  function value(sheet, row, column) {
    const key = `${sheet}\u0000${row}\u0000${column}`;
    if (done.has(key)) { const known = done.get(key); if (known instanceof Error) throw known; return known; }
    const cell = book.cell(sheet, row, column);
    if (!cell) return null;
    if (cell.formula === undefined) return cell.value ?? null;
    if (running.has(key)) return fail('#CIRCULAR!');
    if (depth > 1200) throw new Unsupported('过长的公式链');
    running.add(key);
    depth++;
    let result;
    try {
      result = evaluate(parse(cell.formula), sheet, row, column);
      if (Array.isArray(result)) { const list = flat(result); if (list.length > 1) throw new Unsupported('数组结果'); result = list[0] ?? null; }
      if (result === null) result = 0;
      if (typeof result === 'number' && !Number.isFinite(result)) result = fail('#NUM!');
    } catch (error) {
      if (error instanceof Raise) result = error.value;
      else { done.set(key, error); throw error; }
    } finally { running.delete(key); depth--; }
    done.set(key, result);
    return result;
  }
  function evaluate(node, sheet, row, column) {
    const run = child => evaluate(child, sheet, row, column);
    if ('value' in node) return node.value;
    if (node.range) {
      const name = node.sheet === null ? sheet : book.sheets.find(item => item.toLowerCase() === node.sheet.toLowerCase());
      if (name === undefined) return fail('#REF!');
      const { top, left, bottom, right } = node.range;
      if (top === bottom && left === right) return value(name, top, left);
      const size = book.size(name);
      const out = [];
      for (let r = top; r <= Math.min(bottom, Math.max(size.rows - 1, bottom === Infinity ? 0 : bottom)); r++) {
        const line = [];
        for (let c = left; c <= Math.min(right, Math.max(size.columns - 1, right === Infinity ? 0 : right)); c++) line.push(value(name, r, c));
        out.push(line);
        if (out.length * line.length > 2_000_000) throw new Unsupported('过大的区域');
      }
      return out;
    }
    if (node.name) { if (book.names?.has(node.name.toLowerCase())) throw new Unsupported('名称'); return fail('#NAME?'); }
    if (node.call) {
      const { call, args } = node;
      const soft = child => { try { return run(child); } catch (error) { if (error instanceof Raise) return error.value; throw error; } };
      if (call === 'IF') { const test = run(args[0]); return truth(test) ? run(args[1]) : args[2] ? run(args[2]) : false; }
      if (call === 'IFS') { for (let i = 0; i + 1 < args.length; i += 2) if (truth(run(args[i]))) return run(args[i + 1]); return fail('#N/A'); }
      if (call === 'IFERROR' || call === 'IFNA') { const first = soft(args[0]); return isError(first) && (call === 'IFERROR' || first.error === '#N/A') ? run(args[1]) : first; }
      if (call === 'ISERROR') return isError(soft(args[0]));
      if (call === 'ISNA') return soft(args[0])?.error === '#N/A';
      if (call === 'CHOOSE') { const pick = number(run(args[0])); return args[pick] && pick > 0 ? run(args[pick]) : fail('#VALUE!'); }
      if (call === 'ROW' || call === 'COLUMN') { const at = args[0]?.range; if (args.length && !at) throw new Unsupported(call); return (call === 'ROW' ? at?.top ?? row : at?.left ?? column) + 1; }
      if (call === 'ROWS' || call === 'COLUMNS') { const block = matrix(run(args[0])); return call === 'ROWS' ? block.length : block[0].length; }
      const work = FUNCTIONS[call];
      if (!work) throw new Unsupported(call);
      return work(...args.map(child => {
        const result = run(child);
        if (isError(result) && !/^COUNT|^IS/.test(call)) throw new Raise(result);
        return result;
      }));
    }
    const left = run(node.left);
    if (node.op === 'neg' || node.op === '%') { if (Array.isArray(left)) throw new Unsupported('数组运算'); return node.op === 'neg' ? -number(left) : number(left) / 100; }
    const right = run(node.right);
    const pair = (a, b) => {
      if (isError(a)) throw new Raise(a);
      if (isError(b)) throw new Raise(b);
      switch (node.op) {
        case '+': return Number((number(a) + number(b)).toPrecision(15));
        case '-': return Number((number(a) - number(b)).toPrecision(15));
        case '*': return Number((number(a) * number(b)).toPrecision(15));
        case '/': return number(b) === 0 ? raise('#DIV/0!') : Number((number(a) / number(b)).toPrecision(15));
        case '^': return number(a) ** number(b);
        case '&': return string(a) + string(b);
        case '=': return compare(a, b) === 0;
        case '<>': return compare(a, b) !== 0;
        case '<': return compare(a, b) < 0;
        case '>': return compare(a, b) > 0;
        case '<=': return compare(a, b) <= 0;
        default: return compare(a, b) >= 0;
      }
    };
    if (!Array.isArray(left) && !Array.isArray(right)) return pair(left, right);
    const [a, b] = [matrix(left), matrix(right)];
    const rows = Math.max(a.length, b.length);
    const columns = Math.max(a[0].length, b[0].length);
    const at = (block, r, c) => (block[block.length === 1 ? 0 : r]?.[block[0].length === 1 ? 0 : c] ?? null);
    return Array.from({ length: rows }, (_, r) => Array.from({ length: columns }, (__, c) => { try { return pair(at(a, r, c), at(b, r, c)); } catch (error) { if (error instanceof Raise) return error.value; throw error; } }));
  }
  return value;
}
/** A message when the formula cannot be read at all; '' otherwise. */
export function formulaProblem(formula) {
  const dynamic = DYNAMIC.exec(formula.replace(/"(?:[^"]|"")*"/g, ''));
  if (dynamic) return `不要使用 ${dynamic[1].toUpperCase()}：旧版 Excel 和 WPS 不能可靠计算，请改用普通公式`;
  try { parse(formula); return ''; } catch (error) { return error instanceof Unsupported ? '' : error.message; }
}
