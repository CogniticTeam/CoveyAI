// Who may do what: permission modes, the user's rules, and the extra confirmation for risky calls.
// Pure decisions only. The run asks through `gate` in agent.js; nothing here talks to a person or runs a tool.
import { simpleCommandTokens } from '../tools/shell-argv.js';
import { bashRisk, gitArgvIsReadOnly, gitDangerReason, nestedScripts, sensitivePathReason } from '../command-risk.js';
import { canonicalToolName, toolCategory } from '../tools/builtin.js';
import { browserNavigates } from '../tools/browser.js';

const CATEGORY_LABEL = { read: '只读', write: '写入', execute: '执行' };

// ---------------------------------------------------------------- 权限

/** 用户规则表：{tool_name, rule_content, behavior, source} */
function matchesBashAllowPrefix(pattern, command) {
  const expected = simpleCommandTokens(pattern);
  const actual = simpleCommandTokens(command);
  return !!expected && !!actual && expected.length <= actual.length &&
    expected.every((token, index) => token === actual[index]);
}

// ---------------------------------------------------------------- the network for one command
//
// Inside the sandbox there is no network. A command that needs it says so (`network`), and that is asked about apart from
// the command itself: an earlier OK for `npm install` was no OK to go online with it. Rules that include the network are
// written `net:local` (servers on this computer, any command) or `net:<kind> <exact command>`.
const NET_RULE = /^net:(local|internet)(?: ([\s\S]+))?$/;
const commandOf = (args) => String(args?.command ?? '').trim();
export const networkRequest = (name, args) => canonicalToolName(name) === 'Bash' && ['local', 'internet'].includes(args?.network) ? args.network : null;
const netRule = (rule) => {
  const match = rule?.behavior === 'allow' && canonicalToolName(rule.tool_name) === 'Bash' ? NET_RULE.exec(String(rule.rule_content ?? '')) : null;
  return match && { kind: match[1], command: match[2] ?? null };
};
export const isNetworkRule = (rule) => !!netRule(rule);

/** @param {{ enforced: boolean }} network enforced: "local" is really kept apart from the internet on this system */
function withNetwork(decision, mode, name, args, rules, { enforced, unattended }, personalPaths = () => []) {
  const kind = networkRequest(name, args);
  if (!kind || decision.behavior === 'deny') return decision;
  const wide = kind === 'local' && !enforced, category = decision.category;
  const reason = kind === 'internet' ? '这条命令需要联网' : wide ? '这条命令需要使用本机网络，这个系统无法把它和互联网分开' : '这条命令需要使用本机网络';
  if (mode === 'explore' || mode === 'dont_ask') return { behavior: 'deny', category, reason: `${reason}，当前模式 "${mode}" 不允许`, suggestedRules: [] };
  // What the person allowed while looking at a conversation does not count for a run nobody watches.
  const covered = !unattended && rules.map(netRule).some((rule) => rule?.kind === kind && (rule.command === null ? kind === 'local' && !wide : rule.command === commandOf(args)));
  if (covered) return decision;
  // Together with a credential or a personal file the card must not say that those stay closed, and it is asked every time.
  const reads = (kind === 'internet' || wide) && (bashRisk(args.command).sensitive || personalPaths(commandOf(args)).length > 0);
  // The whole kind is offered only where the mode lets the command itself run without asking.
  const content = kind === 'local' && !wide && decision.behavior === 'allow' ? 'net:local' : `net:${kind} ${commandOf(args)}`;
  return {
    behavior: 'ask', category, risk: [...(decision.risk ?? []), reason], reason: decision.risk ? `${decision.reason}；${reason}` : reason,
    caution: { code: reads ? 'networkPrivate' : wide ? 'networkWide' : kind === 'local' ? 'networkLocal' : 'networkInternet', source: '' },
    suggestedRules: unattended || reads ? [] : [{ tool_name: 'Bash', rule_content: content, behavior: 'allow', source: 'userSettings' }],
  };
}

