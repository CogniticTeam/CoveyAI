// Bash 工具的进程级边界。文件工具的路径检查拦不住 shell 内的重定向、
// 子进程和脚本；因此默认权限模式用系统沙箱限制写入根，显式 bypass 才不套。
import { execFileSync } from 'node:child_process';
import { accessSync, constants, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { TORA_DIR } from '../config.js';
import { commandPaths } from '../command-risk.js';
import { isInside, realpathAllowMissing } from '../security.js';

const quote = (value) => JSON.stringify(value);

// Where sign-ins and private keys live. command-risk.js asks before a command that names one of these; this list
// stops the ones that do not name them: scripts, globs, build steps, installed packages.
const CREDENTIAL_PATHS = [
  '.ssh', '.gnupg', '.aws', '.azure', '.kube', '.password-store', '.1password', '.config/gcloud', '.config/gh', '.config/op', '.docker/config.json',
  '.netrc', '.git-credentials', '.pgpass', '.my.cnf', '.pypirc', '.codex/auth.json', '.claude/.credentials.json', 'Library/Keychains', 'Library/Cookies',
  '.cargo/credentials', '.cargo/credentials.toml', '.gem/credentials', '.config/hub', '.terraform.d/credentials.tfrc.json', '.vault-token', '.zsh_history', '.zsh_sessions', '.bash_history',
  'Library/Application Support/Google/Chrome', 'Library/Application Support/Microsoft Edge', 'Library/Application Support/BraveSoftware', 'Library/Application Support/Firefox',
  'Library/Application Support/Covey', 'Library/Application Support/Tora', 'Library/Application Support/CoCode', 'Library/Application Support/@cocode', 'Library/Group Containers/2BUA8C4S2C.com.1password',
];
export const credentialPaths = (home = homedir()) => [...CREDENTIAL_PATHS.map((path) => realpathAllowMissing(join(home, path))), realpathAllowMissing(TORA_DIR)];

// The person's own files. A command reaches the project it works in, not everything else that happens to lie beside it.
// One that names a place in here needs an OK, and then reads that place only (personalPaths below).
export const PERSONAL_PATHS = [
  'Desktop', 'Documents', 'Downloads', 'Pictures', 'Movies', 'Music', 'Public', '.Trash',
  'Library/Mail', 'Library/Messages', 'Library/Calendars', 'Library/Reminders', 'Library/Safari', 'Library/Mobile Documents', 'Library/CloudStorage',
  'Library/Containers', 'Library/Group Containers', 'Library/Application Support/AddressBook', 'Library/Application Support/CallHistoryDB',
];
// What the system or the next terminal runs by itself. Matters when the chosen folder is the home folder: a command that
// writes here would run outside the sandbox later. The file tools can still edit them, with the usual confirmation.
const STARTUP_PATHS = [
  '.zshrc', '.zshenv', '.zprofile', '.zlogin', '.zlogout', '.profile', '.bashrc', '.bash_profile', '.bash_login', '.gitconfig', '.config/git', '.config/fish',
  '.ssh', '.npmrc', 'Library/LaunchAgents', 'Library/Application Scripts', 'Library/Services',
];

const personalCache = new Map();
function personalRoots(home) {
  if (!personalCache.has(home)) personalCache.set(home, PERSONAL_PATHS.map((path) => realpathAllowMissing(join(home, path))));
  return personalCache.get(home);
}

const textOf = (path) => { try { return readFileSync(path, 'utf8').trim(); } catch { return ''; } };

/**
 * The repository a folder belongs to: a package in a monorepo needs the files above it, a linked worktree needs the main
 * checkout. Found by looking at the files, without running Git. A repository that holds a whole personal folder
 * (~/Documents under version control) does not count.
 */
export function projectFolders(cwd, home = homedir()) {
  const top = realpathAllowMissing(home), personal = personalRoots(home), found = [];
  const tooWide = (path) => isInside(top, path) || personal.some((root) => isInside(root, path));
  for (let dir = realpathAllowMissing(cwd); ; dir = dirname(dir)) {
    if (tooWide(dir) || dirname(dir) === dir) return found;
    const git = join(dir, '.git');
    if (!existsSync(git)) continue;
    found.push(dir);
    if (statSync(git).isDirectory()) return found;
    const own = resolve(dir, /^gitdir: (.+)$/m.exec(textOf(git))?.[1] ?? '.git');
    // Only a real worktree of that repository: the link has to lead both ways, or a file in the project could open any folder.
    const back = textOf(join(own, 'gitdir')), common = textOf(join(own, 'commondir'));
    // A submodule: its data lies in the repository above.
    if (!common || !back || realpathAllowMissing(resolve(own, back)) !== realpathAllowMissing(git)) continue;
    const shared = realpathAllowMissing(resolve(own, common)), main = dirname(shared);
    if (!tooWide(shared)) found.push(shared.endsWith('/.git') && !tooWide(main) ? main : shared);
    return found;
  }
}

/** What a program named by its path needs to read: the package around a file, or the folder itself. */
export function programFolders(path, home = homedir()) {
  const start = realpathAllowMissing(path), top = realpathAllowMissing(home), personal = personalRoots(home);
  const tooWide = (dir) => isInside(top, dir) || personal.some((root) => isInside(root, dir));
  for (let dir = start; !tooWide(dir) && dirname(dir) !== dir; dir = dirname(dir)) {
    if (['package.json', 'pyproject.toml', 'pyvenv.cfg'].some((name) => existsSync(join(dir, name)))) return [start, dir];
  }
  return [start];
}

/** Places among the person's own files that a command names and the project does not already cover. */
export function personalPaths(command, { cwd, roots = [], home = homedir() } = {}) {
  const personal = personalRoots(home), open = [...roots.map(realpathAllowMissing), ...(cwd ? projectFolders(cwd, home) : [])];
  const named = commandPaths(command, { home }).map(realpathAllowMissing)
    .filter((path) => personal.some((root) => isInside(path, root)) && !open.some((root) => isInside(path, root)));
  return [...new Set(named)];
}

export function sandboxOptionsForContext(ctx) {
  return {
    enabled: !!ctx?.permissionMode && ctx.permissionMode !== 'bypass' && ctx.shellSandbox !== false,
    roots: ctx?.sandboxRoots,
    readable: ctx?.shellReadable,
    networkAccess: ctx?.shellNetworkAccess === true,
    network: ctx?.commandNetwork ?? null,
    credentialAccess: ctx?.credentialAccess === true,
    personalAccess: ctx?.personalAccess ?? []
  };
}

// Three everyday commands do not work as expected inside the macOS sandbox. Without this,
// `mktemp` fails, `ps` cannot start, and `kill -0` reports a running process as gone, which
// has led to a live lock being deleted. Nothing here widens what the sandbox allows.
export const SANDBOX_PREAMBLE = [
  'unalias mktemp kill ps 2>/dev/null || true',
  'mktemp() { local d="" p=tmp; while [ $# -gt 0 ]; do case "$1" in -d) d=-d;; -q) ;; -t) p="$2"; shift;; -*) command mktemp $d "$@"; return;; *) command mktemp $d "$1"; return;; esac; shift; done; command mktemp $d "$TMPDIR/$p.XXXXXXXXXX"; }',
  'kill() { if [ "$1" = -0 ]; then local e; e=$(builtin kill "$@" 2>&1) && return 0; case "$e" in *"not permitted"*) return 0;; esac; printf "%s\\n" "$e" >&2; return 1; fi; builtin kill "$@"; }',
  'ps() { echo "ps 在沙箱内不可用，这不代表进程不存在。用 kill -0 <进程号> 判断进程是否在运行，用 pgrep 或 lsof 查找进程。" >&2; return 127; }',
].join('\n') + '\n';

export function shellSandboxKey(cwd, sandbox = {}) {
  if (!sandbox.enabled) return `${cwd}\0unrestricted`;
  const roots = [...new Set((sandbox.roots?.length ? sandbox.roots : [cwd]).map(realpathAllowMissing))].sort();
  return `${cwd}\0sandbox\0${sandbox.networkAccess !== false}\0${sandbox.network ?? ''}\0${sandbox.credentialAccess === true}\0${(sandbox.personalAccess ?? []).join('\0')}\0\0${roots.join('\0')}`;
}

// Clipboard, controlling or opening other apps, screen recording.
const OUTSIDE_SERVICES = [
  'com.apple.pasteboard.1', 'com.apple.pboard', 'com.apple.coreservices.appleevents', 'com.apple.coreservices.launchservicesd',
  'com.apple.coreservices.quarantine-resolver', 'com.apple.lsd.open', 'com.apple.replayd',
  // `open` reports an error without the services above, yet the app it named was started through this one.
  'com.apple.runningboard',
];
// The keychain answers through these, whatever the file rules say. Certificate checks use trustd and are not affected.
const KEYCHAIN_SERVICES = ['com.apple.SecurityServer', 'com.apple.securityd', 'com.apple.securityd.xpc', 'com.apple.secd'];

// ---------------------------------------------------------------- the network for one approved command
//
// The network is off. A command the person approved gets one of two openings, and nothing else about its sandbox changes:
//   · local:    servers on this computer and TCP connections to them. Ports that other programs already listen on stay
//               closed: one of them may be a proxy, which would lead to the internet. The rules cannot tell which of this
//               computer's addresses a server uses, so one that listens on all of them is open to the local network too.
//   · internet: every address, this computer's included.
// Neither opens sockets that are files, except in the command's own temporary folder: behind those are the SSH agent
// and Docker, which act with the person's keys and rights.

/** Whether "local" is kept apart from the internet here. On Linux a command has its own closed network or the whole one. */
export const localNetworkEnforced = () => process.platform === 'darwin';

/** Ports of this computer on which a program outside `ownGroups` (process groups of Covey's own commands) listens. */
export function occupiedPorts(ownGroups = []) {
  const read = (file, args) => execFileSync(file, args, { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
  const ports = new Set(read('/usr/sbin/netstat', ['-an', '-p', 'tcp']).split('\n').filter((line) => /\bLISTEN\b/.test(line))
    .map((line) => Number(/\.(\d+)$/.exec(line.trim().split(/\s+/)[3] ?? '')?.[1])).filter(Boolean));
  if (ports.size && ownGroups.length) {
    let own = '';
    try { own = read('/usr/sbin/lsof', ['-nP', '-a', '-g', ownGroups.join(','), '-iTCP', '-sTCP:LISTEN', '-Fn']); } catch { /* none of them listens */ }
    for (const [, port] of own.matchAll(/^n.*:(\d+)$/gm)) ports.delete(Number(port));
  }
  return [...ports].sort((a, b) => a - b);
}

function networkRules(network, scratch) {
  if (!network) return [];
  const ownSockets = [`(allow network-bind network-inbound (local unix-socket (subpath ${quote(scratch)})))`, `(allow network-outbound (remote unix-socket (subpath ${quote(scratch)})))`];
  return network === 'local'
    ? ['(allow network-bind network-inbound (local ip "localhost:*"))', '(allow network-outbound (remote tcp "localhost:*"))', ...ownSockets]
    : ['(allow network-bind network-inbound (local ip "*:*"))', '(allow network-outbound (remote ip "*:*"))',
      '(allow network-outbound (literal "/private/var/run/mDNSResponder"))', '(allow system-socket)', ...ownSockets];
}

const guardedFiles = (cwd, roots, git) => [...new Set([cwd, ...roots].map(realpathAllowMissing))]
  .flatMap((root) => (git ? ['.tora'] : ['.git', '.tora']).map((name) => join(root, name)));

export function macosShellProfile({ roots, scratch, networkAccess = true, cwd, allowGitMetadata = false, protectedPaths = [], stillProtected = [], startup = [], readable = [], keychain = false, network = null, closedPorts = [] }) {
  const writable = [...new Set([...roots, scratch].map(realpathAllowMissing))];
  return [
    '(version 1)', '(deny default)',
    '(allow process-exec)', '(allow process-fork)',
    '(allow signal (target same-sandbox))',
    '(allow process-info* (target same-sandbox))',
    '(allow file-read*)',
    // Later rules win, so a project that itself lies in one of these folders stays readable.
    ...protectedPaths.map((path) => `(deny file-read-data (subpath ${quote(path)}))`),
    ...(protectedPaths.length ? [...writable, ...readable.map(realpathAllowMissing)].map((root) => `(allow file-read-data (subpath ${quote(root)}))`) : []),
    ...stillProtected.map((path) => `(deny file-read-data (subpath ${quote(path)}))`),
    '(allow file-write-data (path "/dev/null"))',
    // Services that would act or read outside the sandbox on a command's behalf.
    '(allow mach-lookup)', '(allow mach-host*)',
    `(deny mach-lookup ${[...OUTSIDE_SERVICES, ...(keychain ? [] : KEYCHAIN_SERVICES)].map((name) => `(global-name ${quote(name)})`).join(' ')})`,
    '(allow sysctl-read)', '(allow iokit-open)',
    ...(networkAccess ? ['(allow network*)'] : networkRules(network, realpathAllowMissing(scratch))),
    ...writable.map((root) => `(allow file-write* (subpath ${quote(root)}))`),
    // 工作树元数据和项目本地配置只有专用 Git/设置路径可以更改。
    ...startup.map((path) => `(deny file-write* (subpath ${quote(path)}))`),
    // Of every writable folder, not only the current one: `cd` moves the shell, not the project.
    ...guardedFiles(cwd, roots, allowGitMetadata).flatMap((target) => {
      return [`(deny file-write* (literal ${quote(target)}))`, `(deny file-write* (subpath ${quote(target)}))`];
    }),
    // One rule, and the last one: with other network rules after it, macOS let some of these connections through.
    ...(closedPorts.length ? [`(deny network-outbound ${closedPorts.map((port) => `(remote tcp "localhost:${port}")`).join(' ')})`] : [])
  ].join('\n');
}

function linuxBubblewrap() {
  for (const candidate of ['/usr/bin/bwrap', '/bin/bwrap', '/usr/local/bin/bwrap']) {
    try { accessSync(candidate, constants.X_OK); return candidate; } catch { /* try next */ }
  }
  return null;
}

export const sandboxAvailable = () => process.platform === 'darwin' ? existsSync('/usr/bin/sandbox-exec') : process.platform === 'linux' && !!linuxBubblewrap();

/** 返回 shell 的启动包装及临时目录；不可执行沙箱时抛错，绝不静默降级。 */
export function prepareShellSandbox(cwd, sandbox = {}) {
  if (!sandbox.enabled) return { executable: null, args: [], env: {}, cleanup: () => {} };
  const scratch = realpathAllowMissing(mkdtempSync(join(sandbox.scratchParent || tmpdir(), 'tora-shell-')));
  const roots = sandbox.readOnly ? [] : [...new Set((sandbox.roots?.length ? sandbox.roots : [cwd]).map(realpathAllowMissing))];
  // `offline` is the standing setting: a command approved for the network still does not see npm's settings and their token.
  const home = sandbox.home ?? homedir(), offline = sandbox.networkAccess === false;
  // An OK for a credential opens the credentials, not the person's other files.
  const credentials = [...(sandbox.credentialAccess ? [] : credentialPaths(home)),
    // npm needs its settings only to reach a registry, and they hold the token for it.
    ...(offline && !sandbox.credentialAccess ? [realpathAllowMissing(join(home, '.npmrc'))] : [])];
  const protectedPaths = [...credentials, ...personalRoots(home)];
  const readable = [...(sandbox.readable ?? []), ...(sandbox.personalAccess ?? []), ...projectFolders(sandbox.roots?.[0] ?? cwd, home)];
  // Choosing the home folder as the project opens the files in it, not the credentials.
  const opened = [...roots, ...readable.map(realpathAllowMissing)];
  const stillProtected = credentials.filter((path) => opened.some((root) => path !== root && isInside(path, root)));
  const startup = STARTUP_PATHS.map((path) => realpathAllowMissing(join(home, path))).filter((path) => roots.some((root) => path !== root && isInside(path, root)));
  const cleanup = () => rmSync(scratch, { recursive: true, force: true });
  const env = {
    TMPDIR: scratch,
    TMP: scratch,
    TMPPREFIX: join(scratch, 'zsh'), // zsh keeps here-documents outside TMPDIR unless told otherwise
    npm_config_cache: join(scratch, 'npm-cache'),
    ...(offline && !sandbox.credentialAccess ? { npm_config_userconfig: join(scratch, 'npmrc') } : {}),
    PIP_CACHE_DIR: join(scratch, 'pip-cache'),
    XDG_CACHE_HOME: join(scratch, 'cache')
  };
  try {
    if (process.platform === 'darwin') {
      if (!existsSync('/usr/bin/sandbox-exec')) throw new Error('macOS Seatbelt 不可用');
      return {
        executable: '/usr/bin/sandbox-exec',
        args: ['-p', macosShellProfile({ roots, scratch, networkAccess: sandbox.networkAccess !== false, cwd, allowGitMetadata: sandbox.allowGitMetadata === true, protectedPaths, stillProtected, startup, readable, keychain: sandbox.credentialAccess === true,
          network: sandbox.network, closedPorts: offline && sandbox.network === 'local' ? occupiedPorts(sandbox.ownGroups) : [] })],
        env, cleanup
      };
    }
    if (process.platform === 'linux') {
      const executable = linuxBubblewrap();
      if (!executable) throw new Error('缺少 bwrap，无法隔离 Bash 子进程');
      const hide = (paths) => paths.filter(existsSync).flatMap((path) => statSync(path).isDirectory() ? ['--tmpfs', path] : ['--ro-bind', '/dev/null', path]);
      const args = ['--die-with-parent', '--ro-bind', '/', '/', '--dev-bind', '/dev', '/dev', '--proc', '/proc',
        ...hide(protectedPaths),
        // A program that lies in a folder hidden above (a plugin's server in Covey's data) must stay readable, as on macOS.
        ...readable.map(realpathAllowMissing).filter(existsSync).flatMap((path) => ['--ro-bind', path, path]),
        ...roots.flatMap((root) => ['--bind', root, root]), ...startup.filter(existsSync).flatMap((path) => ['--ro-bind', path, path]), ...hide(stillProtected), '--bind', scratch, scratch, '--chdir', cwd];
      if (offline && !sandbox.network) args.push('--unshare-net');
      for (const target of guardedFiles(cwd, roots, sandbox.allowGitMetadata)) {
        if (existsSync(target)) args.push('--ro-bind', target, target);
      }
      return { executable, args: [...args, '--'], env, cleanup };
    }
    throw new Error(`当前平台 ${process.platform} 尚无 Bash 进程沙箱；请在确认风险后使用 bypass 模式`);
  } catch (error) {
    cleanup();
    throw error;
  }
}
