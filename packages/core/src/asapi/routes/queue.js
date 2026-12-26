import { clearQueued, enqueueMessage, listQueued, releaseQueued, removeQueued, reorderQueued, steerQueued, updateQueued } from '../message-queue.js';
import { loadSessionRecord } from '../store.js';
import { NEXT } from './next.js';
import { apiError, json, readBody } from './shared.js';

/** 运行中提交的下一条消息（见 message-queue.js）。每个写操作都返回最新队列。 */
export async function routeQueue({ req, res, p, method }) {
  const m = p.match(/^\/sessions\/([\w-]+)\/queue(?:\/([\w-]+))?$/);
  if (!m) return NEXT;
  const [, id, itemId] = m;
  if (!loadSessionRecord(id)) { clearQueued(id); return apiError(res, 404, '会话不存在'); }
  const body = method === 'GET' || method === 'DELETE' ? {} : (await readBody(req)) ?? {};
  let result = {};
  if (!itemId && method === 'POST') {
    const { agent_id, view_mode, input, auto_context, selected_skill_ids, skills, chat_model_config, held, research } = body;
    if (!agent_id || !Array.isArray(input?.content) || !input.content.length) return apiError(res, 422, '需要 agent_id 与消息内容');
    result = enqueueMessage(id, { agent_id, view_mode, input, auto_context, selected_skill_ids, skills, chat_model_config, ...(research === true ? { research: true } : {}) }, { held: held ? 'failed' : null });
  } else if (itemId === 'order' && method === 'PATCH') {
    if (!Array.isArray(body.ids)) return apiError(res, 422, '需要 ids');
    reorderQueued(id, body.ids);
  } else if (itemId === 'release' && method === 'POST') {
    result = releaseQueued(id, body.item_id);
  } else if (itemId === 'steer' && method === 'POST') {
    if (typeof body.item_id !== 'string') return apiError(res, 422, '需要 item_id');
    result = steerQueued(id, body.item_id);
  } else if (itemId && method === 'PATCH') {
    result = updateQueued(id, itemId, { text: body.text, removeBlocks: Array.isArray(body.remove_blocks) ? body.remove_blocks : [], editing: body.editing });
  } else if (itemId && method === 'DELETE') {
    removeQueued(id, itemId);
  } else if (itemId || method !== 'GET') {
    return NEXT;
  }
  if (result.error) return json(res, 409, { detail: result.error, code: result.code });
  return json(res, 200, {
    items: listQueued(id).map(({ id: item, created_at, input, skills, chat_model_config, held, editing, error, research }) => (
      { id: item, created_at, content: input.content, skills: skills ?? [], chat_model_config, held, editing, error, ...(research ? { research } : {}) })),
  });
}
