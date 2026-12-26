// Bash 工具的进程级边界。文件工具的路径检查拦不住 shell 内的重定向、
// 子进程和脚本；因此默认权限模式用系统沙箱限制写入根，显式 bypass 才不套。
import { accessSync, constants, existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import { TORA_DIR } from '../config.js';
import { realpathAllowMissing } from '../security.js';

const quote = (value) => JSON.stringify(value);

// Where sign-ins and private keys live. command-risk.js asks before a command that names one of these; this list
// stops the ones that do not name them: scripts, globs, build steps, installed packages.
const CREDENTIAL_PATHS = [
  '.ssh', '.gnupg', '.aws', '.azure', '.kube', '.password-store', '.1password', '.config/gcloud', '.config/gh', '.config/op', '.docker/config.json',
  '.netrc', '.git-credentials', '.pgpass', '.my.cnf', '.pypirc', '.codex/auth.json', '.claude/.credentials.json', 'Library/Keychains', 'Library/Cookies',
  'Library/Application Support/Google/Chrome', 'Library/Application Support/Microsoft Edge', 'Library/Application Support/BraveSoftware', 'Library/Application Support/Firefox',
  'Library/Application Support/Covey', 'Library/Application Support/Tora', 'Library/Application Support/CoCode', 'Library/Application Support/@cocode', 'Library/Group Containers/2BUA8C4S2C.com.1password',
];
export const credentialPaths = (home = homedir()) => [...CREDENTIAL_PATHS.map((path) => realpathAllowMissing(join(home, path))), realpathAllowMissing(TORA_DIR)];

export function sandboxOptionsForContext(ctx) {
  return {
    enabled: !!ctx?.permissionMode && ctx.permissionMode !== 'bypass' && ctx.shellSandbox !== false,
    roots: ctx?.sandboxRoots,
    networkAccess: ctx?.shellNetworkAccess === true,
    credentialAccess: ctx?.credentialAccess === true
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
  return `${cwd}\0sandbox\0${sandbox.networkAccess !== false}\0${sandbox.credentialAccess === true}\0${roots.join('\0')}`;
}

export function macosShellProfile({ roots, scratch, networkAccess = true, cwd, allowGitMetadata = false, protectedPaths = [], readable = [] }) {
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
    '(allow file-write-data (path "/dev/null"))',
    '(allow mach-lookup)', '(allow mach-host*)',
    '(allow sysctl-read)', '(allow iokit-open)',
    ...(networkAccess ? ['(allow network*)'] : []),
    ...writable.map((root) => `(allow file-write* (subpath ${quote(root)}))`),
    // 工作树元数据和项目本地配置只有专用 Git/设置路径可以更改。
    ...(allowGitMetadata ? ['.tora'] : ['.git', '.tora']).flatMap((name) => {
      const target = join(realpathAllowMissing(cwd), name);
      return [`(deny file-write* (literal ${quote(target)}))`, `(deny file-write* (subpath ${quote(target)}))`];
    })
  ].join('\n');
}

function linuxBubblewrap() {
  for (const candidate of ['/usr/bin/bwrap', '/bin/bwrap', '/usr/local/bin/bwrap']) {
    try { accessSync(candidate, constants.X_OK); return candidate; } catch { /* try next */ }
  }
  return null;
}

/** 返回 shell 的启动包装及临时目录；不可执行沙箱时抛错，绝不静默降级。 */
export function prepareShellSandbox(cwd, sandbox = {}) {
  if (!sandbox.enabled) return { executable: null, args: [], env: {}, cleanup: () => {} };
  const scratch = realpathAllowMissing(mkdtempSync(join(sandbox.scratchParent || tmpdir(), 'tora-shell-')));
  const roots = [...new Set((sandbox.roots?.length ? sandbox.roots : [cwd]).map(realpathAllowMissing))];
  const protectedPaths = sandbox.credentialAccess ? [] : [...credentialPaths(sandbox.home), ...(sandbox.alsoProtected ?? []).map(realpathAllowMissing)];
  const cleanup = () => rmSync(scratch, { recursive: true, force: true });
  const env = {
    TMPDIR: scratch,
    TMP: scratch,
    TMPPREFIX: join(scratch, 'zsh'), // zsh keeps here-documents outside TMPDIR unless told otherwise
    npm_config_cache: join(scratch, 'npm-cache'),
    PIP_CACHE_DIR: join(scratch, 'pip-cache'),
    XDG_CACHE_HOME: join(scratch, 'cache')
  };
  try {
    if (process.platform === 'darwin') {
      if (!existsSync('/usr/bin/sandbox-exec')) throw new Error('macOS Seatbelt 不可用');
      return {
        executable: '/usr/bin/sandbox-exec',
        args: ['-p', macosShellProfile({ roots, scratch, networkAccess: sandbox.networkAccess !== false, cwd, allowGitMetadata: sandbox.allowGitMetadata === true, protectedPaths, readable: sandbox.readable })],
        env, cleanup
      };
    }
    if (process.platform === 'linux') {
      const executable = linuxBubblewrap();
      if (!executable) throw new Error('缺少 bwrap，无法隔离 Bash 子进程');
      const args = ['--die-with-parent', '--ro-bind', '/', '/', '--dev-bind', '/dev', '/dev', '--proc', '/proc',
        ...protectedPaths.filter(existsSync).flatMap((path) => statSync(path).isDirectory() ? ['--tmpfs', path] : ['--ro-bind', '/dev/null', path]),
        // A program that lies in a folder hidden above (a plugin's server in Covey's data) must stay readable, as on macOS.
        ...(sandbox.readable ?? []).map(realpathAllowMissing).filter(existsSync).flatMap((path) => ['--ro-bind', path, path]),
        ...roots.flatMap((root) => ['--bind', root, root]), '--bind', scratch, scratch, '--chdir', cwd];
      if (sandbox.networkAccess === false) args.push('--unshare-net');
      for (const name of sandbox.allowGitMetadata ? ['.tora'] : ['.git', '.tora']) {
        const target = join(realpathAllowMissing(cwd), name);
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
