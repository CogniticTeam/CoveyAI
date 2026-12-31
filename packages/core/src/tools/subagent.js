// Subagent 工具：派一个子代理独立完成一项子任务。
//
// 这是"并行干活"的最小闭环：模型在一次回复里可以发多个工具调用，其中几条
// 是 Subagent —— 引擎已有的并行工具调用机制会让它们同时跑，各自拿回结果。
//
// 边界（都是刻意的，不要"改进"掉）：
//  · **子代理没有交互通道**。它继承主会话的权限规则，但模式按"只升不降"原则
//    压到 explore（除非主会话本来就是 bypass —— 用户已经明确说了什么都允许）。
//    原因：子代理的权限询问无法安全地接到主会话的确认卡片流上 —— 确认卡片
//    依赖"确认事件与 tool_call 块在同一事件流里按序到达"，子代理的事件不在这
//    条流里，接上去就是第八轮修过的"卡片不弹、调用永远 pending"那一类事故。
//    所以子代理不直接写用户的文件。需要改代码的分工（见 harness/roles.js）在项目的
//    独立副本里工作，改动作为一份变更交回，由主代理用 ApplyChanges 经过权限确认后合入。
//  · **不可递归**：子代理的运行里不再注册 Subagent —— 防止指数爆炸。
//  · **过程不上屏**：子代理的文字流/工具调用不进主会话的事件流，只有最终
//    结果作为工具结果回来（工具卡片上显示"运行中"就是它活着的样子）。

import { projectFolders } from './shell-sandbox.js';
import { toolFailure } from './registry.js';
import { ROLES, ROLE_NAMES } from '../harness/roles.js';
import { applyChanges, changeSet, collectChanges, createCopy, dropCopy } from '../harness/isolated-workspace.js';
import { auditTarget } from '../harness/run-log.js';
import { excerptChars } from '../context.js';
import { agentsOf, describeAgent, findAgent, openAgents, startAgent, steerAgent, stopAgent, takeResult, waitForAgents } from '../harness/agents.js';

const DEFAULT_CHILD_TURNS = 30;
// One sub-agent that wanders must not use up the task: past this it hands back what it has.
const CHILD_TOKEN_LIMIT = 600_000;
export const MAX_CHILDREN = 16;
const DIFF_CHARS = 12_000;

/** 子代理的结论：只取最后一段回复（中途的过程话不算结论）+ 简短统计。 */
function summarizeChild(events, { toolOutputLimit }) {
  let text = '', previous = '';
  let toolCalls = 0;
  let denied = 0, failed = 0;
  for (const e of events) {
    if (e.type === 'text-delta') text += e.text ?? '';
    else if (e.type === 'tool-start') { toolCalls++; if (text.trim()) previous = text; text = ''; }
    else if (e.type === 'tool-result' && e.ok === false) { if (/-denied$/.test(e.meta?.failure?.kind ?? '')) denied++; else failed++; }
  }
  const done = events.findLast(e => e.type === 'done');
  text = (text.trim() || (done?.reason === 'completed' ? '' : previous.trim()));
  const stats = `（子代理：${toolCalls} 次工具调用${denied ? `，${denied} 次被拒` : ''}${failed ? `，${failed} 次失败` : ''}）`;
  if (text.length > toolOutputLimit) {
    text = `${text.slice(0, toolOutputLimit)}\n…（子代理结果已截断，共 ${text.length} 字符）`;
  }
  return { text, stats, done };
}

const STOPPED = { 'max-turns': '达到轮次上限', 'token-limit': '用量达到单个子代理的上限', error: '运行出错', blocked: '被钩子拦下', aborted: '被中止' };

