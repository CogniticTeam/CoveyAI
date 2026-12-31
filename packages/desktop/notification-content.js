// 系统通知的文字：标题是对话标题，正文是回答的开头、要批准的操作、问题或出错原因。
//
// 材料由 core 的 run-content.js 给出，敏感信息在那里已经遮盖。这里负责去 Markdown、
// 按显示宽度截断和三种语言的文案；不调用模型，也不写日志。

import { nativeText, nativeTexts, normalizeNativeLanguage } from './native-i18n.js';

// 按显示宽度算，汉字和表情算 2、拉丁字母算 1。macOS 横幅和 Windows toast
// 的正文都在两到四行之间，再长也只会被系统截掉。
export const TITLE_WIDTH = 48;
export const BODY_WIDTH = 160;
const ENOUGH_WIDTH = 40;
const NAMED_FILES = 3;

const COPY = {
  zh: {
    comma: '、', colon: '：', stop: '。',
    images: n => `生成了 ${n} 张图片`,
    files: (n, names, more) => `更新了 ${n} 个文件：${names}${more ? ' 等' : ''}`,
    empty: '这次回复没有文字，点击查看', code: '回答是一段代码，点击查看',
    temporary: '临时对话', temporaryDone: '回答已完成',
    failed: '出错了', limit: '已到步数上限，任务停在半途，点击可以继续',
    briefFailed: '简报没有生成', approval: '需要你批准', question: '需要你回答', more: n => `（共 ${n} 个问题）`,
    computerAccess: '需要你授权：操作电脑要用到屏幕录制和辅助功能权限',
    tools: {
      Bash: '运行命令', Read: '读取文件', Write: '写入文件', Edit: '修改文件', Git: '执行 Git 操作', Computer: '操作电脑',
      Browser: '操作浏览器', WebPreview: '预览网页', WebFetch: '读取网页', WebSearch: '搜索网页', Checkpoint: '管理检查点',
      MemorySave: '保存记忆', MemoryForget: '删除记忆', Subagent: '运行子代理', AgentRun: '运行子代理',
      mcp: (tool, server) => `使用 ${server} 的 ${tool}`, other: '执行一个操作',
    },
    targets: {
      Bash: t => `运行 ${t}`, Read: t => `读取 ${t}`, Write: t => `写入 ${t}`, Edit: t => `修改 ${t}`, Git: t => `执行 ${t}`,
      Computer: t => `操作「${t}」`, Browser: t => `在浏览器打开 ${t}`, WebPreview: t => `预览 ${t}`, WebFetch: t => `读取网页 ${t}`,
    },
    reasons: {
      auth: '模型的 API Key 无效或未设置', signin: '登录已失效，请重新登录', permission: '没有权限使用这个模型', missing: '找不到这个模型或接口',
      rate: '请求太频繁或额度不足，请稍后再试', server: '模型服务暂时不可用，请稍后再试', network: '连不上模型服务，请检查网络',
      context: '对话太长，超过了模型的上限', disk: '磁盘空间不足', blocked: '被规则阻止', unknown: '任务意外停止，点击查看',
    },
  },
  'zh-Hant': {
    comma: '、', colon: '：', stop: '。',
    images: n => `產生了 ${n} 張圖片`,
    files: (n, names, more) => `更新了 ${n} 個檔案：${names}${more ? ' 等' : ''}`,
    empty: '這次回覆沒有文字，點擊查看', code: '回答是一段程式碼，點擊查看',
    temporary: '臨時對話', temporaryDone: '回答已完成',
    failed: '出錯了', limit: '已到步數上限，任務停在半途，點擊可以繼續',
    briefFailed: '簡報沒有產生', approval: '需要你批准', question: '需要你回答', more: n => `（共 ${n} 個問題）`,
    computerAccess: '需要你授權：操作電腦要用到螢幕錄製和輔助使用權限',
    tools: {
      Bash: '執行命令', Read: '讀取檔案', Write: '寫入檔案', Edit: '修改檔案', Git: '執行 Git 操作', Computer: '操作電腦',
      Browser: '操作瀏覽器', WebPreview: '預覽網頁', WebFetch: '讀取網頁', WebSearch: '搜尋網頁', Checkpoint: '管理檢查點',
      MemorySave: '儲存記憶', MemoryForget: '刪除記憶', Subagent: '執行子代理', AgentRun: '執行子代理',
      mcp: (tool, server) => `使用 ${server} 的 ${tool}`, other: '執行一個操作',
    },
    targets: {
      Bash: t => `執行 ${t}`, Read: t => `讀取 ${t}`, Write: t => `寫入 ${t}`, Edit: t => `修改 ${t}`, Git: t => `執行 ${t}`,
      Computer: t => `操作「${t}」`, Browser: t => `在瀏覽器開啟 ${t}`, WebPreview: t => `預覽 ${t}`, WebFetch: t => `讀取網頁 ${t}`,
    },
    reasons: {
      auth: '模型的 API Key 無效或未設定', signin: '登入已失效，請重新登入', permission: '沒有權限使用這個模型', missing: '找不到這個模型或介面',
      rate: '請求太頻繁或額度不足，請稍後再試', server: '模型服務暫時無法使用，請稍後再試', network: '連不上模型服務，請檢查網路',
      context: '對話太長，超過了模型的上限', disk: '磁碟空間不足', blocked: '被規則阻止', unknown: '任務意外停止，點擊查看',
    },
  },
  en: {
    comma: ', ', colon: ': ', stop: '. ',
    images: n => `Created ${n} image${n === 1 ? '' : 's'}`,
    files: (n, names, more) => `Updated ${n} file${n === 1 ? '' : 's'}: ${names}${more ? ' and more' : ''}`,
    empty: 'The reply has no text. Click to view it.', code: 'The answer is a block of code. Click to view it.',
    temporary: 'Temporary chat', temporaryDone: 'The reply is ready',
    failed: 'Something went wrong', limit: 'Stopped at the step limit before finishing. Click to continue.',
    briefFailed: 'The brief was not created', approval: 'Needs your approval', question: 'Needs your answer', more: n => ` (${n} questions)`,
    computerAccess: 'Needs your permission: screen recording and accessibility access to use this computer',
    tools: {
      Bash: 'run a command', Read: 'read a file', Write: 'write a file', Edit: 'edit a file', Git: 'run a Git command', Computer: 'use this computer',
      Browser: 'use the browser', WebPreview: 'preview a page', WebFetch: 'read a web page', WebSearch: 'search the web', Checkpoint: 'manage checkpoints',
      MemorySave: 'save a memory', MemoryForget: 'delete a memory', Subagent: 'run a subagent', AgentRun: 'run a subagent',
      mcp: (tool, server) => `use ${tool} from ${server}`, other: 'perform an action',
    },
    targets: {
      Bash: t => `run ${t}`, Read: t => `read ${t}`, Write: t => `write ${t}`, Edit: t => `edit ${t}`, Git: t => `run ${t}`,
      Computer: t => `use ${t}`, Browser: t => `open ${t} in the browser`, WebPreview: t => `preview ${t}`, WebFetch: t => `read ${t}`,
    },
    reasons: {
      auth: 'the model’s API key is missing or invalid', signin: 'your sign-in has expired, sign in again', permission: 'you don’t have access to this model', missing: 'the model or endpoint was not found',
      rate: 'too many requests or not enough quota, try again later', server: 'the model service is unavailable, try again later',
      network: 'can’t reach the model service, check your network', context: 'the conversation is too long for this model',
      disk: 'the disk is full', blocked: 'blocked by a rule', unknown: 'the task stopped unexpectedly, click to view it',
    },
  },
};

