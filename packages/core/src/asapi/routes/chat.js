import { isAbsolute } from 'node:path';
import { officeKind } from '../../office/files.js';
import { MAX_ATTACHMENTS, MAX_FILE_CHARS } from '../../attachments.js';
import { resolveQuestion, resolveConfirm, startChatRun, steerRun } from '../bridge.js';
import { renderKnowledgeContext } from '../knowledge.js';
import { inputToText } from '../protocol.js';
import { occupiedBy } from '../../projects/manager.js';
import { readBody, apiError, json } from './shared.js';
import { getAgent, listSkills, loadSessionRecord } from '../store.js';
import { NEXT } from './next.js';

/** 对话发送 */
export async function routeChat({ req, res, uiResources, url, p, method, q, desktopMemory, desktopPlugins, desktopHarness }) {
  // ---------- Chat ----------
  if (p === '/chat/' && method === 'POST') {
    const body = await readBody(req);
    const { agent_id, session_id, input } = body;
    if (!session_id || !agent_id) return apiError(res, 422, '需要 agent_id 与 session_id');
    if(body.view_mode!==undefined&&!['tocode','tochat'].includes(body.view_mode))return apiError(res,422,'无效的应用视图');

    // AskUserQuestion 作答：前端把问题面板的答案当 input POST 回来（同
    // USER_CONFIRM_RESULT，不开启新 run，只唤醒挂起的那一轮）。
    if (input && typeof input === 'object' && input.type === 'USER_QUESTION_ANSWER') {
      const r = resolveQuestion(session_id, input);
      return json(res, 200, { status: r.notRunning ? 'stale' : 'ok', session_id, resolved: r.resolved, stale: r.stale, not_running: r.notRunning });
    }

    // HITL 回复：前端把 UserConfirmResultEvent 当 input POST 回来。
    // 先于"新消息"判定处理 —— 它不会开启新一轮 run，而是唤醒挂起的那一轮。
    if (input && typeof input === 'object' && input.type === 'USER_CONFIRM_RESULT') {
      const r = resolveConfirm(session_id, input);
      if (r.notRunning) {
        // 迟到的确认答复（run 已结束/被中止/服务重启）：残留卡片已在
        // resolveConfirm 内作废。返回 200 而非 409 —— 用户没赶上不算
        // 客户端错误，前端不必弹错。
        return json(res, 200, { status: 'stale', session_id, resolved: 0, stale: r.stale, not_running: true });
      }
      return json(res, 200, { status: 'ok', session_id, resolved: r.resolved, stale: r.stale });
    }

    const sent = submitMessage(body, { desktopMemory, desktopPlugins, desktopHarness });
    return sent.error ? apiError(res, sent.status, sent.error) : json(res, 200, { status: 'ok', session_id });
  }

  return NEXT;
}

/**
 * 把一条用户消息交给会话开始运行。直接发送与排队消息共用。
 * @returns {{ status?: number, error?: string }}
 */
export function submitMessage(body, runOptions) {
  const agent = getAgent(body.agent_id);
  if (!agent) return { status: 404, error: 'agent 不存在' };
  const { payload, status, error } = readMessage(body, runOptions);
  if (error || !payload) return { status, error };
  // 两个线程不能同时改同一个文件夹（projects/manager.js）。
  const writer = occupiedBy(body.session_id);
  if (writer) return { status: 409, error: `「${writer.title}」正在使用这个文件夹，等它结束后再发` };
  const run = startChatRun(body.session_id, agent, payload, runOptions);
  return run.error ? { status: 409, error: run.error } : {};
}

/** 把一条用户消息交给正在进行的任务。返回错误说明，成功时为 null。 */
export function steerMessage(sessionId, item, runOptions) {
  const { payload, error } = readMessage({ ...item, session_id: sessionId }, runOptions);
  if (error || !payload) return error ?? '消息不能为空';
  // 工作目录、最近几轮这类隐式上下文，进行中的任务已经有了。
  return steerRun(sessionId, item, { ...payload, contextText: '' }).error ?? null;
}