export const subagentTool = {
  name: 'Subagent',
  description:
    '派一个子代理去独立完成一项自包含的子任务，返回它的最终结论。' +
    '适合可以并行拆分的调研/分析/检索：一次回复里发多个 Subagent 调用即可并行执行。' +
    '子代理有自己的独立上下文（不会污染主对话），过程不逐字上屏；' +
    'role 选分工：explorer 找代码、architect 分析结构、reviewer 审查、security 安全审计、researcher 查资料，这些只读；' +
    'developer 实现、debugger 定位修复、tester 测试、ui 界面、performance 性能，这些在项目的独立副本里改代码和运行检查，改动以变更编号交回，用 ApplyChanges 合入。不填 role 为只读。' +
    '只有能真正并行，或需要独立判断时才派；一两步就能完成的事自己做。' +
    '自己还有别的事可做时用 background=true：立即返回编号，你继续工作，之后用 SubagentControl 等结果、补充要求或停止；下一步就要用到结果时不要用。' +
    'prompt 必须自包含：子代理看不到主对话，把背景、目标、验收标准一次写清。',
  parameters: {
    type: 'object',
    properties: {
      name: { type: 'string', description: '子代理的名字（2~24 字，用于结果标识，如「检索组」）' },
      role: { type: 'string', enum: ROLE_NAMES, description: '分工，决定可用的工具和交回的内容' },
      prompt: {
        type: 'string',
        description: '给子代理的完整任务书：背景 + 目标 + 验收标准。它看不到主对话的任何内容。'
      },
      background: { type: 'boolean', description: 'true = 在后台工作，立即返回编号' }
    },
    required: ['prompt']
  },

  async execute(args, ctx = {}, options) {
    const prompt = String(args?.prompt ?? '').trim();
    if (!prompt) return toolFailure(options, 'invalid-arguments', 'Subagent 需要 prompt（子代理看不到主对话，任务书必须自包含）。');
    const role = ROLES[args?.role] ?? null;
    const name = String(args?.name ?? '').trim().slice(0, 24) || role?.label || '子代理';
    if (ctx?.spawnDepth) {
      return toolFailure(options, 'unavailable', '子代理里不能再派生子代理（防止递归失控）。请把要并行的工作写进同一份任务书里。');
    }
    const cfg = ctx?.cfg;
    if (!cfg) return toolFailure(options, 'unavailable', 'Subagent 不可用：缺少运行配置。');

    if (ctx.children && ctx.children.started >= MAX_CHILDREN) {
      return toolFailure(options, 'unavailable', `这次任务已经派出 ${MAX_CHILDREN} 个子代理，不能再派。请用已有的结果继续，剩下的自己完成。`);
    }
    const background = args?.background === true && Boolean(ctx.agentRun);
    const isolated = role?.access === 'copy';
    if (isolated && !ctx.cwd) return toolFailure(options, 'requires-workspace', '这个分工需要工作目录。请先让用户选择文件夹。');
    if (ctx.children) ctx.children.started++;
    if (background) {
      const agent = startAgent({ name, role: args?.role ?? null, run: ctx.agentRun, sessionId: ctx.sessionId ?? null, callId: ctx.callId ?? null, official: cfg.provider === 'tochat-official', paused: ctx.paused },
        how => runChild({ prompt, role, roleName: args?.role ?? null, name, isolated, background }, { ...ctx, signal: how.signal }, options, how.controls), ctx.signal);
      return { text: `${agent.status === 'queued' ? '已排队，有空位就开始' : '已在后台开始'}：子代理「${name}」，编号 ${agent.id}。你可以继续做别的事；它有结果时会提示你。用 SubagentControl 等待、补充要求或停止。`, meta: { agent: { id: agent.id, status: agent.status } } };
    }
    return runChild({ prompt, role, roleName: args?.role ?? null, name, isolated }, ctx, options);
  }
};

