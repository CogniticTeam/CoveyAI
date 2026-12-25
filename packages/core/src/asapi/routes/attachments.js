import { extractAttachment, AttachmentError } from '../../attachments.js';
import { realpathAllowMissing } from '../../security.js';
import { clearMemories, saveMemory, MemoryValidationError, listMemories, updateMemory, deleteMemory, loadMemoryConfig, saveMemoryConfig } from '../memory.js';
import { inputToText } from '../protocol.js';
import { readBody, json, apiError } from './shared.js';
import { loadSessionRecord } from '../store.js';
import { NEXT } from './next.js';

/** 附件提取 */
export async function routeAttachments({ req, res, uiResources, url, p, method, q, desktopMemory, desktopPlugins, desktopHarness }) {
  // ---------- 附件：本机提取为文字（PDF / xlsx / docx / 文本 / 图片识别） ----------
  if (p === '/attachments/extract' && method === 'POST') {
    try {
      const body = await readBody(req);
      return json(res, 200, await extractAttachment(body || {}));
    } catch (e) {
      return apiError(res, e instanceof AttachmentError ? 422 : 500, e?.message || String(e));
    }
  }
  if (p === '/memories' && method === 'DELETE') {
    // 一键清除：?scope=global|project（project 可带 project_key），不带 scope 清除全部
    const scope = ['global', 'project'].includes(q.scope) ? q.scope : undefined;
    const removed = clearMemories({ scope, projectKey: scope === 'project' && q.project_key ? String(realpathAllowMissing(q.project_key)) : '' });
    return json(res, 200, { status: 'ok', removed });
  }
  if (p === '/memories' && method === 'POST') {
    try {
      const body = await readBody(req);
      // API 手动创建一律记为 manual 来源（与工具写入 / 自动提炼区分）
      const { memory, deduped } = saveMemory({
        content: body?.content,
        kind: body?.kind ?? 'fact',
        scope: body?.scope,
        project_key: body?.project_key ?? '',
        source: 'manual',
        pinned: !!body?.pinned
      }, { desktop: desktopMemory });
      return json(res, 200, { status: 'ok', memory, deduped });
    } catch (e) {
      if (e instanceof MemoryValidationError) return apiError(res, 400, e.message);
      return apiError(res, 500, e?.message || String(e));
    }
  }
  let mrec;
  if (desktopMemory && (mrec = p.match(/^\/memories\/([\w-]+)\/origin$/)) && method === 'GET') {
    const origin = listMemories().find(record => record.id === mrec[1])?.origin;
    const session = /^[\w-]+$/.test(origin?.session_id ?? '') ? loadSessionRecord(origin.session_id) : null;
    const message = session?.display?.find(record => record.id === origin.message_id && record.role === 'user');
    const text = inputToText(message).slice(0, 2000);
    return json(res, 200, { origin: text ? { text } : null });
  }
  if ((mrec = p.match(/^\/memories\/([\w-]+)$/)) && method === 'PATCH') {
    try {
      const body = await readBody(req);
      const patch = {};
      for (const k of ['content', 'kind', 'scope', 'project_key', 'pinned']) {
        if (body?.[k] !== undefined) patch[k] = body[k];
      }
      const next = updateMemory(mrec[1], patch, { desktop: desktopMemory });
      if (!next) return apiError(res, 404, '记忆不存在');
      return json(res, 200, { status: 'ok', memory: next });
    } catch (e) {
      if (e instanceof MemoryValidationError) return apiError(res, 400, e.message);
      return apiError(res, 500, e?.message || String(e));
    }
  }
  if ((mrec = p.match(/^\/memories\/([\w-]+)$/)) && method === 'DELETE') {
    if (!deleteMemory(mrec[1])) return apiError(res, 404, '记忆不存在');
    return json(res, 200, { status: 'ok' });
  }
  if (p === '/memory-config' && method === 'GET') {
    return json(res, 200, loadMemoryConfig());
  }
  if (p === '/memory-config' && method === 'POST') {
    try {
      const body = await readBody(req);
      return json(res, 200, saveMemoryConfig(body ?? {}));
    } catch (e) { return apiError(res, 400, e?.message || String(e)); }
  }

  return NEXT;
}
