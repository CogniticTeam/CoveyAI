// How much room text takes, without a renderer: Arial advance widths, one em per Chinese character.
// Used to size columns and to find text that would run out of its box; it leans to the wide side on purpose.
const WIDTHS = {};
const add = (chars, width) => { for (const char of chars) WIDTHS[char] = width; };
add(" !,./:;I[\\]ft", 278); add('ijl', 222); add("'", 191); add('"', 355); add('|', 260); add('()-r`', 333); add('{}', 334); add('*', 389); add('^', 469);
add('#$0123456789?_abdeghnopquL', 556); add('cksvxyzJ', 500); add('+<=>~', 584); add('FTZ', 611); add('&ABEKPSVXY', 667); add('CDHNRUw', 722); add('GOQ', 778); add('Mm', 833); add('%', 889); add('W', 944); add('@', 1015);

const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]|[\ud83c-\ud83e]|[\u2014\u2018\u2019\u201c\u201d\u2026\u25a0-\u27bf]/;
export const isWide = char => WIDE.test(char);
const charWidth = char => (isWide(char) ? 1000 : WIDTHS[char] ?? 600);

/** Width in the unit of `size` (points in, points out). */
export function textWidth(text, size, { bold = false } = {}) {
  let sum = 0;
  for (const char of String(text ?? '')) sum += charWidth(char);
  return sum / 1000 * size * (bold ? 1.07 : 1);
}

const NO_START = /[，。、；：？！）】》」』”’…,.;:?!)\]}%]/;

/** Lines the text takes in a box `width` wide. */
export function lineCount(text, size, width, options = {}) {
  if (!(width > 0)) return Infinity;
  let lines = 0;
  for (const paragraph of String(text ?? '').split('\n')) {
    lines++;
    let used = 0;
    // A Latin word stays together; a Chinese character may start a new line unless it is closing punctuation.
    for (const [token] of paragraph.matchAll(/\s+|[!-~\u00a1-\u024f]+|[\s\S]/gu)) {
      const wide = textWidth(token, size, options);
      if (used + wide <= width || (/^\s+$/.test(token)) || (NO_START.test(token) && token.length === 1 && used + wide * 0.5 <= width)) { used += wide; continue; }
      if (used > 0) lines++;
      if (wide > width) { lines += Math.floor(wide / width); used = wide % width; } else used = wide;
    }
  }
  return lines;
}
/** YaHei and PingFang set lines at about 1.32–1.4 em, Arial at 1.15. */
export const lineHeight = (text, size, spacing = 1) => size * spacing * (isWide(String(text).match(WIDE)?.[0] ?? '') ? 1.36 : 1.17);
export const textHeight = (text, size, width, { spacing = 1, ...options } = {}) => lineCount(text, size, width, options) * lineHeight(text, size, spacing);
/** The widest piece that cannot be broken. */
export const longestWord = (text, size, options) => Math.max(0, ...(String(text ?? '').match(/[!-~\u00a1-\u024f]+/g) ?? []).map(word => textWidth(word, size, options)), size);
