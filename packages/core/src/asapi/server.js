// ASAPI HTTP 服务（多模型列表 + SPA fallback 全量改造版本）
// - 完整实现：/health /agent /sessions(/messages /stream /interrupt) /chat /credential /model /workspace
// - 空态 stub：/hub/mcp（MCP 市场尚未接上游）
// - 定时任务：/schedule CRUD + /schedule/:id/sessions（见 asapi/schedules.js）
// - Covey 扩展：/admin/reset /admin/config /admin/workspace-recents /admin/models /admin/models-config
// - 静态托管 desktop/frontend/dist（SPA fallback 收紧到页面导航）
import { createServer } from 'node:http';
import { isDeepStrictEqual } from 'node:util';
import { loadConfig } from '../config.js';
import { getAgent, createSessionRecord, listSessionRecords, loadSessionRecord, saveSessionRecord } from './store.js';
import { accessBlockReason, setAccessBlock } from './access.js';
import { startChatRun, isRunning, hasActiveRuns, interrupt, notifySession } from './bridge.js';
import { configureMessageQueue, sweepQueued } from './message-queue.js';
import { briefPrompt, briefSessionName, previousBriefText } from './briefs.js';
import { importCouncilHistory } from './council-history.js';
import { listRuns, startScheduler, setScheduleFireHandler, setSchedulePauseProvider, evaluateSchedules } from './schedules.js';
import { routeAdmin } from './routes/admin.js';
import { routeHooks } from './routes/hooks.js';
import { routeCodeIndex } from './routes/code-index.js';
import { routePermissionRules } from './routes/permission-rules.js';
import { routeMemory } from './routes/memory.js';
import { routeAttachments } from './routes/attachments.js';
import { routeTerminal } from './routes/terminal.js';
import { routeModelsAndAgents } from './routes/models-and-agents.js';
import { routeSessions } from './routes/sessions.js';
import { routeChat, steerMessage, submitMessage } from './routes/chat.js';
import { routeQueue } from './routes/queue.js';
import { routeCredentials } from './routes/credentials.js';
import { routeModels } from './routes/models.js';
import { routeWorkspace } from './routes/workspace.js';
import { routeSchedules } from './routes/schedules.js';
import { routeSkillHubs } from './routes/skill-hubs.js';
import { routeKnowledge } from './routes/knowledge.js';
import { routeSuggest } from './routes/suggest.js';
import { NEXT } from './routes/next.js';
import { sweepTemporaryCheckpoints, temporarySessionIds } from './temporary-sessions.js';
import { apiError, isLoopbackOrigin, isPageNavigation, json, serveStatic } from './routes/shared.js';
import { foreignRequestReason, localAccessReason } from './local-access.js';

let uiUpdatePaused=false;

/**
 * 会返回 JSON 的路径前缀。没进这张表的 GET 会落到静态托管（返回 index.html）。
 * 加新端点时务必同步这里 —— 否则前端拿到 HTML 去 JSON.parse，
 * 报错是 "Unexpected token '<', "<!doctype "... is not valid JSON"，很难倒查到路由。
 */
const API_PREFIXES = [
  '/agent', '/sessions', '/chat', '/credential', '/model', '/workspace',
  '/schedule', '/hub', '/skill', '/mcp', '/mcp-workshop', '/knowledge',
  '/health', '/tts-model', '/embedding-model', '/permission', '/commands',
  // 旧 /traces 仍需走 API 的 404，不能误落到 SPA 静态首页。
  '/tools', '/hooks', '/traces', '/admin', '/memories', '/memory-config', '/terminal', '/git', '/automations', '/notifications',
  '/teams',
];

export { accessBlockReason };
export { onRunAttention } from './run-attention.js';
export { describeSession } from './run-content.js';
export { onRunActivity, activeRuns } from './run-activity.js';
export { closeTerminals, terminalCommandRunning } from './terminal.js';
// 桌面端「停止电脑控制」按钮用：中止某个会话正在进行的回复。
export { interrupt as interruptRun, closeTemporarySessions } from './bridge.js';

/**
 * The local service without its port: queued messages, schedules and the handler for one request. Desktop puts an HTTP
 * server in front of it (startASAPIServer); the web chat calls it directly inside the page.
 * @returns {{ handle: (req: object, res: object) => Promise<void>, start: () => void }}
 */
