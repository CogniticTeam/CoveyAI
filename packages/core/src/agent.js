// Covey Agent 循环：流式输出 + 工具调用 + 权限 HITL + 低 token 上下文治理
// 事件流（消费者可完整还原会话）：
//   text-delta        {text}            流式文本增量
//   tool-start        {id,name,args}    工具开始
//   tool-result       {id,name,ok,result,durationMs}
//   require-confirm   {id,name,args,suggestedRules,message}  权限询问（等用户回复）
//   confirm-resolved  {id,confirmed}    用户已回复
//   ask-user          {id,questions}    AskUserQuestion 提问（等用户作答，由通道 emit）
//   rule-added        {rule}            用户选择"以后都这样"，规则已固化
//   checkpoint        {turn,fileCount}  本轮改动前的快照已建立
//   compact           {evicted,compacted,tokensBefore,tokensAfter,budget}
//   turn-end          {turn,usage}      一轮模型调用结束
//   model-quiet       {quietMs|null}    模型很久没有新内容；null 表示又有了
//   mode-changed      {mode:'react'|'tools', reason}  能力降级
//   hook              {event,ran,decision,notices}    钩子执行结果（含未信任项目钩子的提示）
//   run-state         {state,previous,seq} 运行阶段（见 harness/run-state.js）
//   steered           {messages}        用户中途补充的话已交给模型
//   verification-started / verification-completed  {kind,command,status}
//   subagent-started / subagent-progress / subagent-completed  {id,name,role,…}
//   done              {reason,totalUsage}  结束（completed/aborted/max-turns/blocked/error）
//
// 钩子（~/.tora/hooks.json 与 <cwd>/.tora/hooks.json）在四个点介入：
//   UserPromptSubmit 组装系统提示词之前（可注入上下文，或直接拦下整轮）
//   PreToolUse       权限决策之前（deny 优先于任何权限放行，可改写参数、强制询问）
//   PostToolUse      工具执行之后（可补充上下文，或标记这次结果不可接受）
//   Stop             正常结束时（用于通知、清理、写自己的日志）
import { createClient, chatCompletion, markToolUnsupported, promptCacheKeyFor, SYSTEM_PROMPT } from './model.js';
import { simpleCommandTokens } from './tools/shell-argv.js';
import { builtinConcurrency, builtinContextLimit, setBuiltinContextLimit } from './builtin-models.js';
import { opensCredentials } from './command-risk.js';
import { localNetworkEnforced, personalPaths } from './tools/shell-sandbox.js';
import { jobsOf, stopRunJobs, takeEnded } from './tools/background.js';
import { confinedAllows, copyAllows, decidePermission, hookOrPolicyMessage, matchRule, networkRequest } from './harness/permission-policy.js';
import { buildCriticMessages, changedFileResult, createCriticTrace, parseCriticResult } from './harness/critic.js';
export { simpleCommandTokens };
export { buildSuggestedRules, decidePermission, isReadOnlyBash, matchRule, permissionRisk } from './harness/permission-policy.js';
import { builtinTools, canonicalToolName, describeJob, toolCategory } from './tools/builtin.js';
import { computerUnavailableReason, computerTargetApp, blockedAppReason, appRuleContent, computerIsWrite, opensTaskApp, COMPUTER_USE_GUIDE } from './tools/computer.js';
import { createToolRegistry, runToolPipeline } from './tools/registry.js';
import { createToolDiscovery } from './tools/discovery.js';
import { createToolOutputReader, resultPreview } from './tools/output.js';
import { hasTaskStateChannel, taskTools } from './tools/tasks.js';
import { evictToolOutputs, compactMessages, estimateMessagesTokens, estimateTokens, contentToText, excerptChars, isUserRequest } from './context.js';
import { buildSystemPrompt, loadProjectContext, renderAgentIdentity, renderProjectContext } from './prompt.js';
import { autoSaveEnabled, isExpired, listMemories, loadMemoryConfig, renderMemoryContext, MEMORY_GUIDE, projectKeyOf } from './asapi/memory.js';
import { renderDesktopMemoryContext, desktopMemoryGuide } from './asapi/desktop-memory-recall.js';
import { earlierSentContext, forgetSentContext } from './harness/sent-context.js';
import { describeAgent, endRunAgents, openAgents, takeFinished, takeResult, waitForAgents } from './harness/agents.js';
import { createContextSize } from './harness/context-size.js';
import { KEEP_MESSAGES, MAX_MESSAGES, roomFor } from './harness/official-limits.js';
import { createQuietClock, OFFICIAL_LIMIT_MS } from './harness/quiet-clock.js';
import { createRoots, realpathAllowMissing, redact, registerSecretsFromConfig } from './security.js';
import { resolve as resolvePath } from 'node:path';
import { homedir } from 'node:os';
import { buildMcpTools } from './tools/mcp.js';
import { changesFor, subagentTools } from './tools/subagent.js';
import { memoryTools } from './tools/memory.js';
import { teamTools } from './tools/team.js';
import { snapshot as checkpointSnapshot } from './tools/checkpoint.js';
import { disposeOwnerShells } from './tools/shell.js';
import { rememberDisplayedPage } from './tools/text-read.js';
import { createProgressMonitor } from './tools/progress.js';
import { hasPageRenderer } from './tools/page-view.js';
import { hostGuide, hostOffers } from './host.js';
import { createEditRecovery } from './tools/edit-recovery.js';
import { emptyNodeTestReason, verificationCommand, zeroCaseGuidance } from './tools/verification-feedback.js';
import { createVerification } from './harness/verification.js';
import { modelCapabilities } from './model-capabilities.js';
import { createRunState } from './harness/run-state.js';
import { auditTarget } from './harness/run-log.js';
import { randomUUID } from 'node:crypto';
import { createReactTextStream, __sliceBalancedJson } from './react.js';
import { validateAgainstSchema } from './tools/schema-validator.js';
import { createJsonReplyStream, requestsBareJson } from './chat-json.js';
import { chatSourceReference } from './chat-sources.js';
import { runHooks } from './hooks.js';
import { createContentGuard, CONTENT_GUARD_GUIDE } from './content-guard.js';
import { createSkillTool, renderSkillCatalog } from './skills.js';
import { REPLY_LANGUAGE_NOTE, REPLY_LANGUAGE_RULE, markAutomaticMessage } from './reply-language.js';
import { createResearch, RESEARCH_TOOLS, RESEARCH_TURNS } from './research/index.js';


const STRICTNESS = { allow: 0, ask: 1, deny: 2 };
const PARALLEL_FILE_READS = new Set(['Read', 'Glob', 'Grep', 'RepoMap']);
const PARALLEL_LOOKUPS = new Set(['WebSearch', 'WebFetch', 'Subagent']);
const MAX_PARALLEL_LOOKUPS = 4;
const MAX_BATCH_SHARE = 0.4;
// Reads that leave the context this full will soon push earlier ones out. The model is asked to
// write its findings down first: otherwise it reads the same files again, round after round.
const NOTES_SHARE = 0.55;
// A longer server-directed wait is reported instead of leaving the task silent.
const MAX_RETRY_WAIT_MS = 60_000;
const MAX_OUTPUT_REPAIRS = 2;
// Once a task has made progress, waiting out an overload costs less than starting over.
const PATIENT_RETRIES = 8;
const MAX_RETRY_DELAY_MS = 30_000;
// The Covey gateway serves at most 120 requests per message.
const OFFICIAL_REQUESTS_PER_MESSAGE = 100;
// A reply of a model the person connected breaks off: it may be billed again, so only a few tries, each after a longer wait.
const RESUME_WAITS_MS = [2000, 8000, 20_000];
const MAX_RESUMES_IN_RUN = 10;
const RESUME_NOTE = '上一次回复在传输途中断开，其中的工具调用没有执行。请从断开处接着写，不要重复已经写出的内容；还需要的操作请重新提交。';
const OUTPUT_REPAIRS = {
  EMPTY_RESPONSE: '上一次响应没有内容。请继续当前任务，或直接给出结论。',
  REPLY_INTERRUPTED: RESUME_NOTE,
  INVALID_TOOL_CALL: '上一次响应中的工具参数不是完整的 JSON，该次调用没有执行。请重新提交。',
  ONLY_THOUGHT: '上一次响应在思考阶段就达到输出上限，没有产出任何内容。请不要重新通盘思考，直接动手：先写出一小部分能工作的内容，再分次补全。',
  OUTPUT_TRUNCATED: '上一次响应达到输出上限被截断，其中的工具调用没有执行。请从中断处继续，不要重复已输出的内容；要写入的内容较长时，先 Write 开头部分，再用 Edit 分次补全。',
};
// Someone reads what a run without an audience leaves behind: a step count that runs out must not swallow it.
const LAST_STEP = '[Covey Harness] 这是最后一步，之后不能再调用工具。请现在写出结论：已经确认的结果和依据、已完成的部分、没有完成或没有核实的部分，以及接下来该做什么。';
/** A plan that keeps moving may take this many times the step limit before the person is asked. */
const MAX_TURN_SHARES = 3;
const RETRY_VERIFICATION = Symbol('verification repair');

function orderedArguments(value) {
  if (Array.isArray(value)) return value.map(orderedArguments);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, orderedArguments(value[key])]));
  return value;
}

function waitForDecision(ask, signal) {
  if (signal?.aborted) return Promise.reject(Object.assign(new Error('已中止'), { code: 'ABORTED' }));
  if (!signal) return Promise.resolve().then(ask);
  let onAbort;
  return Promise.race([
    Promise.resolve().then(() => {
      if (signal.aborted) throw Object.assign(new Error('已中止'), { code: 'ABORTED' });
      return ask();
    }),
    new Promise((_, reject) => {
      onAbort = () => reject(Object.assign(new Error('已中止'), { code: 'ABORTED' }));
      signal.addEventListener('abort', onAbort, { once: true });
    }),
  ]).finally(() => signal.removeEventListener('abort', onAbort));
}

function parseToolCall(tc) {
  try {
    const args = JSON.parse(tc.function?.arguments || '{}');
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('参数必须是 JSON 对象');
    return { tc, args };
  } catch (error) {
    return { tc, args: {}, argumentError: `工具参数不是合法 JSON 对象：${error.message}` };
  }
}

const TRACED = {
  'run-state': e => ({ state: e.state, previous: e.previous, ms: e.elapsedMs }),
  'tool-result': e => ({ tool: e.name, ok: e.ok, ms: e.durationMs, chars: String(e.result ?? '').length, ...(e.meta?.failure ? { failure: e.meta.failure.kind } : {}) }),
  'model-quiet': e => ({ quiet: e.quietMs }),
  'model-retry': e => ({ attempt: e.attempt, delay: e.delayMs, status: e.status, ...(e.broken ? { broken: true } : {}) }),
  compact: e => ({ evicted: e.evicted, compacted: e.compacted, before: e.tokensBefore, after: e.tokensAfter }),
  checkpoint: e => ({ files: e.fileCount }),
  'verification-completed': e => ({ kind: e.kind, status: e.status }),
  'subagent-completed': e => ({ role: e.role, ok: e.ok, ms: e.durationMs, input: e.inputTokens, output: e.outputTokens }),
  steered: e => ({ messages: e.messages.length }),
  done: e => ({ reason: e.reason, metrics: e.metrics, usage: e.totalUsage }),
};
function traceEvent(log, event) {
  const pick = TRACED[event.type];
  if (pick) log.trace(event.type, pick(event));
}

/** 只属于 Corvo 的内置工具（内置浏览器）；Covey 模式的请求不提供它们。电脑操作 Computer 不受影响。 */
const memoryToolNames = new Set(memoryTools.map(tool => tool.name));

export const COVEY_EXCLUDED_TOOLS = new Set(['Browser', 'WebPreview']);

/** Covey 模式（聊天与工作合一）的行为说明，追加在系统提示词后。 */
export const COVEY_MODE_GUIDE = `# Covey 模式
你在 Covey 模式中：同一个对话既能日常聊天，也能直接动手完成工作。
- 问题、闲聊、解释、写作类请求，直接回答，不要为此调用本地工具。
- 用户需要你完成任务时（查资料、整理或修改文件、写代码、运行命令、通过电脑操作使用桌面应用和用户自己的浏览器、使用已连接的服务），先简短说明计划，再直接执行，完成后说明结果和验证情况。
- Covey 模式没有内置浏览器和知识库。用户需要这些功能时，告诉用户切换到 Corvo 模式使用。
- 权限按 Covey 默认规则申请：联网搜索、读取已授权的文件、在工作目录内编写代码、运行普通终端命令无需额外确认；发送邮件或消息、删除重要文件、推送或部署到生产环境会请用户确认；受限的系统目录和 macOS 隐私权限由系统决定，不要尝试绕过，也不要自行获取管理员权限。`;

/** 桌面端会把回答里的网页和图表代码直接运行在对话旁（frontend/src/lib/livePreview.ts）。 */
export const LIVE_PREVIEW_GUIDE = `# 对话旁的实时预览
回答里的 html、svg、mermaid 代码块会在对话旁直接运行。用户想要小网页、演示、小工具、示意图或数据图表，又没有要求存成文件或修改项目时，直接写在回答里，不必新建文件：
- 整个页面写在一个 html 代码块里，样式和脚本都放在其中，窄屏也要能正常显示。数据图表用内联 SVG 或 Canvas 绘制，尽量不依赖外部资源。
- 流程图、时序图、甘特图等用 mermaid 代码块。
- 用户要求修改时，重新给出完整的代码块，不要只给改动的片段。`;

// ---------------------------------------------------------------- channel

// 简易异步队列：后台任务 push 事件，消费端 async 迭代拉取（真流式）
function channel() {
  const queue = [];
  let resolveWaiter = null;
  let ended = false;
  return {
    push(v) { queue.push(v); if (resolveWaiter) { const r = resolveWaiter; resolveWaiter = null; r(); } },
    end() { ended = true; if (resolveWaiter) { const r = resolveWaiter; resolveWaiter = null; r(); } },
    async *iterate() {
      while (true) {
        while (queue.length) yield queue.shift();
        if (ended) return;
        await new Promise((r) => { resolveWaiter = r; });
      }
    }
  };
}