async function runChild({ prompt, role, roleName, name, isolated, background = false }, ctx, options, controls) {
    const cfg = ctx.cfg;
    const startedAt = Date.now(), id = ctx.callId ?? null;
    const report = (type, detail = {}) => ctx.emit?.({ type, id, name, role: roleName, ...(background ? { background } : {}), ...detail });
    let copy = null;
    if (isolated) {
      try { copy = await createCopy({ root: ctx.sandboxRoots?.[0] ?? ctx.cwd, sessionId: ctx.sessionId, name, signal: ctx.signal }); }
      catch (error) { return toolFailure(options, error.code === 'ABORTED' ? 'aborted' : 'unavailable', `无法为子代理建立独立副本：${error.message}。请自己完成这项修改。`); }
    }
    report('subagent-started', { isolated });
    const settle = (ok, done) => report('subagent-completed', { ok, durationMs: Date.now() - startedAt,
      inputTokens: done?.totalUsage?.prompt_tokens ?? 0, outputTokens: done?.totalUsage?.completion_tokens ?? 0 });

    // 权限只降不升：explore 是硬性只读契约；bypass 的主人已经明确授权，才跟着 bypass。
    const parentMode = ctx.readPermissionMode?.() ?? ctx.permissionMode;
    // While the main agent works on as well, only a copy may be written to: two writers in one folder would undo each other's edits.
    const childMode = isolated ? 'auto' : parentMode === 'bypass' && !role && !background ? 'bypass' : 'explore';
    const readRules = () => (ctx.readPermissionRules?.() ?? ctx.permissionRules ?? [])
      .filter(rule => ['deny', 'ask'].includes(rule?.behavior));
    const events = [];
    const runAgent = ctx.runAgent ?? (await import('../agent.js')).runAgent;
    try {
      for await (const e of runAgent({
        cfg: { ...cfg, ...(role ? { agentInstructions: { system_prompt: role.guide }, mcpServers: {} } : {}), ...(isolated ? { allowedRoots: [], checkpointEnabled: false } : {}) },
        cwd: copy?.work ?? ctx?.cwd ?? null,
        // 没有系统沙箱时，副本里的命令同样能碰到外面，所以不给。
        ...(role ? { toolNames: role.tools.filter(tool => tool !== 'Bash' || cfg.shellSandbox !== false) } : {}),
        tokenLimit: CHILD_TOKEN_LIMIT,
        messages: [{ role: 'user', content: prompt }],
        desktopMemory: ctx.desktopMemory ? { query: prompt } : null,
        signal: ctx?.signal ?? null,
        ...(controls ? { controls } : {}),
        computerConsent: role || background ? null : ctx?.computerConsent ?? null,
        contentGuard: ctx?.contentGuard,
        permissionMode: childMode,
        readPermissionMode: () => isolated ? 'auto' : childMode === 'bypass' && (ctx.readPermissionMode?.() ?? ctx.permissionMode) === 'bypass' ? 'bypass' : 'explore',
        permissionRules: readRules(),
        confined: isolated,
        // The copy links to the project's installed packages.
        shellReadable: isolated ? projectFolders(ctx.sandboxRoots?.[0] ?? ctx.cwd).concat(ctx.sandboxRoots?.[0] ?? ctx.cwd) : [],
        readPermissionRules: readRules,
        maxTurns: Math.min(cfg.maxTurns ?? DEFAULT_CHILD_TURNS, role?.turns ?? DEFAULT_CHILD_TURNS),
        spawnDepth: 1,
        sessionId: ctx?.sessionId ?? null
      })) {
        events.push(e);
        if (e.type === 'tool-start') report('subagent-progress', { tool: e.name, target: excerptChars(auditTarget(e.name, e.args), 120) });
        if (e.type === 'done' && e.reason === 'aborted') {
          ctx.onChildUsage?.(e);
          settle(false, e);
          if (copy) dropCopy(copy.id);
          return toolFailure(options, 'aborted', `子代理「${name}」被中止。`);
        }
      }
    } catch (e) {
      settle(false);
      if (copy) dropCopy(copy.id);
      return toolFailure(options, 'child-failed', `子代理「${name}」运行失败：${e?.message || e}。可以自己接着做，或拆得更小再试一次。`);
    }
    const { text, stats, done } = summarizeChild(events, { toolOutputLimit: ctx?.toolOutputLimit ?? 6000 });
    if (done) ctx.onChildUsage?.(done);
    settle(done?.reason === 'completed' && Boolean(text || copy), done);
    let changes = '';
    if (copy) {
      try { changes = describeChanges(copy.id, await collectChanges(copy.id)); }
      catch (error) { changes = `\n改动没有交回：${error.message}`; }
    }
    if (done?.reason !== 'completed') {
      const why = `${STOPPED[done?.reason] ?? '异常结束'}${done?.error ? `：${done.error}` : ''}`;
      return toolFailure(options, 'child-failed',
        `子代理「${name}」未完成（${why}）。${text ? `已得到的部分内容，未经完整核对：\n${text}\n` : ''}${stats}${changes}\n可以自己接着做，或拆得更小再试一次。`);
    }
    if (!text && !changes) return toolFailure(options, 'child-failed', `子代理「${name}」没有产出文本结果。${stats}`);
    const answer = `「${name}」的结果：\n${text}\n${stats}${changes}`;
    return copy && changeSet(copy.id, ctx.sessionId) ? { text: answer, meta: { change_set: copy.id } } : answer;
}