export function copyLocale(language = '') {
  const value = String(language).toLowerCase().replaceAll('_', '-');
  if (/^zh-(?:hant|tw|hk|mo)/.test(value)) return 'zh-Hant';
  if (/^zh/.test(value)) return 'zh';
  return 'en';
}

const fill = (text, values) => String(text).replace(/\{(\w+)\}/g, (all, key) => (key in values ? String(values[key]) : all));
/** One sentence with a number in it. A language gives the forms its plural rules need: { one, few, many, other }. */
function counted(language, forms, n, values = {}) {
  let rule = 'other';
  try { if (Intl.PluralRules.supportedLocalesOf(language).length) rule = new Intl.PluralRules(language).select(n); else if (n === 1) rule = 'one'; } catch { /* other */ }
  return fill(forms[rule] ?? forms.other, { n, ...values });
}

const translated = new Map();
/** The texts of a language: written here for Chinese and English, made from its sentences in native-texts/ otherwise. */
function copyFor(language) {
  const texts = nativeTexts(language, 'notifications');
  if (!texts) return COPY[copyLocale(language)];
  if (translated.has(texts)) return translated.get(texts);
  const locale = normalizeNativeLanguage(language);
  const copy = {
    ...COPY.en, ...texts,
    images: n => counted(locale, texts.images, n),
    files: (n, names, more) => fill(counted(locale, texts.files, n), { names: more ? fill(texts.andMore, { names }) : names }),
    more: n => ` (${counted(locale, texts.questions, n)})`,
    tools: { ...COPY.en.tools, ...texts.tools, mcp: (tool, server) => fill(texts.tools.mcp, { tool, server }) },
    targets: Object.fromEntries(Object.entries(texts.targets).map(([name, text]) => [name, target => fill(text, { target })])),
    reasons: { ...COPY.en.reasons, ...texts.reasons },
  };
  translated.set(texts, copy);
  return copy;
}

