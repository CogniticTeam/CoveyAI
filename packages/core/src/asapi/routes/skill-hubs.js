import { loadConfig } from '../../config.js';
import { listServers as mcpListServers, listTemplates as mcpListTemplates, importServers as mcpImportServers, addServer as mcpAddServer, updateServer as mcpUpdateServer, removeServer as mcpRemoveServer, probeServer as mcpProbeServer, callTool as mcpCallTool } from '../../tools/mcp-workshop.js';
import { mcpStatus } from '../../tools/mcp.js';
import { HubError } from '../hub-error.js';
import { HUBS, providerFor } from '../hubs.js';
import { json, hubView, apiError, readBody, isPageNavigation, serveStatic } from './shared.js';
import { findSkillByCardId, installSkill, listSkills, getSkill, setSkillEnabled, importSkillFromLocal, loadSkillMarkdown, deleteSkill } from '../store.js';
import { withMissingFiles } from '../../skills.js';
import { NEXT } from './next.js';

/** 来源的错误 → 响应。`code` 给界面选文案，`retry_after` 是限流时要等的秒数。 */
function hubFailure(res, error, fallback = 'hub request failed', extra = {}) {
  if (!(error instanceof HubError)) return json(res, 502, { detail: fallback, code: 'hub_unavailable', ...extra });
  const status = [403, 404, 429].includes(error.status) ? error.status : 502;
  return json(res, status, { detail: error.message, code: error.code, ...(error.retryAfter ? { retry_after: error.retryAfter } : {}), ...extra });
}