const MAX_WAIT_MS = 10 * 60_000;
const asResult = value => typeof value === 'string' ? { ok: true, text: value } : { ok: value.ok !== false, text: value.text, meta: value.meta };

export const subagentControlTool = {
  name: 'SubagentControl',
  requiresWorkspace: false,
  description: '管理在后台工作的子代理。action：wait 等结果并取回（不填 id 时，哪个先完成就先取回哪个；all=true 等全部）；message 给还在工作的子代理补充要求，它在下一步就会看到；stop 停止一个不再需要的；list 查看状态。',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['wait', 'message', 'stop', 'list'], description: '默认 wait' },
      id: { type: 'string', description: '子代理编号，如 agent_1a2b3c。message 和 stop 必填' },
      message: { type: 'string', description: 'action=message 时要补充的话。它看不到主对话，写清楚' },
      all: { type: 'boolean', description: 'action=wait 且不填 id 时，true = 等全部完成' },
      wait_ms: { type: 'integer', minimum: 0, maximum: MAX_WAIT_MS, description: '最多等多久，默认 300000；0 = 只取已有的结果' },
    },
  },
  async execute({ action = 'wait', id, message, all = false, wait_ms = 300_000 } = {}, ctx = {}, options) {
    const run = ctx.agentRun, known = run ? agentsOf(run) : [];
    const listing = () => known.length ? known.map(agent => `- ${describeAgent(agent)}`).join('\n') : '没有在后台工作的子代理。';
    if (action === 'list') return listing();
    const agent = id ? findAgent(run, id) : null;
    if ((id || action !== 'wait') && !agent) return toolFailure(options, 'not-found', `没有编号为 ${id ?? '（未填）'} 的子代理。它们随这次任务结束。\n${listing()}`, { retryable: false });
    if (action === 'message') {
      if (!String(message ?? '').trim()) return toolFailure(options, 'invalid-arguments', '需要 message。');
      if (agent.over) return toolFailure(options, 'unavailable', `「${agent.name}」已经结束，收不到补充的话。${agent.handedOver ? '' : '先用 action=wait 取回结果；'}还有事要做就重新派一个。`);
      steerAgent(agent, String(message).trim());
      return `已转告「${agent.name}」，它${agent.status === 'queued' ? '开始后' : '在下一步'}会看到。`;
    }
    if (action === 'stop') {
      if (agent.over) return `「${agent.name}」已经结束。${agent.handedOver ? '' : '用 action=wait 取回结果。'}`;
      await stopAgent(agent);
      takeResult(agent);
      return `已停止「${agent.name}」，它没有交回结果，副本里的改动也已丢弃。`;
    }
    const wanted = agent ? [agent] : openAgents(run);
    if (!wanted.length) return known.length ? `所有结果都已取回。\n${listing()}` : listing();
    if (agent?.handedOver) return `「${agent.name}」的结果已经取回过，见前面的内容。`;
    await waitForAgents(wanted, wait_ms, { signal: ctx.signal, all });
    if (ctx.signal?.aborted) return toolFailure(options, 'aborted', '已中止。');
    const ready = wanted.filter(item => item.over);
    if (!ready.length) return `还没有结果：\n${wanted.map(item => `- ${describeAgent(item)}`).join('\n')}\n可以先做别的事，稍后再取。`;
    const results = ready.map(item => asResult(takeResult(item))), left = openAgents(run);
    const sets = results.map(result => result.meta?.change_set).filter(Boolean);
    return { ok: results.some(result => result.ok), text: results.map(result => result.text).join('\n\n---\n\n') + (left.length ? `\n\n其余：\n${left.map(item => `- ${describeAgent(item)}`).join('\n')}` : ''),
      ...(sets.length ? { meta: { change_set: sets[0] } } : {}) };
  },
};

