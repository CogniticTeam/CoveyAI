import { loadConfig, saveConfig } from '../../config.js';
import { describeHooks, HOOK_EVENTS } from '../../hooks.js';
import { realpathAllowMissing } from '../../security.js';
import { json, readBody, apiError } from './shared.js';
import { loadSessionRecord } from '../store.js';
import { NEXT } from './next.js';

/** 钩子 */
export async function routeHooks({ req, res, uiResources, url, p, method, q, desktopMemory, desktopPlugins, desktopHarness }) {
  // ---------- 钩子 ----------
  if (p === '/hooks' && method === 'GET') {
    // 归一化：/hooks/trust 写进去的是 realpath，这里读到的 session.cwd 可能是
    // 原始写法（macOS 上 /var 与 /private/var 是同一个地方），不归一化会永远对不上，
    // 表现为「刚点了信任，刷新又变回未信任」。
    const raw = q.cwd || (q.session_id ? (loadSessionRecord(q.session_id)?.config?.cwd || null) : null);
    const cwd = raw ? realpathAllowMissing(raw) : null;
    const cfg = loadConfig();
    const trusted = cfg.trustProjectHooks === true
      || (Array.isArray(cfg.trustProjectHooksFor) && !!cwd && cfg.trustProjectHooksFor.includes(cwd));
    const d = describeHooks(cwd, { ...cfg, trustProjectHooks: trusted });
    return json(res, 200, { ...d, cwd, enabled: cfg.hooksEnabled !== false, events: HOOK_EVENTS });
  }
  if (p === '/hooks/trust' && method === 'POST') {
    try {
      const body = await readBody(req);
      const cwd = body?.cwd ? realpathAllowMissing(body.cwd) : null;
      if (!cwd) return apiError(res, 422, '需要 cwd');
      const list = new Set(loadConfig().trustProjectHooksFor || []);
      if (body?.trust === false) list.delete(cwd); else list.add(cwd);
      saveConfig({ trustProjectHooksFor: [...list] });
      return json(res, 200, { status: 'ok', cwd, trusted: body?.trust !== false, trustProjectHooksFor: [...list] });
    } catch (e) { return apiError(res, 400, e?.message || String(e)); }
  }

  return NEXT;
}
