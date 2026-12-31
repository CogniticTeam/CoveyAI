// Turns what the model writes in a research report into text whose sources can be trusted.
//
// The model cites a page by the number it got when the page was read: [3]. While the reply streams, this
//   · makes [3] a link to that page, and drops a number that belongs to no page that was read;
//   · keeps a link only when its address is a page that was read (otherwise its words stay, without the link);
//   · marks a statement in the report that names no source;
//   · adds the list of cited pages at the end.
// None of it depends on the model following its instructions. What cannot be checked here is whether a page really
// says what the sentence claims; the reader has the link for that.

const LABELS = {
  zh: { sources: '来源', unsourced: '（未标注来源）', table: '（以上表格未标注来源）', none: '这份报告没有引用任何已读取的网页，请自行核实其中的内容。' },
  'zh-TW': { sources: '來源', unsourced: '（未標註來源）', table: '（以上表格未標註來源）', none: '這份報告沒有引用任何已讀取的網頁，請自行核實其中的內容。' },
  ja: { sources: '出典', unsourced: '（出典の記載なし）', table: '（上の表は出典の記載なし）', none: 'このレポートは、読み取ったページを引用していません。内容はご自身で確認してください。' },
  en: { sources: 'Sources', unsourced: '(no source given)', table: '(no source given for this table)', none: 'This report cites none of the pages that were read. Please check its content yourself.' },
  ar: { sources: 'المصادر', unsourced: '(لم يُذكر مصدر)', table: '(لم يُذكر مصدر لهذا الجدول)', none: 'لا يستشهد هذا التقرير بأي من الصفحات التي قُرئت. يرجى التحقق من محتواه بنفسك.' },
  fr: { sources: 'Sources', unsourced: '(source non indiquée)', table: '(source non indiquée)', none: 'Ce rapport ne cite aucune des pages lues. Vérifiez vous-même son contenu.' },
  es: { sources: 'Fuentes', unsourced: '(sin fuente indicada)', table: '(sin fuente indicada)', none: 'Este informe no cita ninguna de las páginas leídas. Verifica tú mismo su contenido.' },
  ru: { sources: 'Источники', unsourced: '(источник не указан)', table: '(источник не указан)', none: 'В отчёте нет ссылок ни на одну из прочитанных страниц. Проверьте содержание сами.' },
};
const TRADITIONAL = /[這們個為與對說還後會過來國學經發點關據]/g;
const SIMPLIFIED = /[这们个为与对说还后会过来国学经发点关据]/g;

/** The writing of the languages above that are not written in Latin letters. */
const SCRIPTS = { ru: 'Cyrillic', ar: 'Arabic' };
const ENGLISH = /\b(?:the|and|of|to|is|are|for|with|that|was|by|from)\b/gi;

/** A report that is neither Chinese nor Japanese: the interface language when the text can be in it, otherwise English. */
function otherLabels(sample, interfaceLanguage) {
  const language = String(interfaceLanguage).split(/[-_]/)[0].toLowerCase();
  if (language === 'zh' || !Object.hasOwn(LABELS, language)) return LABELS.en;
  const letters = sample.match(/\p{L}/gu)?.length ?? 0, share = name => (sample.match(new RegExp(`\\p{Script=${name}}`, 'gu'))?.length ?? 0) / (letters || 1);
  if (SCRIPTS[language]) return share(SCRIPTS[language]) > 0.4 ? LABELS[language] : LABELS.en;
  const words = sample.match(/\p{L}+/gu)?.length ?? 0;
  return share('Latin') > 0.6 && (sample.match(ENGLISH)?.length ?? 0) < words * 0.1 ? LABELS[language] : LABELS.en;
}

