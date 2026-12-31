import { readFileSync } from 'node:fs';
import { extractAttachment, AttachmentError } from '../../attachments.js';
import { hostOffers } from '../../host.js';
import { actions } from '../../projects/actions.js';
import {
  archiveProject, continueProject, continueThread, deleteProject, deleteThread, deliverByPerson, discardByPerson, editProject, holdProject, markSeen,
  openProject, projectView, renewChat, restartCoordinator, setThreadDone, threadChanges, threadView, undoByPerson,
} from '../../projects/manager.js';
import { changeThread, editMemory, getProject, LIMITS, listProjects, ProjectError, removeFile, removeMemory, removeView, saveFile, saveMemory, saveView, sharedFile, threadOf } from '../../projects/store.js';
import { loadSessionRecord, saveSessionRecord } from '../store.js';
import { isRunning } from '../bridge.js';
import { NEXT } from './next.js';
import { apiError, json, readBody } from './shared.js';

/** A file as the body of the request; larger ones are refused before they fill the memory. */
async function readFileBody(req) {
  const parts = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > LIMITS.fileBytes) throw new ProjectError('文件超过 50 MB', { status: 413 });
    parts.push(part);
  }
  return Buffer.concat(parts.map(part => (Buffer.isBuffer(part) ? part : Buffer.from(part))));
}

/**
 * 项目（见 projects/）
 *   GET/POST /projects/                       列表 / 新建
 *   GET/PATCH/DELETE /projects/:id
 *   POST /projects/:id/pause|continue|chat    暂停、继续、换一个新的项目聊天
 *   GET/PATCH/DELETE /projects/:id/threads/:thread
 *   POST …/stop|continue|seen                 GET …/changes   POST …/deliver|undo|discard
 *   POST /projects/:id/memory                 PATCH/DELETE /projects/:id/memory/:memory   DELETE …/memory 清空
 *   POST /projects/:id/restart                协调者没有反应时重新开始它的回复
 *   POST /projects/:id/views                  PATCH/DELETE /projects/:id/views/:view
 *   POST /projects/:id/files                  GET/DELETE …/files/:file   GET …/files/:file/text
 */
export async function routeProjects({ req, res, p, method, q }) {
  if (p !== '/projects/' && !/^\/projects\/[\w-]+/.test(p)) return NEXT;
  if (!hostOffers('Bash')) return apiError(res, 404, '这里不提供项目');
  try { return await handle({ req, res, p, method, q }); }
  catch (error) {
    if (error instanceof ProjectError) return json(res, error.status, { detail: error.message, code: error.code });
    if (error?.code === 'FOLDER_MISSING') return json(res, 409, { detail: error.message, code: 'folder_missing' });
    throw error;
  }
}

