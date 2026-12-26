// 从消息分支、编辑后重问、重新生成。
//
// 规则（与 iOS 一致，内容从不被覆盖）：
// - 编辑：复制到这条提问为止，换成新文字，在新会话里重新回答；原会话不变。
// - 重新生成最后一轮：留在原会话，旧回答收进 reply_versions，可以切回。
// - 重新生成更早的一轮：后面的对话和工具操作都建立在旧回答上，所以在新会话里进行。
// - 分支：复制到所选消息（含）为止，不自动回答。
//
// reply_versions 是会话记录上的可选字段：{ [用户消息 id]: { active, items: [{ messages }] } }。
// 正在显示的那一版留在 display 里，对应的 messages 为 null。旧版本应用会原样保留这个字段。
import { randomUUID } from 'node:crypto';

import { mediaInputPart } from '../chat-media.js';
import { inputToText } from './protocol.js';
import { deleteSession, loadForkSnapshot, saveSessionRecord, writeFork } from './store.js';

const isAssistant = message => message?.role === 'assistant';
const isUser = message => message?.role === 'user';
const textBlocks = message => (message.content ?? []).filter(block => block.type === 'text' && block.text?.trim());

/** 没有精确上下文时（很早以前的对话），按界面上看得见的内容重建一条用户消息。 */
function userEntryFromDisplay(message) {
  const text = inputToText(message);
  const media = [];
  const missing = [];
  for (const block of message.content ?? []) {
    if (block.type !== 'data') continue;
    const url = block.source?.type === 'base64' ? `data:${block.source.media_type};base64,${block.source.data}` : block.source?.url;
    if (block.extracted || !url || !block.source.media_type?.startsWith('image/')) missing.push(block.name || 'file');
    else media.push(mediaInputPart(url, block.source.media_type));
  }
  const words = [text, missing.length ? `（原附件的内容已不在记录中：${missing.join('、')}）` : ''].filter(Boolean).join('\n\n');
  return {
    role: 'user', harness_user_id: message.id,
    content: media.length ? [...(words ? [{ type: 'text', text: words }] : []), ...media] : words,
    ...(media.length || missing.length ? { harness_user_text: text } : {}),
  };
}

function replyEntryFromDisplay(message) {
  const tools = [...new Set((message.content ?? []).filter(block => block.type === 'tool_call').map(block => block.name))];
  const text = [inputToText(message), tools.length ? `（这一轮使用过的工具：${tools.join('、')}）` : ''].filter(Boolean).join('\n\n');
  return text ? { role: 'assistant', content: text } : null;
}

/** 这条提问当时发给模型的原样内容（含附件提取的文字和随附上下文）。 */
function userEntry(record, index) {
  const message = record.display[index];
  const own = history => history?.find(entry => entry.harness_user_id === message.id);
  const found = own(record.internal);
  if (found) return found;
  // 当前上下文压缩过时，紧接着的那条回答的快照里还有。
  const reply = record.display.slice(index + 1).find(isAssistant);
  return own(reply && loadForkSnapshot(record.id, reply.id)?.internal) ?? userEntryFromDisplay(message);
}

/** display 前 keep 条对应的模型上下文与任务状态。优先用每轮的精确快照。 */
export function contextAt(record, keep) {
  const tail = [];
  for (let index = keep - 1; index >= 0; index -= 1) {
    const message = record.display[index];
    if (isUser(message)) tail.unshift(userEntry(record, index));
    else if (isAssistant(message)) {
      const snapshot = loadForkSnapshot(record.id, message.id);
      if (Array.isArray(snapshot?.internal)) {
        return { internal: [...snapshot.internal, ...tail], state: snapshot.state ?? {}, cwd: snapshot.config?.cwd ?? record.config?.cwd };
      }
      const entry = replyEntryFromDisplay(message);
      if (entry) tail.unshift(entry);
    }
  }
  return { internal: tail, state: {}, cwd: record.config?.cwd };
}

const DOCUMENTS = /(?:^|\n\n)用户附加了 \d+ 个文件，已在本机提取为文字。/;

