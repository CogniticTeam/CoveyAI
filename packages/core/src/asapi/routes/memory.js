import { realpathAllowMissing } from '../../security.js';
import { rankDesktopMemories } from '../desktop-memory-recall.js';
import { searchMemories, listMemories } from '../memory.js';
import { json } from './shared.js';
import { NEXT } from './next.js';

/** 长期记忆 */
export async function routeMemory({ req, res, uiResources, url, p, method, q, desktopMemory, desktopPlugins, desktopHarness }) {
  // ---------- 记忆（Memory：跨会话长期记忆 CRUD + 配置） ----------
  if (p === '/memories' && method === 'GET') {
    const limit = Number(q.limit) || 10;
    if (q.q && !desktopMemory) return json(res, 200, { memories: searchMemories(q.q, { limit }) });
    const normKey = q.project_key ? String(realpathAllowMissing(q.project_key)) : '';
    const items = listMemories().filter((rec) =>
      (!q.scope || rec.scope === q.scope) && (!normKey || rec.project_key === normKey));
    if (q.q) return json(res, 200, { memories: rankDesktopMemories(q.q, items, { limit }) });
    return json(res, 200, { memories: items, total: items.length });
  }
  return NEXT;
}
