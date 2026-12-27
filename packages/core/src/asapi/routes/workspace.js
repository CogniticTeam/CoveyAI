import { realpathAllowMissing } from '../../security.js';
import { listAutomations, createAutomation, updateAutomation, deleteAutomation, drainNotifications } from '../../tools/automations.js';
import { listCheckpoints } from '../../tools/checkpoint.js';
import { readGitInfo, runGit } from '../../tools/git.js';
import { listBranches, createBranch, switchBranch, deleteBranch, listWorktrees, createWorktree, removeWorktree, stageFiles, unstageFiles, statusFiles, commit, log as gitLog } from '../../tools/tora-git.js';
import { json, apiError, readBody } from './shared.js';
import { reviewChanges, reviewFile } from '../review.js';
import { recordedSessionDiff } from '../session-diff.js';
import { loadSessionRecord } from '../store.js';
import { listTeams as listTeamsStore, createTeam as createTeamStore, getTeam as getTeamStore, getTeamDocPath, updateTeam as updateTeamStore, disbandTeam as disbandTeamStore } from '../team-store.js';
import { NEXT } from './next.js';
import { readdirSync, statSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** 工作区文件、Git、MCP、技能 */
export async function routeWorkspace({ req, res, uiResources, url, p, method, q, desktopMemory, desktopPlugins, desktopHarness }) {
  let m;
  // ---------- Workspace ----------
  if (p === '/workspace/directories' && method === 'GET') {
    // 工作目录必须以当前会话选中的为准；不接收 process.cwd() 兜底，
    // 避免 Electron 进程的 cwd（Covey 包根）泄漏成默认工作区。
    let root = null;
    if (q.session_id) {
      const rec = loadSessionRecord(q.session_id);
      root = rec?.config?.cwd || null;
    }
    if (!root) return json(res, 200, { path: null, entries: [], needsCwd: true });
    const target = q.path ? join(root, q.path) : root;
    const entries = [];
    try {
      for (const name of readdirSync(target)) {
        if (name.startsWith('.')) continue;
        const full = join(target, name);
        try {
          const st = statSync(full);
          entries.push({
            name, is_dir: st.isDirectory(),
            size_bytes: st.isDirectory() ? null : st.size,
            updated_at: Math.floor(st.mtimeMs / 1000)
          });
        } catch { /* 无权限跳过 */ }
      }
    } catch (e) { return apiError(res, 400, `无法列出目录: ${e.message}`); }
    entries.sort((a, b) => (a.is_dir === b.is_dir ? a.name.localeCompare(b.name) : a.is_dir ? -1 : 1));
    return json(res, 200, { path: target, entries });
  }
  if (p === '/workspace/status' && method === 'GET') {
    // 已建会话严格读取 session.config.cwd；新任务尚无 session 时，仅在用户
    // 明确选择 cwd 后允许预览该目录的 Git 状态，不回退进程工作目录。
    let cwd = null;
    if (q.session_id) {
      const rec = loadSessionRecord(q.session_id);
      cwd = rec?.config?.cwd || null;
    } else if (q.cwd) {
      cwd = q.cwd;
    }
    if (!cwd) return json(res, 200, { workdir: null, cwd: null, git: null });
    // git 字段从占位 null 变成真实状态（分支/脏文件/ahead-behind）
    const root = realpathAllowMissing(cwd);
    let git = null;
    try { git = await readGitInfo(root); } catch { git = { is_repo: false }; }
    const checkpoints = q.session_id ? listCheckpoints(q.session_id).slice(-5) : [];
    return json(res, 200, { workdir: root, cwd: root, git, checkpoints });
  }
  // 变更预览：把当前工作区的 diff 直接给前端（不用先跑一轮工具）
  if (p === '/workspace/diff' && method === 'GET') {
    if (!q.session_id) return apiError(res, 422, '需要 session_id');
    const rec = loadSessionRecord(q.session_id);
    const cwd = rec?.config?.cwd || null;
    if (!cwd) return apiError(res, 422, '该会话还没有工作目录');
    const root = realpathAllowMissing(cwd);
    const repo = await runGit(['rev-parse', '--is-inside-work-tree'], root);
    if(q.staged!=='1'&&(repo.code===-1||repo.stdout.trim()==='false'||/not a git repository/i.test(repo.stderr||''))){
      const diff=recordedSessionDiff(rec,root,q.path);
      if(diff)return json(res,200,{diff,root,source:'session'});
    }
    if (repo.code === -1) {
      return json(res, 200, { diff: '', error_code: 'git_unavailable', error: 'Git 不可用，无法读取变更预览' });
    }
    if (repo.stdout.trim() === 'false' || /not a git repository/i.test(repo.stderr || '')) {
      return json(res, 200, { diff: '', error_code: 'not_git_repository', error: '当前文件夹不是 Git 仓库' });
    }
    if (!repo.ok) {
      return json(res, 200, { diff: '', error_code: 'git_diff_failed', error: '无法读取 Git 改动，请稍后重试' });
    }
    // 参数数组直接透传，避免 shell 注入；只允许只读的 diff 相关写法
    const args = ['diff'];
    if (q.staged === '1') args.push('--cached');
    if (q.path) args.push('--', String(q.path));
    const r = await runGit(args, root);
    if (!r.ok) {
      return json(res, 200, { diff: '', error_code: 'git_diff_failed', error: '无法读取 Git 改动，请稍后重试' });
    }
    let diff = r.stdout;
    const MAX = 200000;
    if (diff.length > MAX) diff = diff.slice(0, MAX) + '\n…[diff 过长，已截断]';
    return json(res, 200, { diff, root });
  }
  // 改动审阅：先给文件清单（不含内容），点开哪个文件再取它的差异。只读，不暂存、不提交、不还原。
  if (p === '/workspace/review' && method === 'GET') {
    if (!q.session_id) return apiError(res, 422, '需要 session_id');
    const rec = loadSessionRecord(q.session_id);
    if (!rec) return apiError(res, 404, '会话不存在');
    return json(res, 200, await reviewChanges(rec));
  }
  if (p === '/workspace/review/file' && method === 'GET') {
    if (!q.session_id || !q.path) return apiError(res, 422, '需要 session_id 与 path');
    const rec = loadSessionRecord(q.session_id);
    if (!rec) return apiError(res, 404, '会话不存在');
    return json(res, 200, await reviewFile(rec, String(q.path), q.old_path ? String(q.old_path) : undefined));
  }
  // ── Git 深度集成：分支 / 工作树 / 暂存 / 提交 / 日志 ──
  // 所有端点从 session_id（或 body.cwd）取工作目录，与 /workspace/* 同一套路。
  if (p === '/git/branches' && method === 'GET') {
    const rec = q.session_id ? loadSessionRecord(q.session_id) : null;
    const cwd = q.cwd || rec?.config?.cwd || null;
    if (!cwd) return apiError(res, 422, '需要 session_id 或 cwd');
    const r = await listBranches(realpathAllowMissing(cwd));
    if (!r.ok) return apiError(res, 500, r.error);
    return json(res, 200, { branches: r.branches });
  }
  if (p === '/git/branches' && method === 'POST') {
    const body = await readBody(req);
    const cwd = body.cwd || (body.session_id ? loadSessionRecord(body.session_id)?.config?.cwd : null);
    if (!cwd) return apiError(res, 422, '需要 session_id 或 cwd');
    const r = await createBranch(realpathAllowMissing(cwd), body.name, body.from);
    if (!r.ok) return apiError(res, 400, r.error);
    return json(res, 200, { status: 'ok' });
  }
  if ((m = p.match(/^\/git\/branches\/([^/]+)\/switch$/)) && method === 'POST') {
    const body = await readBody(req);
    const cwd = body.cwd || (body.session_id ? loadSessionRecord(body.session_id)?.config?.cwd : null);
    if (!cwd) return apiError(res, 422, '需要 session_id 或 cwd');
    const r = await switchBranch(realpathAllowMissing(cwd), decodeURIComponent(m[1]));
    if (!r.ok) return apiError(res, 400, r.error);
    return json(res, 200, { status: 'ok', git: await readGitInfo(realpathAllowMissing(cwd)) });
  }
  if ((m = p.match(/^\/git\/branches\/([^/]+)$/)) && method === 'DELETE') {
    const cwd = q.cwd || (q.session_id ? loadSessionRecord(q.session_id)?.config?.cwd : null);
    if (!cwd) return apiError(res, 422, '需要 session_id 或 cwd');
    const r = await deleteBranch(realpathAllowMissing(cwd), decodeURIComponent(m[1]), q.force === '1');
    if (!r.ok) return apiError(res, 400, r.error);
    return json(res, 200, { status: 'ok' });
  }
  if (p === '/git/worktrees' && method === 'GET') {
    const rec = q.session_id ? loadSessionRecord(q.session_id) : null;
    const cwd = q.cwd || rec?.config?.cwd || null;
    if (!cwd) return apiError(res, 422, '需要 session_id 或 cwd');
    const r = await listWorktrees(realpathAllowMissing(cwd));
    if (!r.ok) return apiError(res, 500, r.error);
    return json(res, 200, { worktrees: r.worktrees });
  }
  if (p === '/git/worktrees' && method === 'POST') {
    const body = await readBody(req);
    const cwd = body.cwd || (body.session_id ? loadSessionRecord(body.session_id)?.config?.cwd : null);
    if (!cwd) return apiError(res, 422, '需要 session_id 或 cwd');
    const r = await createWorktree(realpathAllowMissing(cwd), body.path, body.branch, body.from);
    if (!r.ok) return apiError(res, 400, r.error);
    return json(res, 200, { status: 'ok' });
  }
  if (p === '/git/worktrees' && method === 'DELETE') {
    // DELETE 通常不带 body，path/force 走 query；同时兼容 body（curl/脚本）
    const body = await readBody(req);
    const path = q.path || body?.path;
    const cwd = q.cwd || body?.cwd || (q.session_id ? loadSessionRecord(q.session_id)?.config?.cwd : (body?.session_id ? loadSessionRecord(body.session_id)?.config?.cwd : null));
    if (!cwd || !path) return apiError(res, 422, '需要 session_id/cwd 和 path');
    const r = await removeWorktree(realpathAllowMissing(cwd), path, q.force === '1' || body?.force === true);
    if (!r.ok) return apiError(res, 400, r.error);
    return json(res, 200, { status: 'ok' });
  }
  if (p === '/git/stage' && method === 'POST') {
    const body = await readBody(req);
    const cwd = body.cwd || (body.session_id ? loadSessionRecord(body.session_id)?.config?.cwd : null);
    if (!cwd) return apiError(res, 422, '需要 session_id 或 cwd');
    const r = await stageFiles(realpathAllowMissing(cwd), body.paths || []);
    if (!r.ok) return apiError(res, 400, r.error);
    return json(res, 200, { status: 'ok' });
  }
  if (p === '/git/unstage' && method === 'POST') {
    const body = await readBody(req);
    const cwd = body.cwd || (body.session_id ? loadSessionRecord(body.session_id)?.config?.cwd : null);
    if (!cwd) return apiError(res, 422, '需要 session_id 或 cwd');
    const r = await unstageFiles(realpathAllowMissing(cwd), body.paths || []);
    if (!r.ok) return apiError(res, 400, r.error);
    return json(res, 200, { status: 'ok' });
  }
  if (p === '/git/status-files' && method === 'GET') {
    const rec = q.session_id ? loadSessionRecord(q.session_id) : null;
    const cwd = q.cwd || rec?.config?.cwd || null;
    if (!cwd) return apiError(res, 422, '需要 session_id 或 cwd');
    const r = await statusFiles(realpathAllowMissing(cwd));
    if (!r.ok) return apiError(res, 500, r.error);
    return json(res, 200, r);
  }
  if (p === '/git/commit' && method === 'POST') {
    const body = await readBody(req);
    const cwd = body.cwd || (body.session_id ? loadSessionRecord(body.session_id)?.config?.cwd : null);
    if (!cwd) return apiError(res, 422, '需要 session_id 或 cwd');
    const r = await commit(realpathAllowMissing(cwd), body.message);
    if (!r.ok) return apiError(res, 400, r.error);
    return json(res, 200, { status: 'ok', git: await readGitInfo(realpathAllowMissing(cwd)) });
  }
  if (p === '/git/log' && method === 'GET') {
    const rec = q.session_id ? loadSessionRecord(q.session_id) : null;
    const cwd = q.cwd || rec?.config?.cwd || null;
    if (!cwd) return apiError(res, 422, '需要 session_id 或 cwd');
    const r = await gitLog(realpathAllowMissing(cwd), q.limit);
    if (!r.ok) return apiError(res, 500, r.error);
    return json(res, 200, { commits: r.commits });
  }
  // ── 事件触发自动化规则 ──
  if (p === '/automations' && method === 'GET') {
    return json(res, 200, { automations: listAutomations() });
  }
  if (p === '/automations' && method === 'POST') {
    const body = await readBody(req);
    const r = createAutomation(body);
    if (r?.ok === false) return apiError(res, 400, r.error);
    return json(res, 200, r);
  }
  if ((m = p.match(/^\/automations\/([\w-]+)$/)) && method === 'PATCH') {
    const body = await readBody(req);
    const r = updateAutomation(m[1], body);
    if (!r) return apiError(res, 404, '规则不存在');
    if (r?.ok === false) return apiError(res, 400, r.error);
    return json(res, 200, r);
  }
  if ((m = p.match(/^\/automations\/([\w-]+)$/)) && method === 'DELETE') {
    deleteAutomation(m[1]);
    return json(res, 200, { status: 'ok' });
  }
  // ── Teams（多智能体团队协作） ──
  if (p === '/teams' && method === 'GET') {
    return json(res, 200, listTeamsStore());
  }
  if (p === '/teams' && method === 'POST') {
    const body = await readBody(req);
    if (!body.leader_session_id) return apiError(res, 422, '需要 leader_session_id');
    if (!body.leader_agent_id) return apiError(res, 422, '需要 leader_agent_id');
    if (!body.name) return apiError(res, 422, '需要 name');
    const t = createTeamStore(body);
    return json(res, 200, t);
  }
  if ((m = p.match(/^\/teams\/([\w-]+)$/)) && method === 'GET') {
    const t = getTeamStore(m[1]);
    if (!t) return apiError(res, 404, '团队不存在');
    return json(res, 200, t);
  }
  if ((m = p.match(/^\/teams\/([\w-]+)\/doc$/)) && method === 'GET') {
    const t = getTeamStore(m[1]);
    if (!t) return apiError(res, 404, '团队不存在');
    const docPath = getTeamDocPath(m[1]);
    if (!existsSync(docPath)) return apiError(res, 404, '团队文档不存在');
    return json(res, 200, { team_id: m[1], content: readFileSync(docPath, 'utf8') });
  }
  if ((m = p.match(/^\/teams\/([\w-]+)$/)) && method === 'PATCH') {
    const body = await readBody(req);
    const t = getTeamStore(m[1]);
    if (!t) return apiError(res, 404, '团队不存在');
    if (t.leader_session_id !== q.session_id) return apiError(res, 403, '只有队长能修改团队');
    const updated = updateTeamStore(m[1], body);
    if (!updated) return apiError(res, 404, '团队不存在');
    return json(res, 200, updated);
  }
  if ((m = p.match(/^\/teams\/([\w-]+)$/)) && method === 'DELETE') {
    const t = getTeamStore(m[1]);
    if (!t) return apiError(res, 404, '团队不存在');
    if (t.leader_session_id !== q.session_id) return apiError(res, 403, '只有队长能解散团队');
    disbandTeamStore(m[1]);
    return json(res, 200, { status: 'ok' });
  }
  // 会话通知队列（自动化 notify 动作产出）
  if ((m = p.match(/^\/sessions\/([\w-]+)\/notifications$/)) && method === 'GET') {
    return json(res, 200, { notifications: drainNotifications(m[1]) });
  }
  // 单文件读取（给"变更预览"里的文件查看器用）：只允许读工作目录内的文件
  if (p === '/workspace/file' && method === 'GET') {
    if (!q.session_id || !q.path) return apiError(res, 422, '需要 session_id 与 path');
    const rec = loadSessionRecord(q.session_id);
    const cwd = rec?.config?.cwd || null;
    if (!cwd) return apiError(res, 422, '该会话还没有工作目录');
    const { resolveInRoots } = await import('../../security.js');
    const hit = resolveInRoots(q.path, [realpathAllowMissing(cwd)]);
    if (!hit.ok) return apiError(res, 403, hit.reason);
    try {
      const { readFileSync, statSync } = await import('node:fs');
      const st = statSync(hit.path);
      if (!st.isFile()) return apiError(res, 400, '不是文件');
      if (st.size > 1024 * 1024) return apiError(res, 413, '文件超过 1MB，请用 Read 工具分段读取');
      return json(res, 200, { path: hit.path, size: st.size, content: readFileSync(hit.path, 'utf8') });
    } catch (e) { return apiError(res, 400, `读取失败: ${e.message}`); }
  }
  if (p === '/workspace/mcp' && method === 'GET') return json(res, 200, []);
  if (p === '/workspace/skill' && method === 'GET') return json(res, 200, []);

  return NEXT;
}