// ---------------------------------------------------------------- 截断

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' });
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const WIDE = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]|\p{Extended_Pictographic}|\p{Regional_Indicator}/u;

export function displayWidth(text) {
  let width = 0;
  for (const { segment } of graphemes.segment(text)) width += WIDE.test(segment) ? 2 : 1;
  return width;
}

/** 按显示宽度截断并加省略号；不切断表情和组合字符，拉丁文字尽量停在词尾。 */
export function truncate(text, limit) {
  const value = String(text || '').trim();
  let width = 0, end = 0;
  for (const { segment, index } of graphemes.segment(value)) {
    const next = width + (WIDE.test(segment) ? 2 : 1);
    if (next > limit) {
      let cut = value.slice(0, end);
      const space = cut.lastIndexOf(' ');
      if (/[\p{Script=Latin}\d]$/u.test(cut) && /^[\p{Script=Latin}\d]/u.test(value.slice(end)) && space > cut.length * 0.6) cut = cut.slice(0, space);
      return `${cut.replace(/[\s，。、；：,.;:!?！？-]+$/u, '')}…`;
    }
    // 给省略号留一格。
    if (next <= limit - 1) end = index + segment.length;
    width = next;
  }
  return value;
}

// ---------------------------------------------------------------- 去 Markdown