export function matchRule(rule, toolName, args = {}) {
  if (!rule || typeof rule !== 'object') return false;
  const want = canonicalToolName(toolName);
  if (canonicalToolName(rule.tool_name) !== want) return false;
  const content = rule.rule_content;
  if (content == null || content === '') return true;
  const c = String(content);
  switch (want) {
    case 'Bash': {
      const cmd = String(args.command ?? '');
      // The person saw this very command and allowed it with the network, so it is allowed as a command, too.
      if (netRule(rule)) return netRule(rule).command === commandOf(args) && netRule(rule).kind === networkRequest(want, args);
      return rule.behavior === 'allow' ? matchesBashAllowPrefix(c, cmd) : cmd.includes(c);
    }
    case 'Read': case 'Write': case 'Edit': {
      const p = String(args.path ?? '');
      if (p === c || p.startsWith(c.replace(/\*+$/, ''))) return true;
      return globLikeMatch(c, p);
    }
    case 'Word': case 'Excel': case 'PowerPoint': {
      // 另存路径也算：禁止规则命中任一路径就生效，放行规则要覆盖全部路径
      const paths = [args.path, args.save_as].filter((p) => typeof p === 'string' && p);
      const covers = (p) => p === c || p.startsWith(c.replace(/\*+$/, '')) || globLikeMatch(c, p);
      return paths.length > 0 && (rule.behavior === 'allow' ? paths.every(covers) : paths.some(covers));
    }
    case 'Git':
      return `git ${args.subcommand ?? ''}`.includes(c) || String(args.subcommand ?? '') === c;
    case 'Computer':
      // 「始终允许某个应用」：app:名称，只和 gate 算出来的目标应用比较。
      if (c.startsWith('app:')) return String(args.target_app ?? '') !== '' && String(args.target_app) === c.slice(4);
      return JSON.stringify(args ?? {}).includes(c);
    default:
      return JSON.stringify(args ?? {}).includes(c);
  }
}

/** 极简 glob（只用得到 `*` 和 `**`） */
function globLikeMatch(pattern, value) {
  const re = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '\u0000')
    .replace(/\*/g, '[^/]*')
    .replace(/\u0000/g, '.*');
  try { return new RegExp(`^${re}$`).test(value); } catch { return false; }
}