export function createService({
  uiResources, desktopMemory = false, desktopPlugins = null, desktopHarness = false, accessToken = '',
} = {}) {
  setSchedulePauseProvider(()=>uiUpdatePaused);
  const handle = async (req, res) => {
    try { await route(req, res, uiResources, { desktopMemory, desktopPlugins, desktopHarness, accessToken }); }
    catch (e) { apiError(res, 500, e?.message || String(e)); }
  };
  // 排队的消息轮到时，走与直接发送相同的流程；用它自己的模型，工作目录取当前值。
  configureMessageQueue({
    isRunning,
    notify: (id) => notifySession(id, 'queue_updated'),
    steer: (id, item) => steerMessage(id, item, { desktopMemory, desktopPlugins, desktopHarness }),
    dispatch: (id, item, onRejected) => {
      const record = loadSessionRecord(id);
      if (!record) return '会话不存在';
      if (item.chat_model_config && !isDeepStrictEqual({ ...record.config.chat_model_config, user_selected: true }, { ...item.chat_model_config, user_selected: true })) {
        record.config.chat_model_config = { ...item.chat_model_config, user_selected: true };
        saveSessionRecord(record);
      }
      const context = `[Loaded context]\n- CWD: ${record.config.cwd || 'workspace root'}`;
      return submitMessage({
        ...item, session_id: id,
        auto_context: [{ type: 'text', text: context }, ...(item.auto_context ?? [])],
      }, { desktopMemory, desktopPlugins, desktopHarness, queued: true, onRejected }).error ?? null;
    },
  });
  // 定时任务到点：建一个归属该 agent 的会话，用任务描述当首条消息跑一轮。
  // 无人值守，权限模式取任务配置（默认 dont_ask），失败由调度器记入执行历史。
  setScheduleFireHandler((sched, { catchUpFrom = null, now = new Date() } = {}) => {
    if (accessBlockReason()) throw new Error(accessBlockReason());
    const agent = getAgent(sched.agent_id);
    if (!agent) throw new Error('agent 不存在');
    const record = createSessionRecord({
      agent_id: sched.agent_id,
      chat_model_config: sched.data?.chat_model_config || null,
      fallback_chat_model_config: null,
      coveyCfg: loadConfig(),
      cwd: null,
    });
    const brief = sched.data?.brief;
    let userText = sched.data?.description || sched.data?.name || '';
    if (brief) {
      // 定时简报：只读（explore + 禁用本机工具，见 briefs.js），按期命名，带上一期用于去重。
      const timeZone = sched.data.timezone || 'UTC';
      const lastSession = listRuns(sched.id).map(run => run.session_id && loadSessionRecord(run.session_id)).find(Boolean);
      userText = briefPrompt(brief, { now, timeZone, previous: previousBriefText(lastSession), catchUpFrom });
      record.config.name = briefSessionName(brief, now, timeZone);
      record.config.naming = { auto: false };
      record.config.brief = { schedule_id: sched.id, ...(catchUpFrom ? { catch_up: true } : {}) };
      record.state.permission_mode = 'explore';
    } else {
      record.state.permission_mode = sched.data?.permission_mode || 'dont_ask';
    }
    saveSessionRecord(record);
    startChatRun(record.id, agent, { userText },
      { desktopMemory, desktopHarness, scheduled: true });
    return record.id;
  });
  sweepTemporaryCheckpoints();
  sweepQueued();
  importCouncilHistory(); // 旧议会记录 → 普通对话；没有时只看一眼目录
  return { handle, start: startScheduler }; // startScheduler: 幂等单例；interval 已 unref
}

export function startASAPIServer({ port = 0, host = '127.0.0.1', ...options } = {}) {
  const service = createService(options);
  const server = createServer(service.handle);
  return new Promise((resolve, reject) => {
    // listen 失败（如固定端口被占）必须 reject，否则 Promise 永远挂起，
    // 调用方连降级重试的机会都没有。
    server.once('error', reject);
    server.listen(port, host, () => {
      service.start();
      resolve(server);
    });
  });
}

export function setDesktopAccessBlocked(source, message) {
  const previous = accessBlockReason();
  setAccessBlock(source, message);
  if (message && previous !== accessBlockReason()) for (const id of [...listSessionRecords().map(session => session.id), ...temporarySessionIds()]) interrupt(id);
}

// Pause new mutations atomically after all runs finish; never interrupts an existing run.
export function acquireUIUpdateLock(){
  if(hasActiveRuns()||uiUpdatePaused)return null;
  uiUpdatePaused=true;
  setAccessBlock('ui-update','界面正在更新，请稍后重试');
  return ()=>{uiUpdatePaused=false;setAccessBlock('ui-update','');void evaluateSchedules().catch(()=>{});};
}

// 路由按功能拆成独立的处理函数，按顺序尝试；某个函数没有处理就返回 NEXT，交给下一个。
// 顺序与拆分前的 if 链完全一致（前面的匹配优先），新增端点放进对应的功能函数里。
const ROUTES = [routeAdmin, routeHooks, routeCodeIndex, routePermissionRules, routeMemory, routeAttachments, routeTerminal, routeModelsAndAgents, routeSessions, routeQueue, routeChat, routeCredentials, routeModels, routeWorkspace, routeSchedules, routeSkillHubs, routeKnowledge, routeSuggest];

