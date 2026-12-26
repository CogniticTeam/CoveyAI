// 系统通知要显示的内容：从会话和本轮回复里取出标题、最终回答、要批准的操作、问题或出错原因。
//
// 这里只取材料并遮盖敏感信息；去 Markdown、截断和各语言文案在桌面端 notification-content.js。
// 结果只在本机进程内交给系统通知，不写日志、不上传，也不进推送。
import { maskSecrets } from '../secret-text.js';
import { redact } from '../security.js';
import { DEFAULT_TITLE, placeholderTitle } from '../title-rules.js';
import { loadSessionRecord } from './store.js';
import { isTemporarySessionId } from './temporary-sessions.js';

const MAX_TEXT = 6000;
export const MASK = '••••';

const SECRET_WORD = '(?:token(?!s)|secret|password|passwd|passphrase|api[_-]?key|access[_-]?key|private[_-]?key|credentials?)';
const QUOTED_OR_WORD = `(?:"[^"\\n]*"|'[^'\\n]*'|[^\\s"'，。；,;&|]+)`;
// 先用界面共用的规则（../secret-text.js），再加这些只用于通知的：通知会出现在锁屏上，短密码、哈希样的长串也遮盖，而且不留首尾。
const PATTERNS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, MASK],
  [/\b([a-z][a-z0-9+.-]{0,20}:\/\/)[^\s/@]{1,300}@/gi, `$1${MASK}@`],
  [/([?&](?:token|access_token|key|api_?key|sig|signature|auth|secret|password|code)=)[^&\s"'<>)]+/gi, `$1${MASK}`],
  [/(\bAuthorization["']?\s*[:=]\s*["']?(?:(?:Basic|Bearer|Token)\s+)?)[^\s"']+/gi, `$1${MASK}`],
  [new RegExp(`(\\s--?[\\w-]{0,30}${SECRET_WORD}[\\w-]{0,30}[=\\s]\\s*)${QUOTED_OR_WORD}`, 'gi'), `$1${MASK}`],
  [new RegExp(`((?<![\\w-])[\\w-]{0,40}${SECRET_WORD}[\\w-]{0,40}["']?\\s*[=:：]\\s*)${QUOTED_OR_WORD}`, 'gi'), `$1${MASK}`],
  [/((?:密码|密碼|口令|密钥|密鑰|金鑰|令牌|权杖|權杖)\s*(?:是|为|為|：|:|=)\s*)[^\s，。；,;]+/g, `$1${MASK}`],
  [/(\b(?:mysql|mysqldump|mariadb|sshpass)\b[^|;\n]{0,200}?\s-p\s?)[^\s-]\S*/g, `$1${MASK}`],
  [/(\s(?:-u|--user)[=\s]\s*["']?[^\s:"']{1,100}:)[^\s"']+/g, `$1${MASK}`],
  [/\beyJ[\w-]{8,}(?:\.[\w-]+){0,2}/g, MASK],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{12,}|\bAIza[\w-]{20,}|\bgithub_pat_\w{10,}/g, MASK],
  [/\b(?=[a-z]*\d)(?=\d*[a-z])[a-z0-9]{32,}\b/gi, MASK],
];

/** 遮盖密钥、令牌、密码等。登记过的密钥也会遮盖，而且不留首尾字符。 */
export function maskForDisplay(value) {
  if (typeof value !== 'string' || !value) return '';
  // redact() 用 *** 打码，和 Markdown 的加粗混在一起分不清，所以先把原文里的 *** 换走。
  let text = redact(value.slice(0, MAX_TEXT).replaceAll('***', '\uE000'))
    .replace(/[\w.~+/-]{4}\*{3}[\w.~+/-]{2}/g, MASK)
    .replaceAll('***', MASK)
    .replaceAll('\uE000', '***');
  text = maskSecrets(text, { mask: () => MASK });
  for (const [pattern, replacement] of PATTERNS) text = text.replace(pattern, replacement);
  return text;
}

const textOf = blocks => (Array.isArray(blocks) ? blocks : [])
  .filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n\n').trim();

const fileName = path => String(path || '').split(/[\\/]/).filter(Boolean).at(-1) || '';

function parseArgs(input) {
  if (input && typeof input === 'object') return input;
  try { const args = JSON.parse(input || '{}'); return args && typeof args === 'object' ? args : {}; }
  catch { return {}; }
}

/** 会话标题；还没有正式标题时给出第一条问题，由通知截取开头。 */
export function describeSession(sessionId, fallbackPrompt = '') {
  // 通知会留在系统的通知中心，临时对话不带任何内容。
  if (isTemporarySessionId(sessionId)) return { temporary: true };
  let record = null;
  try { record = loadSessionRecord(sessionId); } catch { /* 记录读不出来时用通用标题 */ }
  const first = textOf((record?.display || []).find(message => message?.role === 'user')?.content) || fallbackPrompt || '';
  const name = String(record?.config?.name || '').trim();
  const named = name && name !== DEFAULT_TITLE && name !== placeholderTitle(first);
  return { title: named ? maskForDisplay(name) : '', prompt: maskForDisplay(first) };
}

// 看图、截屏得到的图片不是产出。
const VIEWING_TOOLS = /^(?:Read|Computer|Browser|WebPreview|WebFetch)$|screenshot|snapshot/i;

/** 本轮回复的最终回答、产出的图片数和改动的文件名。 */
export function describeReply(blocks = []) {
  const calls = new Map(blocks.filter(block => block?.type === 'tool_call').map(block => [block.id, block]));
  const isImage = block => block?.type === 'data' && String(block.source?.media_type || '').startsWith('image/');
  const files = new Set();
  let images = 0;
  for (const block of blocks) {
    if (isImage(block)) images += 1;
    if (block?.type !== 'tool_result' || block.state !== 'success') continue;
    if (!VIEWING_TOOLS.test(block.name || '') && Array.isArray(block.output)) images += block.output.filter(isImage).length;
    if (block.metadata?.office_file?.name) files.add(fileName(block.metadata.office_file.name));
    if (block.name === 'Write' || block.name === 'Edit') {
      const args = parseArgs(calls.get(block.id)?.input);
      const name = fileName(args.path ?? args.file_path);
      if (name) files.add(name);
    }
  }
  // 工具调用之前的文字多是“我先看一下…”，最后一次工具调用之后的才是回答。
  const lastTool = blocks.findLastIndex(block => block?.type === 'tool_call' || block?.type === 'tool_result');
  const answer = textOf(blocks.slice(lastTool + 1));
  return {
    text: maskForDisplay(answer || (images || files.size ? '' : textOf(blocks))),
    images,
    files: [...files].map(maskForDisplay),
  };
}

/** 要批准的操作：工具名和它要动的对象（命令、文件名、网站、应用）。 */
export function describeToolCall(call) {
  const name = String(call?.name || '');
  const args = parseArgs(call?.input);
  let target = '';
  if (name === 'Bash') {
    // 先整条遮盖再取行，跨行的密钥才认得出来。
    const lines = maskForDisplay(String(args.command || '')).split('\n').map(line => line.trim()).filter(Boolean);
    const shown = lines.find(line => !line.startsWith('#')) || lines[0] || '';
    target = lines.length > 1 && shown ? `${shown} …` : shown;
  } else if (['Read', 'Write', 'Edit', 'Word', 'Excel', 'PowerPoint'].includes(name)) target = fileName(args.path ?? args.file_path);
  else if (name === 'Git') target = ['git', args.subcommand].filter(Boolean).join(' ');
  else if (name === 'Computer') target = String(args.target_app || '');
  else if (typeof args.url === 'string') { try { target = new URL(args.url).hostname; } catch { /* 不是网址 */ } }
  return { name, target: maskForDisplay(target) };
}

/**
 * 一条注意事件的通知内容。
 * @param {string} sessionId
 * @param {any} event 触发通知的会话事件
 * @param {{ blocks?: any[], userText?: string }} [run] 本轮回复的内容块和用户输入
 */
export function describeRunEvent(sessionId, event, { blocks = [], userText = '' } = {}) {
  const session = describeSession(sessionId, userText);
  if (session.temporary) return session;
  const value = event?.value || {};
  if (event?.type === 'REPLY_END') {
    if (event.finished_reason === 'completed') return { ...session, ...describeReply(blocks || []) };
    return { ...session, error: { type: String(event.error?.type || ''), message: maskForDisplay(event.error?.message) } };
  }
  if (event?.type === 'REQUIRE_USER_CONFIRM') return { ...session, tool: describeToolCall(event.tool_calls?.[0]) };
  if (event?.name === 'subagent_require_user_confirm') return { ...session, tool: describeToolCall(value.event?.tool_calls?.[0]) };
  if (event?.name === 'user_question_requested') {
    const questions = Array.isArray(value.questions) ? value.questions : [];
    return { ...session, question: maskForDisplay(questions[0]?.question), questions: questions.length };
  }
  return session;
}