/** default 模式下可自动放行的只读 bash 命令（与 SDK 的 read-only 自动放行对齐） */
const READONLY_BASH_CMDS = new Set([
  'ls', 'cat', 'head', 'tail', 'pwd', 'echo', 'wc', 'file', 'stat', 'du', 'df',
  'which', 'whoami', 'date', 'tree', 'basename', 'dirname', 'realpath', 'type',
  'uname', 'hostname', 'grep', 'id', 'ps', 'lsof', 'uptime', 'who', 'arch',
  'sw_vers', 'system_profiler', 'mdfind',
  'printenv-never' // 占位：printenv/env 故意不放行（env 可以前缀执行任意命令）
]);
const SHELL_META_RE = /[;&|><`$\n(){}\\]/;
// 复合命令分隔符：; && || | &（丢弃型重定向先剥离，2>&1 不会被误拆）
const SEGMENT_SPLIT_RE = /&&|\|\||[;|&]/;
// 只剥"丢弃型"重定向（目标 /dev/null 或 fd 复制）；写真实文件的 > f 保留，靠元字符检测拒绝
const DISCARD_REDIRECT_RE = /\s*\d?>>?\s*\/dev\/null\b|\s*\d?>&\d\b|\s*&>\s*\/dev\/null\b/g;
// 命令替换 / 变量展开 / 子 shell / 行续接：整个命令层面快速失败
const SUBST_RE = /`|\$|\(|\\|\n/;

function isReadOnlySegment(seg) {
  seg = seg.trim();
  if (!seg) return false;
  const stripped = seg.replace(DISCARD_REDIRECT_RE, ' ').trim();
  if (!stripped) return false;
  // 剥完丢弃重定向后仍有元字符 → 写文件（> out.txt）或未识别结构，交给确认卡
  if (SHELL_META_RE.test(stripped)) return false;
  const tokens = stripped.split(/\s+/);
  const head = tokens[0];
  // 前缀环境变量赋值（FOO=bar cmd）改变执行环境，不放行
  if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(head)) return false;
  // git branch/tag/stash/remote 只有列出时才是只读；`git branch -D x`、`git stash drop` 要确认
  if (head === 'git') return gitArgvIsReadOnly(tokens);
  if (head === 'tree' && tokens.some((t) => /^-[A-Za-z]*o/.test(t) && !t.startsWith('--'))) return false;
  if (head === 'node' || head === 'npm' || head === 'pnpm' || head === 'yarn') {
    return ['-v', '--version', 'ls', 'list', 'why', 'outdated'].includes(tokens[1] ?? '');
  }
  // macOS 系统查询：只放行显式只读子命令（defaults write / sysctl -w 严格排除）
  if (head === 'defaults') return tokens[1] === 'read';
  if (head === 'pmset') return tokens[1] === '-g';
  if (head === 'launchctl') return tokens[1] === 'list';
  if (head === 'ipconfig') return ['getifaddr', 'getpacket'].includes(tokens[1] ?? '');
  if (head === 'sysctl') return !tokens.slice(1).some((t) => t === '-w' || t.includes('='));
  return READONLY_BASH_CMDS.has(head);
}

/**
 * default 模式只读 bash 判定：复合命令按 ; && || | & 分段，每段独立过白名单，
 * 全段只读才放行（如 `defaults read -g AppleLanguages 2>/dev/null; sw_vers -productVersion`）。
 * 丢弃型重定向（2>/dev/null、2>&1）先剥离；命令替换 $( )/反引号、前缀赋值一律不放行。
 */
export function isReadOnlyBash(command) {
  const cmd = String(command ?? '').trim();
  if (!cmd || SUBST_RE.test(cmd)) return false;
  if (!cmd.split(SEGMENT_SPLIT_RE).every((s) => isReadOnlySegment(s))) return false;
  // 只读命令读到凭证/密钥（cat ~/.ssh/id_rsa、grep x .env）同样要确认
  const risk = bashRisk(cmd);
  return !risk.dangerous && !risk.sensitive;
}

/** 文件类工具里需要额外确认的敏感路径参数 */
const PATH_ARG_TOOLS = new Set(['Read', 'Grep', 'Write', 'Edit']);

/**
 * 高风险操作识别：破坏性 Bash 命令、引用凭证路径的命令、读写凭证文件。
 * 返回 null 表示无额外风险。
 * @returns {null | {reasons: string[], covers: (rule: object) => boolean}}
 */
export function permissionRisk(toolName, args = {}, personalPaths = () => []) {
  const name = canonicalToolName(toolName);
  if (name === 'Bash') {
    const risk = bashRisk(args.command);
    const personal = personalPaths(String(args.command ?? ''));
    if (!risk.dangerous && !risk.sensitive && !personal.length) return null;
    return {
      reasons: [...risk.reasons, ...personal.map((path) => `读取项目以外的个人文件 ${path}`)],
      // 放行规则只有在它自己就写明了同样的危险写法时才覆盖本次调用：
      // `git` / `rm` 这类宽泛前缀不能顺带放行 `git branch -D` / `rm -rf`。
      covers: (rule) => {
        const content = netRule(rule)?.command ?? String(rule?.rule_content ?? '').trim();
        if (!content) return false;
        const granted = bashRisk(content).reasons;
        const places = personal.length ? personalPaths(content) : [];
        return risk.reasons.every((r) => granted.includes(r)) && personal.every((path) => places.includes(path));
      }
    };
  }
  if (name === 'Git') {
    const argv = Array.isArray(args.args) ? args.args.map(String) : [];
    const why = gitDangerReason(['git', String(args.subcommand ?? '').trim(), ...argv]);
    if (!why) return null;
    return {
      reasons: [why],
      covers: (rule) => {
        const content = String(rule?.rule_content ?? '').trim();
        return !!content && gitDangerReason(['git', ...content.replace(/^git\s+/, '').split(/\s+/)]) === why;
      }
    };
  }
  if (PATH_ARG_TOOLS.has(name)) {
    const why = sensitivePathReason(args.path ?? args.file_path);
    if (!why) return null;
    return {
      reasons: [`访问${why}`],
      covers: (rule) => !!sensitivePathReason(String(rule?.rule_content ?? '').replace(/\*+$/, '').replace(/\/$/, ''))
    };
  }
  return null;
}

// Covey 模式默认的「自动授权」：联网搜索、读取已授权文件、在工作目录内编写代码、
// 运行允许的终端命令（受 Shell 沙箱限制）和调用已授权的第三方服务都无需额外授权；
// 发送邮件或消息需要明确授权；删除重要文件、推送与部署到生产环境需要确认；
// 受限系统目录由系统权限和文件工具的工作区边界决定。
const AUTO_DEPLOY_RE = /(^|[\s;&|(])(?:(?:vercel|netlify)\b[^;&|]*--prod\b|kubectl\s+(?:apply|create|delete|replace|patch|rollout|scale|set)\b|helm\s+(?:install|upgrade|uninstall|rollback)\b|terraform\s+(?:apply|destroy|import)\b|pulumi\s+(?:up|destroy)\b|(?:fly|flyctl)\s+deploy\b|wrangler\s+(?:deploy|publish)\b|firebase\s+deploy\b|gcloud\b[^;&|]*\bdeploy\b|aws\b[^;&|]*\b(?:deploy|update-function-code|put-object|s3\s+(?:cp|sync|rm))\b|eb\s+deploy\b|heroku\b[^;&|]*\b(?:deploy|releases:rollback)\b|docker\s+(?:push|compose\s+[^;&|]*\bup\b)|cap\s+production\b|ssh|scp|sftp|rsync\b[^;&|]*\S+:\S*)(?=$|[\s;&|)])/;
const AUTO_MESSAGE_RE = /(^|[\s;&|(])(?:mail|mailx|sendmail|msmtp|osascript)(?=$|[\s;&|)])/;
const AUTO_SEND_TOOL_RE = /(?:^|[_\-.])(?:send|reply|forward|post|publish|comment|invite|share|transfer|pay|delete|remove|trash|deploy|merge)(?:$|[_\-.A-Z])/i;
const AUTO_COMMAND_CHARS = 64 * 1024;
function autoConfirmReason(name, args) {
  if (name === 'Bash') {
    const command = String(args.command ?? '');
    // Reading a command this long takes the rules below seconds, and nobody can tell at a glance what it does.
    if (command.length > AUTO_COMMAND_CHARS) return '运行过长的命令';
    const scripts = [command, ...nestedScripts(command)];
    if (scripts.some(text => AUTO_MESSAGE_RE.test(text))) return '发送邮件或消息';
    if (scripts.some(text => AUTO_DEPLOY_RE.test(text))) return '部署或修改远端环境';
    return '';
  }
  // MCP 等第三方服务：读取通常无需授权，发送、发布、删除类操作需要确认。
  if (name.includes('__') && AUTO_SEND_TOOL_RE.test(name.split('__').pop())) return '发送、发布或删除第三方服务中的内容';
  return '';
}
function baseBehavior(mode, category) {
  switch (mode) {
    case 'bypass':
      return 'allow';
    case 'auto':
      return 'allow';
    case 'default':
      return category === 'read' ? 'allow' : 'ask';
    case 'accept_edits':
      return category === 'write' || category === 'read' ? 'allow' : 'ask';
    case 'explore':
      return category === 'read' ? 'allow' : 'deny';
    case 'dont_ask':
      // 无人值守：只放行不会触发询问的只读操作，其余一律拒绝
      return category === 'read' ? 'allow' : 'deny';
    default:
      // 配置损坏、拼写错误或第三方调用传入未知模式时，绝不能意外变成 bypass。
      // 退回 default 的最小权限语义：读放行，写/执行需要确认。
      return category === 'read' ? 'allow' : 'ask';
  }
}

/**
 * 权限决策：5 档 mode → 每个工具是 allow / ask / deny。
 *
 * 与 agentscope 的语义对齐：
 *  - 用户的 deny 规则在任何模式下都生效（bypass 也拦得住）；
 *  - 用户规则命中就不再是 ASK，所以 dont_ask 只把"本来要问的"降级为拒绝；
 *  - explore 是硬性只读契约，allow 规则也不能放行写类工具；
 *  - default 下会被询问，ask 通道缺失时（CLI 未接线）退化为可操作的拒绝文本。
 *
 * @param {string} mode
 * @param {string} toolName
 * @param {object} [args]
 * @param {Array}  [rules]
 * @returns {{behavior:'allow'|'deny'|'ask', category:string, reason:string, matchedRule?:object, suggestedRules:Array}}
 */
export function decidePermission(mode, toolName, args = {}, rules = [], { network = null, ...options } = {}) {
  const decision = decideWithoutNetwork(mode, toolName, args, rules, options);
  // Without a sandbox, or with the network switched on for all commands, there is nothing to open.
  return network && mode !== 'bypass' ? withNetwork(decision, mode, toolName, args, Array.isArray(rules) ? rules : [], network, options.personalPaths) : decision;
}

function decideWithoutNetwork(mode, toolName, args, rules, { desktopApprovals = false, personalPaths } = {}) {
  const name = canonicalToolName(toolName);
  const category = toolCategory(name, args);
  const list = Array.isArray(rules) ? rules : [];
  const hit = (behavior) => list.find((r) => r.behavior === behavior && matchRule(r, name, args));

  const denyRule = hit('deny');
  if (denyRule) {
    return { behavior: 'deny', category, reason: `命中用户禁用规则（${denyRule.rule_content || '全部'}）`, matchedRule: denyRule, suggestedRules: [] };
  }
  const askRule = hit('ask');
  if (askRule) {
    return mode === 'dont_ask'
      ? { behavior: 'deny', category, reason: '当前为 dont_ask 模式，询问被降级为拒绝', matchedRule: askRule, suggestedRules: [] }
      : { behavior: 'ask', category, reason: `命中用户询问规则（${askRule.rule_content || '全部'}）`, matchedRule: askRule, suggestedRules: [] };
  }
  let behavior = baseBehavior(mode, category);
  // The plan is a note in the conversation, seen in its panel; it touches no file. The person's own rules above still hold.
  if (behavior === 'ask' && mode === 'default' && (name === 'TaskCreate' || name === 'TaskUpdate')) behavior = 'allow';
  const autoReason = mode === 'auto' ? autoConfirmReason(name, args) : '';
  const risk = mode === 'bypass' ? null : permissionRisk(name, args, personalPaths) ?? (autoReason ? { reasons: [autoReason], covers: (rule) => String(rule?.rule_content ?? '').trim() === String(args.command ?? '').trim() && !!String(args.command ?? '').trim() } : null);
  if (risk && behavior === 'allow') {
    // 本该自动放行的高风险调用（读凭证文件、accept_edits 下的 Git 删除分支 / 改写 .env 等）：
    // 默认/自动编辑模式改为确认，只读/无人值守模式直接拒绝
    behavior = mode === 'explore' || mode === 'dont_ask' ? 'deny' : 'ask';
  }
  if (desktopApprovals) {
    // Manual approval includes browsing the network. Automatic approval
    // covers workspace edits and asks about operations with wider effects.
    if (mode === 'default' && (
      name === 'WebSearch' || name === 'WebFetch' ||
      (name === 'Browser' && browserNavigates(args.action, args.url))
    )) behavior = 'ask';
    if (mode === 'accept_edits' && category === 'write' &&
        (name === 'Browser' || name === 'Git' || name === 'Checkpoint')) behavior = 'ask';
  }
  // default 模式的只读 bash 自动放行（对齐 SDK：ls / git status 这类不该问）
  if (behavior === 'ask' && name === 'Bash' && mode === 'default' && !risk && isReadOnlyBash(args.command)) {
    behavior = 'allow';
  }
  const allowRule = list.find((r) => r.behavior === 'allow' && matchRule(r, name, args) && (!risk || risk.covers(r)));
  if (behavior !== 'allow' && allowRule && mode !== 'explore') {
    behavior = 'allow';
    const out = { behavior, category, reason: `命中用户放行规则（${allowRule.rule_content || '全部'}）`, matchedRule: allowRule, suggestedRules: [] };
    return out;
  }
  if (risk && behavior !== 'allow') {
    return {
      behavior,
      category,
      risk: risk.reasons,
      reason: behavior === 'ask'
        ? `高风险操作（${risk.reasons.join('、')}），需要用户确认`
        : `高风险操作（${risk.reasons.join('、')}），当前模式 "${mode}" 不允许`,
      suggestedRules: behavior === 'ask' ? riskySuggestedRules(name, args) : []
    };
  }
  return {
    behavior,
    category,
    reason: `当前模式 "${mode}" 对${CATEGORY_LABEL[category] || '此类'}工具的处理是 ${behavior}`,
    suggestedRules: behavior === 'ask' ? buildSuggestedRules(name, args) : []
  };
}

/** 高风险调用的"以后都允许"只给精确到本条命令/本文件的规则，不给宽泛前缀 */
function riskySuggestedRules(name, args) {
  const mk = (content) => ({ tool_name: name, rule_content: content, behavior: 'allow', source: 'userSettings' });
  if (name === 'Bash') {
    const cmd = String(args.command ?? '').trim();
    return simpleCommandTokens(cmd) ? [mk(cmd)] : [];
  }
  const p = String(args.path ?? args.file_path ?? '');
  return p ? [mk(p)] : [];
}

/** 为确认卡片生成"以后都别问我"的候选规则 */
export function buildSuggestedRules(toolName, args = {}) {
  const name = canonicalToolName(toolName);
  const mk = (content) => ({ tool_name: name, rule_content: content, behavior: 'allow', source: 'userSettings' });
  switch (name) {
    case 'Bash': {
      const cmd = String(args.command ?? '').trim();
      if (!cmd || SHELL_META_RE.test(cmd.replace(/^\s*/, '').split(/\s+/).slice(0, 2).join(' ')) ) {
        // 含管道/重定向等复合命令：只按首个词放行太危险，退化为"仅本次"
        const head = cmd.split(/\s+/)[0];
        return head && !SHELL_META_RE.test(head) ? [mk(head)] : [];
      }
      const tokens = cmd.split(/\s+/);
      const keep = tokens.length >= 2 && !tokens[1].startsWith('-') && !SHELL_META_RE.test(tokens[1]) ? 2 : 1;
      return [mk(tokens.slice(0, keep).join(' '))];
    }
    case 'Read': case 'Write': case 'Edit': case 'Word': case 'Excel': case 'PowerPoint': {
      const p = String(args.path ?? '');
      if (!p) return [];
      const dir = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
      return [mk(dir ? `${dir}/**` : p)];
    }
    case 'Git':
      return args.subcommand ? [mk(`git ${args.subcommand}`)] : [];
    case 'WebFetch': {
      try { return [mk(new URL(String(args.url)).host)]; } catch { return []; }
    }
    case 'Browser':
      // 浏览器的动作粒度太碎（open/click/type/press/back…），按主机或选择器
      // 固化意义不大 —— 想固化的人要的就是"让 AI 操控浏览器"。空 rule_content
      // 在 matchRule 里即"任意调用"，PermissionPanel 也按此渲染（任意调用），
      // 卡片文案由 ConfirmCard 回填为同样的说法。
      return [mk('')];
    default:
      return [];
  }
}

// What a command may do without anyone's consent when the sandbox confines it to a throw-away copy of the
// project (isolated-workspace.js). Pushing, deploying, sending and credentials are not among them.
const HARMLESS_IN_COPY = new Set(['删除文件', '递归或强制删除文件', '批量删除或执行', '内联脚本删除文件或执行命令', '清空文件内容', '大范围修改文件权限', '同步时删除文件', '执行管道传入的命令']);
export const confinedAllows = (name, decision) => canonicalToolName(name) === 'Bash' && decision.behavior === 'ask' && !decision.matchedRule &&
  Boolean(decision.risk?.length) && decision.risk.every(reason => HARMLESS_IN_COPY.has(reason));

/**
 * A project's thread in its own copy of the folder (projects/copies.js): file changes there, and sandboxed commands
 * without network, sensitive files or effects elsewhere, are not the person's to approve one by one. What reaches their
 * folder is asked for when it is delivered. A rule of the person's own still decides first.
 */
export function copyAllows(name, args, decision, { sandboxed }) {
  if (decision.behavior !== 'ask' || decision.matchedRule) return false;
  if (['Write', 'Edit', 'Word', 'Excel', 'PowerPoint', 'ApplyChanges'].includes(name)) return !decision.risk?.length;
  return name === 'Bash' && sandboxed && !networkRequest(name, args) && (!decision.risk?.length || confinedAllows(name, decision));
}

function denyMessage(toolName, mode, decision) {
  const name = canonicalToolName(toolName);
  const catLabel = CATEGORY_LABEL[decision?.category] || '此类';
  const hint = mode === 'accept_edits'
    ? 'accept_edits 自动放行写入类工具，但不会自动执行命令。要执行命令请切到 bypass，或在确认卡片里选"以后都允许"。'
    : mode === 'explore'
      ? 'explore 是只读模式（硬性契约）。要改文件请切到 accept_edits 或 bypass。'
      : mode === 'dont_ask'
        ? '当前为 dont_ask（无人值守）：只读操作放行，其余一律拒绝。如需写/执行请切到 default 或 bypass。'
        : '如需放行，请在确认卡片中选择"以后都允许"，或切换权限模式。';
  const why = decision?.reason ? `（${decision.reason}）` : '';
  return `权限策略拒绝：当前模式 "${mode}" 不允许${catLabel}工具 ${name}${why}。${hint}`;
}

/**
 * 被拦下时回给模型的话。
 * 关键是让模型分得清三种「不让做」：钩子拦的（用户写死的规则，别绕）、
 * 用户当场拒的（换个做法）、策略拦的（换权限模式）。混在一起它会反复重试。
 */
export function hookOrPolicyMessage(g, toolName, mode) {
  const name = canonicalToolName(toolName);
  if (g.hookDenied) {
    return `钩子（PreToolUse）拒绝了 ${name}：${g.hookDenied}\n这是用户配置的硬规则，不要重试同样的调用；请换一种做法，或向用户说明为什么需要它。`;
  }
  if (g.appBlocked) return g.appBlocked;
  if (g.noChannel) return NO_CHANNEL_MSG;
  if (g.userDenied && g.feedback) {
    return `用户拒绝执行 ${name}，并回复：「${g.feedback}」\n按用户的回复调整做法；不要重复提交同样的调用。`;
  }
  if (g.userDenied && name === 'Computer' && g.args?.target_app) {
    return `用户没有允许 Covey 使用「${g.args.target_app}」。不要再尝试操作这个应用；换一种做法，或问用户想怎么继续。`;
  }
  if (g.userDenied && networkRequest(name, g.args)) {
    return '用户没有允许这条命令使用网络。不要换个写法再次申请；不联网也能完成的部分继续做，其余的向用户说明需要什么。';
  }
  if (g.userDenied) {
    return `用户拒绝执行 ${name}。请换一种做法，或向用户说明为什么需要这个操作；不要重复提交同样的调用。`;
  }
  return denyMessage(toolName, mode, g.decision);
}

const NO_CHANNEL_MSG = '权限询问无法送达用户：当前运行没有交互通道（CLI 未接线或前端未连接）。已按拒绝处理。如在 CLI 里，请使用支持确认的交互模式或切换权限模式。';