/** 换掉用户自己的文字，保留随附上下文、图片和文档内容。 */
function rewriteEntry(entry, message, text, id) {
  const own = entry.harness_user_text;
  const hasDocuments = (message.content ?? []).some(block => block.extracted);
  const splitDocuments = value => {
    const at = hasDocuments ? value.search(DOCUMENTS) : -1;
    return at < 0 ? [value, ''] : [value.slice(0, at), value.slice(at).trimStart()];
  };
  const join = (...parts) => parts.filter(Boolean).join('\n\n');
  let content;
  if (typeof entry.content === 'string') {
    const [body, documents] = splitDocuments(entry.content);
    const context = own === undefined ? '' : own && !body.endsWith(own) ? '' : body.slice(0, body.length - own.length).trimEnd();
    content = join(context, text, documents);
  } else {
    const parts = entry.content.filter(part => part.type === 'text');
    const written = textBlocks(message).length;
    const context = parts.length > (written || (hasDocuments ? 1 : 0)) ? parts[0] : null;
    const documents = hasDocuments && parts.length ? splitDocuments(parts.at(-1).text)[1] : '';
    const words = join(text, documents);
    const media = entry.content.filter(part => part.type !== 'text');
    const mine = words ? [{ type: 'text', text: words }] : [];
    const textFirst = message.content.find(block => block.type === 'text' || block.type === 'data')?.type === 'text';
    content = [...(context ? [context] : []), ...(textFirst ? [...mine, ...media] : [...media, ...mine])];
  }
  return { ...entry, harness_user_id: id, content, ...(own !== undefined ? { harness_user_text: text } : {}) };
}

function rewriteMessage(message, text) {
  const now = new Date().toISOString();
  const block = { type: 'text', id: `txt-${randomUUID().slice(0, 8)}`, text, created_at: now, finished_at: now };
  const first = message.content.find(item => item.type === 'text' || item.type === 'data');
  const rest = message.content.filter(item => item.type !== 'text');
  const mine = text ? [block] : [];
  return {
    ...message, id: randomUUID(), created_at: now, finished_at: now,
    content: first?.type === 'text' ? [...mine, ...rest] : [...rest, ...mine],
  };
}

const SIDE_EFFECTS = /^(Write|Edit|EditLines|Bash|Computer|Browser|Git)$|^mcp__/;
const changedThings = messages => messages.some(message => (message.content ?? [])
  .some(block => block.type === 'tool_result' && block.state === 'success' && (SIDE_EFFECTS.test(block.name) || block.metadata?.office_file)));

function fork(record, { keep, display, internal, context, kind, name, before }) {
  return writeFork(record, {
    display, internal, state: context.state, cwd: context.cwd, name,
    branchFrom: {
      session_id: record.id, kind,
      // 分界线画在这条消息之后；null 表示从头开始。
      message_id: record.display[before - 1]?.id ?? null,
      // 被放弃的后半段动过文件或执行过操作：新会话里要提醒它们没有撤销。
      kept_changes: changedThings(record.display.slice(keep)),
    },
  });
}

/** 从任意一条已完成的消息（含）分出新会话。 */
export function branchAt(record, messageId, { name } = {}) {
  const index = record.display.findIndex(message => message.id === messageId);
  const message = record.display[index];
  if (!isUser(message) && !isAssistant(message)) return { status: 404, error: '消息不存在' };
  if (isAssistant(message) && message.finished_at === null) return { error: '请等待这条回复完成后再分支' };
  const context = contextAt(record, index + 1);
  return fork(record, { keep: index + 1, display: record.display.slice(0, index + 1), internal: context.internal, context, kind: 'branch', name, before: index + 1 });
}

const started = (result, user) => result.error ? result : {
  id: result.id, userId: user.id, skillIds: user.metadata?.selected_skill_ids ?? [], undo: () => deleteSession(result.id),
};

/** 复制到这条提问为止并换成新文字；返回的新会话末尾就是待回答的问题。 */
export function editAndFork(record, messageId, { text, name } = {}) {
  const index = record.display.findIndex(message => message.id === messageId);
  const message = record.display[index];
  if (!isUser(message)) return { status: 404, error: '消息不存在' };
  const words = typeof text === 'string' ? text.trim() : '';
  if (!words && !message.content.some(block => block.type === 'data')) return { status: 422, error: '消息不能为空' };
  const context = contextAt(record, index);
  const edited = rewriteMessage(message, words);
  const entry = rewriteEntry(userEntry(record, index), message, words, edited.id);
  const result = fork(record, {
    keep: index + 1, display: [...record.display.slice(0, index), edited], internal: [...context.internal, entry],
    context, kind: 'edit', name, before: index,
  });
  return started(result, edited);
}

const permissions = state => Object.fromEntries(['permission_mode', 'permission_context']
  .filter(key => state?.[key] !== undefined).map(key => [key, state[key]]));

