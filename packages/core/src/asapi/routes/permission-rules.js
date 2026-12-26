import { json, readBody, apiError } from './shared.js';
import { listPermissionRules, addPermissionRule, clearPermissionRules, deletePermissionRule } from '../store.js';
import { NEXT } from './next.js';
import { readAudit } from '../../harness/run-log.js';

/** 权限规则 */
export async function routePermissionRules({ req, res, uiResources, url, p, method, q, desktopMemory, desktopPlugins, desktopHarness }) {
  // ---------- 权限规则（允许清单）----------
  if (p === '/permission/rules' && method === 'GET') {
    const rules = listPermissionRules();
    return json(res, 200, { rules, total: rules.length });
  }
  if (p === '/permission/rules' && method === 'POST') {
    try {
      const body = await readBody(req);
      const rule = addPermissionRule(body?.rule ?? body);
      if (!rule) return apiError(res, 422, 'rule.tool_name 不能为空');
      return json(res, 200, { status: 'ok', rule, rules: listPermissionRules() });
    } catch (e) { return apiError(res, 400, e?.message || String(e)); }
  }
  if (p === '/permission/rules' && method === 'DELETE') {
    // 三种写法都收：?all=1 / body {all:true} / body {index} 或 {rule}
    let payload = {};
    try { payload = await readBody(req); } catch { /* 允许空 body + query 指定 */ }
    if (q.all != null) payload.all = q.all;
    if (q.index != null) payload.index = Number(q.index);
    const wantAll = payload.all === true || payload.all === 'true' || payload.all === '1';
    if (wantAll) {
      clearPermissionRules();
      return json(res, 200, { status: 'ok', rules: [] });
    }
    const ok = deletePermissionRule(payload);
    if (!ok) return apiError(res, 404, '规则不存在');
    return json(res, 200, { status: 'ok', rules: listPermissionRules() });
  }

  // ---------- 操作审计：做过或被拒绝的、会改变东西的操作 ----------
  if (p === '/permission/audit' && method === 'GET') {
    return json(res, 200, { entries: readAudit({ sessionId: q.session_id || undefined, limit: Math.max(1, Math.min(Number(q.limit) || 200, 1000)) }) });
  }

  return NEXT;
}