/** The report's own language decides; the interface only tells apart languages that look alike. */
export function reportLabels(text, interfaceLanguage = '') {
  const sample = String(text).slice(0, 4000);
  if (/[\u3040-\u30ff]/.test(sample)) return LABELS.ja;
  if ((sample.match(/[\u4e00-\u9fff]/g)?.length ?? 0) < sample.length * 0.08) return otherLabels(sample, interfaceLanguage);
  const traditional = sample.match(TRADITIONAL)?.length ?? 0, simplified = sample.match(SIMPLIFIED)?.length ?? 0;
  // These characters are written the same in both only when none of the distinguishing ones occur.
  if (traditional === simplified) return /^zh[-_](?:TW|HK|Hant)/i.test(interfaceLanguage) ? LABELS['zh-TW'] : LABELS.zh;
  return traditional > simplified ? LABELS['zh-TW'] : LABELS.zh;
}

/** One spelling per page, for comparing addresses only. */
export function addressKey(value) {
  try {
    const url = new URL(String(value).trim());
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return '';
    url.hash = '';
    return `${url.host.replace(/^www\./, '')}${url.pathname.replace(/\/+$/, '')}${url.search}`.toLowerCase();
  } catch { return ''; }
}
/** Safe inside a Markdown link target. */
export const linkTarget = (url) => String(url).replace(/[\s()<>[\]\\`"]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
const linkText = (text) => String(text).replace(/\s+/g, ' ').replace(/[\\[\]`*_<>|]/g, ' ').replace(/ {2,}/g, ' ').trim();