/** @returns {{ payload?: object, status?: number, error?: string }} 没有内容可发时三者都没有 */
function readMessage(body, runOptions) {
  const { session_id, input, auto_context, selected_skill_ids } = body;
  const text = inputToText(input);
  // 图片输入：input.content 里的 image 块（data_url / url / base64 data 三种形态）。
  // base64 必须拼回完整 data URL（data:image/png;base64,xxx），
  // OpenAI 兼容端点只认这种形态，裸 base64 会 400。
  // 本机已提取为文字的附件（PDF / 表格 / Word / 截图识别）：data 块带 extracted.text，
  // 以文字随消息发给模型，不作为图片发送。
  const toDocument = (b) => ({
    type: 'document',
    id: typeof b.id === 'string' ? b.id : undefined,
    name: String(b.name || 'file').slice(0, 200),
    kind: String(b.extracted.kind || 'text'),
    media_type: String(b.source?.media_type || 'application/octet-stream'),
    text: b.extracted.text.slice(0, MAX_FILE_CHARS),
    meta: b.extracted.meta && typeof b.extracted.meta === 'object' ? b.extracted.meta : {},
    // Where the person picked an Office file, so the Word, Excel and PowerPoint tools can make a changed copy of it.
    ...(typeof b.extracted.path === 'string' && isAbsolute(b.extracted.path) && officeKind(b.extracted.path) ? { path: b.extracted.path } : {}),
  });
  const toImage = (b) => {
    const meta = { type: 'image', name: b.name || null, media_type: b.source?.media_type || null };
    if (b.data_url) return { data_url: b.data_url, ...meta };
    if (b.url) return { data_url: b.url, ...meta };
    if (b.source?.type === 'url' && b.source?.url) return { data_url: b.source.url, ...meta };
    if (b.source?.type === 'base64' && b.source?.data) {
      const mt = b.source.media_type || 'image/png';
      return { data_url: `data:${mt};base64,${b.source.data}`, ...meta };
    }
    return null;
  };
  // 文字、图片、文档按输入里的先后排成一列：展示、存盘和发给模型都用这一份顺序。
  const parts = [];
  let documentCount = 0;
  for (const b of Array.isArray(input?.content) ? input.content : []) {
    if (b?.type === 'text' && typeof b.text === 'string') {
      const last = parts.at(-1);
      if (last?.type === 'text') last.text += `\n${b.text}`;
      else parts.push({ type: 'text', text: b.text });
    } else if (b?.type === 'data' && typeof b.extracted?.text === 'string') {
      if (documentCount++ < MAX_ATTACHMENTS) parts.push(toDocument(b));
    } else if (b && (b.type === 'image' || b.type === 'image_url' || (b.type === 'data' && !b.extracted))) {
      const image = toImage(b);
      if (image) parts.push(image);
    }
  }
  const hasAttachments = parts.some((part) => part.type !== 'text');
  const skillIds = Array.isArray(selected_skill_ids) ? selected_skill_ids : [];
  if (skillIds.length && listSkills().some(skill => skill.enabled === false && skillIds.includes(skill.id))) {
    return { status: 409, error: '已选技能已停用，请重新选择。' };
  }
  let pluginContext;
  try { pluginContext = runOptions.desktopPlugins?.skillContext(skillIds); }
  catch { return { status: 409, error: '插件技能已停用、更新或超过选择上限，请重新选择。' }; }
  if (input && !text && !hasAttachments && !pluginContext) {
    // Older clients probe a reconnected run with an empty message. Do not replay it.
    if (!input.type && Array.isArray(input.content) && input.content.length === 0) {
      return {};
    }
    return { status: 422, error: '仅支持文本与图片输入' };
  }
  // auto_context 是"客户端隐身打包、模型可见"的隐式块：cwd/git/
  // 历史/工具列表拼成一段文本，在 internal（LLM prompt）里会拼到
  // 用户消息之前，但不入 display（用户视角历史）。
  // 会话选了知识库：按这条消息在本机检索，相关片段随隐式上下文发给模型（不进对话气泡）。
  // 深度研究只用公开网页：工作目录、最近几轮、知识库这些本机资料都不带进去，免得写进搜索词。
  const research = body.research === true && runOptions.desktopHarness === true;
  const knowledgeContext = (() => {
    if (research) return '';
    try {
      const config = loadSessionRecord(session_id)?.config;
      // 知识库只属于 Corvo：Covey 会话即使留有旧的 knowledge_config 也不检索（配置原样保留）。
      if (config?.workspace_mode === 'covey') return '';
      return renderKnowledgeContext(config?.knowledge_config, text);
    } catch { return ''; }
  })();
  const implicit = (Array.isArray(auto_context) ? auto_context : []).filter((block) => !research || String(block?.text ?? '').startsWith('[Selected skills]'));
  const contextText = [inputToText({ content: implicit }), pluginContext, knowledgeContext]
    .filter(Boolean).join('\n\n');
  if (!text && !contextText && !hasAttachments) return {}; // 续跑/空输入：no-op
  return { payload: {
    userText: text,
    userMessageId: typeof input?.id === 'string' ? input.id : undefined,
    viewMode: body.view_mode,
    contextText,
    parts,
    selected_skill_ids: skillIds,
    research,
  } };
}
