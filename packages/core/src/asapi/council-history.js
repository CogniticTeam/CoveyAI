// 多模型议会已下线。旧的议会记录（ASAPI_DIR/councils/*.json）在启动时各生成一条普通对话，
// 这样在历史里照常打开、搜索、导出、删除，继续发送时就是普通对话。
//
// - 原文件不改不删；对话 id 由记录 id 决定，所以重复启动不会重复生成。
// - 用户删除这条对话时原文件一并删除（见 store.js 的 deleteSession），下次启动不会再出现。
// - origin.type 为 'council'：只用来标明来源。
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { loadConfig } from '../config.js';
import { adoptDesktopModel, defaultAgent } from './imported-session.js';
import { ASAPI_DIR, COUNCILS_DIR, buildSessionRecord, councilSessionId, saveSessionRecord, sessionExists } from './store.js';

const LABELS = {
  zh: { answers: '各模型的回答', by: '综合答案由 {{name}} 给出', review: '对其他回答的评审', rank: '第 {{rank}} 名（{{points}} 分）', noAnswer: '没有回答', noSynthesis: '没有综合答案', partial: '未完成' },
  en: { answers: 'Answers from each model', by: 'Final answer by {{name}}', review: 'Review of the other answers', rank: '#{{rank}} ({{points}} points)', noAnswer: 'No answer', noSynthesis: 'No final answer', partial: 'Unfinished' },
};
/** 继续对话时，每个模型的回答最多带多少字进上下文；界面显示的是全文。 */
const CONTEXT_ANSWER_MAX = 4000;

const fill = (template, vars) => template.replace(/\{\{(\w+)\}\}/g, (_, key) => String(vars[key] ?? ''));
const textOf = stage => (typeof stage?.text === 'string' ? stage.text.trim() : '');
const nameOf = member => String(member.label || member.model || '').split(' / ')[0] || '?';

/** 把 Markdown 标题降 by 级（代码块内不动），排在小节标题之下。 */
export function demoteHeadings(text, by) {
  let fence = null;
  return text.split('\n').map((line) => {
    const mark = line.match(/^\s*(`{3,}|~{3,})/);
    if (mark) { if (!fence) fence = mark[1][0]; else if (mark[1][0] === fence) fence = null; return line; }
    if (fence) return line;
    return line.replace(/^(#{1,6})(\s)/, (_, hashes, space) => `${'#'.repeat(Math.min(6, hashes.length + by))}${space}`);
  }).join('\n');
}

/** 一条议会记录 → 助手消息全文。full=false 时不含互评、回答截短，用作继续对话的上下文。 */
export function councilReply(record, { full = true } = {}) {
  const L = LABELS[/[\u3400-\u9fff]/.test(record.question) ? 'zh' : 'en'];
  const members = Array.isArray(record.members) ? record.members : [];
  const out = [];
  const stageText = (stage, empty) => {
    const text = textOf(stage);
    if (!text) return `_${empty}${stage?.error ? `: ${stage.error}` : ''}_`;
    return stage.status === 'done' ? text : `${text}\n\n_${L.partial}_`;
  };
  out.push(stageText(record.synthesis, L.noSynthesis));
  const chair = members.find(member => member.letter === record.synthesis?.by);
  if (chair && textOf(record.synthesis)) out.push(`_${fill(L.by, { name: nameOf(chair) })}_`);
  out.push('---', `## ${L.answers}`);
  for (const member of members) {
    const rank = record.tally?.voters && member.answer?.status === 'done' ? (record.tally.order || []).indexOf(member.letter) + 1 : 0;
    const score = rank > 0 ? ` · ${fill(L.rank, { rank, points: record.tally.points?.[member.letter] ?? 0 })}` : '';
    out.push(`### ${member.letter}. ${nameOf(member)}${score}`);
    const answer = demoteHeadings(stageText(member.answer, L.noAnswer), 3);
    out.push(full || answer.length <= CONTEXT_ANSWER_MAX ? answer : `${answer.slice(0, CONTEXT_ANSWER_MAX)}…`);
    // 评审末尾的 {"ranking":[…]} 只供计票，名次已写在标题里。
    const review = full ? textOf(member.critique).replace(/\{[^{}]*"ranking"\s*:\s*\[[^\]]*\][^{}]*\}\s*$/, '').trim() : '';
    if (review) out.push(`#### ${L.review}`, demoteHeadings(review, 4));
  }
  return out.join('\n\n');
}

function toSession(record, agentId) {
  const at = record.created_at || new Date().toISOString();
  const session = buildSessionRecord({
    id: councilSessionId(record.id), agent_id: agentId, coveyCfg: loadConfig(), cwd: null,
    origin: { type: 'council', council_id: record.id },
  });
  const line = String(record.title || '').trim() || record.question.split('\n').map(part => part.trim()).find(Boolean) || '';
  session.config.name = line.replace(/\s+/g, ' ').slice(0, 120);
  session.config.naming = { auto: false };
  session.config.application_mode = 'tocode';
  session.config.task_mode = 'work';
  // 继续对话用这台电脑最近使用的模型；没有时用当时主席的模型。
  if (!adoptDesktopModel(session) && !session.config.chat_model_config?.credential_id) {
    const members = record.members || [];
    const member = members.find(one => one.letter === record.synthesis?.by) || members[0];
    if (member?.credential_id && member.model) session.config.chat_model_config = { type: member.type, credential_id: member.credential_id, model: member.model };
  }
  const end = record.updated_at || at;
  const message = (role, text, time) => ({
    id: randomUUID(), name: role, role,
    content: [{ id: randomUUID(), type: 'text', text, created_at: time, finished_at: time }],
    metadata: { council_id: record.id }, created_at: time, finished_at: time, finished_reason: 'completed',
  });
  session.display = [message('user', record.question, at), message('assistant', councilReply(record), end)];
  session.internal = [{ role: 'user', content: record.question }, { role: 'assistant', content: councilReply(record, { full: false }) }];
  session.created_at = at;
  session.updated_at = end;
  return session;
}

/** 启动时调用。返回这次新生成的对话数；单条记录读不了就跳过并原样留着。 */
export function importCouncilHistory() {
  if (!existsSync(COUNCILS_DIR)) return 0;
  let created = 0, agentId = null;
  for (const file of readdirSync(COUNCILS_DIR)) {
    const id = /^([\w-]{1,64})\.json$/.exec(file)?.[1];
    if (!id || sessionExists(councilSessionId(id))) continue;
    try {
      const record = JSON.parse(readFileSync(join(COUNCILS_DIR, file), 'utf8'));
      if (typeof record?.question !== 'string' || !record.question.trim()) continue;
      agentId ??= defaultAgent();
      if (!agentId) return created;
      mkdirSync(join(ASAPI_DIR, 'sessions'), { recursive: true });
      saveSessionRecord(toSession({ ...record, id }, agentId), { touch: false });
      created += 1;
    } catch (error) {
      console.warn(`[council] 旧议会记录 ${id} 没能转成对话：${error?.message || error}`);
    }
  }
  return created;
}
