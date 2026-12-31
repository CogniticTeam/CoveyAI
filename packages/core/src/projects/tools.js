// Tools of a project: the coordinator starts and follows threads; both sides share memory and files; a thread puts the
// changes from its copy into the folder.
//
// None of them can answer a permission request or a question: that is the person's alone. Starting a thread needs no
// confirmation, because a thread asks for its own actions in the mode the person chose for the project.
import { copyFileSync, existsSync, mkdirSync, statSync, constants } from 'node:fs';
import { basename, dirname } from 'node:path';
import { extractAttachment, attachmentKind } from '../attachments.js';
import { autoSaveEnabled } from '../asapi/memory.js';
import { maskSecrets } from '../secret-text.js';
import { resolveInRoots } from '../security.js';
import { toolFailure } from '../tools/registry.js';
import { actions } from './actions.js';
import { editMemory, getProject, removeMemory, removeView, saveFile, saveMemory, saveView, settingOf, sharedFile, ProjectError } from './store.js';

const READ_CHARS = 30_000;
const describe = entry => `- #${entry.id}（${{ user: '用户', coordinator: '协调者', thread: '线程' }[entry.source]}） ${entry.content}`;
/** Errors of the store and the manager are for the model to act on; anything else is a fault of ours. */
const guarded = work => async (args, ctx, options) => {
  try { return await work(args ?? {}, ctx ?? {}, options); }
  catch (error) {
    if (error instanceof ProjectError) return toolFailure(options, 'unavailable', error.message, { retryable: false });
    throw error;
  }
};
/** What the reader learns about where a text comes from (content-guard.js). */
const origin = facts => facts?.outside || facts?.private ? { meta: { ...(facts.outside ? { outside: facts.outside } : {}), ...(facts.private ? { private: facts.private } : {}) } } : {};

function memoryTool(projectId, role, threadId) {
  return {
    name: 'ProjectMemory', core: true, requiresWorkspace: false,
    description: '项目的共享记忆，协调者和所有线程都能看到，用户可以查看和修改。action：save 新增一条；update 改写一条（需要 id）；remove 删除一条过时的（需要 id）；list 列出全部。每条写成脱离上下文也看得懂的短句。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['save', 'update', 'remove', 'list'] },
        id: { type: 'string', description: '记忆编号，如 mem_1a2b3c4d' },
        content: { type: 'string', description: 'save、update 的内容，最多 1000 字' },
      },
      required: ['action'],
    },
    execute: guarded(async ({ action, id = '', content }, ctx, options) => {
      const project = getProject(projectId), key = String(id).replace(/^#/, '');
      if (action === 'list') {
        const outside = project.memory.find(entry => entry.outside)?.outside;
        return { text: project.memory.map(describe).join('\n') || '项目还没有记忆。', ...origin({ outside }) };
      }
      if (!autoSaveEnabled()) return toolFailure(options, 'unavailable', '用户关闭了自动记忆，不要写入项目记忆。请把要记的内容写在回复里，由用户决定。', { retryable: false });
      const old = project.memory.find(entry => entry.id === key);
      if (action !== 'save' && !old) return toolFailure(options, 'not-found', `没有编号为 ${key || '（未填）'} 的记忆。`);
      // What the person wrote is theirs to change.
      if (old?.source === 'user') return toolFailure(options, 'unavailable', '这条是用户写的，不能改动或删除。与它不一致时告诉用户。', { retryable: false });
      if (action === 'remove') { removeMemory(projectId, old.id); return `已删除记忆 #${old.id}。`; }
      if (maskSecrets(String(content ?? '')) !== String(content ?? '')) return toolFailure(options, 'unavailable', '内容里有疑似密钥或密码，没有保存。', { retryable: false });
      const entry = { content, source: role === 'chat' ? 'coordinator' : 'thread', thread_id: threadId, outside: ctx.guardFacts?.().outside ?? '' };
      const saved = action === 'update' ? editMemory(projectId, old.id, entry) : saveMemory(projectId, entry);
      return `${action === 'update' ? '已更新' : '已保存'}：\n${describe(saved)}`;
    }),
  };
}

