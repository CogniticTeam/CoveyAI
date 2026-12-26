// The Markdown that a Word document is written in. Block nodes:
//   heading{level} paragraph list{items:[{level, ordered, start, checked, inline}]} table{align, rows} code{text}
//   quote{blocks} rule pagebreak image{path, alt, width} chart{spec}
// Inline runs: { text, bold, italic, code, strike, underline, href, breakAfter }.

const BULLET = /^(\s*)([-*+•]|\d{1,9}[.)、])\s+(\S.*)$/;
const TABLE_RULE = /^\s*\|?\s*:?-{1,}:?\s*(?:\|\s*:?-{1,}:?\s*)*\|?\s*$/;

export function parseInline(source, base = {}) {
  const runs = [];
  const push = (text, extra) => { if (text) runs.push({ ...base, ...extra, text }); };
  const pattern = /\\([\\`*_{}[\]()#+\-.!|~<>$])|(`+)([\s\S]*?[^`])\2(?!`)|\*\*\*(\S(?:[\s\S]*?\S)?)\*\*\*|\*\*(\S(?:[\s\S]*?\S)?)\*\*|__(\S(?:[\s\S]*?\S)?)__(?!\w)|~~(\S(?:[\s\S]*?\S)?)~~|\*(?![\s*])((?:[^*]|\*\*[^*]+\*\*)*?[^\s*])\*(?!\*)|(?<!\w)_(?![\s_])([^_]*?[^\s_])_(?!\w)|\[((?:[^\][]|\[[^\]]*\])+)\]\(\s*(<[^>]+>|[^\s)]+)(?:\s+"[^"]*")?\s*\)|<u>([\s\S]*?)<\/u>|<br\s*\/?>|(https?:\/\/[^\s<>()，。；、）】]+)/gi;
  let last = 0;
  for (const match of source.matchAll(pattern)) {
    push(source.slice(last, match.index));
    last = match.index + match[0].length;
    const [whole, escaped, , code, both, bold, bold2, strike, italic, italic2, label, link, underline, url] = match;
    if (escaped) push(escaped);
    else if (code !== undefined) push(code.trim(), { code: true });
    else if (both) runs.push(...parseInline(both, { ...base, bold: true, italic: true }));
    else if (bold ?? bold2) runs.push(...parseInline(bold ?? bold2, { ...base, bold: true }));
    else if (strike) runs.push(...parseInline(strike, { ...base, strike: true }));
    else if (italic ?? italic2) runs.push(...parseInline(italic ?? italic2, { ...base, italic: true }));
    else if (link) {
      const href = link.replace(/^<|>$/g, '');
      runs.push(...parseInline(label, /^(?:https?:|mailto:)/i.test(href) ? { ...base, href } : base));
    } else if (underline !== undefined) runs.push(...parseInline(underline, { ...base, underline: true }));
    else if (/^<br/i.test(whole)) runs.push({ ...base, text: '\n' });
    else if (url) push(url, { href: url });
  }
  push(source.slice(last));
  return runs;
}
export const plain = runs => runs.map(run => run.text).join('');

const splitRow = line => {
  const cells = [];
  let cell = '';
  let code = false;
  const body = line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '');
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '\\' && body[i + 1] === '|') { cell += '|'; i++; continue; }
    if (body[i] === '`') code = !code;
    if (body[i] === '|' && !code) { cells.push(cell.trim()); cell = ''; } else cell += body[i];
  }
  cells.push(cell.trim());
  return cells;
};

