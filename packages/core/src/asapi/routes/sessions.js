import { readFileSync, statSync } from 'node:fs';
import { isBuiltinCredential } from '../../builtin-models.js';
import { loadConfig } from '../../config.js';
import { sessionHistoryKind } from '../../session-mode.js';
import { MAX_OFFICE_BYTES, officeKind } from '../../office/files.js';
import { OfficePackage } from '../../office/package.js';
import { previewOffice } from '../../office/preview.js';
import { normalizeTitleLanguage } from '../../title-rules.js';
import { listCheckpoints, restore as restoreCheckpoint, clearCheckpoints } from '../../tools/checkpoint.js';
import { openReplyPreview } from '../../web-preview.js';
import { isRunning, isAwaitingConfirm, updateRunningPin, updateRunningPermissionMode, runStateOf, setRunPaused, subscribe, interrupt, startChatRun, closeTemporarySession } from '../bridge.js';
import { isTemporarySessionId } from '../temporary-sessions.js';
import { sanitizeKnowledgeConfig } from '../knowledge.js';
import { deleteDisplayedMessage } from '../message-delete.js';
import { branchAt, editAndFork, prepareAnswer, pruneReplyVersions, replyVersionsView, selectReplyVersion } from '../message-branch.js';
import { toSessionView } from '../protocol.js';
import { isLoopbackHost, apiError, json, readBody } from './shared.js';
import { markInterruptedReply } from '../session-events.js';
import { clearQueued } from '../message-queue.js';
import { isLocked, LOCKED } from '../conduct.js';
import { readTrace } from '../../harness/run-log.js';
import { discoverSessionImports, previewSessionImports, readSessionImportBody, commitSessionImports } from '../session-import.js';
import { listSessionRecords, getAgent, createSessionRecord, saveSessionRecord, searchSessions, forkSession, exportSession, loadSessionRecord, addWorkspaceRecent, deleteSession } from '../store.js';
import { NEXT } from './next.js';
import { occupiedBy, widenThread } from '../../projects/manager.js';
import { projectPart } from '../../projects/session-setup.js';
import { changeThread } from '../../projects/store.js';