const inline = line => line
  .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
  .replace(/\[([^\]]+)\]\((?:[^()]|\([^)]*\))*\)/g, '$1')
  .replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1')
  .replace(/\[\^[^\]]+\]/g, '')
  .replace(/<(https?:\/\/[^>\s]+)>/g, '$1')
  .replace(/https?:\/\/([^\s/?#)）\]】，。；、]+)[^\s)）\]】，。；、]*/g, '$1')
  .replace(/<\/?(?:a|abbr|b|big|blockquote|br|center|code|del|details|div|em|font|h[1-6]|hr|i|img|ins|kbd|li|mark|ol|p|pre|s|small|span|strong|sub|summary|sup|table|tbody|td|th|thead|tr|u|ul)(?:\s[^>]*)?\/?>/gi, '')
  .replace(/`+([^`]*)`+/g, '$1')
  .replace(/(\*\*\*|\*\*|~~)(?=\S)(.+?)(?<=\S)\1/g, '$2')
  .replace(/(?<![\w*])\*(?=[^\s*])([^*]+?)(?<=\S)\*(?![\w*])/g, '$1')
  .replace(/(?<!\w)(__|_)(?=\S)(.+?)(?<=\S)\1(?!\w)/g, '$2')
  .replace(/\\([\\`*_{}[\]()#+.!|>~-])/g, '$1')
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
  // 控制字符会让 Windows 的 toast XML 失效，方向控制符能伪装文字。
  .replace(/[\p{Cc}\u200B\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/gu, ' ')
  .replace(/\s+/g, ' ').trim();

/** Markdown → 一段纯文字。代码块、图片去掉；有正文时不要小标题，只有表格时取前几行。 */
export function plainText(markdown) {
  const source = String(markdown || '')
    .replace(/\r\n?/g, '\n')
    .replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '')
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .replace(/^[ \t]*\$\$[\s\S]*?(?:\$\$|(?![\s\S]))/gm, '\n');
  const headings = [], lines = [], rows = [];
  let fence = '';
  for (const raw of source.split('\n')) {
    const mark = /^\s*(`{3,}|~{3,})(.*)$/.exec(raw);
    if (fence) { if (mark?.[1].startsWith(fence) && !mark[2].trim()) fence = ''; continue; }
    if (mark && !mark[2].includes('`')) { fence = mark[1]; continue; }
    let line = raw.trim().replace(/^(?:>\s?)+/, '');
    if (/^\|/.test(line)) {
      const cells = line.split('|').map(inline).filter(cell => cell && !/^:?-+:?$/.test(cell));
      if (cells.length && rows.length < 3) rows.push({ text: cells.join(' · '), item: true });
      continue;
    }
    if (!line || /^(?:[-*_=]\s*){3,}$/.test(line) || /^\[[^\]]+\]:\s/.test(line)) continue;
    const heading = /^#{1,6}\s+(.*?)\s*#*$/.exec(line);
    if (heading) { const text = inline(heading[1]); if (text) headings.push({ text }); continue; }
    const item = /^(?:[-*+•]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?/.exec(line);
    if (item) line = line.slice(item[0].length);
    const text = inline(line);
    if (text) lines.push({ text, item: !!item });
  }
  let out = '';
  for (const { text, item } of [lines, headings, rows].find(list => list.length) || []) {
    if (!out) { out = text; continue; }
    const wide = CJK.test(out);
    if (/[，。、；：！？…]$/.test(out)) out += text;
    else if (/[\p{P}]$/u.test(out) && !/[)\]"'”’）」』%]$/.test(out)) out += ` ${text}`;
    else out += `${item ? (wide ? '；' : '; ') : (wide ? '。' : '. ')}${text}`;
  }
  return out;
}

const FILLER = /^(?:好的|好|收到|明白了?|没问题|沒問題|sure(?: thing)?|okay|ok|certainly|of course|got it|absolutely)\s*[!！。.，,~～]+\s*$/i;

/** 回答开头有意义的一两句。 */
export function opening(markdown, limit = BODY_WIDTH) {
  const parts = [...sentences.segment(plainText(markdown))].map(part => part.segment).filter(part => part.trim());
  while (parts.length > 1 && FILLER.test(parts[0])) parts.shift();
  let out = '';
  for (const [index, part] of parts.entries()) {
    if (index >= 2 && displayWidth(out) >= ENOUGH_WIDTH) break;
    if (out && displayWidth(out + part.trimEnd()) > limit && displayWidth(out) >= ENOUGH_WIDTH) break;
    out += part;
    if (displayWidth(out) > limit) break;
  }
  return truncate(out, limit);
}

// ---------------------------------------------------------------- 文案

const one = text => plainText(text).trim();

function approvalText(tool, copy) {
  const name = String(tool?.name || '');
  const target = String(tool?.target || '').replace(/[\p{Cc}\u200B-\u200F\u202A-\u202E\u2066-\u2069]/gu, ' ').replace(/\s+/g, ' ').trim();
  if (target && copy.targets[name]) return copy.targets[name](target);
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  if (mcp) return copy.tools.mcp(mcp[2].replaceAll('_', ' '), mcp[1].replaceAll('_', ' '));
  return typeof copy.tools[name] === 'string' ? copy.tools[name] : copy.tools.other;
}

const STATUS_REASONS = { 401: 'auth', 402: 'rate', 403: 'permission', 404: 'missing', 413: 'context', 429: 'rate' };
const REASON_PATTERNS = [
  ['network', /无法连接|网络请求失败|ECONN\w+|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ENETUNREACH|fetch failed|network|timed? ?out|socket hang up/i],
  ['context', /上下文长度|context.{0,20}(?:length|window|size)|too long/i],
  ['auth', /api[ _-]?key|unauthorized|authentication/i],
  ['rate', /rate.?limit|too many requests|quota|insufficient (?:balance|credit)|额度|限流|过于频繁/i],
  ['signin', /重新登录|请先登录|授权.{0,6}(?:过期|失效)/],
  ['disk', /ENOSPC|no space left/i],
  ['server', /没有发来任何内容|overloaded|service unavailable|bad gateway|internal server error/i],
];
// 堆栈、路径、JSON、标识符和内部错误名不给用户看。
const TECHNICAL = /[{}[\]<>=\\]|\bat .+:\d+|(?:^|\s)(?:\/|~\/|[A-Z]:)\S+|\w+Error\b|\b[a-z]+[A-Z]\w*\b|\b\w+_\w+\b|\b[A-Z]{5,}\b|undefined|\bnull\b|未配置/;

/** 错误信息 → 用户看得懂的原因。 */
export function failureReason(error, language) {
  const locale = copyLocale(language), { reasons, colon } = copyFor(language);
  const message = one(error?.message);
  const readable = message && !TECHNICAL.test(message) && (locale === 'en' ? false : /\p{Script=Han}/u.test(message));
  if (error?.type === 'blocked') return readable ? `${reasons.blocked}${colon}${message}` : reasons.blocked;
  const status = Number(/(?:模型服务错误|HTTP)\s*(\d{3})/.exec(message)?.[1]);
  if (STATUS_REASONS[status]) return reasons[STATUS_REASONS[status]];
  if (status >= 500) return reasons.server;
  if (REASON_PATTERNS[0][1].test(message)) return reasons.network;
  // core 写给用户的中文说明比归类更具体，例如“额度将于 18:30 恢复”。
  if (readable) return opening(message);
  const hit = REASON_PATTERNS.find(([, pattern]) => pattern.test(message));
  return reasons[hit ? hit[0] : 'unknown'];
}

function bodyText(notice, content, language) {
  const copy = copyFor(language);
  if (notice.kind === 'completed') {
    const text = opening(content.text);
    if (text) return text;
    const files = content.files || [];
    const made = [
      content.images > 0 ? copy.images(content.images) : '',
      files.length ? copy.files(files.length, files.slice(0, NAMED_FILES).join(copy.comma), files.length > NAMED_FILES) : '',
    ].filter(Boolean);
    return made.join(copy.stop) || (/```|~~~/.test(content.text || '') ? copy.code : copy.empty);
  }
  if (notice.kind === 'failed') {
    if (notice.reason === 'exceed_max_iters') return copy.limit;
    return `${notice.brief ? copy.briefFailed : copy.failed}${copy.colon}${failureReason(content.error, language)}`;
  }
  if (notice.action === 'question') {
    const question = one(content.question);
    if (!question) return copy.question;
    const more = content.questions > 1 ? copy.more(content.questions) : '';
    return `${truncate(question, BODY_WIDTH - displayWidth(more))}${more}`;
  }
  if (notice.action === 'computer_access') return copy.computerAccess;
  return `${copy.approval}${copy.colon}${approvalText(content.tool, copy)}`;
}

/** 任务通知的标题和正文；不需要通知的事件返回 null。 */
export function taskNotificationCopy(notice, language) {
  if (!['completed', 'failed', 'needs_action'].includes(notice?.kind)) return null;
  let content = {};
  // 取内容失败（会话记录损坏等）时通知照发，用通用文案。
  try { content = (typeof notice.content === 'function' ? notice.content() : notice.content) || {}; } catch { /* 见上 */ }
  if (content.temporary) {
    // 通知会留在通知中心：临时对话只说状态，不带标题、问题和回答。
    const copy = copyFor(language);
    return {
      title: copy.temporary,
      body: notice.kind === 'completed' ? copy.temporaryDone : notice.kind === 'failed' ? copy.failed
        : notice.action === 'question' ? copy.question : notice.action === 'computer_access' ? copy.computerAccess : copy.approval,
    };
  }
  return {
    title: truncate(one(content.title) || one(content.prompt), TITLE_WIDTH) || 'Covey',
    body: truncate(bodyText(notice, content, language), BODY_WIDTH),
  };
}

const inboxText = language => (normalizeNativeLanguage(language) === 'zh' ? '收到一条 Covey 消息' : nativeText(language, 'You have a new message'));

/** 账户消息通知：标题和正文来自这条消息；没取到时用通用文案。 */
export function messageNotificationCopy(message, language) {
  const title = truncate(one(message?.title), TITLE_WIDTH), body = opening(message?.body);
  if (title && body) return { title, body };
  return { title: 'Covey', body: title || body || inboxText(language) };
}
