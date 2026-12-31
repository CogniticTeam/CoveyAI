import { setBuiltinAuth, builtinAuth, setBuiltinCatalog, setBuiltinConcurrency, setBuiltinContextLimit, isOfficialModelGateway, withPoolModels } from '../../builtin-models.js';
import { loadCommands } from '../../commands.js';
import { loadConfig, saveConfig, DEFAULT_CONFIG } from '../../config.js';
import { discoverLocalModels } from '../../discover.js';
import { realpathAllowMissing } from '../../security.js';
import { readGitInfo, runGit } from '../../tools/git.js';
import { normalizeMcpServers, invalidateChangedMcpClients } from '../../tools/mcp.js';
import { hasActiveRuns, loadExtraTools } from '../bridge.js';
import { routeCodex } from '../codex.js';
import { json, readBody, apiError, coveyAccountOrigin } from './shared.js';
import { clearAllQueued } from '../message-queue.js';
import { clearAllSessions, loadSessionRecord, listWorkspaceRecents, listSessionRecords } from '../store.js';
import { usageMilestoneStatus, acknowledgeUsageMilestone } from '../usage-store.js';
import { usageStats, ensureUsageHistoryImported } from '../usage.js';
import { NEXT } from './next.js';

/** 管理端点：账号、配置等 /admin/* */
export async function routeAdmin({ req, res, uiResources, url, p, method, q, desktopMemory, desktopPlugins, desktopHarness }) {
  // ---------- 管理端点（Covey 扩展，非 agentscope 协议） ----------
  // 设置窗口的「清空所有会话」：只删对话
  if (p.startsWith('/admin/codex/')) return routeCodex(req, res, p, json);
  if (p === '/admin/reset' && method === 'POST') {
    if (hasActiveRuns()) return apiError(res, 409, '会话正在运行，先中止再清空');
    let { sessions, complete } = clearAllSessions();
    try { clearAllQueued(); } catch { complete = false; }
    if (!complete) return json(res, 500, { detail: '部分会话没有删除，请重试', code: 'RESET_INCOMPLETE' });
    return json(res, 200, { status: 'ok', sessions });
  }

  // 使用统计（设置窗口「使用统计」板块）：聚合本地用量与会话数据
  // 与 sessions 的创建/更新时间，纯读操作。
  if (p === '/admin/usage-stats' && method === 'GET') {
    return json(res, 200, usageStats());
  }
  if (p === '/admin/usage-milestones' && method === 'GET') {
    ensureUsageHistoryImported();
    return json(res, 200, usageMilestoneStatus());
  }
  const milestoneAck = p.match(/^\/admin\/usage-milestones\/(\d+)\/ack$/);
  if (milestoneAck && method === 'POST') {
    const threshold = Number(milestoneAck[1]);
    const acknowledged = acknowledgeUsageMilestone(threshold);
    if (acknowledged === null) return apiError(res, 404, '里程碑不存在或尚未达到');
    if (!acknowledged) return apiError(res, 500, '里程碑确认尚未保存，请重试');
    return json(res, 200, { status: 'ok', ...usageMilestoneStatus() });
  }

  // 读取生效 baseURL/model/apiKey 不回明文
  if (p === '/admin/config' && method === 'GET') {
    const cfg = loadConfig();
    return json(res, 200, { baseURL: cfg.baseURL, model: cfg.model, apiKeySet: !!cfg.apiKey });
  }
  // 写入：apiKey 空字符串/缺省 = 保留原值
  if (p === '/admin/tochat-config' && method === 'POST') {
    try {
      const { baseURL, authToken } = await readBody(req);
      const origin = coveyAccountOrigin(baseURL);
      if (!origin || typeof authToken !== 'string' || !/^[a-zA-Z0-9._~-]{0,512}$/.test(authToken)) {
        return apiError(res, 422, 'Covey 账户连接配置无效');
      }
      setBuiltinAuth({ baseURL: origin, authToken });
      return json(res, 200, { connected: !!authToken });
    } catch {
      return apiError(res, 400, 'Covey 账户连接配置无效');
    }
  }
  if (p === '/admin/tochat-quota' && method === 'GET') {
    const { baseURL, authToken } = builtinAuth({});
    if (!authToken) return apiError(res, 401, '请先登录 Covey');
    try {
      const upstream = await fetch(baseURL + '/tochat/quota', {
        method, redirect: 'error', signal: AbortSignal.timeout(12000),
        headers: { authorization: `Bearer ${authToken}`, 'content-type': 'application/json' },
      });
      const data = withPoolModels(await upstream.json());
      const current = builtinAuth({});
      if (current.baseURL !== baseURL || current.authToken !== authToken) return apiError(res, 409, 'Covey 账号已切换');
      if (upstream.ok && Array.isArray(data.models)) setBuiltinCatalog(data.models, data.catalogRevision);
      if (upstream.ok) { setBuiltinConcurrency(data.limits?.concurrentRequests); setBuiltinContextLimit(data.limits?.contextTokens); }
      return json(res, upstream.status, data);
    } catch {
      return apiError(res, 502, 'Covey 官方额度暂不可用');
    }
  }
  if (p === '/admin/config' && method === 'POST') {
    try {
      const body = await readBody(req);
      if (typeof body.baseURL === 'string' && isOfficialModelGateway(body.baseURL)) {
        return apiError(res, 422, '官方模型服务已下线，请配置自定义模型地址');
      }
      const patch = {};
      if (typeof body.baseURL === 'string' && body.baseURL.trim()) patch.baseURL = body.baseURL.trim().replace(/\/+$/, '');
      if (typeof body.model === 'string' && body.model.trim()) patch.model = body.model.trim();
      if (typeof body.apiKey === 'string' && body.apiKey.trim()) patch.apiKey = body.apiKey.trim();
      const next = saveConfig(patch);
      return json(res, 200, { status: 'ok', baseURL: next.baseURL, model: next.model, apiKeySet: !!next.apiKey });
    } catch (e) { return apiError(res, 400, e?.message || String(e)); }
  }
  // Agent 运行行为（上下文压缩/工具输出/迭代轮数）：与 /admin/config 物理隔离，
  // 防止设置窗口误把 baseURL/apiKey 之外的东西写入连接配置。
  if (p === '/admin/runtime' && method === 'GET') {
    const cfg = loadConfig();
    return json(res, 200, {
      maxTokensBudget: cfg.maxTokensBudget,
      toolOutputLimit: cfg.toolOutputLimit,
      maxTurns: cfg.maxTurns,
      persistentShell: cfg.persistentShell !== false,
      shellSandbox: cfg.shellSandbox !== false,
      shellNetworkAccess: cfg.shellNetworkAccess === true,
      injectProjectContext: cfg.injectProjectContext !== false,
      repoMapInject: cfg.repoMapInject !== false,
      checkpointEnabled: cfg.checkpointEnabled !== false,
      vision: cfg.vision ?? null,
      allowedRoots: cfg.allowedRoots || [],
      hooksEnabled: cfg.hooksEnabled !== false,
      trustProjectHooks: cfg.trustProjectHooks === true,
      trustProjectHooksFor: cfg.trustProjectHooksFor || [],
      changesAware: cfg.changesAware !== false,
      changesLimit: cfg.changesLimit ?? 12,
      lspServers: cfg.lspServers || {},
      mcpServers: Object.fromEntries(Object.entries(normalizeMcpServers(cfg.mcpServers)).map(([name, { headers, ...server }]) => [name, server]))
    });
  }
  if (p === '/admin/runtime' && method === 'POST') {
    try {
      const body = await readBody(req);
      const patch = {};
      // 数值字段：缺省/非法用 type=number 判定，限定合法区间防误输入
      const int = (v, min, max, fallback) => {
        const n = Number(v);
        if (!Number.isFinite(n)) return fallback;
        return Math.max(min, Math.min(max, Math.round(n)));
      };
      if (body.maxTokensBudget !== undefined) {
        patch.maxTokensBudget = int(body.maxTokensBudget, 2000, 200000, DEFAULT_CONFIG.maxTokensBudget);
      }
      if (body.toolOutputLimit !== undefined) {
        patch.toolOutputLimit = int(body.toolOutputLimit, 200, 50000, DEFAULT_CONFIG.toolOutputLimit);
      }
      if (body.maxTurns !== undefined) {
        patch.maxTurns = int(body.maxTurns, 1, 200, DEFAULT_CONFIG.maxTurns);
      }
      // 行为开关（布尔）
      for (const k of [
        'persistentShell', 'shellSandbox', 'shellNetworkAccess', 'injectProjectContext', 'repoMapInject', 'checkpointEnabled',
        'hooksEnabled', 'trustProjectHooks', 'changesAware'
      ]) {
        if (typeof body[k] === 'boolean') patch[k] = body[k];
      }
      if (body.changesLimit !== undefined) patch.changesLimit = int(body.changesLimit, 0, 50, DEFAULT_CONFIG.changesLimit);
      if (Array.isArray(body.trustProjectHooksFor)) {
        patch.trustProjectHooksFor = body.trustProjectHooksFor
          .filter((p) => typeof p === 'string' && p.startsWith('/')).slice(0, 50);
      }
      if (body.mcpServers !== undefined) {
        // 与 lspServers 同级信任（用户自己的配置），但结构收紧：
        // 键做工具名安全字符，command 必须是非空字符串
        const current = normalizeMcpServers(loadConfig().mcpServers);
        const requested = normalizeMcpServers(body.mcpServers);
        for (const [name, server] of Object.entries(requested)) {
          if (server.url && server.url === current[name]?.url && body.mcpServers[name]?.headers === undefined) {
            server.headers = current[name].headers;
          }
        }
        patch.mcpServers = requested;
      }
      if (body.lspServers && typeof body.lspServers === 'object' && !Array.isArray(body.lspServers)) {
        const clean = {};
        for (const [ext, v] of Object.entries(body.lspServers).slice(0, 20)) {
          if (!ext.startsWith('.')) continue;
          if (typeof v === 'string') { clean[ext] = { command: v, args: [] }; continue; }
          if (!v || typeof v.command !== 'string') continue;
          const srv = { command: v.command, args: Array.isArray(v.args) ? v.args.slice(0, 10).map(String) : [] };
          // initializationOptions / env 必须透传：typescript-language-server 拿不到
          // tsserver.path 会直接退出，而"一键启用"写进去的正是这个 —— 只放行
          // command/args 会让按钮看起来生效、实际用不了。
          if (v.initializationOptions && typeof v.initializationOptions === 'object') {
            const json = JSON.stringify(v.initializationOptions);
            if (json.length <= 8000) srv.initializationOptions = JSON.parse(json);
          }
          if (v.env && typeof v.env === 'object' && !Array.isArray(v.env)) {
            srv.env = Object.fromEntries(Object.entries(v.env).slice(0, 20).map(([k, val]) => [String(k), String(val)]));
          }
          clean[ext] = srv;
        }
        patch.lspServers = clean;
      }
      // vision: null=自动，true/false 强制
      if (body.vision === null || typeof body.vision === 'boolean') patch.vision = body.vision;
      // allowedRoots：只接受绝对路径数组（沙箱的显式放行目录）
      if (Array.isArray(body.allowedRoots)) {
        patch.allowedRoots = body.allowedRoots
          .filter((p) => typeof p === 'string' && p.startsWith('/'))
          .slice(0, 20);
      }
      if (!Object.keys(patch).length) {
        return apiError(res, 400, '没有可识别的 runtime 字段');
      }
      const previousMcp = patch.mcpServers ? loadConfig().mcpServers : null;
      const next = saveConfig(patch);
      if (patch.mcpServers) invalidateChangedMcpClients(previousMcp, next.mcpServers);
      return json(res, 200, {
        status: 'ok',
        maxTokensBudget: next.maxTokensBudget,
        toolOutputLimit: next.toolOutputLimit,
        maxTurns: next.maxTurns,
        persistentShell: next.persistentShell !== false,
        shellSandbox: next.shellSandbox !== false,
        shellNetworkAccess: next.shellNetworkAccess === true,
        injectProjectContext: next.injectProjectContext !== false,
        repoMapInject: next.repoMapInject !== false,
        checkpointEnabled: next.checkpointEnabled !== false,
        vision: next.vision ?? null,
        allowedRoots: next.allowedRoots || [],
        hooksEnabled: next.hooksEnabled !== false,
        trustProjectHooks: next.trustProjectHooks === true,
        trustProjectHooksFor: next.trustProjectHooksFor || [],
        changesAware: next.changesAware !== false,
        changesLimit: next.changesLimit ?? 12,
        lspServers: next.lspServers || {}
      });
    } catch (e) { return apiError(res, 400, e?.message || String(e)); }
  }
  // 把某个目录初始化为 git 仓库（首次用 git 工具/变更预览前的必要一步）
  if (p === '/admin/git-init' && method === 'POST') {
    try {
      const body = await readBody(req);
      const cwd = body?.cwd
        || (body?.session_id ? loadSessionRecord(body.session_id)?.config?.cwd : null);
      if (!cwd) return apiError(res, 422, '需要 cwd 或带工作目录的 session_id');
      const root = realpathAllowMissing(cwd);
      const info = await readGitInfo(root);
      if (info.is_repo) return json(res, 200, { status: 'ok', already: true, git: info });
      const r = await runGit(['init'], root);
      if (!r.ok) return apiError(res, 500, (r.stderr || 'git init 失败').trim());
      return json(res, 200, { status: 'ok', already: false, git: await readGitInfo(root) });
    } catch (e) { return apiError(res, 400, e?.message || String(e)); }
  }
  if (p === '/admin/workspace-recents' && method === 'GET') {
    return json(res, 200, { recents: listWorkspaceRecents() });
  }
  /**
   * "现在该用哪个工作目录" —— 给设置页用（它不属于任何会话）。
   *
   * 为什么不让前端自己拼：候选来源有两个（最近工作目录 → 最近有目录的会话），
   * 而且都得过 realpath 归一化，否则 /var 与 /private/var 会让"刚信任又失效"。
   * 这些知识属于后端，前端只该问一句"是哪个目录"。
   */
  if (p === '/admin/current-workspace' && method === 'GET') {
    const recents = listWorkspaceRecents();
    if (recents.length) {
      return json(res, 200, { cwd: realpathAllowMissing(recents[0]), source: 'recent', alternatives: recents.slice(0, 8) });
    }
    const withCwd = listSessionRecords().find((r) => r?.config?.cwd);
    if (withCwd) {
      return json(res, 200, { cwd: realpathAllowMissing(withCwd.config.cwd), source: 'session', alternatives: [] });
    }
    return json(res, 200, { cwd: null, source: null, alternatives: [] });
  }
  // 本地模型自动发现：扫 Ollama / LM Studio / vLLM 等默认端口，填配置一键可用
  if (p === '/admin/local-models' && method === 'GET') {
    try {
      const found = await discoverLocalModels({ timeout: Number(q.timeout) || 800 });
      return json(res, 200, { providers: found, total: found.length });
    } catch (e) { return apiError(res, 502, `探测本地模型失败: ${e?.message || e}`); }
  }
  // 自定义斜杠命令（提示词模板）：/review、/commit-msg 这类
  if (p === '/commands' && method === 'GET') {
    const cwd = q.session_id ? (loadSessionRecord(q.session_id)?.config?.cwd || null) : null;
    return json(res, 200, loadCommands(cwd));
  }
  // 额外工具（项目级 / 用户级）：让前端也能看到"哪些自定义工具被加载了"
  if (p === '/tools/extra' && method === 'GET') {
    const cwd = q.session_id ? (loadSessionRecord(q.session_id)?.config?.cwd || null) : null;
    try {
      const tools = await loadExtraTools(cwd || null);
      return json(res, 200, tools.map((t) => ({ name: t.name, description: t.description || '' })));
    } catch (e) { return apiError(res, 500, e?.message || String(e)); }
  }

  return NEXT;
}
