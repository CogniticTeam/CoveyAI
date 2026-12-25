import { sanitizeBrief } from '../briefs.js';
import { listSchedules, validateCron, createSchedule, listRuns, updateSchedule, deleteSchedule } from '../schedules.js';
import { json, readBody, apiError } from './shared.js';
import { getAgent, loadSessionRecord } from '../store.js';
import { NEXT } from './next.js';

/** 定时任务 */
export async function routeSchedules({ req, res, uiResources, url, p, method, q, desktopMemory, desktopPlugins, desktopHarness }) {
  let m;
  // ---------- 定时任务（Schedule） ----------
  // GET    /schedule/                 列表
  // POST   /schedule/                 创建（校验 agent / cron / 模型配置）
  // PATCH  /schedule/:id              更新（启用/停用、改名、改 cron 等）
  // DELETE /schedule/:id              删除
  // GET    /schedule/:id/sessions     该任务触发产生的会话（审计用，扁平记录）
  if (p === '/schedule/' && method === 'GET') {
    const schedules = listSchedules();
    return json(res, 200, { schedules, total: schedules.length });
  }
  if (p === '/schedule/' && method === 'POST') {
    const body = await readBody(req);
    if (!body.name?.trim()) return apiError(res, 422, 'name 不能为空');
    if (!body.agent_id) return apiError(res, 422, 'agent_id 不能为空');
    if (!getAgent(body.agent_id)) return apiError(res, 404, 'agent 不存在');
    if (!body.cron_expression?.trim()) return apiError(res, 422, 'cron_expression 不能为空');
    try { validateCron(body.cron_expression); }
    catch (e) { return apiError(res, 400, e?.message || String(e)); }
    if (!body.chat_model_config || !body.chat_model_config.model) {
      return apiError(res, 422, 'chat_model_config.model 不能为空');
    }
    if (body.brief !== undefined && body.brief !== null && !sanitizeBrief(body.brief)) return apiError(res, 422, '简报至少需要一个主题');
    const record = createSchedule(body);
    return json(res, 200, { schedule_id: record.id });
  }
  if ((m = p.match(/^\/schedule\/([\w-]+)\/sessions$/)) && method === 'GET') {
    // 任务删除后历史也被清空；查不到记录时返回空列表即可（前端容错）
    const runs = listRuns(m[1]);
    const sessions = runs
      .map((r) => (r.session_id ? loadSessionRecord(r.session_id) : null))
      .filter(Boolean);
    return json(res, 200, { sessions, total: sessions.length });
  }
  if ((m = p.match(/^\/schedule\/([\w-]+)$/)) && method === 'PATCH') {
    const body = await readBody(req);
    if (body.cron_expression !== undefined) {
      try { validateCron(body.cron_expression); }
      catch (e) { return apiError(res, 400, e?.message || String(e)); }
    }
    const record = updateSchedule(m[1], body);
    if (!record) return apiError(res, 404, '定时任务不存在');
    return json(res, 200, record);
  }
  if ((m = p.match(/^\/schedule\/([\w-]+)$/)) && method === 'DELETE') {
    deleteSchedule(m[1]);
    return json(res, 200, { status: 'ok' });
  }
  // /hub/mcp —— MCP 市场卡片的空态（尚未接上游）
  if (p === '/hub/mcp' && method === 'GET') return json(res, 200, []);

  return NEXT;
}