function filesTool(projectId, threadId) {
  return {
    name: 'ProjectFiles', core: true, requiresWorkspace: false,
    description: '项目的共享文件，协调者、所有线程和用户都能用。action：list 列出；read 读取文字内容（PDF、Word、Excel、PPT、图片会提取文字）；save 保存一段文字为文件；add 把工作文件夹里的一个文件存进共享文件；copy_out 把共享文件复制到工作文件夹里使用。覆盖已有文件要带上读到的 revision。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'read', 'save', 'add', 'copy_out'] },
        name: { type: 'string', description: '共享文件的名字' },
        content: { type: 'string', description: 'save 的内容' },
        path: { type: 'string', description: 'add：工作文件夹里的来源；copy_out：放到工作文件夹里的位置，默认同名' },
        revision: { type: 'integer', minimum: 1, description: '覆盖已有文件时，刚读到的版本号' },
        offset: { type: 'integer', minimum: 0, description: 'read：从第几个字符开始' },
      },
      required: ['action'],
    },
    execute: guarded(async ({ action, name, content, path, revision, offset = 0 }, ctx, options) => {
      const project = getProject(projectId);
      if (action === 'list') return project.files.map(file => `- ${file.name}（${Math.max(1, Math.round(file.size / 1024))} KB，版本 ${file.revision}，${file.source === 'user' ? '用户添加' : '由线程或协调者保存'}）`).join('\n') || '还没有共享文件。';
      const inside = target => resolveInRoots(target, ctx.sandboxRoots);
      const facts = { source: threadId ? 'thread' : 'coordinator', thread_id: threadId, outside: ctx.guardFacts?.().outside ?? '' };
      if (action === 'save') {
        if (typeof content !== 'string' || !content) return toolFailure(options, 'invalid-arguments', 'save 需要 content。');
        const file = saveFile(projectId, { name, data: Buffer.from(content), revision, ...facts });
        return `已保存到共享文件：${file.name}（版本 ${file.revision}）。`;
      }
      if (action === 'add') {
        const from = inside(String(path ?? ''));
        if (!from.ok) return toolFailure(options, 'invalid-arguments', from.reason);
        if (!existsSync(from.path) || !statSync(from.path).isFile()) return toolFailure(options, 'not-found', `找不到文件 ${path}。`);
        const file = saveFile(projectId, { name: name || basename(from.path), from: from.path, revision, ...facts });
        return `已存进共享文件：${file.name}（版本 ${file.revision}）。`;
      }
      const found = sharedFile(projectId, name);
      if (!found) return toolFailure(options, 'not-found', `没有名为「${name ?? ''}」的共享文件。用 action=list 查看。`);
      const { file } = found;
      if (action === 'copy_out') {
        if (ctx.permissionMode === 'explore') return toolFailure(options, 'unavailable', '这里只能读取，不能往文件夹里放文件。', { retryable: false });
        const to = inside(String(path || file.name));
        if (!to.ok) return toolFailure(options, 'invalid-arguments', to.reason);
        if (existsSync(to.path)) return toolFailure(options, 'unavailable', `${path || file.name} 已经存在，没有覆盖。请换一个位置。`);
        mkdirSync(dirname(to.path), { recursive: true });
        copyFileSync(found.path, to.path, constants.COPYFILE_EXCL);
        return { text: `已复制到 ${path || file.name}。`, ...origin(file) };
      }
      const kind = attachmentKind(file.name);
      if (!kind || kind === 'legacy') return toolFailure(options, 'unavailable', `不能提取「${file.name}」的文字。需要时用 copy_out 放到工作文件夹里处理。`, { retryable: false });
      let text;
      try { ({ text } = await extractAttachment({ path: found.path, name: file.name })); }
      catch (error) { return toolFailure(options, 'unavailable', `读取「${file.name}」失败：${error.message}`); }
      const part = text.slice(offset, offset + READ_CHARS), left = text.length - offset - part.length;
      return { text: `「${file.name}」版本 ${file.revision}${offset ? `，从第 ${offset} 个字符开始` : ''}：\n${part}${left > 0 ? `\n…（还有 ${left} 个字符，用 offset=${offset + part.length} 继续读）` : ''}`, ...origin(file) };
    }),
  };
}