function describeChanges(id, changes) {
  if (!changes.length) { dropCopy(id); return '\n没有改动任何文件。'; }
  const list = changes.map(c => `- ${c.path}（${{ added: '新增', deleted: '删除', modified: '修改' }[c.status]}，${c.binary ? '二进制' : `+${c.added}/-${c.removed}`}）`).join('\n');
  const diff = changes.map(c => c.diff).filter(Boolean).join('\n');
  return `\n\n变更 ${id}，尚未合入，共 ${changes.length} 个文件：\n${list}\n\n${excerptChars(diff, DIFF_CHARS)}\n\n核对后用 ApplyChanges(id="${id}") 合入，合入后在项目里重新运行检查。不采用就不用处理。`;
}

/** Files of a change set, for the permission check and the confirmation card. */
export function changesFor(id, sessionId, only) {
  const copy = changeSet(String(id ?? ''), sessionId);
  return copy ? copy.changes.filter(change => !only?.length || only.includes(change.path)) : null;
}

export const applyChangesTool = {
  name: 'ApplyChanges',
  description: '把子代理在独立副本里做的改动合入项目。文件在这期间没变就直接写入；两边改了不同的行会自动合并；同一处都改过算冲突，默认整份都不写入。',
  parameters: {
    type: 'object',
    properties: {
      id: { type: 'string', description: '子代理交回的变更编号，如 chg_1a2b3c4d' },
      paths: { type: 'array', items: { type: 'string' }, description: '只合入这些文件；默认全部' },
      skip_conflicts: { type: 'boolean', description: 'true = 跳过有冲突的文件，合入其余的' },
    },
    required: ['id'],
  },
  async execute({ id, paths, skip_conflicts = false }, ctx = {}, options) {
    const copy = changeSet(id, ctx.sessionId);
    if (!copy) return toolFailure(options, 'not-found', `没有变更 ${id}。它可能已经合入，或 Covey 重新启动过；需要时重新派子代理。`);
    const result = await applyChanges(copy, { only: paths?.length ? paths : null, skipConflicts: skip_conflicts });
    if (result.conflicts.length && !result.applied.length) {
      return toolFailure(options, 'conflict', `没有写入任何文件：以下文件在子代理工作期间也被改过，而且改在同一处：${result.conflicts.join('、')}。请 Read 现在的内容，自己把需要的部分改进去；其余文件可用 skip_conflicts=true 合入。`, { retryable: false });
    }
    const done = copy.changes.filter(change => result.applied.includes(change.path));
    if (!paths?.length && !result.conflicts.length) dropCopy(id);
    if (!done.length) return `项目里已经是这些内容，没有需要写入的文件。`;
    return {
      text: `已合入 ${done.length} 个文件：${done.map(change => change.path).join('、')}。${result.merged.length ? `其中 ${result.merged.join('、')} 与现有改动合并，请核对合并后的内容。` : ''}${result.conflicts.length ? `有冲突、没有写入：${result.conflicts.join('、')}。` : ''}\n之前的检查是在副本里做的，请在项目里重新运行。`,
      meta: { changes: done.map(({ path, status, added, removed, diff }) => ({ path, status, added, removed, diff })) },
    };
  },
};

export const subagentTools = [subagentTool, subagentControlTool, applyChangesTool];
