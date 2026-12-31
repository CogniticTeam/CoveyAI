// 危险命令 / 敏感路径识别（权限层用）
//
// decidePermission 原先只看"读/写/执行"三类：只读 bash 白名单里的
// `git branch`、`cat` 等会在 default 模式自动放行，于是
// `git branch -D main`、`cat ~/.ssh/id_rsa` 都能不经确认直接执行；
// 宽泛的放行规则（如 `git`、`rm`）也会把破坏性写法一并放过。
//
// 这里只做判定，不执行任何东西：
//  - sensitivePathReason(path)：路径是否指向凭证/密钥类位置；
//  - bashRisk(command)：命令是否破坏性、或引用了敏感路径；
//  - gitArgvIsReadOnly(argv)：`git <sub> ...` 是否真的只读（只读白名单用）。
// 判定宁可多问：误判只会多弹一张确认卡，漏判会直接执行。
import { homedir } from 'node:os';
import { posix } from 'node:path';

// ---------------------------------------------------------------- 敏感路径

/** 路径中出现这些目录段即视为敏感（凭证、密钥、云账号配置） */
const SENSITIVE_DIR_SEGMENTS = new Set([
  '.ssh', '.gnupg', '.aws', '.azure', '.kube', '.password-store', 'Keychains', '.1password'
]);

/** 相对家目录的敏感位置（目录或文件） */
const SENSITIVE_HOME_PATHS = [
  '.config/gh', '.config/gcloud', '.config/op', '.docker/config.json', '.tora', '.covey',
  '.codex/auth.json', '.claude/.credentials.json', 'Library/Application Support/Google/Chrome',
  'Library/Cookies'
];

/** 文件名本身就说明是凭证 */
const SENSITIVE_BASENAMES = new Set([
  '.netrc', '_netrc', '.npmrc', '.pypirc', '.git-credentials', '.pgpass', '.my.cnf',
  'credentials.json', 'master.key', 'shadow', 'gshadow', 'sudoers'
]);
const SSH_KEY_RE = /^id_(rsa|dsa|ecdsa|ed25519)(_sk)?(\.pub)?$/;
const KEY_FILE_RE = /\.(pem|key|p12|pfx|jks|keystore|ppk|kdbx|gpg|asc)$/i;
// .env / .env.local / .env.production 敏感；示例模板不算
const ENV_FILE_RE = /^\.env(\..+)?$/;
const ENV_TEMPLATE_RE = /^\.env\.(example|sample|template|dist|defaults)$/i;
const SYSTEM_SENSITIVE = ['/etc/shadow', '/etc/gshadow', '/etc/sudoers', '/etc/master.passwd', '/private/etc/master.passwd'];

function expandHome(p, home) {
  if (p === '~' || p.startsWith('~/')) return home + p.slice(1);
  const m = /^\$(?:\{HOME\}|HOME)(?=\/|$)/.exec(p);
  return m ? home + p.slice(m[0].length) : p;
}

/**
 * 判断路径是否敏感。返回原因字符串，不敏感返回 ''。
 * 只看路径字面（含 ~ / $HOME 展开），不碰文件系统。
 * @param {string} input
 * @param {{home?: string}} [opts]
 */
