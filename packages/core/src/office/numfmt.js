// Number formats: presets for new sheets, and a formatter for previews and column widths.
export const FORMATS = {
  general: 'General', text: '@', integer: '#,##0', number: '#,##0.00', percent: '0.0%', currency: '¥#,##0.00', usd: '$#,##0.00', eur: '€#,##0.00',
  date: 'yyyy-mm-dd', datetime: 'yyyy-mm-dd hh:mm', month: 'yyyy-mm', time: 'hh:mm',
};
const BUILTIN = {
  0: 'General', 1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%', 11: '0.00E+00', 12: '# ?/?', 13: '# ??/??', 14: 'yyyy/m/d', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy',
  18: 'h:mm AM/PM', 19: 'h:mm:ss AM/PM', 20: 'h:mm', 21: 'h:mm:ss', 22: 'yyyy/m/d h:mm', 31: 'yyyy"年"m"月"d"日"', 37: '#,##0;(#,##0)', 38: '#,##0;(#,##0)', 39: '#,##0.00;(#,##0.00)', 40: '#,##0.00;(#,##0.00)', 45: 'mm:ss', 46: '[h]:mm:ss', 47: 'mm:ss.0', 49: '@', 57: 'yyyy"年"m"月"', 58: 'm"月"d"日"',
};
export const builtinFormat = id => BUILTIN[id] ?? 'General';
export const formatCode = value => (value ? FORMATS[String(value).toLowerCase()] ?? String(value) : 'General');

const bare = code => code.replace(/"[^"]*"|\\.|\[[^\]]*\]|_./g, '');
export const isDateFormat = code => /[ymdhs]/i.test(bare(String(code ?? ''))) && !/general/i.test(code);

const EPOCH = Date.UTC(1899, 11, 30);
/** An ISO date (or date and time) as an Excel serial number, or null. */
export function dateSerial(value) {
  const match = /^(\d{4})[-/](\d{1,2})(?:[-/](\d{1,2}))?(?:[T ](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(String(value ?? '').trim());
  if (!match) return null;
  const [, y, m, d = 1, hh = 0, mm = 0, ss = 0] = match.map(part => (part === undefined ? undefined : Number(part)));
  const ms = Date.UTC(y, m - 1, d, hh, mm, ss);
  if (new Date(ms).getUTCMonth() !== m - 1 || y < 1900) return null;
  return (ms - EPOCH) / 86400000;
}
export const serialDate = serial => new Date(EPOCH + Math.round(serial * 86400) * 1000);

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function formatDate(serial, code) {
  const date = serialDate(serial);
  const twelve = /AM\/PM/i.test(code);
  const hours = date.getUTCHours();
  let lastWasHour = false;
  return code.replace(/"([^"]*)"|\\(.)|\[(h+)\]|\[[^\]]*\]|_.|AM\/PM|y+|m+|d+|h+|s+(?:\.0+)?/gi, (token, quoted, escaped, elapsed, at) => {
    if (quoted !== undefined) return quoted;
    if (escaped !== undefined) return escaped;
    if (elapsed) { lastWasHour = true; return String(Math.floor(serial * 24)); }
    if (token[0] === '[' || token[0] === '_') return '';
    const kind = token[0].toLowerCase();
    const pad = (value, width = token.length) => String(value).padStart(Math.min(width, 2), '0');
    if (/AM\/PM/i.test(token)) return hours < 12 ? 'AM' : 'PM';
    if (kind === 'y') return token.length > 2 ? String(date.getUTCFullYear()) : pad(date.getUTCFullYear() % 100, 2);
    if (kind === 'h') { lastWasHour = true; return pad(twelve ? hours % 12 || 12 : hours); }
    if (kind === 's') return pad(date.getUTCSeconds(), 2);
    if (kind === 'd') return token.length > 2 ? ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][date.getUTCDay()] : pad(date.getUTCDate());
    const minutes = lastWasHour || /^\W*s/i.test(code.slice(at + token.length));
    if (minutes) { lastWasHour = false; return pad(date.getUTCMinutes()); }
    return token.length > 3 ? MONTHS[date.getUTCMonth()] : token.length === 3 ? MONTHS[date.getUTCMonth()].slice(0, 3) : pad(date.getUTCMonth() + 1);
  });
}

const general = value => {
  if (Number.isInteger(value) && Math.abs(value) < 1e11) return String(value);
  const text = String(Number(value.toPrecision(10)));
  return text.length > 13 ? value.toExponential(5) : text;
};

/** What Excel would show for a value under a format; close enough for previews and widths. */
export function formatValue(value, code = 'General') {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'object') return value.error ?? '';
  if (typeof value === 'string') return value;
  if (!Number.isFinite(value)) return '#NUM!';
  if (!code || /^general$/i.test(code) || code === '@') return general(value);
  const sections = code.split(/;(?=(?:[^"]*"[^"]*")*[^"]*$)/);
  let section = sections[0];
  let number = value;
  if (value < 0 && sections[1] !== undefined) { section = sections[1]; number = -value; } else if (value === 0 && sections[2] !== undefined) section = sections[2];
  if (/^general$/i.test(section)) return general(number);
  if (isDateFormat(section)) return value < 0 ? '#####' : formatDate(value, section);
  const pattern = section.replace(/\[\$([^\]-]*)[^\]]*\]/g, '"$1"').replace(/\[[^\]]*\]/g, '').replace(/_./g, '').replace(/\*./g, '');
  const mask = pattern.replace(/"[^"]*"|\\./g, '');
  const digits = mask.match(/[#0?,.]*[#0?][#0?,.]*(?:E[+-]0+)?/i)?.[0];
  if (!digits) return pattern.replace(/"([^"]*)"|\\(.)/g, '$1$2');
  if (mask.includes('%')) number *= 100;
  const scale = /,+$/.exec(digits)?.[0].length ?? 0;
  number /= 1000 ** scale;
  const [whole, fraction = ''] = digits.replace(/,+$/, '').split('.');
  let shown;
  if (/E/i.test(digits)) shown = Math.abs(number).toExponential((fraction.match(/^[0#?]*/)?.[0] ?? '').length).replace(/e([+-])(\d)$/, 'E$10$2').replace('e', 'E');
  else {
    const most = fraction.length;
    const least = (fraction.match(/0/g) ?? []).length;
    // Excel rounds halves away from zero on the decimal digits it shows.
    let [int, dec = ''] = (Math.round(Number(`${Math.abs(number)}e${most}`)) / 10 ** most || 0).toFixed(most).split('.');
    while (dec.length > least && dec.endsWith('0')) dec = dec.slice(0, -1);
    int = int.padStart((whole.match(/0/g) ?? []).length, '0');
    if (whole.includes(',')) int = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    shown = dec ? `${int}.${dec}` : int;
  }
  let placed = false;
  const body = pattern.replace(/"([^"]*)"|\\(.)|[#0?,.]*[#0?][#0?,.]*(?:E[+-]0+)?/gi, (token, quoted, escaped) => {
    if (quoted !== undefined) return quoted;
    if (escaped !== undefined) return escaped;
    if (placed) return '';
    placed = true;
    return shown;
  });
  return number < 0 && Number(shown.replace(/[,]/g, '')) !== 0 ? `-${body}` : body;
}
