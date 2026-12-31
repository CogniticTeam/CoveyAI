// 长期记忆工具族：MemorySave / MemorySearch / MemoryList / MemoryForget。
//
// 让模型把用户的稳定偏好、项目事实、踩坑教训存进跨会话记忆，下次会话
// 开场由 agent.js 注入系统提示（见 asapi/memory.js 的 renderMemoryContext）。
// 存储与去重/淘汰/评分都在 asapi/memory.js，本文件只做工具面的中文包装：
// 校验失败（MemoryValidationError）转提示字符串而非抛异常 —— 抛给模型的
// 应该是"怎么改"，不是堆栈。
//
// scope 推导：ctx.cwd 存在 → project_key = cwd，缺省 scope 为 project；
// 没有 cwd（CLI 直跑、无工作目录会话）→ project_key 为空，自动落 global。

import {
  autoSaveEnabled, saveMemory, updateMemory, searchMemories, listMemories, deleteMemory,
  projectKeyOf, isExpired, isMemoryVisible, MemoryValidationError, MEMORY_KINDS
} from '../asapi/memory.js';
import { rankDesktopMemories } from '../asapi/desktop-memory-recall.js';
import { namesAppByOldName } from '../product-name.js';

const LIMIT_DEFAULT = 30;
const SEARCH_DEFAULT = 10;

/** 单条记忆的模型可读格式：完整 id（Forget 要精确匹配）+ 分类标签 + 内容。 */
function memLine(m) {
  const scope = m.scope === 'global' ? '全局' : `项目(${m.project_key || '?'})`;
  const tags = [m.kind, scope, m.pinned ? '置顶' : null].filter(Boolean).join('·');
  return `- #${m.id} [${tags}] ${m.content}`;
}