export function parseMarkdown(source) {
  const lines = String(source ?? '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let at = 0;
  const startsBlock = index => {
    const line = lines[index];
    return line === undefined || !line.trim() || /^\s{0,3}(?:#{1,6}\s|>|```|~~~|\\(?:pagebreak|newpage)\b|<!--)/.test(line) || BULLET.test(line)
      || /^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line) || /^\s*!\[[^\]]*\]\([^)]*\)/.test(line) || (line.includes('|') && TABLE_RULE.test(lines[index + 1] ?? '') && lines[index + 1].includes('-') && lines[index + 1].includes('|'));
  };
  while (at < lines.length) {
    const line = lines[at];
    if (!line.trim()) { at++; continue; }
    let match;
    if ((match = /^\s{0,3}(```+|~~~+)\s*([\w-]*).*$/.exec(line))) {
      const body = [];
      at++;
      while (at < lines.length && !new RegExp(`^\\s{0,3}${match[1][0]}{${match[1].length},}\\s*$`).test(lines[at])) body.push(lines[at++]);
      at++;
      if (match[2].toLowerCase() === 'chart') {
        let spec;
        try { spec = JSON.parse(body.join('\n')); } catch { throw new Error('```chart 代码块里要写合法的 JSON'); }
        blocks.push({ type: 'chart', spec });
      } else blocks.push({ type: 'code', text: body.join('\n') });
      continue;
    }
    if (/^\s*(?:\\(?:pagebreak|newpage)|<!--\s*page-?break\s*-->)\s*$/i.test(line)) { blocks.push({ type: 'pagebreak' }); at++; continue; }
    if (/^\s*<!--.*-->\s*$/.test(line)) { at++; continue; }
    if ((match = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line))) { blocks.push({ type: 'heading', level: match[1].length, inline: parseInline(match[2]) }); at++; continue; }
    if (/^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { blocks.push({ type: 'rule' }); at++; continue; }
    if ((match = /^\s*!\[([^\]]*)\]\(\s*(<[^>]+>|[^\s)]+)(?:\s+"[^"]*")?\s*\)(?:\{width=(\d{1,3})%\})?\s*$/.exec(line))) {
      let path = match[2].replace(/^<|>$/g, '');
      try { path = decodeURIComponent(path); } catch { /* a literal percent sign */ }
      blocks.push({ type: 'image', alt: match[1], path, width: match[3] ? Math.min(100, Math.max(10, Number(match[3]))) : 0 });
      at++;
      continue;
    }
    if (/^\s{0,3}>/.test(line)) {
      const body = [];
      while (at < lines.length && /^\s{0,3}>/.test(lines[at])) body.push(lines[at++].replace(/^\s{0,3}> ?/, ''));
      blocks.push({ type: 'quote', blocks: parseMarkdown(body.join('\n')).filter(block => ['paragraph', 'heading', 'list'].includes(block.type)) });
      continue;
    }
    if (line.includes('|') && (lines[at + 1] ?? '').includes('|') && TABLE_RULE.test(lines[at + 1])) {
      const header = splitRow(line);
      const align = splitRow(lines[at + 1]).map(cell => (/^:-+:$/.test(cell) ? 'center' : /-:$/.test(cell) ? 'right' : /^:/.test(cell) ? 'left' : ''));
      const rows = [header];
      at += 2;
      while (at < lines.length && lines[at].trim() && lines[at].includes('|')) rows.push(splitRow(lines[at++]));
      blocks.push({ type: 'table', align: header.map((_, c) => align[c] ?? ''), rows: rows.map(row => header.map((_, c) => parseInline(row[c] ?? ''))) });
      continue;
    }
    if (BULLET.test(line)) {
      const items = [];
      const indents = [];
      while (at < lines.length) {
        const item = BULLET.exec(lines[at]);
        if (!item) {
          if (!lines[at]?.trim()) {
            // A blank line inside a list keeps it going when another item follows.
            if (BULLET.test(lines[at + 1] ?? '')) { at++; continue; }
            break;
          }
          if (/^\s{2,}\S/.test(lines[at]) && items.length) { items.at(-1).source += ` ${lines[at++].trim()}`; continue; }
          break;
        }
        const indent = item[1].replace(/\t/g, '    ').length;
        while (indents.length && indent < indents.at(-1)) indents.pop();
        if (!indents.length || indent > indents.at(-1)) indents.push(indent);
        const task = /^\[([ xX])\]\s+(.*)$/.exec(item[3]);
        const ordered = /^\d/.test(item[2]);
        items.push({ level: Math.min(indents.length - 1, 4), ordered, start: ordered ? parseInt(item[2], 10) : 0, ...(task ? { checked: task[1] !== ' ' } : {}), source: task ? task[2] : item[3] });
        at++;
      }
      blocks.push({ type: 'list', items: items.map(({ source: text, ...item }) => ({ ...item, inline: parseInline(text) })) });
      continue;
    }
    const body = [line.trim()];
    at++;
    while (at < lines.length && !startsBlock(at)) {
      // Chinese text wraps without spaces; two trailing spaces ask for a line break.
      const hard = / {2,}$/.test(lines[at - 1]);
      const glue = hard ? '<br>' : /[\u3000-\u9fff\uff00-\uffef]$/.test(body.at(-1)) || /^[\u3000-\u9fff\uff00-\uffef]/.test(lines[at].trim()) ? '' : ' ';
      body.push(glue + lines[at].trim());
      at++;
    }
    blocks.push({ type: 'paragraph', inline: parseInline(body.join('')) });
  }
  return blocks;
}
