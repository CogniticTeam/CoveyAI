import { sanitizeBrief } from '../briefs.js';
import { createSchedule, deleteSchedule, describeSchedules, listRuns, runScheduleNow, scheduleCalendar, updateSchedule } from '../schedules.js';
import { json, readBody, apiError } from './shared.js';
import { getAgent, loadSessionRecord, sessionExists } from '../store.js';
import { NEXT } from './next.js';

/** 执行记录，带上能打开的对话（用户可能已经删掉）。旧记录没有状态，从对话的最后一条回复得出。 */
function describeRun(run) {
  const exists = !!run.session_id && sessionExists(run.session_id);
  const status = run.status ?? ((!run.session_id || (exists && loadSessionRecord(run.session_id)?.display?.findLast((message) => message.role === 'assistant')?.finished_reason === 'error'))
    ? 'failed' : 'completed');
  return { ...run, status, session_id: exists ? run.session_id : null };
}

/** 定时任务 */
export async function routeSchedules({ req, res, uiResources, url, p, method, q, desktopMemory, desktopPlugins, desktopHarness }) {
  let m;
  // ---------- 定时任务（Schedule） ----------
  // GET    /schedule/                     列表（带下次运行、等待原因、最近一次执行）
  // POST   /schedule/                     创建
  // PATCH  /schedule/:id                  更新（改内容、改时间、暂停、恢复）
  // DELETE /schedule/:id                  删除
  // POST   /schedule/:id/run              立即运行一次
  // GET    /schedule/:id/runs             执行记录
  // GET    /schedule/calendar?from=&to=   日历上的执行和计划时刻
  if (p === '/schedule/' && method === 'GET') {
    const schedules = describeSchedules();
    return json(res, 200, { schedules, total: schedules.length });
  }
  if (p === '/schedule/calendar' && method === 'GET') {
    const from = new Date(q.from), to = new Date(q.to);
    if (!(from <= to) || to - from > 62 * 24 * 60 * 60_000) return apiError(res, 422, '时间范围不正确');
    return json(res, 200, { items: scheduleCalendar(from, to) });
  }
  if (p === '/schedule/' && method === 'POST') {
    const body = await readBody(req);
    if (!body.name?.trim()) return apiError(res, 422, 'name 不能为空');
    if (!body.agent_id) return apiError(res, 422, 'agent_id 不能为空');
    if (!getAgent(body.agent_id)) return apiError(res, 404, 'agent 不存在');
    if (!body.cron_expression?.trim()) return apiError(res, 422, 'cron_expression 不能为空');
    if (!body.chat_model_config || !body.chat_model_config.model) {
      return apiError(res, 422, 'chat_model_config.model 不能为空');
    }
    if (body.brief !== undefined && body.brief !== null && !sanitizeBrief(body.brief)) return apiError(res, 422, '简报至少需要一个主题');
    try { return json(res, 200, { schedule_id: createSchedule(body).id }); }
    catch (e) { return apiError(res, 400, e?.message || String(e)); }
  }
  if ((m = p.match(/^\/schedule\/([\w-]+)\/run$/)) && method === 'POST') {
    const started = await runScheduleNow(m[1]);
    if (!started) return apiError(res, 404, '定时任务不存在');
    if (started.busy) return apiError(res, 409, '这个任务正在运行');
    return json(res, 200, { session_id: started.sessionId });
  }
  if ((m = p.match(/^\/schedule\/([\w-]+)\/runs$/)) && method === 'GET') {
    const runs = listRuns(m[1]).map(describeRun);
    return json(res, 200, { runs, total: runs.length });
  }
  if ((m = p.match(/^\/schedule\/([\w-]+)$/)) && method === 'PATCH') {
    const body = await readBody(req);
    if (body.brief && !sanitizeBrief(body.brief)) return apiError(res, 422, '简报至少需要一个主题');
    try {
      const record = updateSchedule(m[1], body);
      return record ? json(res, 200, record) : apiError(res, 404, '定时任务不存在');
    } catch (e) { return apiError(res, 400, e?.message || String(e)); }
  }
  if ((m = p.match(/^\/schedule\/([\w-]+)$/)) && method === 'DELETE') {
    deleteSchedule(m[1]);
    return json(res, 200, { status: 'ok' });
  }
  // /hub/mcp —— MCP 市场卡片的空态（尚未接上游）
  if (p === '/hub/mcp' && method === 'GET') return json(res, 200, []);

  return NEXT;
}