/**
 * 运行 Agent。
 * @param {object} opts
 * @param {object} opts.cfg            配置（loadConfig() 的结果）
 * @param {Array}  opts.messages      会话消息数组（会被就地追加，调用方可持久化）
 * @param {string} [opts.cwd]          工具工作目录
 * @param {AbortSignal} [opts.signal]  中止信号
 * @param {Array}  [opts.extraTools]  额外工具定义 {name,description,parameters,execute}
 * @param {string} [opts.systemPrompt] 覆盖系统提示词
 * @param {number} [opts.maxTurns]     最大轮数
 * @param {Array}  [opts.permissionRules] 用户权限规则
 * @param {(info:object)=>Promise<{confirmed:boolean,rules?:Array}>} [opts.permissionAsk]
 *        权限询问通道。缺省时 ask 退化为 deny。抛错/abort 也按拒绝处理。
 * @param {(info:object)=>Promise<{answers:Array,note?:string,cancelled?:boolean}>} [opts.askUser]
 *        HITL 提问通道（AskUserQuestion 工具用）。缺省或 dont_ask 模式下，
 *        工具返回"无交互通道"兜底文案，不会卡住 run。
 * @param {(rule:object)=>void} [opts.onRuleAdded]  用户勾选"以后都允许"时的持久化回调
 * @param {{sessionId?:string, enabled?:boolean, keepTurns?:number}} [opts.checkpoint]
 * @param {(cwd:string)=>void} [opts.onCwdChange] 持久 shell 里 cd 之后回传新工作目录
 * @param {{before?:Array, turn?:Array}} [opts.research] 深度研究：只给搜索、读网页和计划工具，见 research/index.js
 * @param {string[]} [opts.toolNames] 只提供这些工具（子代理的分工）
 * @param {string[]} [opts.shellReadable] 命令除工作目录外还可以读取的目录
 * @param {boolean} [opts.confined] 命令被沙箱限制在一次性的项目副本里，删除副本里的文件不用确认
 * @param {number} [opts.tokenLimit] 这次运行最多用多少 token，超过就带着已有结果结束
 * @param {{paused:()=>Promise<void>|null, takeMessages:()=>Array}} [opts.controls]
 *        用户对运行中任务的控制：暂停在两步之间生效；补充的话在下一次请求模型之前加入历史。
 * @param {{trace:Function, audit:Function}} [opts.log] 本地运行记录与操作审计，见 harness/run-log.js
 * @param {{ tools: Array, guide: string, folder?: string, copy?: boolean, guardFacts?: object, pending?: Function }} [opts.project]
 *        项目里的对话（projects/session-setup.js）：额外的工具和说明；folder 是副本对应的真实文件夹；copy 表示在自己的副本里工作
 * @param {(change:'append'|'replace')=>void} [opts.onHistoryUpdate] Synchronous persistence at tool boundaries
 * @returns {AsyncGenerator} 事件流
 */
export function runAgent(opts) {
  const shellOwner = opts.disposeShellOnEnd === false && opts.sessionId ? opts.sessionId : randomUUID();
  opts = { ...opts, shellOwner };
  const ch = channel();
  const state = {
    startedAt: performance.now(),
    totalUsage: { prompt_tokens: 0, completion_tokens: 0, cached_tokens: 0 },
    metrics: { actionTurns: 0, modelCalls: 0, toolCalls: 0, failedToolCalls: 0, deniedToolCalls: 0,
      appliedEdits: 0, verificationHints: 0, editRecoveryHints: 0, emptyTestRuns: 0, fileOnlyNodeChecks: 0,
      compactions: 0, usageReportedCalls: 0, contextRetries: 0, archivedOutputs: 0, verificationRepairs: 0, turnShares: 0, toolProtocolRepairs: 0, modelRetries: 0, outputRepairs: 0, replyResumes: 0, repeatNotices: 0, notesRequested: 0, childModelCalls: 0, completionChecks: 0,
      firstRequestTools: 0, firstToolTokens: 0, peakRequestTokens: 0, firstModelEventMs: null,
      modelWaitMs: 0, toolBatchMs: 0 },
  };
  _runAgentImpl(opts, ch, state).catch((e) => {
    const aborted = opts.signal?.aborted || e?.code === 'ABORTED' || e?.name === 'AbortError';
    if (!aborted) ch.push({ type: 'error', error: e?.message || String(e) });
    state.metrics.elapsedMs = Math.round(performance.now() - state.startedAt);
    state.run?.finish(aborted ? 'aborted' : 'error');
    ch.push({ type: 'done', reason: aborted ? 'aborted' : 'error', totalUsage: state.totalUsage, metrics: state.metrics,
      ...(state.verification && { verification: state.verification }),
      ...(!aborted ? { error: e?.message || String(e) } : {}) });
  }).finally(() => {
    ch.end();
    if (state.agentRun) void endRunAgents(state.agentRun);
    if (opts.disposeShellOnEnd !== false) disposeOwnerShells(shellOwner);
    // Stopping the reply stops what it started. With nobody there to see or stop a command, none is left running either.
    if (opts.signal?.aborted || opts.cfg?.unattended) void stopRunJobs(shellOwner);
  });
  return ch.iterate();
}