const HEADING = /^ {0,3}#{1,6}\s/;
const FENCE = /^ {0,3}(?:`{3,}|~{3,})/;
const TABLE_ROW = /^\s*\|/;
/** Words with which the text itself says that no source stands behind it. */
const ADMITTED = /推断|推測|推测|推論|推论|无来源|無來源|没有来源|沒有來源|未证实|未證實|未能|没有找到|沒有找到|未找到|不确定|不確定|\b(?:infer(?:ence|red)?|unsourced|unverified|unconfirmed|no source|not found|could not|uncertain)\b/i;
/** Sections about what is missing need no source. */
const ABOUT_GAPS = /局限|限制|未能|未确认|未確認|待确认|待確認|不确定|不確定|空白|limitation|caveat|open question|unverified|unconfirmed|gaps?\b|method/i;
/** Long enough to state something: Chinese characters count one, other words one and a half. */
const weight = (text) => (text.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g)?.length ?? 0) + (text.match(/[A-Za-z][A-Za-z'’-]*/g)?.length ?? 0) * 1.5;
const STATEMENT = 24;
/** A figure needs a source even in a short sentence. */
const states = (text) => { const size = weight(text); return size >= STATEMENT || (size >= 8 && /\d/.test(text.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, ''))); };
const MAX_HELD = 2400;

/**
 * @param {{ source: (n: number) => {n, url, title, site} | undefined, readPage: (url: string) => object | undefined, interfaceLanguage?: string }} pages
 */
export function createCitations(pages) {
  const cited = new Set();
  let started = false, report = '';

  /** One model response. Several can make up one report, when an answer was cut off and continued. */
  function stream(emit) {
    let pending = '', output = '';
    let fence = '', line = '', lineCited = false, atStart = true, gaps = false;
    let table = null; // { cited, statement } while inside a table

    const put = (text) => { if (!text) return; output += text; if (started) report += text; emit(text); };
    const add = (text) => { line += text; atStart = false; put(text); };
    const cite = (entry) => { cited.add(entry.n); lineCited = true; add(`[[${entry.n}]](${linkTarget(entry.url)})`); };
    const labels = () => reportLabels(report || output, pages.interfaceLanguage);

    function endTable() {
      if (table && !table.cited && table.statement) put(`\n*${labels().table}*\n`);
      table = null;
    }
    /** Called before the line break (or the end of the text) is written. */
    function endLine() {
      const text = line.trim();
      if (HEADING.test(line)) { started = true; gaps = ABOUT_GAPS.test(text); }
      else if (started && TABLE_ROW.test(line)) {
        table ??= { cited: false, statement: false };
        table.cited ||= lineCited;
        table.statement ||= weight(text) >= 6;
      } else if (started && text && !lineCited && !gaps && states(text) && !/[:：]\**$/.test(text) && !ADMITTED.test(text)) put(` *${labels().unsourced}*`);
      line = ''; lineCited = false; atStart = true;
    }

    /** Writes everything in `pending` that can no longer change with the text still to come. */
    function drain(final) {
      let i = 0;
      const wait = () => !final && pending.length - i < MAX_HELD;
      while (i < pending.length) {
        const rest = pending.slice(i), char = rest[0];
        if (atStart) {
          const end = rest.indexOf('\n');
          if (fence || /^ {0,3}(?:`{3}|~{3}|`{0,2}$|~{1,2}$)/.test(rest)) {
            if (end < 0 && !final) { if (!fence || rest.length < 80) break; }
            const whole = end < 0 ? rest : rest.slice(0, end);
            const marks = FENCE.exec(whole)?.[0].trim();
            if (fence || marks) {
              if (marks && !fence) { endTable(); fence = marks; }
              else if (marks && marks[0] === fence[0] && marks.length >= fence.length && whole.trim() === marks) fence = '';
              const text = end < 0 ? whole : `${whole}\n`;
              put(text);
              i += text.length;
              // An unfinished code line goes on; it is still code.
              atStart = end >= 0;
              if (end < 0) { line = ' '; }
              continue;
            }
          }
          if (table && !/^\s*\|/.test(rest)) {
            if (/^[ \t]*$/.test(rest) && wait()) break;
            endTable();
          }
        }
        if (char === '\n') { if (!fence) endLine(); else { line = ''; atStart = true; } put('\n'); i += 1; continue; }
        if (fence) { const end = rest.indexOf('\n'); const text = end < 0 ? rest : rest.slice(0, end); put(text); i += text.length; continue; }
        if (char === '\\') { if (rest.length < 2 && wait()) break; add(rest.slice(0, 2)); i += 2; continue; }
        if (char === '`') {
          const marks = /^`+/.exec(rest)[0], end = rest.indexOf(marks, marks.length), stop = rest.indexOf('\n');
          if (end < 0 && stop < 0 && wait()) break;
          const text = end >= 0 && (stop < 0 || end < stop) ? rest.slice(0, end + marks.length) : marks;
          add(text); i += text.length; continue;
        }
        if (char === '[' || char === '【' || (char === '!' && (rest[1] === '[' || rest.length === 1))) {
          const found = readBracket(rest, final || !wait());
          if (!found) break;
          writeBracket(found);
          i += found.length; continue;
        }
        if (char === '<' || char === 'h' || char === 'H') {
          const start = char === '<' ? 1 : 0, address = rest.slice(start);
          if (/^https?:\/\//i.test(address)) {
            const url = /^https?:\/\/[^\s<>"'`|，。；、：！？）】》」』]*/i.exec(address)[0];
            if (url.length === address.length && wait()) break;
            const clean = url.replace(/(?:[.,;:!?*]|\)(?![^(]*\())+$/, '');
            const page = pages.readPage(clean);
            // An address that was never opened is shown as it is, but cannot be taken for a source.
            if (page) { cited.add(page.n); lineCited = true; add(`[${linkText(clean)}](${linkTarget(clean)})`); }
            else add(`\`${clean}\``);
            i += start + clean.length;
            if (start && pending[i] === '>') i += 1;
            continue;
          }
          if (['https://', 'http://'].some((scheme) => scheme.startsWith(address.toLowerCase())) && wait()) break;
        }
        // Plain text up to the next character that may matter.
        const next = /[\n\\`[【!<hH]/.exec(rest.slice(1));
        const text = next ? rest.slice(0, next.index + 1) : rest;
        add(text); i += text.length;
      }
      pending = pending.slice(i);
      if (final) { if (line.trim()) endLine(); endTable(); }
    }

    function writeBracket({ image, label, url, raw, numbers }) {
      if (numbers) {
        const known = numbers.map(pages.source).filter(Boolean);
        // Written like an earlier link in the conversation: the address says which page is meant.
        const byAddress = url ? pages.readPage(url) : null;
        if (byAddress) cite(byAddress);
        else for (const entry of new Map(known.map((item) => [item.n, item])).values()) cite(entry);
        return;
      }
      if (url === undefined) { add(raw); return; }
      if (image) { add(label); return; } // A remote picture would be fetched just by showing the report.
      const page = pages.readPage(url);
      if (page) { cited.add(page.n); lineCited = true; add(`[${label}](${linkTarget(url)})`); }
      else if (/^(?:#|mailto:)/i.test(url)) add(raw);
      else add(label);
    }

    return {
      push(text) { pending += text; drain(false); },
      /** Shows what was held back, for a reply that ended early. */
      flush() { drain(true); return output; },
      /** @param {boolean} last the reply is complete and asks for no more tools */
      finish(last) {
        drain(true);
        if (last && (started || cited.size)) {
          const words = labels(), list = [...cited].sort((a, b) => a - b).map(pages.source).filter(Boolean);
          put(list.length
            ? `\n\n## ${words.sources}\n\n${list.map((entry) => `- [${entry.n}] [${linkText(entry.title) || entry.site}](${linkTarget(entry.url)}) · ${linkText(entry.site)}`).join('\n')}\n`
            : `\n\n> ${words.none}\n`);
          started = false; report = ''; cited.clear();
        }
        return output;
      },
    };
  }
  return { stream, writing: () => started };
}