function viewTool(projectId) {
  return {
    name: 'ProjectView', core: true, requiresWorkspace: false,
    description: '项目右侧的自定义视图：用户随时能看的页面，用 Markdown 写，适合仪表盘、清单、周报。action：list 列出；read 读取内容；save 写入整页内容（带 id 是更新，不带是新建）；remove 删除。只在用户想要一个能随时查看的页面时使用。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'read', 'save', 'remove'] },
        id: { type: 'string', description: '视图编号，如 view_1a2b3c4d' },
        title: { type: 'string', description: '视图的名字，2 到 8 个字' },
        content: { type: 'string', description: 'save：整页内容，Markdown。会替换原来的内容' },
      },
      required: ['action'],
    },
    execute: guarded(async ({ action, id, title, content }, ctx, options) => {
      const views = settingOf(getProject(projectId), 'views'), view = views.find(item => item.id === id);
      if (action === 'list') return views.map(item => `- ${item.id}「${item.title}」${item.content ? '' : '（空的）'}`).join('\n') || '还没有自定义视图。';
      if ((id || action !== 'save') && !view) return toolFailure(options, 'not-found', `没有编号为 ${id || '（未填）'} 的视图。`);
      if (action === 'read') return { text: view.content || '（空的）', ...origin(view) };
      if (action === 'remove') { removeView(projectId, id); return `已删除视图「${view.title}」。`; }
      if (typeof content !== 'string' || !content.trim()) return toolFailure(options, 'invalid-arguments', 'save 需要 content。');
      if (!view && !title) return toolFailure(options, 'invalid-arguments', '新建视图需要 title。');
      if (maskSecrets(content) !== content) return toolFailure(options, 'unavailable', '内容里有疑似密钥或密码，没有保存。', { retryable: false });
      const saved = saveView(projectId, { id, title: title || undefined, content, outside: ctx.guardFacts?.().outside ?? '' });
      return `已${view ? '更新' : '新建'}视图「${saved.title}」（${saved.id}）。`;
    }),
  };
}

/** The person's other projects, as far as they have opened them. */
function otherProjectsTool(projectId) {
  return {
    name: 'OtherProjects', core: true, requiresWorkspace: false,
    description: '用户的其他项目。action：list 列出可以读取或传话的项目；read 读取一个项目的目标、记忆、线程和文件清单，带 thread 读一个线程，带 file 读一个共享文件；message 给另一个项目的协调者传话。只在任务确实和那个项目有关时使用。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'read', 'message'] },
        project: { type: 'string', description: '项目编号，除 list 外必填' },
        thread: { type: 'string', description: 'read：线程编号' },
        file: { type: 'string', description: 'read：共享文件的名字' },
        message: { type: 'string', description: 'message：要说的话，写清背景，对方看不到这里的对话' },
      },
      required: ['action'],
    },
    execute: guarded(async ({ action, project, thread, file, message }, ctx, options) => {
      if (action === 'list') return actions.describeOthers(projectId);
      if (action === 'message') {
        if (!String(message ?? '').trim()) return toolFailure(options, 'invalid-arguments', '需要 message。');
        return actions.messageProject(projectId, project, String(message).trim(), ctx.guardFacts?.());
      }
      if (file) {
        const found = sharedFile(actions.readableProject(projectId, project).id, file);
        if (!found) return toolFailure(options, 'not-found', `那个项目没有名为「${file}」的共享文件。`);
        try { const { text } = await extractAttachment({ path: found.path, name: found.file.name }); return { text: text.slice(0, READ_CHARS), ...origin(found.file) }; }
        catch (error) { return toolFailure(options, 'unavailable', `读取「${file}」失败：${error.message}`); }
      }
      const { text, facts } = actions.readOther(projectId, project, thread);
      return { text, ...origin(facts) };
    }),
  };
}