function restoreContext(record) {
  const context = contextAt(record, record.display.length);
  record.internal = structuredClone(context.internal);
  record.state = { ...structuredClone(context.state), ...permissions(record.state) };
}

/** 为一轮提问准备重新回答：最后一轮留在原会话，更早的在新会话里。 */
export function prepareAnswer(record, messageId, { name } = {}) {
  const { display } = record;
  let index = display.findIndex(message => message.id === messageId);
  if (index < 0) return { status: 404, error: '消息不存在' };
  while (index >= 0 && !isUser(display[index])) index -= 1;
  if (index < 0) return { error: '这条回复之前没有提问，无法重新生成' };
  const user = display[index];
  const tail = display.slice(index + 1);
  if (tail.some(isUser)) {
    const context = contextAt(record, index + 1);
    return started(fork(record, {
      keep: index + 1, display: display.slice(0, index + 1), internal: context.internal, context, kind: 'regenerate', name, before: index,
    }), user);
  }

  const before = { display, internal: record.internal, state: record.state, reply_versions: record.reply_versions };
  if (tail.some(isAssistant)) {
    const items = archive(record, user.id, tail);
    items.push({ messages: null });
    record.reply_versions = { ...record.reply_versions, [user.id]: { active: items.length - 1, items } };
  }
  record.display = display.slice(0, index + 1);
  restoreContext(record);
  saveSessionRecord(record);
  return {
    id: record.id, userId: user.id, skillIds: user.metadata?.selected_skill_ids ?? [],
    undo: () => { Object.assign(record, before); if (!before.reply_versions) delete record.reply_versions; saveSessionRecord(record); },
  };
}

/** 把正在显示的回答收进它自己的那一版。没有内容的版本不保留。 */
function archive(record, userId, tail) {
  const entry = record.reply_versions?.[userId];
  const items = entry ? entry.items.map(item => ({ ...item })) : [{ messages: null }];
  const current = entry?.active ?? 0;
  if (tail.some(isAssistant)) items[current] = { messages: structuredClone(tail) };
  else items.splice(current, 1);
  return items;
}

export function selectReplyVersion(record, userId, index) {
  const entry = record.reply_versions?.[userId];
  const position = record.display.findIndex(message => message.id === userId);
  if (!entry || position < 0 || !Number.isInteger(index) || index < 0 || index >= entry.items.length) return { error: '找不到这个版本' };
  const tail = record.display.slice(position + 1);
  if (tail.some(isUser)) return { error: '后面的对话基于当前回答，不能切换' };
  if (index === entry.active) return {};
  const chosen = entry.items[index].messages;
  const items = archive(record, userId, tail);
  const active = items.findIndex(item => item.messages?.[0]?.id === chosen[0].id);
  items[active] = { messages: null };
  record.reply_versions = { ...record.reply_versions, [userId]: { active, items } };
  record.display = [...record.display.slice(0, position + 1), ...chosen];
  restoreContext(record);
  saveSessionRecord(record);
  return {};
}

/** 旧版本删掉提问时不认识其他版本：一并清掉，不留看不见的副本。返回是否有改动。 */
export function pruneReplyVersions(record) {
  const kept = Object.entries(record.reply_versions ?? {}).filter(([id]) => record.display.some(message => message.id === id));
  if (kept.length === Object.keys(record.reply_versions ?? {}).length) return false;
  record.reply_versions = Object.fromEntries(kept);
  return true;
}

/** 给界面用：只返回有多个版本的提问。 */
export function replyVersionsView(record) {
  return Object.fromEntries(Object.entries(record.reply_versions ?? {})
    .filter(([id, entry]) => entry.items?.length > 1 && record.display.some(message => message.id === id)));
}

/** 用户删掉提问或它的最后一条回答时，其他版本一并删除，不留看不见的副本。 */
export function dropReplyVersionsOf(record, messageId) {
  if (!record.reply_versions) return;
  let index = record.display.findIndex(message => message.id === messageId);
  const deletingUser = isUser(record.display[index]);
  while (index >= 0 && !isUser(record.display[index])) index -= 1;
  const user = record.display[index];
  if (!user || !record.reply_versions[user.id]) return;
  if (!deletingUser) {
    const rest = record.display.slice(index + 1);
    const end = rest.findIndex(isUser);
    if ((end < 0 ? rest : rest.slice(0, end)).some(message => isAssistant(message) && message.id !== messageId)) return;
  }
  const { [user.id]: _removed, ...others } = record.reply_versions;
  record.reply_versions = others;
}