/** 技能市场 */
export async function routeSkillHubs({ req, res, uiResources, url, p, method, q, desktopMemory, desktopPlugins, desktopHarness }) {
  let m;
  // ---------- Skill hubs（多源，按 hubId 分发到各自适配器） ----------
  // hub 列表：前端侧栏的来源列表就是它。上游挂了也照常返回，否则用户进不去页面。
  if (p === '/hub/skill' && method === 'GET') {
    return json(res, 200, HUBS.map(hubView));
  }

  // /hub/skill/:hubId/categories —— 分类清单，供前端渲染分类筛选
  {
    const m = /^\/hub\/skill\/([^/]+)\/categories$/.exec(p);
    if (m && method === 'GET') {
      const provider = providerFor(m[1]);
      if (!provider) return apiError(res, 404, `未知的 skill 来源: ${m[1]}`);
      if (typeof provider.listCategories !== 'function') return json(res, 200, []);
      try {
        return json(res, 200, await provider.listCategories(m[1]));
      } catch (e) {
        return json(res, 200, []); // 分类拿不到不该挡住浏览
      }
    }
  }

  // /hub/skill/:hubId/cards?q=&category=&cursor=&limit=
  {
    const m = /^\/hub\/skill\/([^/]+)\/cards$/.exec(p);
    if (m && method === 'GET') {
      const hubId = m[1];
      const provider = providerFor(hubId);
      if (!provider) return apiError(res, 404, `未知的 skill 来源: ${hubId}`);
      try {
        const page = await provider.listSkillCards(hubId, {
          // 前端用 q；公开文档里叫 keyword，两个都收。
          q: q.q || q.keyword || null,
          category: q.category || null,
          cursor: q.cursor || null,
          limit: q.limit || 20,
        });
        return json(res, 200, page);
      } catch (e) {
        return hubFailure(res, e, 'hub cards fetch failed', { cards: [], next_cursor: null });
      }
    }
  }

  // /hub/skill/:hubId/cards/:cardId  —— 详情
  {
    const m = /^\/hub\/skill\/([^/]+)\/cards\/([^/]+)$/.exec(p);
    if (m && method === 'GET') {
      const provider = providerFor(m[1]);
      if (!provider) return apiError(res, 404, `未知的 skill 来源: ${m[1]}`);
      try {
        const card = await provider.getSkillCard(m[1], decodeURIComponent(m[2]));
        if (!card) return apiError(res, 404, 'card not found');
        return json(res, 200, card);
      } catch (e) {
        return hubFailure(res, e, 'hub card fetch failed');
      }
    }
  }

  // /hub/skill/:hubId/cards/:cardId/install  —— install (POST or GET 兼容)
  {
    const m = /^\/hub\/skill\/([^/]+)\/cards\/([^/]+)\/install$/.exec(p);
    if (m && (method === 'POST' || method === 'GET')) {
      const hubId = m[1];
      const cardId = decodeURIComponent(m[2]);
      const provider = providerFor(hubId);
      if (!provider) return apiError(res, 404, `未知的 skill 来源: ${hubId}`);
      try {
        // 同一个技能已安装？直接返回，不再联网
        const installed = findSkillByCardId(hubId, cardId);
        if (installed) return json(res, 200, installed);

        // 自定义 name（用户提供则用；否则用 card.name）
        let customName = null, confirmed = false;
        try {
          if (method === 'POST') {
            const body = await readBody(req);
            if (typeof body?.name === 'string') customName = body.name.trim() || null;
            // 只在请求体里认：链接或 GET 不能替用户确认。
            confirmed = body?.confirm === true;
          } else if (q.name) {
            customName = String(q.name).trim() || null;
          }
        } catch { /* body 解析失败无视 */ }

        // 卡片 detail 带正文和最新的安全检查结论（不用缓存的结论）
        const card = await provider.getSkillCard(hubId, cardId, { fresh: true });
        if (!card) return hubFailure(res, new HubError('card not found', { status: 404 }));
        // 换个来源也是同一份技能（例如 ModelScope 收录的 Anthropic 技能）就不再装第二份
        const existing = findSkillByCardId(card.hub_id, card.id) ?? (card.origin && listSkills().find((row) => row.origin === card.origin));
        if (existing) return json(res, 200, existing);

        const { safety, safety_summary: summary = null } = card.metadata ?? {};
        if (safety === 'blocked') return json(res, 403, { detail: '来源将这个技能标记为恶意，已阻止安装', code: 'skill_blocked', summary });
        if ((safety === 'suspicious' || safety === 'unchecked') && !confirmed) {
          return json(res, 409, { detail: '来源没有确认这个技能是安全的', code: `skill_${safety}`, summary });
        }

        // 不同发布者常用同一个短名；被占用时换成带发布者的名称。
        const name = customName || (card.unique_name && listSkills().some((row) => row.name === card.name) ? card.unique_name : card.name);
        const skill = await installSkill({
          hub_id: card.hub_id,
          card_id: card.id,
          name,
          display_name: card.display_name,
          description: card.description,
          description_zh: card.description_zh,
          tags: card.tags,
          author: card.author,
          icon_url: card.icon_url,
          url: card.url,
          version: card.version,
          license: card.license,
          origin: card.origin,
          other_files: card.other_files,
          fetchMarkdown: async () => card.markdown || (await provider.getSkillCard(hubId, cardId))?.markdown || '',
        });
        return json(res, 200, skill);
      } catch (e) {
        if (e?.code === 'NAME_CONFLICT') {
          return json(res, 409, { detail: '同名 skill 已存在，请换名', existing: e.existing });
        }
        if (e instanceof HubError) return hubFailure(res, e);
        return apiError(res, 500, 'install failed: ' + (e?.message || 'unknown'));
      }
    }
  }

// ---------- 用户 library：/skill ----------
  // /skill（GET）—— 硬导航走 SPA，XHR/fetch 走 JSON 列表
  if (p === '/skill' && method === 'GET' && isPageNavigation(req)) return serveStatic(p, res, uiResources);
  if (p === '/skill' && method === 'GET') {
    return json(res, 200, listSkills());
  }

  // /skill/:id（GET）—— 单个详情（带 markdown）
  {
    const m = /^\/skill\/([^/]+)$/.exec(p);
    if (m && method === 'GET') {
      const skill = getSkill(m[1]);
      if (!skill) return apiError(res, 404, 'skill not found');
      return json(res, 200, skill);
    }
    if (m && method === 'PATCH') {
      const body = await readBody(req);
      if (typeof body?.enabled !== 'boolean') return apiError(res, 400, 'enabled 必须是布尔值');
      const skill = setSkillEnabled(m[1], body.enabled);
      if (!skill) return apiError(res, 404, 'skill not found');
      return json(res, 200, skill);
    }
  }

  // 本地导入技能：路径来自用户在原生文件夹对话框里亲手选的目录（Electron 壳层桥）
  if (p === '/skill/import-local' && method === 'POST') {
    try {
      const body = await readBody(req);
      const skill = importSkillFromLocal({ path: body?.path });
      return json(res, 200, { status: 'ok', skill });
    } catch (e) {
      return apiError(res, e?.code === 'NAME_CONFLICT' ? 409 : 422, e?.message || String(e));
    }
  }
  // /skill/:id/markdown（GET）—— 单独拿 SKILL.md（按需 load；用于 chat 注入 LLM）
  {
    const m = /^\/skill\/([^/]+)\/markdown$/.exec(p);
    if (m && method === 'GET') {
      const id = m[1];
      const md = await loadSkillMarkdown(id, async () => {
        const skill = getSkill(id);
        if (!skill?.hub_id || !skill?.card_id) return '';
        try {
          // 之前直接调用未导入的 getSkillCard，ReferenceError 被下面的 catch 吞掉，市场技能的 SKILL.md 永远是空的。
          const card = await providerFor(skill.hub_id)?.getSkillCard?.(skill.hub_id, skill.card_id);
          return card?.markdown || '';
        } catch {
          return '';
        }
      });
      if (md == null) return apiError(res, 404, 'skill not found');
      return json(res, 200, { markdown: withMissingFiles(md, getSkill(id)) });
    }
  }

  // /skill/:id（DELETE）—— 卸载
  {
    const m = /^\/skill\/([^/]+)$/.exec(p);
    if (m && method === 'DELETE') {
      const ok = deleteSkill(m[1]);
      if (!ok) return apiError(res, 404, 'skill not found');
      return json(res, 200, { ok: true });
    }
  }
  // /mcp（GET）是页面路由 + 列表 API 重叠：
  // 硬导航（地址栏 / Cmd+R）必须落到 SPA 的 MCPHubPage。
  // /skill 已在上方分支处理（带 isPageNavigation 判断）。
  // MCP 服务器实时探测：逐台联系拉 tools/list（各自短超时），设置页展示用
  if (p === '/mcp/servers' && method === 'GET') {
    const cfg0 = loadConfig();
    const status = await mcpStatus(cfg0, { timeoutMs: 8000 });
    return json(res, 200, { servers: status });
  }
  // ── MCP 工坊：服务器 CRUD + 探测 + 工具试调 + 预设模板 ──
  if (p === '/mcp-workshop/servers' && method === 'GET') {
    return json(res, 200, { servers: mcpListServers() });
  }
  if (p === '/mcp-workshop/templates' && method === 'GET') {
    return json(res, 200, { templates: mcpListTemplates() });
  }
  if (p === '/mcp-workshop/import' && method === 'POST') {
    try {
      const body = await readBody(req);
      return json(res, 200, { servers: mcpImportServers(body.content) });
    } catch (e) { return apiError(res, e.status ?? 400, e.message); }
  }
  if (p === '/mcp-workshop/servers' && method === 'POST') {
    const body = await readBody(req);
    try {
      const r = mcpAddServer(body.name, body);
      return json(res, 200, r);
    } catch (e) { return apiError(res, 400, e.message); }
  }
  if ((m = p.match(/^\/mcp-workshop\/servers\/([\w-]+)$/)) && method === 'PATCH') {
    const body = await readBody(req);
    try {
      const r = mcpUpdateServer(m[1], body);
      return json(res, 200, r);
    } catch (e) { return apiError(res, e.status ?? 400, e.message); }
  }
  if ((m = p.match(/^\/mcp-workshop\/servers\/([\w-]+)$/)) && method === 'DELETE') {
    try { mcpRemoveServer(m[1]); return json(res, 200, { status: 'ok' }); }
    catch (e) { return apiError(res, 404, e.message); }
  }
  if ((m = p.match(/^\/mcp-workshop\/servers\/([\w-]+)\/probe$/)) && method === 'POST') {
    try {
      const r = await mcpProbeServer(m[1]);
      return json(res, 200, r);
    } catch (e) { return apiError(res, 404, e.message); }
  }
  if ((m = p.match(/^\/mcp-workshop\/servers\/([\w-]+)\/call$/)) && method === 'POST') {
    const body = await readBody(req);
    try {
      const result = await mcpCallTool(m[1], body.tool, body.args);
      return json(res, 200, { result });
    } catch (e) { return apiError(res, 400, e.message); }
  }
  if (p === '/mcp') {
    if (method === 'GET' && isPageNavigation(req)) return serveStatic(p, res, uiResources);
    return json(res, 200, []);
  }
  return NEXT;
}