function coordinatorTools(projectId) {
  return [{
    name: 'StartThread', core: true, requiresWorkspace: false,
    description: '为一件独立的工作开一个线程。线程在后台与其他线程同时进行，立即返回编号；有结果时会自动通知你。',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '线程的名字，3 到 12 个字，说清做什么，用用户的语言' },
        brief: { type: 'string', description: '完整的任务书：背景、目标、范围、验收标准、用户的相关原话。线程看不到项目聊天，用用户的语言写' },
        access: { type: 'string', enum: ['read', 'copy', 'folder'], description: 'read 只看不改；copy（默认）在文件夹的独立副本里修改，可以和别的线程同时进行，完成后放回；folder 直接在文件夹里工作，同一文件夹一次只有一个，用于必须在原处做的事，如 Git 提交、安装依赖、运行整个应用，或文件夹太大不能复制' },
        folder: { type: 'string', description: '项目关联的哪个文件夹，默认第一个' },
        after: { type: 'array', items: { type: 'string' }, maxItems: 10, description: '等这些线程完成后再开始，并收到它们的结果' },
      },
      required: ['title', 'brief'],
    },
    execute: guarded(async (args, ctx) => {
      const { thread, note } = await actions.startThread(projectId, args, ctx.guardFacts?.());
      return { text: `已开线程「${thread.title}」，编号 ${thread.id}。${note}`, meta: { project_thread: { id: thread.id, title: thread.title } } };
    }),
  }, {
    name: 'ThreadControl', core: true, requiresWorkspace: false,
    description: '管理项目的线程。action：list 查看全部状态；read 看一个线程最近的内容；message 给一个线程补充要求或让它接着做，它会带着原来的上下文继续；stop 停止；done 把用户已认可的线程归到已完成。你不能替用户确认权限或回答线程提出的问题。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'read', 'message', 'stop', 'done'] },
        id: { type: 'string', description: '线程编号，除 list 外必填' },
        message: { type: 'string', description: 'action=message 时要说的话，写清楚，用用户的语言' },
      },
      required: ['action'],
    },
    execute: guarded(async ({ action, id, message }, ctx, options) => {
      if (action === 'list') return actions.describeThreads(projectId);
      const key = String(id ?? '').trim();
      if (!getProject(projectId).threads.some(thread => thread.id === key)) return toolFailure(options, 'not-found', `没有编号为 ${key || '（未填）'} 的线程。\n${actions.describeThreads(projectId)}`);
      if (action === 'read') { const { text, facts } = actions.readThread(projectId, key); return { text, ...origin(facts) }; }
      if (action === 'message') {
        if (!String(message ?? '').trim()) return toolFailure(options, 'invalid-arguments', '需要 message。');
        return { text: await actions.messageThread(projectId, key, String(message).trim(), ctx.guardFacts?.()), meta: { project_thread: { id: key } } };
      }
      return action === 'stop' ? actions.stopThread(projectId, key, 'coordinator') : actions.finishThread(projectId, key);
    }),
  }];
}

function deliverTool(projectId, threadId) {
  return {
    name: 'DeliverChanges', core: true, requiresWorkspace: false,
    description: '把你在副本里做的改动放进用户的文件夹。完成并检查过之后再用。文件在这期间没变就直接写入；两边改了不同的行会自动合并；同一处都改过算冲突，默认整份都不写入。',
    parameters: {
      type: 'object',
      properties: {
        paths: { type: 'array', items: { type: 'string' }, description: '只放这些文件；默认全部' },
        skip_conflicts: { type: 'boolean', description: 'true = 跳过有冲突的文件，放入其余的' },
      },
    },
    execute: guarded(async ({ paths, skip_conflicts = false }, _ctx, options) => {
      const result = await actions.deliver(projectId, threadId, { paths, skipConflicts: skip_conflicts, markConflicts: true });
      if (result.unresolved.length) return toolFailure(options, 'conflict', `没有写入任何文件：${result.unresolved.join('、')} 里还有没处理完的冲突标记（<<<<<<< 到 >>>>>>>）。把两边的内容合并好、去掉标记后再放入。`, { retryable: false });
      const other = result.conflicts.filter(path => !result.marked.includes(path));
      const conflicts = [
        result.marked.length ? `你和别人改了同一处：${result.marked.join('、')}。两边的内容都已写进你副本里的这些文件，用 <<<<<<<、=======、>>>>>>> 标出。逐个打开，保留两边需要的内容，去掉标记，再检查一次，然后重新 DeliverChanges。` : '',
        other.length ? `不能自动合并：${other.join('、')}（一边删除了，或不是文字文件）。用另一个文件名保存你的版本，或在结论里请用户决定。` : '',
      ].filter(Boolean).join('\n');
      if (result.conflicts.length && !result.applied.length) return toolFailure(options, 'conflict', `没有写入任何文件。${conflicts}`, { retryable: false });
      if (!result.applied.length) return '文件夹里已经是这些内容，没有需要写入的文件。';
      return {
        text: `已放入 ${result.applied.length} 个文件：${result.applied.map(change => change.path).join('、')}。${result.merged.length ? `其中 ${result.merged.join('、')} 与别人的改动合并过，请核对。` : ''}${conflicts ? `\n以下没有写入。${conflicts}` : ''}`,
        meta: { changes: result.applied.map(({ path, status, added, removed, diff }) => ({ path, status, added, removed, diff })) },
      };
    }),
  };
}

/** @param {{ role: 'chat' | 'thread', thread?: object }} who */
export function projectTools(projectId, { role, thread = null }) {
  const threadId = thread?.id ?? null;
  const shared = [memoryTool(projectId, role, threadId), filesTool(projectId, threadId), viewTool(projectId)];
  if (role === 'chat') return [...coordinatorTools(projectId), otherProjectsTool(projectId), ...shared];
  return thread?.access === 'copy' ? [...shared, deliverTool(projectId, threadId)] : shared;
}