export function sensitivePathReason(input, { home = homedir() } = {}) {
  let p = String(input ?? '').trim();
  if (!p) return '';
  p = expandHome(p, home).replace(/\\/g, '/');
  const norm = posix.normalize(p);
  if (SYSTEM_SENSITIVE.some((s) => norm === s || norm.startsWith(s + '/'))) return `系统凭证文件 ${input}`;
  const segments = norm.split('/').filter(Boolean);
  if (segments.some((s) => SENSITIVE_DIR_SEGMENTS.has(s))) return `凭证/密钥目录 ${input}`;
  const h = posix.normalize(home.replace(/\\/g, '/')).replace(/\/+$/, '');
  if (norm === h + '/' || norm.startsWith(h + '/')) {
    const rel = norm.slice(h.length + 1);
    if (SENSITIVE_HOME_PATHS.some((s) => rel === s || rel.startsWith(s + '/'))) return `账号凭证配置 ${input}`;
    // ~/.xxx* 这类指向家目录隐藏文件的通配，无法静态确认目标
    if (/^\.[^/]*[*?[]/.test(rel)) return `家目录隐藏文件通配 ${input}`;
  }
  const base = segments[segments.length - 1] || '';
  if (SSH_KEY_RE.test(base)) return `SSH 私钥 ${input}`;
  if (SENSITIVE_BASENAMES.has(base)) return `凭证文件 ${input}`;
  if (ENV_FILE_RE.test(base) && !ENV_TEMPLATE_RE.test(base)) return `环境变量密钥文件 ${input}`;
  if (KEY_FILE_RE.test(base)) return `密钥/证书文件 ${input}`;
  return '';
}

// ---------------------------------------------------------------- 命令拆分

/** 粗略拆词：去引号，按空白和 shell 运算符切开。只用于风险识别，不用于执行。 */
function roughSegments(command) {
  const text = String(command ?? '');
  const segments = [];
  let cur = [], token = '', quote = null, started = false;
  const pushToken = () => { if (started) cur.push(token); token = ''; started = false; };
  const pushSegment = () => { pushToken(); if (cur.length) segments.push(cur); cur = []; };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === '\\' && quote === '"' && i + 1 < text.length) { token += text[++i]; }
      else token += ch;
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; started = true; continue; }
    if (ch === '\\' && i + 1 < text.length) { token += text[++i]; started = true; continue; }
    if (/[\s]/.test(ch)) { if (ch === '\n') pushSegment(); else pushToken(); continue; }
    if (/[;&|()`]/.test(ch)) { pushSegment(); continue; }
    if (ch === '<' || ch === '>') { pushToken(); continue; }
    token += ch; started = true;
  }
  pushSegment();
  return segments;
}

// 只是换个方式启动后面那条命令的包装，以及它们带值的选项（`nice -n 10 rm`、`xargs -I {} rm`）
const WRAPPERS = new Map([
  ['env', /^-[uCPS]$|^--(?:unset|chdir)$/], ['command', null], ['nohup', null], ['time', /^-[fo]$/], ['exec', /^-a$/], ['builtin', null],
  ['nice', /^-n$|^--adjustment$/], ['caffeinate', /^-[tw]$/], ['xargs', /^-[aEILnPRSsd]$|^--(?:max-args|max-procs|replace|delimiter|arg-file)$/],
  ['timeout', /^-[ks]$|^--(?:signal|kill-after)$/], ['gtimeout', /^-[ks]$/], ['stdbuf', /^-[ioe]$/], ['setsid', null], ['ionice', /^-[cnp]$/],
  ['watch', /^-[n]$|^--interval$/], ['arch', null], ['noglob', null], ['nocorrect', null],
]);
const SHELL_KEYWORDS = new Set(['then', 'do', 'else', 'elif', 'if', 'while', 'until', '!', '{', '}', 'time', 'coproc']);

/** 去掉前缀赋值、shell 关键字和 env/timeout/xargs 等包装，返回真正执行的 argv */
function unwrap(argv) {
  let i = 0;
  while (i < argv.length) {
    const t = argv[i], name = t.replace(/^.*\//, '');
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t) || SHELL_KEYWORDS.has(t)) { i++; continue; }
    if (!WRAPPERS.has(name)) break;
    const takesValue = WRAPPERS.get(name);
    i++;
    while (i < argv.length && argv[i].startsWith('-') && argv[i] !== '-') i += takesValue?.test(argv[i]) ? 2 : 1;
    if (/timeout$/.test(name)) i++; // 时长
  }
  return argv.slice(i).map((t, idx) => (idx === 0 ? t.replace(/^.*\//, '') : t));
}

const SHELL_INTERPRETERS = new Set(['sh', 'bash', 'zsh', 'fish', 'dash', 'ksh']);
const MAX_NESTING = 4;

/** `bash -c "…"`、`eval "…"`、`env -S "…"` 里真正要执行的命令文本，逐层取出。 */
export function nestedScripts(command, depth = 0) {
  if (depth >= MAX_NESTING) return [];
  const inner = [];
  for (const raw of roughSegments(command)) {
    const split = raw.findIndex((t) => t === '-S' || t === '--split-string');
    if (split > 0 && raw.slice(0, split).some((t) => /(?:^|\/)env$/.test(t)) && raw[split + 1]) inner.push(raw[split + 1]);
    const [head, ...args] = unwrap(raw);
    if (SHELL_INTERPRETERS.has(head)) {
      const at = args.findIndex((t) => /^-[A-Za-z]*c[A-Za-z]*$/.test(t));
      if (at >= 0 && args[at + 1]) inner.push(args[at + 1]);
    } else if (head === 'eval') inner.push(args.join(' '));
  }
  return inner.flatMap((text) => [text, ...nestedScripts(text, depth + 1)]);
}

// ---------------------------------------------------------------- git

const GIT_GLOBAL_OPTS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace']);

/** 跳过 git 的全局选项，返回 [子命令, ...参数] */
function gitSub(argv) {
  let i = 1;
  while (i < argv.length && argv[i].startsWith('-')) {
    if (GIT_GLOBAL_OPTS_WITH_VALUE.has(argv[i])) i += 2; else i++;
  }
  return argv.slice(i);
}

const BRANCH_LIST_FLAGS = new Set([
  '-a', '--all', '-r', '--remotes', '-l', '--list', '-v', '-vv', '--verbose', '--show-current',
  '--color', '--no-color', '--column', '--no-column', '-i', '--ignore-case', '--omit-empty'
]);
const BRANCH_LIST_VALUE_FLAGS = new Set(['--contains', '--no-contains', '--merged', '--no-merged', '--points-at', '--sort', '--format']);

/** `git branch` 只在纯列出时只读；带分支名即创建，带 -d/-D/-m/-f 等即改写。 */
function branchIsList(args) {
  let listing = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (BRANCH_LIST_FLAGS.has(a) || /^--(color|column|sort|format|abbrev)=/.test(a) || /^--(no-)?(contains|merged|points-at)=/.test(a)) {
      if (a === '-l' || a === '--list') listing = true;
      continue;
    }
    if (BRANCH_LIST_VALUE_FLAGS.has(a)) { i++; continue; }
    if (a.startsWith('-')) return false;
    // `git branch --list <pattern>` 的模式是只读；否则位置参数是要创建的分支名
    if (!listing) return false;
  }
  return true;
}

function tagIsList(args) {
  let listing = false;
  for (const a of args) {
    if (['-l', '--list', '-n', '--column', '--no-column'].includes(a) || /^-n\d+$/.test(a) ||
        /^--(sort|format|contains|no-contains|merged|no-merged|points-at|column)=/.test(a)) {
      if (a === '-l' || a === '--list') listing = true;
      continue;
    }
    if (a.startsWith('-')) return false;
    if (!listing) return false;
  }
  return true;
}

/** git 输出写文件、或借选项执行外部程序的参数 */
const GIT_UNSAFE_OPT_RE = /^(--output(=|$)|-o$|--open-files-in-pager|-O|--ext-diff$|--textconv$|--exec(=|$)|--upload-pack|--receive-pack)/;

/**
 * `git ...` 是否只读（只读白名单用）。branch/tag/stash/remote 等按参数细分。
 * @param {string[]} argv 以 'git' 开头的 argv
 */
export function gitArgvIsReadOnly(argv) {
  if (argv[1] && argv[1].startsWith('-')) return false; // -c / -C 等全局选项可改变行为，交给确认卡
  const [sub, ...args] = gitSub(argv);
  if (args.some((a) => GIT_UNSAFE_OPT_RE.test(a))) return false;
  switch (sub) {
    case 'status': case 'diff': case 'log': case 'show': case 'rev-parse': case 'blame':
    case 'ls-files': case 'describe': case 'shortlog': case 'grep':
      return true;
    case 'branch': return branchIsList(args);
    case 'tag': return tagIsList(args);
    case 'stash': return args[0] === 'list' || args[0] === 'show';
    case 'remote': return args.every((a) => a === '-v' || a === '--verbose') ||
      args[0] === 'get-url' || args[0] === 'show';
    default: return false;
  }
}

/** 这些设置的值会被 Git 当作命令执行 */
const GIT_EXEC_KEY = /^(?:alias\..+|core\.(?:sshcommand|pager|editor|hookspath|fsmonitor|askpass|gitproxy)|include(?:if\..+)?\.path|[^=\s]*\.(?:command|cmd|textconv|clean|smudge|process|helper|driver|program|uploadpack|receivepack))(?:=|$)/i;

/** git 的破坏性写法：删除/强制改写分支、丢弃工作区、强推、删远端等。argv 以 'git' 开头。 */
export function gitDangerReason(argv) {
  const [sub, ...args] = gitSub(argv);
  const options = argv.slice(1, argv.length - args.length - 1);
  if (options.some((a, i) => (options[i - 1] === '-c' || a.startsWith('--config-env')) && /^(?:alias\.[^=]+=!|core\.(?:sshcommand|pager|editor|hookspath|fsmonitor)=|[^=]*\.(?:command|cmd|textconv|clean|smudge|process|helper)=)/i.test(a))) return '通过 Git 配置执行命令';
  const has = (...flags) => args.some((a) => flags.includes(a) || flags.some((f) => f.startsWith('--') && a.startsWith(f + '=')));
  const shortHas = (letter) => args.some((a) => /^-[A-Za-z]+$/.test(a) && a.includes(letter));
  switch (sub) {
    case 'branch':
      if (has('-d', '-D', '--delete') || shortHas('D') || shortHas('d')) return '删除分支';
      if (has('-M', '-C', '-f', '--force') || shortHas('M') || shortHas('f')) return '强制改写分支';
      return '';
    case 'tag': return has('-d', '--delete', '-f', '--force') ? '删除或覆盖标签' : '';
    case 'push':
      if (has('-f', '--force', '--force-with-lease', '--force-if-includes', '--mirror', '--prune') || args.some((a) => /^\+/.test(a))) return '强制推送';
      if (has('-d', '--delete') || args.some((a) => /^:[^:]/.test(a))) return '删除远端分支';
      return '推送到远端';
    case 'reset': return has('--hard', '--merge', '--keep') ? '丢弃未提交的改动' : '';
    case 'clean': return (has('-f', '--force') || shortHas('f')) ? '删除未跟踪文件' : '';
    case 'checkout':
      return (args.includes('--') || args.includes('.') || has('-f', '--force') || shortHas('f') || has('-B')) ? '覆盖工作区文件' : '';
    case 'restore': return '覆盖工作区文件';
    case 'switch': return has('-f', '--force', '--discard-changes', '-C', '--force-create') ? '强制切换并丢弃改动' : '';
    case 'stash': return ['drop', 'clear'].includes(args[0]) ? '删除暂存' : '';
    case 'rebase': case 'filter-branch': case 'filter-repo': return '改写提交历史';
    case 'commit': return has('--amend') ? '改写提交历史' : '';
    case 'reflog': return ['expire', 'delete'].includes(args[0]) ? '删除 reflog' : '';
    case 'gc': return args.some((a) => a.startsWith('--prune')) ? '清理不可达对象' : '';
    case 'prune': return '清理不可达对象';
    case 'update-ref': return has('-d') ? '删除引用' : '';
    case 'worktree': return ['remove', 'prune'].includes(args[0]) ? '删除工作树' : '';
    case 'remote': return ['remove', 'rm', 'set-url', 'prune'].includes(args[0]) ? '修改远端配置' : '';
    case 'config': if (!args.some((a) => a.startsWith('--get') || a === '--list' || a === '-l') && args.some((a) => GIT_EXEC_KEY.test(a))) return '通过 Git 配置执行命令';
      return args.some((a) => /^(--global|--system)$/.test(a)) && !args.some((a) => a.startsWith('--get') || a === '--list' || a === '-l') ? '修改全局 Git 配置' : '';
    default: return '';
  }
}

// ---------------------------------------------------------------- 通用危险命令

const ALWAYS_DANGEROUS = new Map([
  ['sudo', '以管理员权限执行'], ['su', '切换用户'], ['doas', '以管理员权限执行'],
  ['mkfs', '格式化磁盘'], ['fdisk', '修改磁盘分区'], ['diskutil', '修改磁盘'], ['shred', '不可恢复地删除文件'],
  ['shutdown', '关机/重启'], ['reboot', '关机/重启'], ['halt', '关机/重启'], ['poweroff', '关机/重启'],
  ['killall', '批量结束进程'], ['pkill', '批量结束进程'], ['crontab', '修改定时任务'],
  ['visudo', '修改 sudo 配置'], ['passwd', '修改密码'], ['csrutil', '修改系统完整性保护'],
  ['spctl', '修改系统安全策略'], ['tccutil', '重置系统隐私授权'], ['nvram', '修改固件变量'],
  ['srm', '不可恢复地删除文件'], ['wipefs', '清除磁盘签名']
]);

const INLINE_CODE = new Map([
  ['python', /^-c$/], ['python3', /^-c$/], ['node', /^(?:-e|-p|-pe|--eval|--print)$/], ['bun', /^(?:-e|--eval)$/], ['deno', /^eval$/],
  ['perl', /^-[A-Za-z]*[eE]$/], ['ruby', /^-[A-Za-z]*e$/], ['php', /^-r$/],
]);
/** 内联脚本里删除文件或再启动命令的写法。脚本本身无法逐句判断，出现这些就先问。 */
const INLINE_DANGER = /\brmtree\b|\bos\.(?:remove|unlink|rmdir|removedirs|system|popen|exec\w*|spawn\w*)\b|\bsubprocess\b|\.unlink\(|\b(?:rm|unlink|rmdir)(?:Sync)?\s*\(|\bchild_process\b|\bexecSync\b|\bunlink\b|\bFile\.delete\b|\bFileUtils\.rm|\bDir\.rmdir\b|\bDeno\.(?:remove|Command)\b|\bsystem\s*\(/;
const NETWORK_FETCHERS = new Set(['curl', 'wget']);

function genericDangerReason(argv, segmentIndex, segments) {
  const [head, ...args] = argv;
  if (!head) return '';
  if (/^mkfs(\.|$)/.test(head)) return '格式化磁盘';
  if (ALWAYS_DANGEROUS.has(head)) return ALWAYS_DANGEROUS.get(head);
  const shortFlag = (letter) => args.some((a) => /^-[A-Za-z]+$/.test(a) && a.includes(letter));
  const inline = INLINE_CODE.get(head);
  if (inline) {
    const at = args.findIndex((a) => inline.test(a));
    if (at >= 0 && INLINE_DANGER.test(args.slice(at + 1).join(' '))) return '内联脚本删除文件或执行命令';
  }
  switch (head) {
    case 'rsync': return args.some((a) => /^--(?:delete|remove-source-files)/.test(a)) ? '同步时删除文件' : '';
    case 'rm': case 'rmdir': case 'unlink': case 'trash':
      if (shortFlag('r') || shortFlag('R') || shortFlag('f') || args.includes('--recursive') || args.includes('--force')) return '递归或强制删除文件';
      return '删除文件';
    case 'dd': return args.some((a) => a.startsWith('of=')) ? '直接写入设备或文件' : '';
    case 'chmod': case 'chown': case 'chgrp': case 'chflags':
      return (shortFlag('R') || args.includes('--recursive') || args.some((a) => /^0?777$|^a\+rwx$/.test(a))) ? '大范围修改文件权限' : '';
    case 'find':
      return args.some((a) => ['-delete', '-exec', '-execdir', '-ok', '-okdir'].includes(a)) ? '批量删除或执行' : '';
    case 'truncate': return '清空文件内容';
    case 'kill': return args.includes('-1') ? '结束全部进程' : '';
    case 'launchctl': return ['unload', 'remove', 'bootout', 'disable'].includes(args[0]) ? '停用系统服务' : '';
    case 'systemctl': return ['stop', 'disable', 'mask', 'kill'].includes(args[0]) ? '停用系统服务' : '';
    case 'security':
      return /^(find-(generic|internet)-password|dump-keychain|export|delete-)/.test(args[0] || '') ? '读取或修改钥匙串凭证' : '';
    case 'defaults': return args[0] === 'delete' ? '删除系统偏好设置' : '';
    case 'npm': case 'pnpm': case 'yarn':
      return args[0] === 'publish' || args[0] === 'unpublish' ? '发布或撤销 npm 包' : '';
    case 'gh':
      return /^(repo|release)$/.test(args[0] || '') && /^(delete|archive)$/.test(args[1] || '') ? '删除远端仓库或发布' : '';
    default: break;
  }
  // curl ... | sh：下载即执行
  if (SHELL_INTERPRETERS.has(head) && segmentIndex > 0 && NETWORK_FETCHERS.has(segments[segmentIndex - 1]?.[0])) return '下载后直接执行脚本';
  // ... | sh：执行的内容不在命令里，看不出要做什么
  if (SHELL_INTERPRETERS.has(head) && segmentIndex > 0 && args.every((a) => /^-[sxeul]+$/.test(a))) return '执行管道传入的命令';
  return '';
}

/**
 * 命令风险评估。
 * @param {string} command
 * @param {{home?: string}} [opts]
 * @returns {{dangerous: boolean, sensitive: boolean, reasons: string[]}}
 */
export function bashRisk(command, opts = {}) {
  const reasons = [];
  let dangerous = false, sensitive = false;
  const segments = roughSegments(command).map(unwrap);
  const raw = String(command ?? '');
  if (/(^|[^0-9&])>\s*\/dev\/(r?disk|sd|nvme|hd)/.test(raw)) { dangerous = true; reasons.push('直接写入磁盘设备'); }
  if (/(?:^|[\s;&|(])(?:(?:ba|z|da|k)?sh|source|\.)\s+<\(\s*(?:curl|wget)\b/.test(raw)) { dangerous = true; reasons.push('下载后直接执行脚本'); }
  if (/:\(\)\s*\{\s*:\|:&\s*\};:/.test(raw)) { dangerous = true; reasons.push('fork 炸弹'); }
  segments.forEach((argv, idx) => {
    const r = argv[0] === 'git' ? gitDangerReason(argv) : genericDangerReason(argv, idx, segments);
    if (r) { dangerous = true; if (!reasons.includes(r)) reasons.push(r); }
    for (const t of argv) {
      const candidates = t.includes('=') ? [t, t.slice(t.indexOf('=') + 1)] : [t];
      for (const c of candidates) {
        const why = sensitivePathReason(c, opts);
        if (why) { sensitive = true; const msg = `访问${why}`; if (!reasons.includes(msg)) reasons.push(msg); }
      }
    }
  });
  // `bash -c "rm -rf x"` 与直接写 `rm -rf x` 是同一件事
  if (!opts.nested) for (const text of nestedScripts(raw)) {
    const inner = bashRisk(text, { ...opts, nested: true });
    dangerous ||= inner.dangerous; sensitive ||= inner.sensitive;
    for (const r of inner.reasons) if (!reasons.includes(r)) reasons.push(r);
  }
  return { dangerous, sensitive, reasons };
}

/** Whether a command, once allowed, needs the places where credentials live. */
export function opensCredentials(command) {
  const risk = bashRisk(command);
  return risk.sensitive || risk.reasons.includes('读取或修改钥匙串凭证');
}

/** Every absolute path a command names, nested scripts included. A pattern counts as the folder it looks in. */
export function commandPaths(command, { home = homedir() } = {}) {
  const found = new Set();
  for (const text of [String(command ?? ''), ...nestedScripts(command)]) {
    for (const raw of roughSegments(text).flat()) {
      for (const token of raw.includes('=') ? [raw, raw.slice(raw.indexOf('=') + 1)] : [raw]) {
        const path = expandHome(token.replace(/^(?:file:\/\/|@)/, ''), home);
        if (!path.startsWith('/')) continue;
        const parts = posix.normalize(path).split('/'), pattern = parts.findIndex((part) => /[*?[{]/.test(part));
        found.add((pattern < 0 ? parts : parts.slice(0, pattern)).join('/').replace(/(.)\/+$/, '$1') || '/');
      }
    }
  }
  return [...found];
}

/** 一条放行规则的内容本身是否就是危险/敏感命令（用户明确批准过这类写法） */
export function isRiskyBash(command, opts) {
  const r = bashRisk(command, opts);
  return r.dangerous || r.sensitive;
}