const NUMBERS = /^\s*(?:\^|来源|來源|source|sources|ref)?\s*[:：#]?\s*(\d{1,3}(?:\s*[-–,，、;；]\s*\d{1,3})*)\s*$/i;
function numbersIn(label) {
  const match = NUMBERS.exec(label);
  if (!match) return null;
  return match[1].split(/[,，、;；]/).flatMap((part) => {
    const [from, to] = part.split(/[-–]/).map((value) => Number(value.trim()));
    return to > from && to - from < 20 ? Array.from({ length: to - from + 1 }, (_, i) => from + i) : [from];
  });
}

/** A bracket with an optional address after it; null while its end has not arrived yet. */
function readBracket(rest, complete) {
  const image = rest[0] === '!';
  const at = image ? 1 : 0;
  if (image && rest[1] !== '[') return complete || rest.length > 1 ? { raw: '!', length: 1 } : null;
  if (rest[0] === '【') {
    const end = rest.search(/[】\n]/);
    if (end < 0) return complete || rest.length > 60 ? { raw: '【', length: 1 } : null;
    const numbers = rest[end] === '】' ? numbersIn(rest.slice(1, end).split('†')[0]) : null;
    return numbers ? { numbers, length: end + 1 } : { raw: '【', length: 1 };
  }
  let depth = 0, end = -1;
  for (let i = at; i < rest.length; i++) {
    if (rest[i] === '\n') break;
    if (rest[i] === '\\') { i++; continue; }
    if (rest[i] === '[') depth++;
    else if (rest[i] === ']' && --depth === 0) { end = i; break; }
  }
  if (end < 0) return complete || rest.includes('\n') ? { raw: rest.slice(0, at + 1), length: at + 1 } : null;
  const label = rest.slice(at + 1, end), inner = /^\[(.*)\]$/.exec(label)?.[1] ?? label;
  const numbers = image ? null : numbersIn(inner);
  const after = rest.slice(end + 1);
  if (!after && !complete) return null;
  if (after[0] === '(') {
    const target = /^\(\s*(?:<([^>\n]*)>|((?:[^\s()]|\([^\s()]*\))*))(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)/.exec(after);
    if (target) return { image, label, numbers, url: target[1] ?? target[2], raw: rest.slice(0, end + 1 + target[0].length), length: end + 1 + target[0].length };
    if (!complete && !after.includes('\n')) return null;
  }
  return { numbers, raw: rest.slice(0, end + 1), length: end + 1 };
}