async function handle({ req, res, p, method, q }) {
  if (p === '/projects/') {
    if (method === 'GET') return json(res, 200, { projects: listProjects().map(project => projectView(project, { full: false })) });
    if (method === 'POST') return json(res, 200, projectView(openProject(await readBody(req) ?? {})));
    return NEXT;
  }
  const [, id, part = null, item = null, action = null] = /^\/projects\/([\w-]+)(?:\/([\w-]+))?(?:\/([\w-]+))?(?:\/([\w-]+))?\/?$/.exec(p) ?? [];
  const project = id && getProject(id);
  if (!project) return apiError(res, 404, '项目不存在');
  const view = () => json(res, 200, projectView(getProject(id)));

  if (!part) {
    if (method === 'GET') return view();
    if (method === 'PATCH') {
      const { archived, ...input } = await readBody(req) ?? {};
      if (Object.keys(input).length) editProject(id, input);
      if (typeof archived === 'boolean') archiveProject(id, archived);
      return view();
    }
    if (method === 'DELETE') { await deleteProject(id); return json(res, 200, { status: 'ok' }); }
    return NEXT;
  }
  if (!item && method === 'POST') {
    if (part === 'pause') { holdProject(id); return view(); }
    if (part === 'continue') { continueProject(id); return view(); }
    if (part === 'chat') { renewChat(id); return view(); }
    if (part === 'restart') { await restartCoordinator(id); return view(); }
  }

  if (part === 'threads' && item) {
    if (!threadOf(project, item)) return apiError(res, 404, '线程不存在');
    const threadNow = () => json(res, 200, threadView(threadOf(getProject(id), item), { full: true }));
    if (!action) {
      if (method === 'GET') return threadNow();
      if (method === 'DELETE') { await deleteThread(id, item); return json(res, 200, { status: 'ok' }); }
      if (method === 'PATCH') {
        const body = await readBody(req) ?? {};
        if (typeof body.title === 'string' && body.title.trim()) {
          const title = body.title.trim().replace(/\s+/g, ' ').slice(0, 60);
          changeThread(id, item, { title });
          const record = loadSessionRecord(item);
          // A running reply writes its own copy of the record when it ends; the name in the project is what counts.
          if (record && !isRunning(item)) { record.config.name = title; saveSessionRecord(record, { touch: false }); }
        }
        if (typeof body.pinned === 'boolean') changeThread(id, item, thread => ({ pinned_at: body.pinned ? new Date().toISOString() : null, updated_at: thread.updated_at }), { touch: false });
        if (typeof body.done === 'boolean') setThreadDone(id, item, body.done);
        return threadNow();
      }
      return NEXT;
    }
    if (action === 'changes' && method === 'GET') return json(res, 200, await threadChanges(id, item));
    if (method !== 'POST') return NEXT;
    if (action === 'stop') { actions.stopThread(id, item); return threadNow(); }
    if (action === 'continue') { continueThread(id, item); return threadNow(); }
    if (action === 'seen') { markSeen(id, item); return threadNow(); }
    if (action === 'deliver') {
      const { applied, merged, conflicts, unresolved } = await deliverByPerson(id, item, { skipConflicts: (await readBody(req))?.skip_conflicts === true });
      return json(res, 200, { applied: applied.map(change => change.path), merged, conflicts, unresolved });
    }
    if (action === 'undo') return json(res, 200, await undoByPerson(id, item));
    if (action === 'discard') { await discardByPerson(id, item); return threadNow(); }
    return NEXT;
  }

  if (part === 'memory' && !action) {
    if (!item && method === 'POST') { saveMemory(id, { content: (await readBody(req))?.content, source: 'user' }); return view(); }
    if (item && method === 'PATCH') return editMemory(id, item, { content: (await readBody(req))?.content, source: 'user' }) ? view() : apiError(res, 404, '记忆不存在');
    if (method === 'DELETE') { removeMemory(id, item); return view(); }
  }

  if (part === 'views' && !action) {
    if (!item && method === 'POST') { saveView(id, { title: (await readBody(req))?.title ?? '' }); return view(); }
    if (item && method === 'PATCH') return saveView(id, { id: item, title: (await readBody(req))?.title }) ? view() : apiError(res, 404, '视图不存在');
    if (item && method === 'DELETE') return removeView(id, item) ? view() : apiError(res, 404, '视图不存在');
  }

  if (part === 'files') {
    if (!item && method === 'POST') {
      const data = await readFileBody(req);
      if (!data.length) return apiError(res, 422, '文件是空的');
      saveFile(id, { name: q.name, data, source: 'user', rename: true });
      return view();
    }
    const found = item && sharedFile(id, item);
    if (item && !found) return apiError(res, 404, '文件不存在');
    if (item && !action && method === 'DELETE') { removeFile(id, item); return view(); }
    if (item && !action && method === 'GET') {
      // Always a download: a page somebody saved here must not run with the rights of this address.
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store',
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(found.file.name)}` });
      return res.end(readFileSync(found.path));
    }
    if (item && action === 'text' && method === 'GET') {
      try { const { text, meta } = await extractAttachment({ path: found.path, name: found.file.name }); return json(res, 200, { text, truncated: meta?.truncated === true }); }
      catch (error) { return apiError(res, error instanceof AttachmentError ? 422 : 500, error?.message || String(error)); }
    }
  }
  return NEXT;
}