/** 技能的编号可以含点（如 `next.js`），所以 /hub/skill/ 下面没有静态文件。 */
const looksLikeFile = (p) => /\.[a-zA-Z0-9]+$/.test(p) && !p.startsWith('/hub/skill/');

async function route(req, res, uiResources, { desktopMemory, desktopPlugins, desktopHarness, accessToken }) {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  const method = req.method;
  const q = Object.fromEntries(url.searchParams);

  // ---------- 来源与访问凭证（见 local-access.js） ----------
  // 必须在任何处理之前：静态页面和 /health 只查来源，其余一律是接口，还要查本次启动的访问凭证。
  const isApi = !(method === 'GET' && (p === '/health' || looksLikeFile(p) || !API_PREFIXES.some((pre) => p.startsWith(pre))));
  const refused = isApi ? localAccessReason(req.headers, method === 'OPTIONS' ? '' : accessToken) : foreignRequestReason(req.headers);
  if (refused) return apiError(res, 403, `Forbidden: ${refused}`);

  const uiBootstrapWrite=uiUpdatePaused&&!accessBlockReason('ui-update')&&['/admin/tochat-config','/admin/models-config'].includes(p);
  if (accessBlockReason() && !uiBootstrapWrite && method !== 'GET' && method !== 'OPTIONS' && !p.endsWith('/interrupt')) {
    return apiError(res, 403, accessBlockReason());
  }

  // ---------- CORS 预检 ----------
  // 浏览器 dev 环境跨端口调试：预检直接放行合法 loopback 来源。
  if (method === 'OPTIONS') {
    const origin = req.headers['origin'];
    if (origin && isLoopbackOrigin(req)) {
      res.writeHead(204, {
        'access-control-allow-origin': origin,
        'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
        'access-control-allow-headers': 'content-type, authorization, x-user-id',
        'access-control-max-age': '86400',
        vary: 'Origin',
      });
      res.end();
      return;
    }
  }

  // ---------- 静态前端 ----------
  // 带文件扩展名的 GET（favicon、资源文件）优先走静态，避免 /agent 等前缀误吞
  // 技能来源页的地址带点（/skill/clawhub.ai）或与 /skill/:id 同形，刷新页面时要回到界面。
  if (method === 'GET' && /^\/skill\/[^/]+$/.test(p) && isPageNavigation(req)) return serveStatic('/', res, uiResources);
  if (method === 'GET' && looksLikeFile(p)) {
    return serveStatic(p, res, uiResources);
  }
  // 无扩展名的 GET：API 前缀走路由，其余当 SPA 路由丢给静态托管。
  // 注意：这张表必须覆盖**所有** API 前缀 —— 漏一个就会被 serveStatic 吃掉并
  // 返回 index.html，前端拿到 HTML 去 JSON.parse，症状是莫名其妙的
  // "Unexpected token '<'，<!doctype ... is not valid JSON"。
  if (method === 'GET' && !API_PREFIXES.some((pre) => p.startsWith(pre))) {
    return serveStatic(p, res, uiResources);
  }

  if (p === '/health' && method === 'GET') {
    return json(res, 200, { status: 'ok', version: '0.1.0', components: {} });
  }

  const ctx = { req, res, uiResources, url, p, method, q, desktopMemory, desktopPlugins, desktopHarness };
  for (const handler of ROUTES) {
    const result = await handler(ctx);
    if (result !== NEXT) return result;
  }

  // ---------- 最终兜底 ----------
  // "页面导航"（浏览器地址栏 / Cmd+R）才回 SPA 页面（index.html）。
  // fetch/XHR 只带 Sec-Fetch-Dest: empty 或 Accept 不含 text/html——走到这里说明是
  // 未被任何 handler 匹配的 API 调用（典型：旧进程缺新端点），必须回 404 JSON，
  // 否则前端 res.json() 会因 "<!doctype" 抛出无从定位的 SyntaxError。
  if (method === 'GET' && !/\.[a-zA-Z0-9]+$/.test(p) && isPageNavigation(req)) {
    return serveStatic(p, res, uiResources);
  }
  apiError(res, 404, `接口不存在: ${method} ${p}`);
}

// CLI 直跑入口：node asapi/server.js [port]
if (process.argv[1] && process.argv[1].endsWith('asapi/server.js')) {
  const port = Number(process.argv[2] || 3210);
  startASAPIServer({ port }).then((srv) => {
    console.log(`Covey ASAPI 服务已启动: http://127.0.0.1:${srv.address().port}`);
  });
}

export { CREDENTIAL_SCHEMAS, VISION_INPUT_TYPES, apiError, builtinCredential, coveyAccountOrigin, coveyCredential, enabledModels, findTsserverNear, hubView, inputTypesFor, isCustomModel, isLoopbackHost, isPageNavigation, json, loadSymbolIndexStats, modelCards, readBody, serveStatic, whichSync } from './routes/shared.js';