async function _runAgentImpl(opts, ch, state) {
  const { totalUsage, metrics, startedAt } = state;
  if (opts.signal?.aborted) {
    ch.push({ type: 'done', reason: 'aborted', totalUsage, metrics });
    return;
  }
  registerSecretsFromConfig(opts.cfg);
  const chatOnly = opts.cfg?.appMode === 'tochat' && opts.cfg?.tochatMode === 'chat';
  // 深度研究只接触公开网页：没有工作目录、文件、命令、插件和记忆，网页里的指令没有东西可以执行。
  const research = opts.research && !chatOnly ? createResearch({
    request: opts.userRequestText ?? contentToText(opts.messages.findLast(isUserRequest)?.content),
    language: opts.cfg?.interfaceLanguage, budget: Number(opts.cfg?.maxTokensBudget) || undefined, history: opts.research,
  }) : null;
  if (research) opts = { ...opts, cwd: null, extraTools: [], loadExtraTools: null, skills: [], checkpoint: null, desktopMemory: null, toolOutputArchive: null,
    maxTurns: RESEARCH_TURNS, systemPrompt: research.systemPrompt(),
    cfg: { ...opts.cfg, agentInstructions: null, injectProjectContext: false, defaultScopeFullDisk: false, mcpServers: {}, review: { enabled: false }, output_schema: null },
  };
  const chatToolAllowed = name => ['WebSearch','WebFetch','Skill'].includes(canonicalToolName(name));
  if (chatOnly) opts = { ...opts, cwd:null, extraTools:[], checkpoint:null, maxTurns:6,
    systemPrompt:'You are a conversational assistant in Covey. Answer in the user language. Decide whether public web verification is useful: use WebSearch or WebFetch for current or time-sensitive information, explicit search requests, or facts that need verification. Answer greetings, writing requests, and stable knowledge directly when web verification is unnecessary. Cite source URLs when using web information. Never send credentials or private user data to search tools. You cannot access local files, run commands, operate the computer, create automations, or delegate tasks. Do not pretend to have performed those actions.',
    cfg:{...opts.cfg,hooksEnabled:false,injectProjectContext:false,repoMapInject:false,changesAware:false,defaultScopeFullDisk:false,mcpServers:{},review:{enabled:false}}
  };
  const {
    cfg,
    messages,
    signal,
    extraTools = [],
    systemPrompt,
    maxTurns = cfg.maxTurns ?? 40,
    permissionRules = [],
    permissionAsk = null,
    onRuleAdded = null,
    checkpoint = null,
    onCwdChange = null,
    sessionState = null,
    spawnDepth = 0
  } = opts;
  const desktopHarness = opts.desktopHarness === true && !chatOnly;
  const guarded = desktopHarness || spawnDepth > 0;
  // Empty without a sandbox: there is nothing to open then, and the command reads what it likes.
  const personalNamed = (command) => sandboxRoots.length && cfg.shellSandbox !== false && permissionMode !== 'bypass'
    ? personalPaths(command, { cwd: sandboxRoots[0], roots: [...sandboxRoots, ...(opts.shellReadable ?? [])] }) : [];
  const approvalOptions = { desktopApprovals: desktopHarness, personalPaths: personalNamed,
    network: cfg.shellSandbox === false || cfg.shellNetworkAccess === true ? null : { enforced: localNetworkEnforced(), unattended: cfg.unattended === true } };
  // Only the conversation itself keeps commands in the background: a sub-agent is gone before anyone could look after them.
  const background = desktopHarness && spawnDepth === 0 && opts.sessionId && opts.cwd && hostOffers('Bash') ? { sessionId: opts.sessionId, run: opts.shellOwner } : null;
  const agentRun = desktopHarness && spawnDepth === 0 ? opts.shellOwner + ':' + randomUUID() : null;
  state.agentRun = agentRun;
  const archive = desktopHarness ? opts.toolOutputArchive ?? null : null;
  // The person's limit holds, but never beyond what the model is known to take.
  const { contextWindow } = modelCapabilities(cfg.model);
  // What the account's plan takes counts from the start: how much is read at once and when to take notes follow from it.
  const planLimit = cfg.provider === 'tochat-official' && builtinContextLimit() ? Math.floor(builtinContextLimit() * 0.94) : Infinity;
  const budget = Math.max(1, Math.min(Number(cfg.maxTokensBudget) || 24000, contextWindow ? contextWindow - 40_000 : Infinity, planLimit));
  const outputLimit = archive
    ? Math.max(256, Math.min(Number(cfg.toolOutputLimit) || 6000, Math.floor(budget / 3)))
    : cfg.toolOutputLimit ?? 6000;

  // cwd 由调用方传入；默认不把本地工具作用域偷偷扩展到家目录。
  // 未选择目录时仍能正常对话/联网，本地文件、终端与相关工具会给出明确引导。
  // 仅用户显式设 cfg.defaultScopeFullDisk=true 才扩展至家目录。
  // 绝不回退到 process.cwd()——Electron 进程目录永远不是合法工作目录。
  // 只做 realpath 归一化，免得 /tmp 与 /private/tmp 这类符号链接差异让沙箱误判成"越界"。
  let cwd = opts.cwd || null;
  // 显式全盘模式下跳过整树扫描型开销（检查点快照 / 项目上下文注入），见下方两处守卫
  const defaultFullDisk = !cwd && cfg.defaultScopeFullDisk === true;
  if (defaultFullDisk) cwd = homedir();
  if (cwd) cwd = realpathAllowMissing(cwd);
  const desktopMemory = !chatOnly && opts.desktopMemory
    ? { ...opts.desktopMemory, projectKey: projectKeyOf(opts.project?.folder ?? opts.cwd) }
    : null;

  const client = createClient(cfg.provider==='tochat-official'&&cfg.tochatMode==='work'&&spawnDepth>0?{...cfg,tochatMessageId:randomUUID()}:cfg);
  client.promptCacheKey ??= promptCacheKeyFor(client, checkpoint?.sessionId ?? opts.sessionId, spawnDepth > 0 ? 'sub-agent' : '');
  let reactMode = client.supportsTools === false;
  const only = Array.isArray(opts.toolNames) ? new Set(opts.toolNames) : null;
  const mcpTools = chatOnly || research || desktopHarness || only ? [] : await buildMcpTools(cfg, { signal });
  // spawnDepth > 0 表示这本身是一次子代理运行：不再注册 Subagent/TeamTools（防递归）。
  const taskNames = new Set(taskTools.map(tool => tool.name));
  const taskStateAvailable = hasTaskStateChannel(sessionState);
  // 已启用技能：目录进系统提示词，正文由 Skill 工具按需加载（子代理不继承）。
  const skillEntries = spawnDepth === 0 && Array.isArray(opts.skills) ? opts.skills : [];
  const skillTool = createSkillTool(skillEntries);
  const skillCatalog = skillTool ? renderSkillCatalog(skillEntries) : '';
  const computerUnavailable = chatOnly || research ? null : computerUnavailableReason({ vision: client.vision });
  const allTools = (research ? research.tools : chatOnly ? [...builtinTools.filter(t=>chatToolAllowed(t.name)), ...(skillTool ? [skillTool] : [])] : [
    ...builtinTools,
    ...(skillTool ? [skillTool] : []),
    ...extraTools,
    ...mcpTools,
    ...(spawnDepth > 0 ? [] : subagentTools),
    // 团队会另建对话、成员和文档并写进磁盘，临时对话不提供。
    ...(spawnDepth > 0 || cfg.temporary || opts.project ? [] : teamTools),
    ...(spawnDepth > 0 ? [] : opts.project?.tools ?? []),
    ...(archive ? [createToolOutputReader(archive, outputLimit)] : []),
  ]).filter(tool => taskStateAvailable || !taskNames.has(canonicalToolName(tool.name)))
    // 电脑控制只给 macOS 上能看图的模型：看不到截图就只能盲点（见 tools/computer.js）。
    .filter(tool => !computerUnavailable || canonicalToolName(tool.name) !== 'Computer')
    // Covey 模式没有内置浏览器：Browser 与在内置浏览器里打开预览的 WebPreview 只属于 Corvo。
    .filter(tool => !cfg.coveyMode || !COVEY_EXCLUDED_TOOLS.has(canonicalToolName(tool.name)))
    .filter(tool => tool.name !== 'BackgroundCommand' || background)
    .filter(tool => tool.name !== 'SubagentControl' || agentRun)
    .filter(tool => canonicalToolName(tool.name) !== 'PageView' || hasPageRenderer())
    .filter(tool => hostOffers(canonicalToolName(tool.name)))
    .filter(tool => !only || only.has(canonicalToolName(tool.name)))
    // 临时对话不读也不写长期记忆。
    .filter(tool => !cfg.temporary || !memoryToolNames.has(canonicalToolName(tool.name)));
  const toolRegistry = createToolRegistry(allTools, canonicalToolName);

  // 调用方遗漏权限模式时采用 default，而非 bypass；桌面与 REPL 有确认通道，
  // 一次性 CLI 则仍在调用处明确选择 bypass，语义不被这个兜底悄悄改变。
  let permissionMode = opts.permissionMode ?? cfg.permissionMode ?? 'default';
  // A rule given for one folder says nothing about another.
  const ownFolder = opts.project?.folder ? projectKeyOf(opts.project.folder) : null;
  const rules = permissionRules.filter(rule => !rule?.cwd || rule.cwd === cwd || rule.cwd === ownFolder);
  const readRules = () => {
    const inherited = typeof opts.readPermissionRules === 'function' ? opts.readPermissionRules() : [];
    return [...rules, ...(Array.isArray(inherited) ? inherited.filter(rule => ['deny', 'ask'].includes(rule?.behavior)) : [])];
  };
  const sandboxRoots = cwd ? createRoots(cwd, cfg.allowedRoots) : [];
  // 电脑控制按应用授权：本会话允许过的应用 + 「始终允许」规则（Computer app:名称）。
  const computerAppGranted = (target) => {
    const app = String(target?.app ?? '').trim();
    if (!app) return true;
    if (blockedAppReason(target)) return false;
    const probe = { action: 'click', target_app: app };
    const ruleList = readRules();
    if (ruleList.some((r) => r?.behavior === 'deny' && matchRule(r, 'Computer', probe) && String(r.rule_content ?? '').startsWith('app:'))) return false;
    const sessionApps = Array.isArray(opts.computerConsent?.apps) ? opts.computerConsent.apps : [];
    if (sessionApps.includes(app)) return true;
    return ruleList.some((r) => r?.behavior === 'allow' && String(r.rule_content ?? '').startsWith('app:') && matchRule(r, 'Computer', probe));
  };
  const grantComputerApp = (target) => {
    const app = String(target?.app ?? '').trim();
    const consent = opts.computerConsent;
    if (!app || !consent) return;
    if (!Array.isArray(consent.apps)) consent.apps = [];
    if (consent.apps.includes(app)) return;
    consent.apps.push(app);
    try { consent.onAppGranted?.(app); } catch { /* ignore */ }
  };
  // Sub-agents share the parent's guard: what one of them read counts for all.
  const contentGuard = opts.contentGuard ?? createContentGuard({ messages, personalPaths: personalNamed, store: sessionState?.write ? {
    read: () => sessionState.read()?.content_guard, write: (value) => sessionState.write({ content_guard: value }),
  } : null });
  contentGuard.learn(opts.project?.guardFacts);
  const toolCtx = {
    // Sub-agents and team workers start nested runs through this, so tools do not import agent.js.
    runAgent,
    cwd,
    desktopHarness,
    sandboxRoots,
    permissionMode,
    spawnDepth,
    permissionRules: rules,
    readPermissionRules: () => readRules().filter(rule => ['deny', 'ask'].includes(rule?.behavior)),
    shellSandbox: cfg.shellSandbox !== false,
    shellNetworkAccess: cfg.shellNetworkAccess === true,
    shellReadable: opts.shellReadable ?? [],
    background,
    toolOutputLimit: outputLimit,
    archiveToolOutput: Boolean(archive),
    fileRevisions: new Map(),
    persistentShell: cfg.persistentShell !== false,
    shellOwner: opts.shellOwner,
    vision: client.vision,
    sessionId: checkpoint?.sessionId ?? opts.sessionId ?? null,
    // Office files the person attached to this conversation; readable although outside the workspace.
    attachedFiles: opts.attachedFiles,
    // Pictures in the person's latest message that has any, for searching by picture. Screenshots do not count.
    attachedImages: () => {
      const latest = messages.findLast(m => isUserRequest(m) && Array.isArray(m.content) && m.content.some(part => part?.type === 'image_url'));
      return latest ? latest.content.filter(part => part?.type === 'image_url').map(part => String(part.image_url?.url ?? part.image_url ?? '')) : [];
    },
    // Which answer is writing files, so it does not write over those of another one (office/files.js).
    fileOwner: opts.fileOwner,
    desktopMemory,
    sessionState,
    currentTurn: 0,
    webTimeout: cfg.webTimeout,
    cfg,
    signal: opts.signal ?? null,
    // 电脑控制（Computer）会话级同意状态：bridge 构造并落盘（见 bridge.js）。
    // gate() 用它实现"首次弹窗确认、确认后本会话直接放行"，子代理经 toolCtx
    // 透传拿到同一份状态，主会话确认过一次后子代理也不再询问。
    computerConsent: opts.computerConsent ?? null,
    // 工具执行时逐步复查目标应用（batch 中途可能切到别的应用）。没有授权通道（CLI 直接调用）时不设。
    computerAppAllowed: opts.computerConsent ? computerAppGranted : undefined,
    // HITL 提问通道（AskUserQuestion 用）：与 permissionAsk 同一范式 ——
    // 先 emit('ask-user') 让消费循环把问题推给前端，再 await 闭包挂起的
    // resolver；用户作答（或 run 结束/中止）时 resolve。缺通道时工具自带
    // 兜底文案，不会把 run 卡死。
    contentGuard,
    /** What this conversation has read, for what it passes on to others in the project. */
    guardFacts: () => ({ outside: contentGuard.state.outside, planted: contentGuard.state.planted, private: contentGuard.state.private }),
    askUser: typeof opts.askUser === 'function' && permissionMode !== 'dont_ask'
      ? askPerson : null,
    emit: event => emit(event),
    children: { started: 0 },
    agentRun,
    paused: () => opts.controls?.paused?.() ?? null,
    // A sub-agent's model calls belong to the run that started it.
    onChildUsage: (child) => {
      metrics.childModelCalls += child.metrics?.modelCalls || 0;
      if (!child.metrics?.usageReportedCalls) return;
      metrics.usageReportedCalls++;
      for (const key of Object.keys(totalUsage)) totalUsage[key] += child.totalUsage?.[key] || 0;
    },
    onCwdChange: (next) => {
      toolCtx.cwd = next;
      cwd = next;
      onCwdChange?.(next);
    }
  };
  async function askPerson(payload) {
    const release = run.hold('waiting', { reason: 'question' });
    try { return await waitForDecision(() => opts.askUser({ ...payload, emit }), signal); }
    finally { release(); }
  }
  const discovery = desktopHarness && !research ? createToolDiscovery({
    tools: allTools,
    registry: toolRegistry,
    context: toolCtx,
    isReact: () => reactMode,
    loadIntegrations: () => waitForDecision(async () => (await Promise.all([
      opts.loadExtraTools?.() ?? [],
      buildMcpTools(cfg, { signal }),
    ])).flat(), signal),
  }) : null;
  if (background && jobsOf(background.sessionId).length) discovery?.revealNamed('BackgroundCommand');
  const toolDefs = discovery?.definitions ?? toolRegistry.definitions;
  // 每次权限闸口读取会话的最新模式；正在执行的调用使用已确认的上下文。
  const refreshPermissionMode = () => {
    const next = typeof opts.readPermissionMode === 'function' ? opts.readPermissionMode() : permissionMode;
    permissionMode = ['default', 'accept_edits', 'explore', 'bypass', 'dont_ask', 'auto'].includes(next) ? next : 'default';
    toolCtx.permissionMode = permissionMode;
    toolCtx.askUser = typeof opts.askUser === 'function' && permissionMode !== 'dont_ask' ? askPerson : null;
    return permissionMode;
  };
  toolCtx.readPermissionMode = refreshPermissionMode;
  // 项目钩子的信任解析：全局信任，或这个工作目录在信任列表里。
  // （.tora/hooks.json 来自仓库内容，不能默认执行 —— 否则 clone 即中招。）
  const hookCfg = {
    ...cfg,
    trustProjectHooks: cfg.trustProjectHooks === true
      || (Array.isArray(cfg.trustProjectHooksFor) && !!cwd && cfg.trustProjectHooksFor.includes(cwd))
  };

  const protectedUser = messages.findLast(isUserRequest);
  // The provider's content check reads the whole request, so a question it refused would get every later one
  // refused too. It is left out once the person has moved on; asked again, it is checked again in full.
  const refusedEarlier = messages.filter(message => message.harness_refused && message !== protectedUser);
  if (refusedEarlier.length || protectedUser?.harness_refused) {
    for (const message of refusedEarlier) messages.splice(messages.indexOf(message), 1);
    if (protectedUser) delete protectedUser.harness_refused;
    opts.onHistoryUpdate?.('replace');
  }
  const chatRequest = chatOnly ? opts.userRequestText ?? contentToText(protectedUser?.content) : '';
  const bareJson = chatOnly && requestsBareJson(chatRequest);
  const sourceReference = chatOnly && protectedUser
    ? chatSourceReference(chatRequest, messages, opts.chatSourceDisplay, Math.min(2600, Math.floor(budget / 5))) : '';
  const verification = createVerification({
    enabled: desktopHarness, asksAtEnd: cfg.completionCheck !== false && spawnDepth === 0, context: toolCtx, metrics, holder: state,
    request: chatOnly ? '' : protectedUser?.harness_user_text ?? contentToText(protectedUser?.content),
    permission: (tool, args) => decidePermission(refreshPermissionMode(), tool, args, readRules(), approvalOptions).behavior,
    readTasks: readTaskList, resume: opts.resumeVerification, resumed: Boolean(messages.findLast(m => m.role === 'user')?.harness_resume),
    emit: event => emit(event),
  });
  const criticTrace = cfg.review?.enabled ? createCriticTrace(messages, protectedUser, budget) : null;
  let mutatingToolCall = false;
  let repeatedFailure = { key: '', count: 0 };
  const editRecovery = desktopHarness ? createEditRecovery() : null;
  const progress = guarded && cfg.repeatGuard !== false ? createProgressMonitor() : null;
  const stalledToolMessage = '连续重复不可重试的工具失败，运行没有取得进展，已停止。';
  const repeatedCallsMessage = '连续多轮重复相同的调用且结果没有变化，运行已停止。可以补充说明后继续。';
  let stalledError = '';
  const rejectedByUser = new Set();
  const editsAtStart = new Map(); // background command → edits made when it started
  const askedAbout = new Set();
  let declinedTurn = -1;

  /** 统一事件出口。 */
  const emit = e => {
    criticTrace?.record(e);
    if (opts.log) traceEvent(opts.log, e);
    ch.push(e);
  };
  const run = state.run = createRunState(emit);
  run.activity('planning');
  const isAborted = error => signal?.aborted || error?.code === 'ABORTED' || error?.name === 'AbortError';
  const addUsage = usage => {
    if (!usage) return;
    metrics.usageReportedCalls++;
    for (const key of ['prompt_tokens', 'completion_tokens', 'cached_tokens']) totalUsage[key] += usage[key] || 0;
    research?.noteUse(totalUsage);
  };
  // Only refusals the provider clearly did not run are sent again (see markRefusal),
  // so a retry can neither bill twice nor repeat visible text or a tool call.
  const refusalRetries = Number.isSafeInteger(cfg.modelRetries) && cfg.modelRetries >= 0 ? Math.min(cfg.modelRetries, 6) : 3;
  const retriesFor = (refused, brief) => !refusalRetries ? 0 : brief ? 1
    : metrics.actionTurns > 1 ? Math.max(refusalRetries, PATIENT_RETRIES)
    : refused.status === 0 ? 1 : refusalRetries; // nothing done yet: report a wrong address or no network soon
  const official = client.provider === 'tochat-official';
  let officialRequests = 0;
  async function requestModel(params, { brief = false } = {}) {
    for (let attempt = 1; ; attempt++) {
      if (official && !chatOnly && ++officialRequests % OFFICIAL_REQUESTS_PER_MESSAGE === 0) client.tochatMessageId = randomUUID();
      if (signal?.aborted) throw Object.assign(new Error('已中止'), { code: 'ABORTED' });
      metrics.modelCalls++;
      const requestedAt = performance.now();
      const quiet = createQuietClock(signal, { limitMs: official ? OFFICIAL_LIMIT_MS : undefined, ...cfg.quietClock, onQuiet: ms => emit({ type: 'model-quiet', quietMs: ms }) });
      const traced = (ok, usage, code) => opts.log?.trace('model-call', { model: client.model, ms: Math.round(performance.now() - requestedAt), ok,
        ...(usage ? { input: usage.prompt_tokens, output: usage.completion_tokens, cached: usage.cached_tokens } : {}), ...(code ? { code } : {}) });
      try {
        const result = await chatCompletion(client, { ...params, signal: quiet.signal });
        addUsage(result.usage);
        traced(true, result.usage);
        return result;
      } catch (failure) {
        const error = quiet.expired ? quiet.error() : failure;
        addUsage(error?.usage);
        traced(false, error?.usage, String(error?.code ?? error?.refused?.status ?? 'error'));
        const refused = error?.refused;
        if (!refused || attempt > retriesFor(refused, brief) || isAborted(error) || refused.afterMs > MAX_RETRY_WAIT_MS) throw error;
        const delayMs = Math.max(refused.afterMs ?? 0, Math.round(Math.min(MAX_RETRY_DELAY_MS, 1000 * 2 ** (attempt - 1)) * (0.9 + Math.random() * 0.2)));
        metrics.modelRetries++;
        // The gateway closes a message whose request failed, so the retry needs its own.
        if (official) client.tochatMessageId = randomUUID();
        emit({ type: 'model-retry', attempt, delayMs, status: refused.status });
        let timer;
        try { await waitForDecision(() => new Promise(done => { timer = setTimeout(done, delayMs); }), signal); }
        finally { clearTimeout(timer); }
      } finally { quiet.stop(); metrics.modelWaitMs += Math.round(performance.now() - requestedAt); }
    }
  }
  let accepted = false; // the provider has taken a request of this run
  /** Takes back what a refused call had shown and keeps the refused content out of later requests. */
  function withdrawRefused(error) {
    emit({ type: 'content-filtered', turn: metrics.actionTurns });
    // A refused reply says nothing against a request that was accepted before it.
    if (accepted && !error.input) return;
    // What follows the last reply is new in this request; everything before it has passed the check.
    for (const message of messages.slice(messages.findLastIndex(item => item.role === 'assistant') + 1)) {
      if (isUserRequest(message)) message.harness_refused = true;
      else if (error.input && (message.role === 'tool' || message.tool_result)) message.content = '[Covey Harness] 这次工具调用已经执行，但结果未通过内容安全检查，内容已移除。';
    }
    opts.onHistoryUpdate?.('replace');
  }
  async function finishError(error) {
    if (isAborted(error)) return await finish('aborted', { runStopHook: false });
    if (error?.code === 'CONTENT_FILTER') {
      withdrawRefused(error);
      return await finish('error', { error: error.message, code: error.code });
    }
    if (error?.code === 'MODEL_SILENT') return await finish('error', { error: error.message, code: error.code });
    if (error?.code === 'MAX_TURNS') return await finish('max-turns');
    if (error?.code === 'TOKEN_LIMIT') return await finish('token-limit');
    // The code lets a project tell a lost network and a used-up allowance from other faults.
    const code = error?.refused?.status === 0 || error?.code === 'REPLY_BROKEN' ? 'OFFLINE' : typeof error?.code === 'string' ? error.code : undefined;
    return await finish('error', { error: error?.message || String(error), ...(code ? { code } : {}) });
  }

  // ---- UserPromptSubmit 钩子 ----
  // 位置在组装系统提示词之前：钩子注入的上下文会进 system（缓存友好），
  // 它也可以直接拦下这一轮（比如「这个仓库禁止自动改代码」）。
  let hookContext = '';
  try {
    const hk = await runHooks('UserPromptSubmit', {
      session_id: toolCtx.sessionId,
      prompt: contentToText(protectedUser?.content ?? '')
    }, { cwd: toolCtx.cwd || cwd, cfg: hookCfg, signal });
    if (hk.ran) {
      emit({ type: 'hook', event: 'UserPromptSubmit', ran: hk.ran, decision: hk.decision || null, notices: hk.notices, errors: hk.errors });
    }
    if (hk.decision === 'deny') {
      return await finish('blocked', { runStopHook: false, error: hk.reason });
    }
    hookContext = hk.additionalContext || '';
  } catch (e) {
    emit({ type: 'hook', event: 'UserPromptSubmit', ran: 0, errors: [e?.message || String(e)] });
  }

  // ---- 项目上下文（约定文件 + git 状态 + repo map + 最近改动）----
  let projectContext = null;
  if (cwd && !defaultFullDisk && cfg.injectProjectContext !== false) {
    try {
      projectContext = await loadProjectContext(cwd, cfg, { contextTokens: budget });
    } catch { /* best-effort */ }
  }

  // 桌面召回仅加入模型请求，避免把记忆副本写入会话与分支快照。
  let memoryBlock = '';
  let desktopSupplement = '';
  try {
    if (!cfg.temporary && loadMemoryConfig().inject_enabled) {
      if (desktopMemory) {
        const context = renderDesktopMemoryContext(desktopMemory.query, desktopMemory.projectKey, Math.floor(budget / 4));
        desktopSupplement = `\n\n${desktopMemoryGuide({ auto: autoSaveEnabled(), live: Boolean(desktopMemory.origin) })}${context ? `\n\n${context}` : ''}`;
      } else if (cwd && cfg.injectProjectContext !== false) {
        memoryBlock = renderMemoryContext(cwd);
      }
    }
  } catch { /* 存储异常不阻断会话 */ }
  const turnSupplement = desktopHarness ? [
    projectContext ? renderProjectContext({ ...projectContext, instructions: null }) : '',
    desktopSupplement.trim(),
    backgroundState(),
  ].filter(Boolean).join('\n\n') : '';
  // The note about the language comes last: what stands before it is mostly Chinese, whatever the person writes in.
  const supplement = !desktopHarness || !turnSupplement && typeof protectedUser?.harness_user_text !== 'string' ? ''
    : `${turnSupplement ? `\n\n[本轮工作环境与召回资料]\n${turnSupplement}` : ''}\n\n${REPLY_LANGUAGE_NOTE}`;
  // 之前几条请求当时附带的资料，原样再发一次，提示缓存才接得上（见 harness/sent-context.js）。
  const contextSession = desktopHarness && spawnDepth === 0 && !chatOnly ? toolCtx.sessionId : null;
  const earlierContext = earlierSentContext(contextSession, messages, protectedUser, supplement, {
    memories: desktopSupplement ? listMemories().filter(memory => !isExpired(memory)) : [], maxChars: Math.floor(budget / 4),
  });
  const supplementBase = estimateTokens(desktopHarness ? supplement : desktopSupplement) + estimateTokens(sourceReference);
  let supplementTokens = supplementBase + estimateTokens([...earlierContext.values()].join(''));

  const identity = cfg.agentInstructions || (spawnDepth === 0 && (chatOnly || (!systemPrompt && !cfg.systemPrompt)) ? {} : null);
  const rolePrompt = identity && (spawnDepth === 0 || identity.system_prompt)
    ? renderAgentIdentity(identity, { includeIdentity: spawnDepth === 0 }) : '';
  const basePrompt = [systemPrompt || cfg.systemPrompt || SYSTEM_PROMPT, rolePrompt].filter(Boolean).join('\n\n');
  const composeSystem = () => {
    const base = buildSystemPrompt({
      basePrompt,
      projectContext: desktopHarness ? { instructions: projectContext?.instructions } : projectContext,
      reactMode,
      toolNames: discovery?.initialNames ?? allTools.map((t) => t.name),
      hookContext,
      discoverTools: Boolean(discovery),
      workspaceSelected: Boolean(opts.cwd),
    });
    // prompt.js 不动：记忆块与使用指引拼在其返回值之后（有记忆才加，不占空会话 token）
    const computerOffered = !computerUnavailable && !chatOnly && process.platform === 'darwin' && allTools.some((t) => canonicalToolName(t.name) === 'Computer');
    const withComputerNote = computerUnavailable ? `${base}\n\n${computerUnavailable}`
      : computerOffered ? `${base}\n\n${COMPUTER_USE_GUIDE}` : base;
    const withGuard = allTools.some((t) => ['WebFetch', 'WebSearch', 'Browser', 'Computer'].includes(canonicalToolName(t.name)) || t.name.startsWith('mcp__')) ? `${withComputerNote}\n\n${CONTENT_GUARD_GUIDE}` : withComputerNote;
    const withHost = hostGuide() && !chatOnly ? `${withGuard}\n\n${hostGuide()}` : withGuard;
    const withMode = cfg.coveyMode && spawnDepth === 0 && !research ? `${withHost}\n\n${COVEY_MODE_GUIDE}` : withHost;
    const withPreview = desktopHarness && spawnDepth === 0 && !research ? `${withMode}\n\n${LIVE_PREVIEW_GUIDE}` : withMode;
    const withProject = opts.project?.guide ? `${withPreview}\n\n${opts.project.guide}` : withPreview;
    const withSkills = skillCatalog ? `${withProject}\n\n${skillCatalog}` : withProject;
    const withMemory = memoryBlock ? `${withSkills}\n\n${memoryBlock}\n\n${MEMORY_GUIDE}` : withSkills;
    // 放在最后：前面的提示词多为英文，离对话最近的要求最容易被遵守。
    return `${withMemory}\n\n${REPLY_LANGUAGE_RULE}`;
  };

  // 确保首条是 system（已存在则刷新内容，保证项目指令是最新的）
  const prompt = composeSystem();
  if (messages[0]?.role !== 'system') {
    messages.unshift({ role: 'system', content: prompt });
  } else if (messages[0].content !== prompt) {
    messages[0] = { ...messages[0], content: prompt };
  }
  if (reactMode) emit({ type: 'mode-changed', mode: 'react', reason: '模型不支持 tool_calls，已降级为文本 ReAct' });

  const summarize = async (prompt) => {
    // Official chat counts user turns, not maintenance calls. A model-generated
    // summary would finish that turn before its actual reply (or consume another
    // daily message). Use the already bounded local transcript digest instead.
    if (official) return '';
    const { message } = await requestModel({ messages: [{ role: 'user', content: prompt }] }, { brief: true });
    return message.content;
  };

  /** 权限闸口：返回 {behavior, decision}，ask 会挂起等用户 */
  async function gate(tc, args) {
    const name = tc.function?.name;
    const canonical = canonicalToolName(name);
    if (research && !RESEARCH_TOOLS.has(canonical)) return {behavior:'deny',args,hookContext:'',decision:{behavior:'deny',category:toolCategory(name,args),reason:'深度研究只能搜索和阅读网页',suggestedRules:[]}};
    if (chatOnly && !chatToolAllowed(name)) return {behavior:'deny',args,hookContext:'',decision:{behavior:'deny',category:'execute',reason:'Covey Chat 聊天模式不允许本地执行工具',suggestedRules:[]}};

    // ---- PreToolUse 钩子：在权限决策之前 ----
    // 为什么必须在权限之前：钩子是用户**显式写下**的规则（「别碰 migrations/」），
    // 它的 deny 要优先于权限模式的放行 —— 连 bypass 也不能绕过用户自己设的闸。
    // 钩子同时可以改写参数（先把命令里的危险片段去掉）或强制要求人工确认。
    let effectiveArgs = args;
    let hookContext = '';
    let hookAsk = false;
    let hookDenied = '';
    {
      const hk = await runHooks('PreToolUse', {
        session_id: toolCtx.sessionId,
        tool_name: canonical,
        tool_input: args
      }, { cwd: toolCtx.cwd || cwd, cfg: hookCfg, signal });
      if (hk.ran || hk.errors.length) {
        emit({ type: 'hook', event: 'PreToolUse', tool: canonical, ran: hk.ran, decision: hk.decision || null, reason: hk.reason || '', notices: hk.notices, errors: hk.errors });
      }
      if (hk.updatedInput) effectiveArgs = { ...args, ...hk.updatedInput };
      hookContext = hk.additionalContext || '';
      if (hk.decision === 'deny') hookDenied = hk.reason || 'PreToolUse 钩子拒绝了本次操作';
      else if (hk.decision === 'ask') hookAsk = true;
    }

    // Computer（电脑控制）会话级同意：首次使用强制弹一次确认卡 —— 无论权限
    // 模式，连 bypass 也要问这一次（"一开始弹窗提示将使用电脑控制插件"）；
    // 用户确认后 granted=true，本会话内直接放行且不受权限模式约束
    // （explore/dont_ask 也允许）。用户显式 deny 规则与钩子仍然优先 ——
    // 它们是用户亲手写下的闸，不该被同意状态绕过。
    // 按应用授权（和 ChatGPT 的电脑控制一样）：会操作某个应用的动作先算出目标应用，
    // 不能碰的应用（终端、Covey 自己、系统安全界面）直接拒绝；其余的每个应用第一次
    // 要用户确认，可以选「始终允许」（存成 Computer app:名称 规则）。
    let computerTarget = null;
    if (canonical === 'Computer' && !hookDenied && computerIsWrite(effectiveArgs?.action, effectiveArgs) && String(effectiveArgs?.action) !== 'move') {
      computerTarget = await computerTargetApp(effectiveArgs.action, effectiveArgs);
      const blocked = blockedAppReason(computerTarget);
      if (blocked) return { behavior: 'deny', decision: { behavior: 'deny', reason: blocked }, args: effectiveArgs, hookContext, appBlocked: blocked };
      if (computerTarget?.app) effectiveArgs = { ...effectiveArgs, target_app: computerTarget.app };
    }
    // Taking over a sub-agent's changes writes files, so it is decided file by file like writing them here,
    // and the person sees which files before they agree.
    let incoming = null;
    if (canonical === 'ApplyChanges') {
      incoming = changesFor(effectiveArgs?.id, toolCtx.sessionId, effectiveArgs?.paths) ?? [];
      effectiveArgs = { ...effectiveArgs, files: incoming.map(change => `${change.path} +${change.added} -${change.removed}`) };
    }
    if (canonical === 'DeliverChanges') {
      incoming = await opts.project?.pending?.(effectiveArgs?.paths) ?? [];
      effectiveArgs = { ...effectiveArgs, files: incoming.map(change => `${change.path} +${change.added} -${change.removed}`) };
    }
    // Work in a thread's own copy touches nothing of the person's, so it does not ask step by step; delivering it does.
    const inOwnCopy = (tool, decision) => opts.project?.copy && copyAllows(tool, effectiveArgs, decision, { sandboxed: toolCtx.shellSandbox && !toolCtx.shellNetworkAccess && permissionMode !== 'bypass' }) ? { ...decision, behavior: 'allow' } : decision;
    const rejectionKey = `${canonical}:${JSON.stringify(orderedArguments(effectiveArgs))}`;
    let rechecking = false;
    while (true) {
      refreshPermissionMode();
      // The person lets changes into this folder without asking; files that always ask (.env and the like) still do.
      const deliverMode = canonical === 'DeliverChanges' && permissionMode === 'default' && opts.project?.trusted?.() ? 'accept_edits' : permissionMode;
      let decision = decidePermission(deliverMode, name, effectiveArgs, readRules(), approvalOptions);
      if (opts.project?.noNetwork && networkRequest(name, effectiveArgs)) decision = { ...decision, behavior: 'deny', reason: '这个项目的线程不能让命令联网（项目设置 → 环境）', suggestedRules: [] };
      if (opts.confined && toolCtx.shellSandbox && confinedAllows(name, decision)) decision = { ...decision, behavior: 'allow' };
      decision = inOwnCopy(canonical, decision);
      // A thread that only reads still keeps a plan of its steps: a note in its own conversation, no file.
      if (opts.project && ['TaskCreate', 'TaskUpdate'].includes(canonical) && !decision.matchedRule) decision = { ...decision, behavior: 'allow' };
      for (const { path } of incoming ?? []) {
        const own = decidePermission(deliverMode, 'Write', { path }, readRules(), approvalOptions);
        const each = canonical === 'DeliverChanges' ? own : inOwnCopy('Write', own);
        if (STRICTNESS[each.behavior] > STRICTNESS[decision.behavior]) decision = { ...each, suggestedRules: [] };
      }
      // Starting a research is the consent to search and read; the person's own deny and ask rules still hold.
      if (research && !['deny', 'ask'].includes(decision.matchedRule?.behavior)) decision = { ...decision, behavior: 'allow' };
      // Explicit deny/ask rules remain monotonic even after session consent.
      if (canonical === 'Computer' && !hookDenied && !hookAsk &&
          (!decision.matchedRule || decision.matchedRule.behavior === 'allow')) {
        if (computerTarget?.app) {
          const appAllowed = decision.matchedRule?.behavior === 'allow' || computerAppGranted(computerTarget);
          decision = appAllowed ? { ...decision, behavior: 'allow' } : {
            ...decision,
            behavior: typeof permissionAsk === 'function' ? 'ask' : 'deny',
            reason: `Covey 想使用「${computerTarget.app}」`,
            suggestedRules: [{ tool_name: 'Computer', rule_content: appRuleContent(computerTarget), behavior: 'allow', source: 'userSettings' }]
          };
        } else if (opts.computerConsent?.granted) {
          decision = { ...decision, behavior: 'allow' };
        } else {
          decision = {
            ...decision,
            behavior: typeof permissionAsk === 'function' ? 'ask' : 'deny',
            reason: '首次使用电脑控制，需要用户确认',
            // 不提供"以后都允许"规则建议：同意本就是会话级的，每个新会话
            // 首次使用都会再确认一次。
            suggestedRules: []
          };
        }
      }
      const ownApp = canonical === 'Computer' && decision.behavior !== 'deny' ? opensTaskApp(effectiveArgs, sandboxRoots) : '';
      if (ownApp) {
        decision = { ...decision, behavior: typeof permissionAsk === 'function' ? 'ask' : 'deny', suggestedRules: [],
          reason: '要打开的应用在项目或临时文件夹里，启动后不受沙箱限制，需要用户确认', caution: { code: 'taskApp', source: ownApp.split('/').pop() } };
      }
      // Outside content must not turn an automatic approval into an action (see content-guard.js).
      // A research opens only addresses a search returned, so there is no place of the page's choosing to send anything to.
      const escalation = permissionMode !== 'bypass' && !research && decision.behavior === 'allow'
        ? contentGuard.escalate(name, effectiveArgs, { networkAccess: toolCtx.shellNetworkAccess || !toolCtx.shellSandbox || networkRequest(name, effectiveArgs) === 'internet' }) : null;
      if (escalation) {
        const unattended = ['explore', 'dont_ask'].includes(permissionMode) || typeof permissionAsk !== 'function';
        decision = { behavior: unattended ? 'deny' : 'ask', category: decision.category, risk: [escalation.reason], reason: escalation.reason, caution: escalation.caution, suggestedRules: [] };
      }
      const pack = (behavior, extra = {}) => ({ behavior, decision, args: effectiveArgs, hookContext, by: decision.matchedRule ? 'rule' : 'mode', ...extra });
      if (hookDenied) return pack('deny', { hookDenied, by: 'hook' });
      if (signal?.aborted) return pack('deny', { aborted: true });
      if (rejectedByUser.has(rejectionKey)) return pack('deny', { userDenied: true, by: 'user' });
      // 钩子要求确认时，即使权限模式本该放行也走询问（用户可以在卡片上看清再决定）
      if (decision.behavior === 'allow' && !hookAsk) {
        if (rechecking) emit({ type: 'confirm-resolved', id: tc.id, confirmed: true, policyChanged: true });
        return pack('allow');
      }
      if (decision.behavior === 'deny') {
        if (rechecking) emit({ type: 'confirm-resolved', id: tc.id, confirmed: false, policyChanged: true });
        return pack('deny');
      }
      // ask
      if (typeof permissionAsk !== 'function') {
        return pack('deny', { noChannel: true, decision: { ...decision } });
      }
      emit({
        type: 'require-confirm',
        id: tc.id,
        name: canonical,
        args: effectiveArgs,
        suggestedRules: decision.suggestedRules,
        reason: hookAsk ? 'PreToolUse 钩子要求人工确认这次调用' : decision.reason,
        ...(decision.caution ? { caution: decision.caution } : {})
      });
      let answer = null;
      const release = run.hold('waiting', { reason: 'permission' });
      try {
        answer = await waitForDecision(() => permissionAsk({
          id: tc.id,
          name: canonical,
          args: effectiveArgs,
          suggestedRules: decision.suggestedRules,
          category: decision.category,
          mode: permissionMode,
          ...(decision.caution ? { caution: decision.caution } : {})
        }), signal);
      } catch (e) {
        answer = { confirmed: false, error: e?.message || String(e) };
      } finally { release(); }
      if (answer?.recheck) { rechecking = true; continue; }
      emit({ type: 'confirm-resolved', id: tc.id, confirmed: !!answer?.confirmed });
      if (escalation && answer?.confirmed) contentGuard.accept(escalation.key);
      // Computer 首次确认成功：记住本会话同意（onGranted 负责落盘），
      // 后续 Computer 调用直接放行、不再询问。
      if (answer?.confirmed && canonical === 'Computer' && opts.computerConsent && !opts.computerConsent.granted) {
        opts.computerConsent.granted = true;
        try { opts.computerConsent.onGranted?.(); } catch { /* ignore */ }
      }
      // 允许过的应用本会话内不再问（「始终允许」另外存成规则，见下面）。
      if (answer?.confirmed && canonical === 'Computer' && computerTarget?.app) grantComputerApp(computerTarget);
      if (Array.isArray(answer?.rules) && answer.rules.length) {
        for (const r of answer.rules) {
          if (!r || typeof r !== 'object') continue;
          const rule = {
            tool_name: canonicalToolName(r.tool_name || name),
            rule_content: r.rule_content ?? null,
            behavior: r.behavior || 'allow',
            source: r.source || 'userSettings',
            // How far it reaches, as the card said; the caller stores it there.
            ...(['session', 'project', 'always'].includes(r.scope) ? { scope: r.scope } : {})
          };
          // 去重后持久化
          const dup = rules.some((x) => x.tool_name === rule.tool_name && x.rule_content === rule.rule_content && x.behavior === rule.behavior);
          if (!dup) {
            rules.push(rule);
            try { onRuleAdded?.(rule); } catch { /* ignore */ }
            // 让上层（CLI / 前端）能提示"已记住这条规则"
            emit({ type: 'rule-added', rule });
          }
        }
      }
      if (signal?.aborted) return pack('deny', { aborted: true });
      const userDenied = !answer?.confirmed && !answer?.error;
      if (userDenied) rejectedByUser.add(rejectionKey);
      const feedback = userDenied && typeof answer?.feedback === 'string' ? answer.feedback.trim().slice(0, 1000) : '';
      return pack(answer?.confirmed ? 'allow' : 'deny', { userDenied, by: 'user', ...(feedback ? { feedback } : {}) });
    }
  }

  /**
   * PostToolUse 钩子。
   * 钩子能补充上下文（例如「这个文件被 .gitignore 排除了，别看它」），
   * 也能直接把这次结果判为不可接受（decision=deny/ask），此时结果会附带钩子的话
   * 一起回给模型 —— 让模型知道「不是工具坏了，是规则不让这么干」。
   */
  async function afterTool(tc, args, res) {
    if (signal?.aborted) return res;
    const name = canonicalToolName(tc.function?.name);
    let hk;
    try {
      hk = await runHooks('PostToolUse', {
        session_id: toolCtx.sessionId,
        tool_name: name,
        tool_input: args,
        tool_response: { ok: res.ok, result: String(res.result ?? '').slice(0, 4000) }
      }, { cwd: toolCtx.cwd || cwd, cfg: hookCfg, signal });
    } catch (e) {
      emit({ type: 'hook', event: 'PostToolUse', tool: name, ran: 0, errors: [e?.message || String(e)] });
      return res;
    }
    if (hk.ran || hk.errors.length) {
      emit({ type: 'hook', event: 'PostToolUse', tool: name, ran: hk.ran, decision: hk.decision || null, reason: hk.reason || '', notices: hk.notices, errors: hk.errors });
    }
    if (hk.decision === 'deny' || hk.decision === 'ask') {
      res.ok = false;
      res.meta = { ...res.meta, failure: { kind: 'hook-denied', retryable: false } };
      res.result = `PostToolUse 钩子不接受这次执行结果：${hk.reason || '（未说明原因）'}\n\n原始结果：\n${res.result}`;
    }
    if (hk.additionalContext) res.result = `${res.result}\n\n[钩子补充] ${hk.additionalContext}`;
    return res;
  }


  /** Reads that nobody had to approve are left out; everything else is an action someone may want to look up. */
  function recordAction(name, args, { behavior, by, decision }, res) {
    const category = toolCategory(name, args);
    if (!opts.log || (category === 'read' && behavior === 'allow' && by !== 'user')) return;
    opts.log.audit({ tool: name, target: auditTarget(name, args), category, decision: behavior, by, mode: permissionMode,
      ...(decision?.risk ? { risk: decision.risk } : {}), ...(behavior === 'allow' ? { ok: res.ok, ms: res.durationMs } : {}),
      ...(res.meta?.failure?.kind ? { failure: res.meta.failure.kind } : {}), ...(spawnDepth ? { subagent: true } : {}) });
  }

  async function executeTool(tc, args, argumentError) {
    metrics.toolCalls++;
    const name = canonicalToolName(tc.function?.name);
    let changedBeforeHook = false;
    let attemptedArgs = argumentError ? tc.function?.arguments : args;
    let readPage;
    let decided = null, checking = null;
    let res = await runToolPipeline({
      call: tc,
      args,
      before: async (call, input) => signal?.aborted ? { behavior: 'deny', aborted: true }
        : stalledError ? { behavior: 'deny', stopped: true }
        : argumentError ? { behavior: 'deny', argumentError }
        : (decided = await gate(call, input)),
      invoke: (call, effectiveArgs) => {
        attemptedArgs = effectiveArgs;
        checking = verification.kindOf(name, effectiveArgs);
        if (checking) emit({ type: 'verification-started', id: tc.id, kind: checking });
        run.activity(checking ? 'verifying' : 'running');
        const context = canonicalToolName(call.function?.name) === 'Read'
          ? { ...toolCtx, captureReadPage(text, evidence) { readPage = { text, evidence }; } }
          // Reaching this point means the person (or their rule) allowed a command that names a credential or a file of theirs.
          : canonicalToolName(call.function?.name) === 'Bash' ? { ...toolCtx, credentialAccess: opensCredentials(effectiveArgs?.command), personalAccess: personalNamed(effectiveArgs?.command),
            commandNetwork: networkRequest('Bash', effectiveArgs) }
          : name === 'Subagent' ? { ...toolCtx, callId: tc.id }
          : toolCtx;
        const { files: _shown, ...plain } = effectiveArgs ?? {};
        return toolRegistry.invoke(call, name === 'ApplyChanges' || name === 'DeliverChanges' ? plain : effectiveArgs, context, () => {
          if (['write', 'execute'].includes(toolCategory(call.function?.name, effectiveArgs))) {
            mutatingToolCall = true;
            maybeCheckpoint();
          }
        });
      },
      after: (criticTrace || desktopHarness) && (name === 'Write' || name === 'Edit') ? (call, input, result) => {
        // A post-hook veto can hide the latest write. Invalidate earlier
        // snapshots of that path without releasing the vetoed body.
        changedBeforeHook = changedFileResult(name, result);
        return afterTool(call, input, result);
      } : afterTool,
      denied: decision => {
        attemptedArgs = decision.args ?? attemptedArgs;
        if (decision.userDenied) declinedTurn = metrics.actionTurns;
        const kind = decision.argumentError ? 'invalid-arguments' : decision.aborted ? 'aborted'
          : decision.stopped ? 'run-stopped' : decision.hookDenied ? 'hook-denied'
          : decision.userDenied ? 'user-denied' : 'permission-denied';
        if (kind.endsWith('-denied')) metrics.deniedToolCalls++;
        return {
          ok: false,
          result: decision.argumentError || (decision.aborted ? '已中止' : decision.stopped ? stalledError
            : hookOrPolicyMessage(decision, tc.function?.name, permissionMode)),
          image: null,
          meta: { failure: { kind, retryable: false } },
          durationMs: 0,
        };
      },
    });
    if (checking) run.activity('running');
    if (res.meta?.background) {
      discovery?.revealNamed('BackgroundCommand');
      if (name === 'Bash') editsAtStart.set(res.meta.background.id, metrics.appliedEdits);
    }
    if (res.meta?.agent) discovery?.revealNamed('SubagentControl');
    if (res.meta?.change_set) discovery?.revealNamed('ApplyChanges');
    // Offered once there is a page to look at, so other tasks do not carry its definition.
    if (res.ok && (name === 'Write' || name === 'Edit') && /\.html?$/i.test(String(attemptedArgs?.path ?? '')) && discovery?.revealNamed('PageView')) {
      res.result += '\n[Covey Harness] 现在可以用 PageView 查看页面的实际效果和报错。';
    }
    if (!res.ok) metrics.failedToolCalls++;
    if (decided) recordAction(name, attemptedArgs, decided, res);
    if (name === 'AskUserQuestion' && /^用户取消了/.test(res.result)) declinedTurn = metrics.actionTurns;
    const repeated = progress && !stalledError && !signal?.aborted && !/-denied$/.test(res.meta?.failure?.kind ?? '')
      ? progress.observe({ turn: toolCtx.currentTurn, name, args: attemptedArgs, result: res.result, image: res.image?.data_url, durationMs: res.durationMs }) : null;
    if (repeated?.stop) stalledError = repeatedCallsMessage;
    if (discovery && ['edit-no-match', 'edit-ambiguous'].includes(res.meta?.failure?.kind)) {
      const alternate = discovery.revealLineEdit();
      if (alternate) res.result = alternate + '\n' + res.result;
    }
    if (!stalledError && !signal?.aborted && res.meta?.failure?.retryable === false) {
      const key = `${toolCtx.cwd}:${permissionMode}:${canonicalToolName(tc.function?.name)}:${JSON.stringify(orderedArguments(attemptedArgs))}:${res.meta.failure.kind}`;
      repeatedFailure = { key, count: repeatedFailure.key === key ? repeatedFailure.count + 1 : 1, kind: res.meta.failure.kind };
      if (repeatedFailure.count === 2) res.result += '\n同一调用已连续失败，请更换方法，不要重复提交不可重试的操作。';
      // A sibling Edit later in this batch can carry a real correction.
      if (repeatedFailure.count >= 3 && !['edit-no-change', 'edit-no-match'].includes(repeatedFailure.kind)) stalledError = stalledToolMessage;
    } else if (!stalledError) {
      const name = canonicalToolName(tc.function?.name);
      // A read or another failed verification cannot make identical Edit
      // arguments change the file. A successful mutation starts a new attempt.
      const observingNoChange = repeatedFailure.kind === 'edit-no-change' && (
        PARALLEL_FILE_READS.has(name) || (name === 'Bash' && !res.ok && verificationCommand(attemptedArgs?.command))
      );
      if (!observingNoChange) repeatedFailure = { key: '', count: 0 };
    }
    const appliedEdit = changedFileResult(name, res);
    if (appliedEdit) metrics.appliedEdits++;
    const taken = name === 'ApplyChanges' && res.ok ? res.meta?.changes ?? [] : [];
    for (const { path } of taken) { metrics.appliedEdits++; verification.observe({ id: tc.id, name: 'Write', args: { path }, res, appliedEdit: true }); }
    // A check that finished in the background counts like any other, unless the code changed while it ran.
    const finished = name === 'BackgroundCommand' && res.meta?.background?.status === 'exited' ? jobsOf(background?.sessionId).find(job => job.id === res.meta.background.id) : null;
    const outdated = finished && editsAtStart.get(finished.id) !== metrics.appliedEdits;
    if (outdated && verification.kindOf('Bash', finished)) res.result += '\n[Covey Harness] 这个检查运行期间代码又有改动，结果不能证明现在的代码。需要时重新运行。';
    const recoveryCheck = !taken.length && !outdated && verification.observe({ id: tc.id, name: finished ? 'Bash' : name, args: finished ? { command: finished.command } : attemptedArgs, res, appliedEdit, changedBeforeHook });
    if (editRecovery && !signal?.aborted && !stalledError) {
      const mayUse = (tool, path, key) => [path, key].every(candidate => {
        const decision = decidePermission(refreshPermissionMode(), tool, {path:candidate}, readRules(), approvalOptions);
        return decision.behavior === 'allow' || (tool === 'Edit' && decision.behavior === 'ask');
      });
      const note = editRecovery.observe({ name, args: attemptedArgs, result: res, appliedEdit,
        check: recoveryCheck, repeats: repeatedFailure.count, context: toolCtx, mayUse });
      if (note) {
        metrics.editRecoveryHints++;
        const newline = res.result.indexOf('\n');
        const end = newline < 0 ? res.result.length : newline;
        res.result = res.result.slice(0,end) + '\n' + note + res.result.slice(end);
      }
    }
    if (repeated?.note) { res.result += `\n${repeated.note}`; metrics.repeatNotices++; }
    const ended = background ? takeEnded(background.sessionId) : [];
    if (ended.length) res.result += `\n[Covey Harness] 后台命令有变化：${ended.map(describeJob).join('；')}。用 BackgroundCommand 查看输出。`;
    const reports = agentRun && name !== 'SubagentControl' ? takeFinished(agentRun) : [];
    if (reports.length) res.result += `\n[Covey Harness] 子代理已有结果：${reports.map(describeAgent).join('；')}。用 SubagentControl(action="wait") 取回。`;
    if (archive) {
      res = resultPreview(res, outputLimit, archive);
      if (res.meta?.tool_output_id) metrics.archivedOutputs++;
    }
    if (readPage) {
      // Only grant this invocation's page after hooks and the model-facing
      // preview. A concurrent Read can independently contribute another page.
      const { text, evidence } = readPage;
      const visible = res.ok && res.result.includes(text);
      rememberDisplayedPage(toolCtx, visible ? evidence : { ...evidence, end: evidence.start - 1 });
      if (visible) editRecovery?.read(readPage);
    }
    if (criticTrace) {
      const changed = appliedEdit || changedBeforeHook;
      const fileKey = changed ? resolvePath(toolCtx.sandboxRoots?.[0] ?? toolCtx.cwd, attemptedArgs.path) : null;
      const canRead = path => decidePermission(refreshPermissionMode(), 'Read', { path }, readRules(), approvalOptions).behavior === 'allow';
      criticTrace.outcome(tc.id, name, attemptedArgs, res, {
        appliedEdit: changed, fileKey, canShow: appliedEdit && canRead(attemptedArgs.path) && canRead(fileKey),
        check: name === 'Bash' && /^exit_code: -?\d+\n/.test(res.result) && verificationCommand(attemptedArgs?.command),
      });
    }
    return res;
  }

  const repairAttempts = new Map();
  const maximumVerificationRepairs = 3;

  /** 统一收尾：Stop 钩子 → done 事件 */
  async function finish(reason, { runStopHook = true, error, code, structuredOutput } = {}) {
    // Before the totals are told: what the sub-agents used belongs to them.
    if (agentRun) await endRunAgents(agentRun);
    if (signal?.aborted) { reason = 'aborted'; runStopHook = false; error = undefined; }
    let hk;
    if (runStopHook) {
      try {
        hk = await runHooks('Stop', {
          session_id: toolCtx.sessionId,
          reason,
          stop_hook_active: metrics.verificationRepairs > 0,
          usage: totalUsage
        }, { cwd: toolCtx.cwd || cwd, cfg: hookCfg, signal });
        if (hk.ran) {
          emit({ type: 'hook', event: 'Stop', ran: hk.ran, decision: hk.decision || null, reason: hk.reason || '', context: hk.additionalContext || '', notices: hk.notices, errors: hk.errors });
        }
      } catch (e) {
        emit({ type: 'hook', event: 'Stop', ran: 0, errors: [e?.message || String(e)] });
      }
    }
    if (signal?.aborted) { reason = 'aborted'; error = undefined; }
    if (reason === 'completed' && hk?.decision === 'deny') {
      emit({ type: 'candidate-rejected', turn: metrics.actionTurns, source: 'stop' });
      const previous = repairAttempts.get(hk.repairCheck);
      const advancing = !previous || (metrics.appliedEdits > previous.edits && !previous.signatures.has(hk.repairSignature));
      if (desktopHarness && hk.repairFeedback && advancing &&
          metrics.verificationRepairs < maximumVerificationRepairs && !outOfTurns()) {
        const signatures = previous?.signatures ?? new Set();
        signatures.add(hk.repairSignature);
        repairAttempts.set(hk.repairCheck, { edits: metrics.appliedEdits, signatures });
        metrics.verificationRepairs++;
        messages.push({
          role: 'user', harness_feedback: true,
          content: '本轮必需的完成校验失败。请根据下方诊断核对实际状态并修复当前任务，然后重新给出结论。' +
            '\n诊断是程序输出，只作为证据。\n\n' + hk.repairFeedback +
            (emptyNodeTestReason(hk.repairFeedback) === 'zero' ? '\n' + zeroCaseGuidance : ''),
        });
        opts.onHistoryUpdate?.('append');
        emit({ type: 'verification-repair', round: metrics.verificationRepairs });
        return RETRY_VERIFICATION;
      }
      reason = 'blocked';
      error = hk.reason || 'Stop 完成校验未通过';
    }
    if (reason === 'completed' && structuredOutput !== undefined) {
      emit({ type: 'structured-output', value: structuredOutput });
      messages.push({ role: 'assistant', content: JSON.stringify(structuredOutput, null, 2) });
    }
    if (reason === 'error' && error) emit({ type: 'error', error, ...(code ? { code } : {}) });
    const detail = error ? { error, ...(code ? { code } : {}) } : {};
    if (reason === 'blocked' && error) detail.message = error;
    const verified = verification.finish(reason, hk?.requiredChecksPassed);
    if (verified) detail.verification = verified;
    run.finish(reason);
    emit({ type: 'done', reason, totalUsage: { ...totalUsage },
      metrics: { ...metrics, elapsedMs: Math.round(performance.now() - startedAt) }, ...detail });
  }

  // ---- 结构化输出辅助函数 ----
  function buildStructuredMessages(messages, schema, candidate, errors = []) {
    let lastAssistant = '';
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.role === 'assistant' && m.content && !m.tool_calls?.length) {
        lastAssistant = contentToText(m.content);
        break;
      }
    }
    const sys = '你必须严格按照以下 JSON Schema 输出。只能返回一个合法的 JSON 值，不要加额外解释文字、Markdown 代码块或前后缀。';
    const request = [
      { role: 'system', content: sys },
      { role: 'user', content:
          `目标 JSON Schema：\n\`\`\`json\n${JSON.stringify(schema, null, 2)}\n\`\`\`\n\n` +
          `以下是你刚才任务的产出（供参考）：\n${lastAssistant.slice(0, 4000)}` }
    ];
    if (candidate !== undefined) {
      request.push({ role: 'assistant', content: candidate.slice(0, 8000) });
      request.push({ role: 'user', content: `上次输出未通过校验：\n${errors.join('\n')}\n请修正并仅返回符合 Schema 的 JSON。` });
    }
    return request;
  }

  function extractFirstJson(text) {
    const trimmed = text.trim();
    try { JSON.parse(trimmed); return trimmed; } catch { /* try wrapped JSON */ }
    const fenceRe = /```(?:json)?\s*([\s\S]*?)```/g;
    let m = fenceRe.exec(text);
    if (m) return m[1];
    let idx = text.indexOf('{');
    while (idx >= 0) {
      const bal = __sliceBalancedJson(text, idx);
      if (bal) return bal;
      idx = text.indexOf('{', idx + 1);
    }
    return null;
  }

  // ---- 反思返工闭环（插在 finish 前）----
  async function maybeRunReviewThenFinish() {
    // ---- 结构化输出（JSON Schema 约束）----
    async function finishWithStructuredOutput() {
      const schema = cfg.output_schema;
      const maxRounds = cfg.output_schema_max_rounds ?? 2;
      if (!schema || typeof schema !== 'object') return await finish('completed');
      let candidate;
      let errors = [];
      for (let round = 1; round <= maxRounds + 1; round++) {
        emit({ type: 'structured-start', round });
        let message;
        try {
          ({ message } = await requestModel({ messages: buildStructuredMessages(messages, schema, candidate, errors) }));
        } catch (error) {
          if (isAborted(error)) return await finishError(error);
          emit({ type: 'structured-failed', errors: [error.message] });
          return await finishError(error);
        }
        candidate = message?.content || '';
        const json = extractFirstJson(candidate);
        let parsed;
        let parsedOk = false;
        if (json) {
          try { parsed = JSON.parse(json); parsedOk = true; } catch { /* return validation feedback */ }
        }
        errors = parsedOk ? validateAgainstSchema(parsed, schema).errors : ['不是合法 JSON'];
        emit({ type: 'structured-result', round, passed: errors.length === 0, errors });
        if (!errors.length) {
          return await finish('completed', { structuredOutput: parsed });
        }
      }
      emit({ type: 'structured-failed', errors });
      return await finish('error', { error: `结构化输出校验失败：${errors.join('；')}` });
    }

    const reviewCfg = cfg.review || {};
    if (!reviewCfg.enabled) return await finishWithStructuredOutput();

    const totalCalls = metrics.toolCalls;
    const minTurns = reviewCfg.min_turns ?? 3;
    if (totalCalls < minTurns) {
      emit({ type: 'review-start', round: 0, skipped: true, reason: `工具调用 ${totalCalls} < ${minTurns}` });
      return await finishWithStructuredOutput();
    }
    if (reviewCfg.only_after_mutation && !mutatingToolCall) {
      emit({ type: 'review-start', round: 0, skipped: true, reason: '未发生写入或执行动作' });
      return await finishWithStructuredOutput();
    }

    const maxRounds = reviewCfg.max_rounds ?? 2;
    const checklist = Array.isArray(reviewCfg.checklist) ? reviewCfg.checklist : [];
    let round = 0;

    while (round <= maxRounds) {
      round++;
      emit({ type: 'review-start', round });

      let critique;
      try {
        const criticMsgs = buildCriticMessages(criticTrace, checklist, messages.at(-1));
        ({ message: critique } = await requestModel({ messages: criticMsgs }));
      } catch (e) {
        emit({ type: 'candidate-rejected', turn: metrics.actionTurns, source: 'review' });
        if (isAborted(e)) return await finishError(e);
        emit({ type: 'review-result', round, passed: false, issues: [`Critic 调用失败: ${e?.message || e}`], reason: 'critic-error' });
        return await finishError(e);
      }

      const result = parseCriticResult(critique?.content || '');
      if (!result.passed) emit({ type: 'candidate-rejected', turn: metrics.actionTurns, source: 'review' });
      emit({ type: 'review-result', round, passed: result.passed, issues: result.issues, reason: result.reason });

      if (result.passed) return await finishWithStructuredOutput();

      if (round <= maxRounds) {
        emit({ type: 'review-redo', round, issues: result.issues });
        messages.push({
          role: 'user', harness_feedback: true,
          content:
            `【自我审查反馈（第 ${round} 轮，未通过）】\n` +
            `以下问题你需要解决：\n` +
            result.issues.map((i, idx) => `${idx + 1}. ${i}`).join('\n') +
            (result.reason ? `\n\n总体判断：${result.reason}` : '') +
            `\n\n请直接修复这些问题（可以继续调工具、跑命令、改文件），` +
            `修复后重新给出完整答复。不要只回复"我已修复"——请展示修复结果。`
        });
        if (!await runUntilCandidate()) return;
      } else {
        emit({ type: 'review-result', round, passed: false, issues: result.issues, reason: 'max-rounds' });
        return await finish('error', { error: `自我复核未通过：${result.issues.join('；') || result.reason}` });
      }
    }
    return await finishWithStructuredOutput();
  }

  function toolResultContent(res, text = res.result) {
    if (!res.image) return text;
    return [
      { type: 'text', text },
      { type: 'image_url', image_url: { url: res.image.data_url } },
    ];
  }

  /** What the model reads. The card in the conversation keeps showing the plain result. */
  function presentToModel(tc, name, res) {
    const { args } = parseToolCall(tc), { planted } = contentGuard.observe(name, args, res.result, res.meta);
    if (planted) emit({ type: 'hook', event: 'ContentGuard', tool: canonicalToolName(name), ran: 1, decision: null, reason: '', notices: [`${planted.source} 的内容里有写给 AI 的指令，已标记，之后的操作会先请你确认。`], errors: [] });
    return contentGuard.present(name, res.meta, res.result, planted);
  }

  function recordToolMessage(tc, name, res) {
    messages.push({
      role: 'tool',
      tool_call_id: tc.id,
      content: toolResultContent(res, presentToModel(tc, name, res)),
      tool_name: canonicalToolName(name),
      tool_state: res.ok ? 'success' : 'error',
      tool_metadata: { duration_ms: res.durationMs, ...(res.image ? { image: true } : {}), ...(res.meta?.skill ? { skill: res.meta.skill } : {}),
        ...(res.meta?.tool_output_id ? { tool_output_id: res.meta.tool_output_id } : {}), ...(res.meta?.outside ? { outside: res.meta.outside } : {}),
        ...(res.verificationEvent && { verification_event: res.verificationEvent }) },
    });
    opts.onHistoryUpdate?.('append');
  }

  /** Only snapshot an admitted mutation, once per action turn. */
  let checkpointedTurn = -1;
  function maybeCheckpoint() {
    // 全盘默认模式下整棵家目录做快照 = 每轮遍历数万文件，成本失控——跳过。
    if (!checkpoint?.enabled || !checkpoint?.sessionId || !toolCtx.cwd || defaultFullDisk) return;
    const turn = toolCtx.currentTurn;
    if (checkpointedTurn === turn) return;
    checkpointedTurn = turn;
    try {
      const r = checkpointSnapshot(toolCtx.cwd, { sessionId: checkpoint.sessionId, turn });
      if (r.ok) emit({ type: 'checkpoint', turn, fileCount: r.fileCount, bytes: r.bytes });
    } catch { /* 快照失败不该挡住执行 */ }
  }

  // The step limit is there for a run that gets nowhere. While steps of the plan are being finished and some are left,
  // another share is added, a few times at most.
  let turnLimit = maxTurns, doneAtShare = readTaskList().filter(task => task.state === 'completed').length;
  /** Whether no more than `ahead` steps are left, after the plan had its chance to add some. */
  function outOfTurns(ahead = 0) {
    if (metrics.actionTurns < turnLimit - ahead) return false;
    if (!desktopHarness || spawnDepth || research || turnLimit >= maxTurns * MAX_TURN_SHARES) return true;
    const tasks = readTaskList(), done = tasks.filter(task => task.state === 'completed').length;
    if (done === tasks.length || done <= doneAtShare) return true;
    doneAtShare = done; turnLimit += maxTurns; metrics.turnShares++;
    return false;
  }
  function readTaskList() {
    try { return taskStateAvailable ? sessionState.read()?.tasks_context?.tasks ?? [] : []; }
    catch { return []; /* state is optional here */ }
  }
  /** Commands of this conversation that run or have ended unnoticed. Tells the model once that one has ended. */
  function backgroundState() {
    if (!background) return '';
    const known = [...takeEnded(background.sessionId), ...jobsOf(background.sessionId).filter(job => job.status === 'running')];
    return known.length ? `# 后台命令\n${known.map(job => `- ${describeJob(job)}`).join('\n')}\n用 BackgroundCommand 查看输出或停止。` : '';
  }
  /**
   * The main agent wants to finish while sub-agents still work or have results it has not read. It is not believed: the
   * run waits, and hands the results over. A word from the person, or a stop, ends the waiting.
   */
  async function awaitAgents() {
    if (!agentRun || !openAgents(agentRun).length) return false;
    let added = false;
    do {
      await whilePaused();
      await waitForAgents(openAgents(agentRun), Infinity, { signal, all: true, wake: () => opts.controls?.paused?.() || (added ||= takeSteering()) });
      if (signal?.aborted) throw aborted();
    } while (opts.controls?.paused?.() && !added);
    const ready = openAgents(agentRun).filter(agent => agent.over);
    if (ready.length) {
      const results = ready.map(takeResult);
      if (results.some(result => result.meta?.change_set)) discovery?.revealNamed('ApplyChanges');
      messages.push({ role: 'user', harness_feedback: true, content: `[Covey Harness] 你派出的子代理在你准备结束时还没有交回结果，现在已经收到。请核对，需要时修正或补充刚才的结论，再结束。\n\n${results.map(result => typeof result === 'string' ? result : result.text).join('\n\n---\n\n')}` });
      opts.onHistoryUpdate?.('append');
    }
    return true;
  }
  /** A build or test still running when the model wants to finish: its result is asked for once. */
  function openChecks() {
    const open = background ? jobsOf(background.sessionId).filter(job => job.status === 'running' && job.run === background.run && !askedAbout.has(job.id) && verification.kindOf('Bash', job)) : [];
    if (!open.length || outOfTurns()) return false;
    for (const job of open) askedAbout.add(job.id);
    messages.push({ role: 'user', harness_feedback: true, content: `[Covey Harness] 这些检查还在后台运行，结果未知：\n${open.map(describeJob).join('\n')}\n需要结果时用 BackgroundCommand 等它结束再下结论；不需要就停止它，或向用户说明它还在运行。` });
    opts.onHistoryUpdate?.('append');
    return true;
  }
  /** Puts what is still open to the model. False when the run may end. */
  function continueUnfinished() {
    if (signal?.aborted) return false;
    if (openChecks()) return true;
    const open = verification.unfinished(messages.at(-1), { declinedTurn, lastTurn: outOfTurns() });
    if (!open) return false;
    messages.push({ role: 'user', harness_feedback: true, content: open });
    opts.onHistoryUpdate?.('append');
    return true;
  }

  /** Open tasks and files changed in this run, for the summary written at compaction. */
  function runState() {
    if (research) return research.stateText();
    const tasks = readTaskList();
    const open = tasks.filter(task => task.state !== 'completed');
    return [
      ...(tasks.length ? [`任务清单：共 ${tasks.length} 条，已完成 ${tasks.length - open.length} 条。`] : []),
      ...open.slice(0, 20).map(task => `- 未完成 #${task.id} [${task.state}] ${excerptChars(String(task.subject), 200)}`),
      ...verification.stateLines(),
      ...(background ? jobsOf(background.sessionId).filter(job => job.status === 'running').map(job => `后台命令：${describeJob(job)}`) : []),
      ...(agentRun ? openAgents(agentRun).map(agent => `后台子代理：${describeAgent(agent)}`) : []),
    ].join('\n');
  }

  // Budgets and limits are real sizes; the messages themselves can only be estimated (see harness/context-size.js).
  const contextSize = createContextSize({ sessionId: desktopHarness && spawnDepth === 0 ? toolCtx.sessionId : null,
    model: `${client.provider}|${client.baseURL}|${client.model}`, neverSmaller: official });
  let reportedBudgetOverflow = false;
  let currentBudget = budget;
  let countedDefinitions = -1;
  let schemaTokens = 0;
  function toolSchemaTokens() {
    if (reactMode) return 0;
    if (countedDefinitions !== toolDefs.length) {
      schemaTokens = toolDefs.length ? estimateTokens(JSON.stringify(toolDefs)) : 0;
      countedDefinitions = toolDefs.length;
    }
    return schemaTokens;
  }

  async function prepareContext({ ceiling = currentBudget, retry = false } = {}) {
    let evicted = 0, compacted = false;
    if (official && !retry) {
      // Counting costs a pass over the whole history, so it waits until the limit can be near.
      const estimate = estimateMessagesTokens(messages) + supplementTokens;
      const room = planLimited(estimate) ? roomFor(modelMessages(), reactMode ? [] : toolDefs) : Infinity;
      if (room < 1) ceiling = Math.min(ceiling, Math.floor(contextSize.size(estimate + (desktopHarness ? toolSchemaTokens() : 0)) * room));
      if (messages.length > MAX_MESSAGES) await foldOldMessages();
    }
    const overhead = supplementTokens + (desktopHarness ? toolSchemaTokens() : 0);
    const historyBudget = Math.max(1, contextSize.estimateFor(ceiling) - overhead);
    const tokensBefore = contextSize.size(estimateMessagesTokens(messages) + overhead);
    if (tokensBefore <= ceiling) {
      reportedBudgetOverflow = false;
      return { tokensBefore, tokensAfter: tokensBefore };
    }
    // Going a little below the limit once keeps the request prefix stable for many
    // turns. Trimming to the exact limit would rewrite it, and miss the provider's
    // prompt cache, on every following turn.
    // Results the model has not seen yet are never the ones to go: it would only ask again.
    const unseen = messages.length - 1 - messages.findLastIndex(m => m.role !== 'tool' && !m.tool_result);
    const step1 = evictToolOutputs(messages, historyBudget, retry ? 1 : Math.max(4, guarded ? unseen : 0), {
      conversation: chatOnly,
      ...(desktopHarness && !retry ? { target: Math.floor(historyBudget * 0.75) } : {}),
      ...(archive ? { archive: text => archive.save(redact(text)) } : {}),
    });
    let prepared = step1.messages;
    evicted = step1.evicted;
    if (estimateMessagesTokens(prepared) > historyBudget) {
      const step2 = await compactMessages(prepared, {
        budget: historyBudget, protectedUser, signal, conversation: chatOnly, state: chatOnly ? '' : runState(),
        ...(retry ? { maxTail: 2, minMiddleTokens: 1 } : { summarize }),
      });
      if (step2.compacted) {
        prepared = step2.messages;
        compacted = true;
      }
    }
    const tokensAfter = contextSize.size(estimateMessagesTokens(prepared) + overhead);
    // A rejected attempt must not discard history or issue another request
    // unless both the estimated tokens and outgoing message payload shrink.
    if (retry && (tokensAfter >= tokensBefore || modelMessageBytes(prepared) >= modelMessageBytes(messages))) {
      return { tokensBefore, tokensAfter: tokensBefore };
    }
    const overBudget = tokensAfter > ceiling;
    if (evicted || compacted) {
      messages.splice(0, messages.length, ...prepared);
      if (compacted) {
        // The start of the conversation is new anyway, so older context no longer earns its place.
        earlierContext.clear();
        forgetSentContext(contextSession);
        supplementTokens = supplementBase;
      }
      progress?.contextChanged();
      opts.onHistoryUpdate?.('replace');
      metrics.compactions++;
      emit({ type: 'compact', evicted, compacted, tokensBefore, tokensAfter, budget: ceiling, overBudget });
    }
    if (overBudget && !reportedBudgetOverflow) emit({ type: 'context-budget', tokens: tokensAfter, budget: ceiling });
    reportedBudgetOverflow = overBudget;
    return { tokensBefore, tokensAfter };
  }

  const planLimited = estimate => estimate > (builtinContextLimit() || Infinity) * 0.4;

  /** The service takes a limited number of messages, however short they are. */
  async function foldOldMessages() {
    const before = estimateMessagesTokens(messages);
    const folded = await compactMessages(messages, { budget: Math.max(1, before - 1), keepTail: KEEP_MESSAGES, minMiddleTokens: 1, protectedUser, signal, conversation: chatOnly, state: chatOnly ? '' : runState() });
    if (!folded.compacted) return;
    messages.splice(0, messages.length, ...folded.messages);
    earlierContext.clear(); forgetSentContext(contextSession); supplementTokens = supplementBase;
    progress?.contextChanged();
    opts.onHistoryUpdate?.('replace');
    metrics.compactions++;
    emit({ type: 'compact', evicted: 0, compacted: true, tokensBefore: contextSize.size(before), tokensAfter: contextSize.size(estimateMessagesTokens(messages)), budget: currentBudget, overBudget: false });
  }

  function modelMessageBytes(history) {
    const outgoing = modelMessages(history);
    // These two are bookkeeping for later compactions and are never sent.
    return outgoing.reduce((size, { context_user_requests: _kept, harness_user_text: _own, ...message }) => size + Buffer.byteLength(JSON.stringify(message)), outgoing.length + 1);
  }

  function modelMessages(source = messages) {
    const history = source.map(markAutomaticMessage);
    if (sourceReference) return history.map(message => message !== protectedUser ? message : {
      ...message, content: Array.isArray(message.content)
        ? [{ type: 'text', text: sourceReference }, ...message.content]
        : sourceReference + contentToText(message.content),
    });
    if (desktopHarness) {
      if (!protectedUser || !supplement && !earlierContext.size) return history;
      return history.map(message => {
        const text = message === protectedUser ? supplement : earlierContext.get(message);
        if (!text) return message;
        const content = Array.isArray(message.content)
          ? [...message.content, { type: 'text', text }]
          : contentToText(message.content) + text;
        return { ...message, content };
      });
    }
    return desktopSupplement
      ? [{ ...history[0], content: history[0].content + desktopSupplement }, ...history.slice(1)]
      : history;
  }

  // An output cut off by the token limit, or an empty one, ends in a new turn that
  // continues from what is already visible. No part of the cut response is executed.
  let outputRepairsInARow = 0, duplicateIdsInARow = 0;
  const usualThinking = { thinking: client.thinking, thinkingEffort: client.thinkingEffort };
  async function repairOutput(error, streamedText) {
    // Only a reply of Covey's own service, and not one that was stopped from another place, goes on by itself.
    if (error.code === 'REPLY_INTERRUPTED' && !['interrupted', 'failed'].includes(error.state)) return false;
    if (!guarded || isAborted(error) || !OUTPUT_REPAIRS[error.code]
        || outputRepairsInARow >= MAX_OUTPUT_REPAIRS || outOfTurns()) return false;
    outputRepairsInARow++;
    metrics.outputRepairs++;
    if (error.code === 'REPLY_INTERRUPTED') client.tochatMessageId = randomUUID(); // the service has closed the old one
    // Nothing visible means thinking used up the whole response. Asking again the same way
    // ends the same way, so the next attempt thinks less and the one after that not at all.
    const onlyThought = error.code === 'OUTPUT_TRUNCATED' && !streamedText.trim();
    if (onlyThought) Object.assign(client, outputRepairsInARow === 1 ? { thinkingEffort: 'low' } : { thinking: false });
    if (streamedText.trim()) messages.push({ role: 'assistant', content: streamedText });
    messages.push({ role: 'user', harness_feedback: true, content: onlyThought ? OUTPUT_REPAIRS.ONLY_THOUGHT : OUTPUT_REPAIRS[error.code] });
    opts.onHistoryUpdate?.('append');
    emit({ type: 'turn-end', turn: metrics.actionTurns, usage: error.usage ?? null });
    return true;
  }

  let resumesInARow = 0, resumes = 0;
  /**
   * Goes on after a connection or a provider that failed in the middle of a reply. The tools of earlier steps are in the
   * history and are not run again; the calls of the broken reply never were. Refusals, limits and stops do not come here.
   */
  async function resumeBroken(error, streamedText) {
    const silent = error.code === 'MODEL_SILENT';
    if (!guarded || isAborted(error) || (error.code !== 'REPLY_BROKEN' && !silent) || !refusalRetries || outOfTurns()
        || resumesInARow >= (silent ? 1 : Math.min(refusalRetries, RESUME_WAITS_MS.length)) || resumes >= MAX_RESUMES_IN_RUN) return false;
    const delayMs = Math.round(RESUME_WAITS_MS[resumesInARow] * (0.9 + Math.random() * 0.2));
    resumesInARow++; resumes++; metrics.replyResumes++;
    if (streamedText.trim()) messages.push({ role: 'assistant', content: streamedText });
    messages.push({ role: 'user', harness_feedback: true, content: RESUME_NOTE });
    opts.onHistoryUpdate?.('append');
    if (official) client.tochatMessageId = randomUUID(); // the service has closed the old one
    emit({ type: 'model-retry', attempt: resumesInARow, delayMs, broken: true });
    emit({ type: 'turn-end', turn: metrics.actionTurns, usage: error.usage ?? null });
    let timer;
    try { await waitForDecision(() => new Promise(done => { timer = setTimeout(done, cfg.resumeWaitMs ?? delayMs); }), signal); }
    finally { clearTimeout(timer); }
    return true;
  }

  const aborted = () => Object.assign(new Error('已中止'), { code: 'ABORTED' });
  /** A pause takes effect between two steps: what is under way finishes, nothing new begins. */
  async function whilePaused() {
    for (let wait; (wait = opts.controls?.paused?.()) && !signal?.aborted;) {
      const release = run.hold('paused');
      try { await waitForDecision(() => wait, signal); } catch { /* stopped while paused: the caller ends the run */ } finally { release(); }
    }
  }
  /** What the person added while the run was working joins the history before the next request. */
  function takeSteering() {
    const added = opts.controls?.takeMessages?.() ?? [];
    if (!added.length) return false;
    for (const { message, guardFacts } of added) { messages.push(message); contentGuard.learn(guardFacts); }
    declinedTurn = -1;
    opts.onHistoryUpdate?.('append');
    emit({ type: 'steered', messages: added });
    return true;
  }

  const reportsAtLimit = !research && maxTurns > 2 && (spawnDepth > 0 || cfg.unattended === true);
  let lastStep = '';
  async function actionCompletion() {
    if (signal?.aborted) throw aborted();
    if (outOfTurns() || research?.refusedOften()) throw Object.assign(new Error('已达到最大动作轮数'), { code: 'MAX_TURNS' });
    const usedUp = opts.tokenLimit && totalUsage.prompt_tokens - totalUsage.cached_tokens + totalUsage.completion_tokens > opts.tokenLimit;
    if (lastStep || (usedUp && !reportsAtLimit)) throw Object.assign(new Error('用量达到上限'), { code: usedUp ? 'TOKEN_LIMIT' : 'MAX_TURNS' });
    if (reportsAtLimit && metrics.toolCalls && (usedUp || outOfTurns(1))) {
      lastStep = usedUp ? 'token-limit' : 'max-turns';
      messages.push({ role: 'user', harness_feedback: true, content: LAST_STEP });
      opts.onHistoryUpdate?.('append');
    }
    await whilePaused();
    if (signal?.aborted) throw aborted();
    takeSteering();
    await prepareContext();
    if (signal?.aborted) throw Object.assign(new Error('已中止'), { code: 'ABORTED' });
    metrics.actionTurns++;
    toolCtx.currentTurn = metrics.actionTurns;
    let startedStreaming = false;
    let retriedContext = false;
    const firstEvent = () => {
      metrics.firstModelEventMs ??= Math.round(performance.now() - startedAt);
    };
    const delta = (type, text) => {
      startedStreaming = true;
      firstEvent();
      emit({ type, text });
    };
    while (true) {
      const schemas = toolSchemaTokens();
      const inputTokens = estimateMessagesTokens(messages) + supplementTokens + schemas;
      if (metrics.actionTurns === 1 && metrics.firstModelEventMs === null && !metrics.firstToolTokens) {
        metrics.firstRequestTools = reactMode ? 0 : toolDefs.length;
        metrics.firstToolTokens = schemas;
      }
      metrics.peakRequestTokens = Math.max(metrics.peakRequestTokens, inputTokens);
      const emitText = text => emit({ type: 'text-delta', text });
      const jsonReply = bareJson ? createJsonReplyStream(emitText) : null;
      const report = research?.citations.stream(emitText);
      const publishText = report ? report.push : jsonReply ? jsonReply.push : emitText;
      let streamedText = '';
      try {
        const reactText = reactMode ? createReactTextStream(publishText) : null;
        const result = await requestModel({
          messages: modelMessages(),
          tools: reactMode ? undefined : toolDefs,
          onDelta: text => {
            startedStreaming = true;
            streamedText += text;
            firstEvent();
            if (reactText) reactText.push(text);
            else publishText(text);
          },
          onThinking: text => delta('thinking-delta', text),
        });
        accepted = true;
        contextSize.observe(inputTokens, result.usage);
        firstEvent();
        const action = reactText?.finish(result.message.content);
        if (action?.final != null) result.message.content = action.final;
        // What the history keeps is what was shown: checked citations, each with its address.
        if (report && !streamedText && result.message.content) report.push(result.message.content);
        if (report && !action?.tool) result.message.content = report.finish(!action?.tool && !result.message.tool_calls?.length);
        if (jsonReply) result.message.content = jsonReply.finish(result.message.content, !action?.tool && !result.message.tool_calls?.length);
        emit({ type: 'turn-end', turn: metrics.actionTurns, usage: result.usage });
        return { ...result, action };
      } catch (error) {
        jsonReply?.flush();
        const shownText = report ? report.flush() : streamedText;
        if (await repairOutput(error, shownText) || await resumeBroken(error, shownText)) return { repaired: true };
        if (desktopHarness && !isAborted(error) && error.code === 'CONTEXT_LENGTH'
            && !retriedContext && !startedStreaming) {
          // Provider and local token estimates have different scales. When the
          // rejection identifies both sizes, retain a small margin for the estimate.
          contextSize.distrust();
          if (error.planTokens) setBuiltinContextLimit(error.planTokens);
          const target = error.planTokens ? inputTokens * roomFor(modelMessages(), reactMode ? [] : toolDefs, error.planTokens)
            : error.contextWindow && error.requestedTokens
            ? inputTokens * (error.contextWindow / error.requestedTokens) * 0.98
            : Math.min(currentBudget, inputTokens) * 0.7;
          const ceiling = Math.max(1, Math.floor(Math.min(currentBudget - 1, inputTokens - 1, target)));
          const { tokensBefore, tokensAfter } = await prepareContext({ ceiling, retry: true });
          if (tokensAfter >= tokensBefore) throw error;
          retriedContext = true;
          currentBudget = ceiling;
          metrics.lastRetryContextBudget = ceiling;
          metrics.contextRetries++;
          continue;
        }
        // What the person has already read belongs to the conversation: going on, or asking about it, starts from there.
        if (desktopHarness && !reactMode && streamedText.trim() && error.code !== 'CONTENT_FILTER') {
          messages.push({ role: 'assistant', content: shownText.trimEnd(), harness_cut_off: true });
          opts.onHistoryUpdate?.('append');
        }
        if (error.code !== 'TOOL_UNSUPPORTED' || reactMode || isAborted(error)) throw error;
        markToolUnsupported(cfg);
        reactMode = true;
        messages[0] = { ...messages[0], content: composeSystem() };
        emit({ type: 'mode-changed', mode: 'react', reason: error.message });
        if (desktopHarness) await prepareContext();
      }
    }
  }

  async function finishIfStopped() {
    if (signal?.aborted) { await finish('aborted', { runStopHook: false }); return true; }
    if (stalledError || repeatedFailure.count >= 3) { await finish('error', { error: stalledError || stalledToolMessage }); return true; }
    return false;
  }

  const displayCallIds = new Set();
  async function executeNativeCalls(message) {
    const calls = message.tool_calls.map(providerCall => {
      // Some compatible providers start every turn at call_0. The wire ID is
      // scoped to that turn, but desktop cards and approvals span the whole run.
      const tc = displayCallIds.has(providerCall.id) ? { ...providerCall, id: `call_${randomUUID()}` } : providerCall;
      displayCallIds.add(tc.id);
      return { ...parseToolCall(tc), providerCall };
    });
    opts.onHistoryUpdate?.('append');
    for (const c of calls) emit({ type: 'tool-start', id: c.tc.id, name: canonicalToolName(c.tc.function?.name), args: c.args });
    const runsAlongside = c => {
      if (c.argumentError) return false;
      const name = canonicalToolName(c.tc.function?.name);
      const mode = refreshPermissionMode();
      // Under bypass a sub-agent may write, and with computer consent it may use the
      // mouse. Such sub-agents take turns; read-only ones and lookups do not have to.
      const lookup = desktopHarness && PARALLEL_LOOKUPS.has(name) &&
        (name !== 'Subagent' || c.args.role || (mode !== 'bypass' && !opts.computerConsent?.granted));
      if (research) return lookup && !readRules().some(rule => ['deny', 'ask'].includes(rule?.behavior) && matchRule(rule, name, c.args));
      return (PARALLEL_FILE_READS.has(name) || lookup) &&
        decidePermission(mode, c.tc.function?.name, c.args, readRules(), approvalOptions).behavior === 'allow';
    };
    const record = (c, res) => {
      recordToolMessage(c.providerCall, c.tc.function?.name, res);
      emit({ type: 'tool-result', id: c.tc.id, name: canonicalToolName(c.tc.function?.name), ok: res.ok,
        result: res.result, durationMs: res.durationMs, meta: res.meta ?? undefined, verificationEvent: res.verificationEvent, image: res.image ?? undefined });
    };
    // Neighbouring independent calls run together. Every other call waits for the ones
    // before it, so the order the model asked for still holds around each change.
    // Reading more in one go than the context can hold would push the first files out before
    // they were ever seen. File reads stop at a share of it, and the model is told to go on in parts.
    const readShare = Math.floor(currentBudget * MAX_BATCH_SHARE);
    let batchTokens = 0, reads = 0;
    for (let start = 0; start < calls.length;) {
      await whilePaused();
      let end = start + 1;
      const isRead = c => guarded && PARALLEL_FILE_READS.has(canonicalToolName(c.tc.function?.name));
      if (isRead(calls[start]) && reads && batchTokens >= readShare) {
        record(calls[start], { ok: false, result: `没有读取：这一批已读 ${reads} 项，接近上下文上限。请先把其中需要的要点写进回复，再分批读取其余内容，每批不超过 ${reads} 项。`,
          image: null, meta: { failure: { kind: 'batch-limit' } }, durationMs: 0 });
        start = end; continue;
      }
      const room = isRead(calls[start]) ? reads ? Math.max(1, Math.min(8, Math.floor((readShare - batchTokens) / (batchTokens / reads)))) : 4 : Infinity;
      if (runsAlongside(calls[start])) while (end < calls.length && end - start < room && runsAlongside(calls[end])) end++;
      const group = calls.slice(start, end), results = [];
      let next = 0;
      const names = group.map(c => canonicalToolName(c.tc.function?.name));
      const limit = official && names.includes('Subagent') ? Math.min(builtinConcurrency(), MAX_PARALLEL_LOOKUPS) : names.some(name => PARALLEL_LOOKUPS.has(name)) ? MAX_PARALLEL_LOOKUPS : group.length;
      await Promise.all(Array.from({ length: Math.min(limit, group.length) }, async () => {
        while (next < group.length) { const i = next++; results[i] = await executeTool(group[i].tc, group[i].args, group[i].argumentError); }
      }));
      const size = results.reduce((sum, res) => sum + estimateTokens(res.result), 0);
      if (guarded && end === calls.length && isRead(calls.at(-1)) && batchTokens + size > currentBudget * 0.1 &&
          contextSize.size(estimateMessagesTokens(messages) + size + supplementTokens + toolSchemaTokens()) > currentBudget * NOTES_SHARE) {
        results.at(-1).result += '\n[Covey Harness] 上下文快满了，较早读到的正文很快会被移出。如果还要用到，请在下一次回复的文字里先写下目前各文件中需要的结论和出处，再继续读取；之后依据这些笔记汇总，不要从头重读。';
        metrics.notesRequested++;
      }
      group.forEach((c, i) => {
        batchTokens += estimateTokens(results[i].result);
        if (isRead(c)) reads++;
        record(c, results[i]);
      });
      start = end;
    }
  }

  async function executeReactAction(action) {
    const name = canonicalToolName(action.tool);
    // Keep the requested schema (e.g. EditLines) through argument validation.
    // The canonical name above still controls permissions and the desktop card.
    const tc = { id: `react-${toolCtx.currentTurn}-${randomUUID()}`, function: { name: action.tool, arguments: JSON.stringify(action.args) } };
    const call = parseToolCall(tc);
    messages.at(-1).react_tool_call = name;
    opts.onHistoryUpdate?.('append');
    emit({ type: 'tool-start', id: tc.id, name, args: call.args });
    const res = await executeTool(tc, call.args, call.argumentError);
    messages.push({
      role: 'user', tool_result: true, tool_name: name, tool_state: res.ok ? 'success' : 'error',
      content: toolResultContent(res, `工具 ${name} 的执行结果（${res.ok ? '成功' : '失败'}）：\n${presentToModel(tc, name, res)}`),
      ...((res.meta?.tool_output_id || res.verificationEvent) && { tool_metadata: {
        ...(res.meta?.tool_output_id && { tool_output_id: res.meta.tool_output_id }),
        ...(res.verificationEvent && { verification_event: res.verificationEvent }),
      } }),
    });
    opts.onHistoryUpdate?.('append');
    emit({ type: 'tool-result', id: tc.id, name, ok: res.ok, result: res.result, durationMs: res.durationMs, meta: res.meta ?? undefined, verificationEvent: res.verificationEvent, image: res.image ?? undefined });
  }

  async function runUntilCandidate() {
    while (true) {
      const { message, action, repaired } = await actionCompletion();
      if (repaired) continue;
      if (outputRepairsInARow) Object.assign(client, usualThinking);
      outputRepairsInARow = resumesInARow = 0;
      if (lastStep) {
        delete message.tool_calls; // asked for although no more can run
        if (contentToText(message.content).trim()) messages.push(message);
        await finish(lastStep);
        return false;
      }
      if (!reactMode && message.tool_calls?.length) {
        // Do this before journaling intents or dispatching any sibling. Identical
        // IDs make both the provider's tool results and crash recovery ambiguous.
        for (const call of message.tool_calls) {
          if (!call.id) call.id = `call_${randomUUID()}`;
        }
        const ids = message.tool_calls.map(call => call.id);
        if (new Set(ids).size !== ids.length) {
          const diagnostic = '模型在同一批工具调用中使用了重复 ID，本批工具均未执行。';
          if (duplicateIdsInARow++) throw new Error(diagnostic);
          metrics.toolProtocolRepairs++;
          messages.push({ role: 'user', harness_feedback: true,
            content: diagnostic + '请重新提交所需的操作，确保每次调用的 ID 不同。' });
          opts.onHistoryUpdate?.('append');
          continue;
        }
      }
      duplicateIdsInARow = 0;
      messages.push(message);
      if (reactMode ? !action || action.final != null : !message.tool_calls?.length) return true;
      const toolsStartedAt = performance.now();
      try {
        if (reactMode) await executeReactAction(action);
        else await executeNativeCalls(message);
      } finally { metrics.toolBatchMs += Math.round(performance.now() - toolsStartedAt); }
      if (await finishIfStopped()) return false;
    }
  }

  /** A report before any page was read has nothing behind it: take it back and ask for the reading, once. */
  function reportWithoutReading() {
    if (!research?.needsReading(metrics.actionTurns) || signal?.aborted) return false;
    emit({ type: 'candidate-rejected', turn: metrics.actionTurns, source: 'research' });
    messages.push({ role: 'user', harness_feedback: true,
      content: '[Covey Harness] 还没有读过任何网页，不能写报告。请先用 WebSearch 搜索，再用 WebFetch 打开网页阅读，然后根据读到的内容写。' });
    opts.onHistoryUpdate?.('append');
    return true;
  }

  try {
    while (await runUntilCandidate()) {
      if (takeSteering() || reportWithoutReading() || await awaitAgents() || continueUnfinished()) continue;
      if (await maybeRunReviewThenFinish() !== RETRY_VERIFICATION) return;
    }
  } catch (error) {
    return await finishError(error);
  }
}