/** 会话 */
export async function routeSessions({ req, res, uiResources, url, p, method, q, desktopMemory, desktopPlugins, desktopHarness }) {
  let m;
  // ---------- Sessions ----------
  if (p.startsWith('/sessions/import/')) {
    if (!isLoopbackHost(req)) return apiError(res, 403, '导入功能仅允许本机访问');
    try {
      if (p === '/sessions/import/sources' && method === 'GET') return json(res, 200, await discoverSessionImports(q.source));
      if (p === '/sessions/import/preview' && method === 'POST') return json(res, 200, await previewSessionImports(await readSessionImportBody(req)));
      if (p === '/sessions/import/commit' && method === 'POST') return json(res, 200, await commitSessionImports(await readSessionImportBody(req,1024*1024)));
      return apiError(res, 404, '导入端点不存在');
    } catch (error) { return json(res, error.status || 400, { detail: error.message, code: error.code || 'import_failed' }); }
  }
  if (p === '/sessions/' && method === 'GET') {
    const views = listSessionRecords()
      // 项目的聊天和线程在项目里打开，不混进普通对话的列表。
      .filter((s) => (!q.agent_id || s.agent_id === q.agent_id) && !projectPart(s))
      .map((s) => ({
        ...toSessionView(s, isRunning(s.id) ? 'running' : 'idle'),
        awaiting_confirm: isAwaitingConfirm(s.id)
      }));
    return json(res, 200, { sessions: views, total: views.length });
  }
  if (p === '/sessions/' && method === 'POST') {
    const body = await readBody(req);
    if (!body.agent_id) return apiError(res, 422, 'agent_id 不能为空');
    // 死 agent_id 一律 404：否则会产出指向不存在 agent 的会话，
    // 前端之后每条消息都撞 404 "agent 不存在"，还无处自救。
    const agent = getAgent(body.agent_id);
    if (!agent) return apiError(res, 404, 'agent 不存在');
    const record = createSessionRecord({
      agent_id: body.agent_id,
      chat_model_config: body.chat_model_config || null,
      fallback_chat_model_config: body.fallback_chat_model_config || null,
      coveyCfg: loadConfig(),
      cwd: body.cwd || null,
      temporary: body.temporary === true,
    });
    record.config.application_mode=body.application_mode==='tochat'?'tochat':'tocode';
    record.config.task_mode=body.task_mode==='chat'?'chat':'work';
    // Covey 模式（聊天+工作）只在新建时标记；没有该字段的旧会话属于 Corvo。
    if(body.workspace_mode==='covey') record.config.workspace_mode='covey';
    const inheritedRoleModel = !body.chat_model_config && agent.data.chat_model_config;
    record.config.model_source = inheritedRoleModel
      ? (isBuiltinCredential(inheritedRoleModel.credential_id) ? 'official' : 'custom')
      : (body.model_source === 'custom' ? 'custom' : 'official');
    record.config.web_search=body.web_search===true;
    const titleLanguage=normalizeTitleLanguage(body.title_language);
    if(titleLanguage)record.config.title_language=titleLanguage;
    if(record.config.application_mode==='tochat'&&record.config.task_mode==='chat') record.config.cwd=null;
    saveSessionRecord(record);
    // 无会话时前端把权限模式记在本地，随第一条消息带过来 —— 与 cwd 同一策略。
    if (body.permission_mode) {
      if (body.permission_mode) {
        record.state.permission_mode = body.permission_mode;
        record.state.permission_context = {
          ...(record.state.permission_context && typeof record.state.permission_context === 'object'
            ? record.state.permission_context : {}),
          mode: body.permission_mode
        };
      }
      saveSessionRecord(record);
    }
    return json(res, 200, { session_id: record.id });
  }
  // 会话检索 / 分支 / 导出 —— 必须排在 /sessions/:id 的通配匹配之前，
  // 否则 "search" 会被当成会话 id 吃掉。
  if (p === '/sessions/search' && method === 'GET') {
    const results = searchSessions(q.q || q.query || '', {
      agent_id: q.agent_id || undefined,
      limit: Number(q.limit) || 50
    });
    return json(res, 200, { results, total: results.length, query: q.q || q.query || '' });
  }
  if ((m = p.match(/^\/sessions\/([\w-]+)\/fork$/)) && method === 'POST') {
    if (isRunning(m[1])) return apiError(res, 409, '会话正在运行，先等待本轮完成再创建分支');
    let body = {};
    try { body = await readBody(req); } catch { /* 允许空 body */ }
    if (isLocked(loadSessionRecord(m[1]))) return apiError(res, 409, LOCKED);
    const r = forkSession(m[1], { upto: Number.isFinite(Number(body.upto)) ? Number(body.upto) : undefined, name: body.name });
    if (!r) return apiError(res, 404, '会话不存在');
    if (r.error) return apiError(res, 409, r.error);
    return json(res, 200, { status: 'ok', session_id: r.id, name: r.name, message_count: r.messages });
  }
  if ((m = p.match(/^\/sessions\/([\w-]+)\/export$/)) && method === 'GET') {
    const r = exportSession(m[1], q.format === 'json' ? 'json' : 'md');
    if (!r) return apiError(res, 404, '会话不存在');
    if (q.download === '1') {
      const ext = r.format === 'json' ? 'json' : 'md';
      res.writeHead(200, {
        'content-type': r.format === 'json' ? 'application/json; charset=utf-8' : 'text/markdown; charset=utf-8',
        'content-disposition': `attachment; filename="session-${m[1]}.${ext}"`
      });
      return res.end(r.body);
    }
    return json(res, 200, r);
  }
  // 检查点：列出 / 回滚到第 N 轮
  if ((m=p.match(/^\/sessions\/([\w-]+)\/preview$/))&&method==='POST'){
    const record=loadSessionRecord(m[1]);
    if(!record)return apiError(res,404,'会话不存在');
    if(sessionHistoryKind(record.config)==='chat')return apiError(res,403,'聊天模式不提供本地网页预览');
    const body=await readBody(req),message=record.display.find(message=>message.id===body.reply_id&&message.role==='assistant');
    if(!message)return apiError(res,404,'找不到此网页回复');
    try{return json(res,200,await openReplyPreview(message,{cwd:record.config.cwd,allowedRoots:loadConfig().allowedRoots}));}
    catch(error){return apiError(res,400,error.message);}
  }
  // Office file made or changed by a tool call in this conversation. The path comes from the stored result, never
  // from the request.
  if ((m = p.match(/^\/sessions\/([\w-]+)\/office\/([^/]+)$/)) && method === 'GET') {
    const file = loadSessionRecord(m[1])?.display.flatMap(message => (message.role === 'assistant' && Array.isArray(message.content) ? message.content : []))
      .findLast(block => block.type === 'tool_result' && block.id === decodeURIComponent(m[2]))?.metadata?.office_file;
    if (!file?.path || officeKind(file.path) !== file.kind) return apiError(res, 404, '找不到这个文件');
    try {
      const stat = statSync(file.path);
      if (!stat.isFile() || stat.size > MAX_OFFICE_BYTES) return apiError(res, 422, '文件过大，无法预览');
      return json(res, 200, previewOffice(new OfficePackage(readFileSync(file.path)), file.kind));
    } catch (error) {
      return error.code === 'ENOENT' ? apiError(res, 410, '文件已被移动或删除') : apiError(res, 422, '无法预览这个文件');
    }
  }
  if ((m = p.match(/^\/sessions\/([\w-]+)\/checkpoints$/)) && method === 'GET') {
    return json(res, 200, { checkpoints: listCheckpoints(m[1]) });
  }
  if ((m = p.match(/^\/sessions\/([\w-]+)\/checkpoints\/(\d+)\/restore$/)) && method === 'POST') {
    const rec = loadSessionRecord(m[1]);
    if (!rec) return apiError(res, 404, '会话不存在');
    if (isRunning(m[1])) return apiError(res, 409, '会话正在运行，先中止再回滚');
    const r = restoreCheckpoint(m[1], Number(m[2]), rec.config?.cwd || null);
    if (!r.ok) return apiError(res, 400, r.reason);
    return json(res, 200, { status: 'ok', ...r });
  }
  if ((m = p.match(/^\/sessions\/([\w-]+)\/checkpoints$/)) && method === 'DELETE') {
    clearCheckpoints(m[1]);
    return json(res, 200, { status: 'ok' });
  }
  if ((m = p.match(/^\/sessions\/([\w-]+)$/))) {
    const [, id] = m;
    if (method === 'PATCH') {
      const body = await readBody(req);
      const s = loadSessionRecord(id);
      if (!s) return apiError(res, 404, '会话不存在');
      const keys = Object.keys(body);
      const permissionOnly = keys.length === 1 && 'permission_mode' in body;
      // Pinning only changes where the sidebar lists the conversation, so it is
      // allowed while a reply runs and does not count as activity (updated_at).
      const pinOnly = keys.length > 0 && keys.every(key => key === 'pinned');
      if ('pinned' in body && typeof body.pinned !== 'boolean') return apiError(res, 400, 'pinned 必须是布尔值');
      if ('permission_mode' in body && !['default', 'accept_edits', 'explore', 'bypass', 'dont_ask', 'auto'].includes(body.permission_mode)) {
        return apiError(res, 400, '无效的权限模式');
      }
      if (isRunning(id) && !permissionOnly && !pinOnly) return apiError(res, 409, '会话正在运行，仅允许修改权限模式');
      const inProject = projectPart(s);
      if (inProject) {
        if ('cwd' in body) return apiError(res, 409, '项目里的对话使用项目关联的文件夹');
        if (body.permission_mode) {
          if (inProject.role === 'chat') return apiError(res, 409, '协调者只能查看，不能修改文件或运行命令');
          const refused = widenThread(s, body.permission_mode);
          if (refused) return apiError(res, 409, refused);
        }
        if (typeof body.name === 'string' && body.name.trim() && inProject.role === 'thread') changeThread(inProject.id, id, { title: body.name.trim().slice(0, 40) });
      }
      if (body.pinned === true) s.config.pinned_at = s.config.pinned_at || new Date().toISOString();
      if (body.pinned === false) delete s.config.pinned_at;
      if (typeof body.name === 'string') {
        s.config.name = body.name.slice(0, 40);
        s.config.naming = { auto: false };
      }
      if (body.chat_model_config) {
        s.config.chat_model_config = { ...body.chat_model_config, user_selected: true };
      }
      if ('fallback_chat_model_config' in body) s.config.fallback_chat_model_config = body.fallback_chat_model_config ?? null;
      if ('knowledge_config' in body) s.config.knowledge_config = sanitizeKnowledgeConfig(body.knowledge_config);
      if (s.config.application_mode === 'tochat' && typeof body.web_search === 'boolean') {
        s.config.web_search = body.web_search;
      }
      if ('cwd' in body) {
        const chatOnly = s.config.application_mode === 'tochat' && s.config.task_mode === 'chat';
        s.config.cwd = chatOnly ? null : body.cwd ?? null;
        if (s.config.cwd) addWorkspaceRecent(s.config.cwd);
      }
      if (body.permission_mode) {
        // 前端通过 state_updated SSE / PermissionPanel 读
        // state.permission_context.mode —— 当初老 store 把 mode 平铺在
        // state.permission_mode 上，结果 PATCH 后 view refetch 回来，
        // useEffect 又把显示值拉回 'default'，看似没切换。
        // 这里同时写两个字段以保证新旧读法均生效。
        s.state.permission_mode = body.permission_mode;
        const ctx = s.state.permission_context && typeof s.state.permission_context === 'object'
          ? s.state.permission_context : {};
        s.state.permission_context = { ...ctx, mode: body.permission_mode };
      }
      const saved = saveSessionRecord(s, { touch: !pinOnly });
      if ('pinned' in body) updateRunningPin(id, saved.config.pinned_at || null);
      if (body.permission_mode) updateRunningPermissionMode(id, {
        permission_mode: saved.state.permission_mode,
        permission_context: saved.state.permission_context,
      });
      return json(res, 200, toSessionView(saved, isRunning(id) ? 'running' : 'idle').session);
    }
    if (method === 'DELETE') {
      if (isTemporarySessionId(id)) { closeTemporarySession(id); return json(res, 200, { status: 'ok' }); }
      if (projectPart(loadSessionRecord(id))) return apiError(res, 409, '请在项目里删除这个对话');
      if (isRunning(id)) return apiError(res, 409, '会话正在运行，无法删除');
      deleteSession(id);
      clearQueued(id);
      return json(res, 200, { status: 'ok' });
    }
    if (method === 'GET') {
      const s = loadSessionRecord(id);
      return s ? json(res, 200, {
        ...toSessionView(s, isRunning(id) ? 'running' : 'idle'),
        awaiting_confirm: isAwaitingConfirm(id)
      }) : apiError(res, 404, '会话不存在');
    }
  }
  if ((m = p.match(/^\/sessions\/([\w-]+)\/messages\/([\w-]+)$/)) && method === 'DELETE') {
    if (isRunning(m[1])) return apiError(res, 409, '请等待回复完成后删除消息');
    const record = loadSessionRecord(m[1]);
    if (!record || (q.agent_id && record.agent_id !== q.agent_id)) return apiError(res, 404, '会话不存在');
    if (!deleteDisplayedMessage(record, m[2])) return apiError(res, 404, '消息不存在');
    return json(res, 200, {status:'ok'});
  }
  // 从某条消息分支 / 编辑后重问 / 重新生成。原对话的内容始终保留，规则见 message-branch.js。
  if ((m = p.match(/^\/sessions\/([\w-]+)\/messages\/([\w-]+)\/(branch|edit|regenerate)$/)) && method === 'POST') {
    const [, id, messageId, action] = m;
    const body = (await readBody(req)) ?? {};
    if (body.view_mode !== undefined && !['tocode', 'tochat'].includes(body.view_mode)) return apiError(res, 422, '无效的应用视图');
    const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 80) : undefined;
    const record = loadSessionRecord(id);
    if (!record || (q.agent_id && record.agent_id !== q.agent_id)) return apiError(res, 404, '会话不存在');
    // 分支只读原会话，生成中也可以从已完成的消息分支。
    if (action !== 'branch' && isRunning(id)) return apiError(res, 409, '请等待回复完成后再操作');
    if (record.__journal_readonly) return apiError(res, 409, record.__journal_readonly.message);
    if (isLocked(record)) return apiError(res, 409, LOCKED);
    if (action === 'branch') {
      const r = branchAt(record, messageId, { name });
      return r.error ? apiError(res, r.status || 409, r.error) : json(res, 200, { session_id: r.id });
    }
    const agent = getAgent(record.agent_id);
    if (!agent) return apiError(res, 404, 'agent 不存在');
    const writer = occupiedBy(id);
    if (writer) return apiError(res, 409, `「${writer.title}」正在使用这个文件夹，等它结束后再继续`);
    const r = action === 'edit'
      ? editAndFork(record, messageId, { text: body.text, name })
      : prepareAnswer(record, messageId, { name });
    if (r.error) return apiError(res, r.status || 409, r.error);
    let run;
    try {
      run = startChatRun(r.id, agent, { viewMode: body.view_mode, selected_skill_ids: r.skillIds },
        { desktopMemory, desktopPlugins, desktopHarness, answer: r.userId, edited: action === 'edit' });
    } catch (error) { r.undo(); throw error; }
    if (run.error) { r.undo(); return apiError(res, 409, run.error); }
    return json(res, 202, { session_id: r.id });
  }
  if ((m = p.match(/^\/sessions\/([\w-]+)\/reply-versions$/)) && method === 'GET') {
    const record = loadSessionRecord(m[1]);
    if (!record) return apiError(res, 404, '会话不存在');
    if (!isRunning(m[1]) && !record.__journal_readonly && pruneReplyVersions(record)) saveSessionRecord(record, { touch: false });
    return json(res, 200, { versions: replyVersionsView(record) });
  }
  if ((m = p.match(/^\/sessions\/([\w-]+)\/reply-versions\/([\w-]+)$/)) && method === 'POST') {
    if (isRunning(m[1])) return apiError(res, 409, '请等待回复完成后再操作');
    const { index } = (await readBody(req)) ?? {};
    const record = loadSessionRecord(m[1]);
    if (!record || (q.agent_id && record.agent_id !== q.agent_id)) return apiError(res, 404, '会话不存在');
    if (record.__journal_readonly) return apiError(res, 409, record.__journal_readonly.message);
    const r = selectReplyVersion(record, m[2], index);
    return r.error ? apiError(res, 409, r.error) : json(res, 200, { status: 'ok' });
  }
  if ((m = p.match(/^\/sessions\/([\w-]+)\/messages$/)) && method === 'GET') {
    const s = loadSessionRecord(m[1]);
    if (!s) return apiError(res, 404, '会话不存在');
    if (!s.__journal_readonly && !isRunning(m[1]) && markInterruptedReply(s)) saveSessionRecord(s);
    return json(res, 200, { messages: s.display || [], is_running: isRunning(m[1]), has_more: false });
  }
  if ((m = p.match(/^\/sessions\/([\w-]+)\/stream$/)) && method === 'GET') {
    const sid = m[1];
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
      'x-accel-buffering': 'no'
    });
    res.write(': connected\n\n');
    const send = (frame) => {
      try { res.write(`id: ${frame.cursor}\ndata: ${JSON.stringify(frame.event)}\n\n`); } catch { /* closed */ }
    };
    const cursor = typeof q.after_cursor === 'string' ? q.after_cursor : req.headers['last-event-id'];
    const unsub = subscribe(sid, send, cursor, (status) => {
      try { res.write(`: stream-status ${JSON.stringify(status)}\n\n`); } catch { /* closed */ }
    });
    const hb = setInterval(() => {
      try { res.write(': ka\n\n'); } catch { /* closed */ }
    }, 15000);
    req.on('close', () => { clearInterval(hb); unsub(); });
    return;
  }
  if ((m = p.match(/^\/sessions\/([\w-]+)\/interrupt$/)) && method === 'POST') {
    const interrupted = interrupt(m[1]);
    return json(res, 202, { session_id: m[1], interrupted });
  }
  if ((m = p.match(/^\/sessions\/([\w-]+)\/pause$/)) && method === 'POST') {
    const { paused } = (await readBody(req)) ?? {};
    if (typeof paused !== 'boolean') return apiError(res, 422, '需要 paused');
    return json(res, 200, { session_id: m[1], accepted: setRunPaused(m[1], paused), run: runStateOf(m[1]) });
  }
  if ((m = p.match(/^\/sessions\/([\w-]+)\/run$/)) && method === 'GET') return json(res, 200, { run: runStateOf(m[1]) });
  if ((m = p.match(/^\/sessions\/([\w-]+)\/trace$/)) && method === 'GET') return json(res, 200, { events: readTrace(m[1]) });
  if ((m = p.match(/^\/sessions\/([\w-]+)\/resume$/)) && method === 'POST') {
    const { reply_id, view_mode } = (await readBody(req)) ?? {};
    if (typeof reply_id !== 'string' || !/^[\w-]{1,128}$/.test(reply_id)) return apiError(res, 422, '需要有效的回复 ID');
    if (view_mode !== undefined && !['tocode', 'tochat'].includes(view_mode)) return apiError(res, 422, '无效的应用视图');
    const session = loadSessionRecord(m[1]);
    if (!session || (q.agent_id && session.agent_id !== q.agent_id)) return apiError(res, 404, '会话不存在');
    const agent = getAgent(session.agent_id);
    if (!agent) return apiError(res, 404, 'agent 不存在');
    const writer = occupiedBy(session.id);
    if (writer) return apiError(res, 409, `「${writer.title}」正在使用这个文件夹，等它结束后再继续`);
    const result = startChatRun(session.id, agent, { viewMode: view_mode }, {
      desktopMemory, desktopPlugins, desktopHarness, resumeFrom: reply_id,
    });
    if (result.error) return apiError(res, 409, result.error);
    return json(res, 202, { session_id: session.id });
  }

  return NEXT;
}