const compact = (text) => String(text ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, '');
/** Code blocks and quoted lines in a message are somebody else's words. */
const withoutQuotations = (text) => String(text ?? '').replace(/(```|~~~)[\s\S]*?(?:\1|$)/g, '\n').replace(/^\s*>.*$/gm, '');

/** Whether the person typed this in the conversation; what a file, a page or the assistant said does not count. */
function saidByPerson(quote, ownWords) {
  const wanted = compact(quote);
  return [...wanted].length >= 2 && (ownWords?.() ?? []).some(text => compact(withoutQuotations(text)).includes(wanted));
}

/** Why the desktop does not keep this, or an empty string. The prompt says the same; this holds when a model ignores it. */
function refusal(args, { origin, ownWords }, personal) {
  if (namesAppByOldName(String(args?.content ?? ''))) return '不保存本应用或助手自己的名称。';
  const asked = Boolean(origin) && args?.asked === true;
  if (!asked && !autoSaveEnabled()) return '用户关闭了自动记忆，只有用户明确要求时才保存。不要再试，继续回答。';
  if (!personal && !asked) return '';
  if (!origin) return '这里没有用户当场说的话，不能保存关于用户的记忆。';
  return saidByPerson(args?.quote, ownWords) ? '' : 'quote 必须是用户在这段对话里亲自写下的原话（引用、代码块、文件和网页里的内容不算）。找不到就不要保存。';
}

const scopeText = (scope) => (scope === 'global' ? '全局记忆' : '项目记忆');

export const memorySaveTool = {
  name: 'MemorySave',
  description:
    '把值得跨会话记住的信息存入长期记忆：用户本人的情况（profile，名字、所在地、年龄等）、用户偏好（preference）、项目事实（fact）、' +
    '踩坑教训（pitfall）、团队约定（convention）。写自包含短句（脱离上下文也能看懂），' +
    '重复条目可能自动合并。优先保存可复用的细节。只存用户说过或已经验证过的内容，推测不要存。',
  parameters: {
    type: 'object',
    properties: {
      content: { type: 'string', description: `记忆内容（自包含短句，≤2000 字符）` },
      kind: { type: 'string', enum: MEMORY_KINDS, description: 'profile=用户本人的情况 / preference=偏好 / fact=事实 / pitfall=踩坑 / convention=约定，默认 fact' },
      scope: { type: 'string', enum: ['global', 'project'], description: 'global=所有项目通用；缺省为 project（绑定当前工作目录）；profile 总是 global' },
      quote: { type: 'string', description: '用户原话中支持这条记忆的连续片段。保存关于用户的内容（global）时必填' },
      asked: { type: 'boolean', description: '用户明确要求记住这件事时为 true；自己判断值得记时不填' },
      replaces: { type: 'string', description: '同一件事已有旧记忆而内容变了时，填旧记忆的 id，用新内容替换它' },
      valid_days: { type: 'integer', minimum: 1, maximum: 3650, description: '只在一段时间内成立的内容（临时约定、进行中的事）填有效天数，到期后不再使用' }
    },
    required: ['content']
  },

  async execute(args, ctx = {}) {
    const desktop = ctx.desktopMemory;
    const projectKey = desktop?.projectKey ?? projectKeyOf(ctx.cwd);
    const kind = args?.kind ?? 'fact';
    const scope = kind === 'profile' ? 'global' : args?.scope || (projectKey ? 'project' : 'global');
    const reason = desktop && refusal(args, desktop, scope === 'global');
    if (reason) return `没有保存：${reason}`;
    const source = desktop && args?.asked !== true ? 'distill' : 'tool';
    const expiry = args?.valid_days ? { expires_at: new Date(Date.now() + args.valid_days * 86400000).toISOString() } : {};
    const kept = (memory, change) => ({ meta: { memory: { id: memory.id, change, content: memory.content } } });
    try {
      const old = args?.replaces ? listMemories().find(memory => memory.id === String(args.replaces).replace(/^#/, '') && isMemoryVisible(memory, projectKey)) : null;
      if (old) {
        const memory = updateMemory(old.id, { content: args?.content, kind, scope, project_key: scope === 'project' ? projectKey : '', ...expiry },
          { desktop: !!desktop, source, origin: desktop?.origin });
        return { text: `已更新${scopeText(memory.scope)}：\n${memLine(memory)}`, ...kept(memory, 'updated') };
      }
      const { memory, deduped } = saveMemory({
        content: args?.content, kind, scope, project_key: projectKey, source, ...expiry,
      }, { desktop: !!desktop, origin: desktop?.origin });
      const line = memLine(memory);
      return deduped
        ? `内容与已有记忆相似，已合并更新（未新增条目）：\n${line}`
        : { text: `已存入${scopeText(memory.scope)}：\n${line}`, ...kept(memory, 'saved') };
    } catch (e) {
      if (e instanceof MemoryValidationError) return `保存失败：${e.message}`;
      throw e;
    }
  }
};

export const memorySearchTool = {
  name: 'MemorySearch',
  description:
    '按关键词检索长期记忆（中英文均可，返回按相关度排序）。' +
    '用户提到"之前/上次/还记得吗"，或新任务可能与历史偏好、教训相关时先查一下。',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: '检索关键词' },
      limit: { type: 'number', description: `最多返回条数，默认 ${SEARCH_DEFAULT}` }
    },
    required: ['query']
  },

  async execute(args, ctx = {}) {
    const query = String(args?.query ?? '');
    const limit = args?.limit ?? SEARCH_DEFAULT;
    const desktop = ctx.desktopMemory;
    const results = desktop
      ? rankDesktopMemories(query, listMemories().filter(memory => isMemoryVisible(memory, desktop.projectKey) && !isExpired(memory)), { limit })
      : searchMemories(query, { limit });
    if (!results.length) return `没有与「${query.trim()}」相关的记忆。`;
    return [`找到 ${results.length} 条相关记忆：`, ...results.map(memLine)].join('\n');
  }
};

export const memoryListTool = {
  name: 'MemoryList',
  description:
    '列出长期记忆（缺省显示全局 + 当前项目，置顶在前）。' +
    '按关键词找用 MemorySearch；只想看某一范围时传 scope。',
  parameters: {
    type: 'object',
    properties: {
      scope: { type: 'string', enum: ['global', 'project'], description: '只看全局或只看当前项目；缺省两者都看' },
      limit: { type: 'number', description: `最多返回条数，默认 ${LIMIT_DEFAULT}` }
    }
  },

  async execute(args, ctx = {}) {
    const key = ctx.desktopMemory?.projectKey ?? projectKeyOf(ctx.cwd);
    const all = listMemories();
    let items;
    if (args?.scope === 'global') {
      items = all.filter((m) => m.scope === 'global');
    } else if (args?.scope === 'project') {
      items = key ? all.filter((m) => m.scope === 'project' && m.project_key === key) : [];
    } else {
      items = all.filter((m) => m.scope === 'global' || (key && m.scope === 'project' && m.project_key === key));
    }
    if (!items.length) return '这个范围还没有任何记忆。';
    const limit = Math.max(1, Math.min(Number(args?.limit) || LIMIT_DEFAULT, 100));
    const shown = items.slice(0, limit);
    const head = `共 ${items.length} 条${items.length > limit ? `（显示前 ${limit} 条，可用 limit 调大）` : ''}：`;
    return [head, ...shown.map(memLine)].join('\n');
  }
};

export const memoryForgetTool = {
  name: 'MemoryForget',
  description:
    '删除一条长期记忆（id 取自 MemoryList / MemorySearch 输出中 # 后的完整 id）。' +
    '仅在用户明确要求删除某条记忆时使用，不要自行清理。',
  parameters: {
    type: 'object',
    properties: { id: { type: 'string', description: '要删除的记忆 id（# 后的完整字符串）' } },
    required: ['id']
  },

  async execute(args, ctx = {}) {
    const id = String(args?.id ?? '').trim().replace(/^#/, '');
    if (!id) return 'MemoryForget 需要 id（来自 MemoryList / MemorySearch 输出）。';
    const ok = deleteMemory(id, { projectKey: ctx.desktopMemory?.projectKey });
    return ok
      ? { text: `已删除记忆 ${id}。`, meta: { memory: { id, change: 'deleted' } } }
      : `没有 id 为「${id}」的记忆。请用 MemoryList 或 MemorySearch 核对后再试。`;
  }
};

export const memoryTools = [memorySaveTool, memorySearchTool, memoryListTool, memoryForgetTool];
