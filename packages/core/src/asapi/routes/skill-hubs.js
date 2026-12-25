import { loadConfig } from '../../config.js';
import { listServers as mcpListServers, listTemplates as mcpListTemplates, importServers as mcpImportServers, addServer as mcpAddServer, updateServer as mcpUpdateServer, removeServer as mcpRemoveServer, probeServer as mcpProbeServer, callTool as mcpCallTool } from '../../tools/mcp-workshop.js';
import { mcpStatus } from '../../tools/mcp.js';
import { HubError } from '../hub-error.js';
import { HUBS, providerFor } from '../hubs.js';
import { json, hubView, apiError, readBody, isPageNavigation, serveStatic } from './shared.js';
import { findSkillByCardId, installSkill, listSkills, getSkill, setSkillEnabled, importSkillFromLocal, loadSkillMarkdown, deleteSkill } from '../store.js';
import { NEXT } from './next.js';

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

  // /hub/skill/:hubId/resolve?task=&agent= —— 按任务推荐（仅支持的源）
  {
    const m = /^\/hub\/skill\/([^/]+)\/resolve$/.exec(p);
    if (m && method === 'GET') {
      const provider = providerFor(m[1]);
      if (!provider) return apiError(res, 404, `未知的 skill 来源: ${m[1]}`);
      if (typeof provider.resolveTask !== 'function') {
        return apiError(res, 404, `该来源不支持按任务匹配`);
      }
      const task = (q.task || '').trim();
      if (!task) return apiError(res, 422, 'task 不能为空');
      try {
        return json(res, 200, await provider.resolveTask(m[1], task, q.agent || 'codex'));
      } catch (e) {
        return apiError(res, e.status === 504 ? 502 : (e.status || 502), e.message || 'resolve failed');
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
        if (e instanceof HubError) {
          return json(res, e.status === 504 ? 502 : (e.status === 404 ? 404 : 502),
            { detail: e.message, cards: [], next_cursor: null });
        }
        return json(res, 502, { detail: 'hub cards fetch failed', cards: [], next_cursor: null });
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
        if (e instanceof HubError) {
          return apiError(res, e.status === 504 ? 502 : (e.status === 404 ? 404 : 502), e.message);
        }
        return apiError(res, 502, 'hub card fetch failed');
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
        // 先拿卡片 detail（install 需要完整信息以落正文）
        const card = await provider.getSkillCard(hubId, cardId);
        if (!card) return apiError(res, 404, 'card not found');
        // 同一 card 已安装？直接返已有
        const existing = findSkillByCardId(card.hub_id, card.id);
        if (existing) {
          return json(res, 200, existing);
        }
        // 自定义 name（用户提供则用；否则用 card.name）
        let customName = null;
        try {
          if (method === 'POST') {
            const body = await readBody(req);
            if (typeof body?.name === 'string') customName = body.name.trim() || null;
          } else if (q.name) {
            customName = String(q.name).trim() || null;
          }
        } catch { /* body 解析失败无视 */ }

        const skill = await installSkill({
          hub_id: card.hub_id,
          card_id: card.id,
          name: customName || card.name,
          display_name: card.display_name,
          description: card.description,
          description_zh: card.description_zh,
          tags: card.tags,
          author: card.author,
          icon_url: card.icon_url,
          url: card.url,
          version: card.version,
          fetchMarkdown: async () => {
            const base = card.markdown || '';
            // 上游若有"安装交接单"（OpenAgentSkill），并进正文 —— 模型因此知道
            // 这个技能实际怎么装、装完是什么形态。
            if (typeof provider.getInstallNotes === 'function') {
              const notes = await provider.getInstallNotes(hubId, cardId);
              if (notes) return `${base}\n\n---\n\n${notes}`;
            }
            if (base) return base;
            const detail = await provider.getSkillCard(hubId, cardId);
            return detail?.markdown || '';
          },
        });
        return json(res, 200, skill);
      } catch (e) {
        if (e?.code === 'NAME_CONFLICT') {
          return json(res, 409, { detail: '同名 skill 已存在，请换名', existing: e.existing });
        }
        if (e instanceof HubError) {
          return apiError(res, e.status === 504 ? 502 : (e.status === 404 ? 404 : 502), e.message);
        }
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
      return json(res, 200, { markdown: md });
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
