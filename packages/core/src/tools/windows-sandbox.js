// The command sandbox on Windows, in the order the Codex CLI chooses it too:
//  1. Microsoft's: the system enforces it (ProcessContainer, Windows 11 24H2 and later). The signed launcher, wxc-exec.exe, starts a
//     command inside from a JSON policy. No administrator rights, and no permissions on the person's files are changed.
//  2. Codex's own, for every other Windows (desktop/native/windows-sandbox): commands run as one of two accounts with few rights, made
//     once with an administrator's OK. One of them has no network. It changes permissions on folders, and an uninstall removes the accounts.
// Codex has a third, without administrator, that can neither keep files unread nor really cut the network. Covey refuses instead.
// Nothing of the person is readable unless it is listed here. What every account can read stays readable: Windows, installed programs and,
// with the second one, folders outside the person's own that Windows opens to everybody.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';

import { realpathAllowMissing } from '../security.js';
import { powershellArgs, powershellLine, powershellModules, powershellPath } from './powershell.js';

/**
 * The switch. The checks are in test/windows-powershell.test.mjs and run on hosted Windows (.github/workflows/windows-sandbox.yml). While it is off, commands are refused as before and
 * the launcher is not packaged (scripts/windows-sandbox/fetch.mjs reads this too). The variable is for that check.
 * Commands in the sandbox are written for Windows PowerShell: Bash of Git for Windows cannot start there before 2.98. Before it is switched on:
 *  - the checks have to pass with the Git that people have (2.56) and with PowerShell as the shell;
 *  - the privacy policy has to say that the launcher sends Microsoft diagnostic data, which cannot be turned off;
 *  - scripts/test-windows-release.mjs runs commands in the installed app instead of expecting the refusal.
 */
export const WINDOWS_SANDBOX_VERIFIED = false;
export const windowsSandboxEnabled = (env = process.env) => WINDOWS_SANDBOX_VERIFIED || env.COVEY_WINDOWS_SANDBOX_CHECK === '1';
/** Commands on Windows are then written for PowerShell in every permission mode, so that the agent never has to guess the language. */
export const speaksPowerShell = () => process.platform === 'win32' && windowsSandboxEnabled();

const program = (name) => [
  fileURLToPath(new URL(`../../../sandbox/${name}`, import.meta.url)), // installed: resources/sandbox beside resources/core
  fileURLToPath(new URL(`../../../desktop/native/build/windows/${name}`, import.meta.url)), // in the repository
].find(existsSync);
const PROGRAMS = { system: 'wxc-exec.exe', accounts: 'covey-sandbox.exe' };
/** Where the second sandbox keeps its accounts' passwords (encrypted by Windows), its log and a copy of its helper. */
export const sandboxHome = (env = process.env) => join(variable(env, 'LOCALAPPDATA') ?? join(homedir(), 'AppData', 'Local'), 'CoveySandbox');

export const WINDOWS_CREDENTIAL_PATHS = [
  '_netrc', 'AppData/Roaming/GitHub CLI', 'AppData/Roaming/gcloud', 'AppData/Roaming/Microsoft/Credentials', 'AppData/Local/Microsoft/Credentials', 'AppData/Local/Microsoft/Vault',
  'AppData/Roaming/Microsoft/Protect', 'AppData/Roaming/Microsoft/Crypto', 'AppData/Roaming/Microsoft/Windows/PowerShell/PSReadLine', 'AppData/Roaming/NuGet', 'AppData/Roaming/pypoetry',
  'AppData/Local/Google/Chrome', 'AppData/Local/Microsoft/Edge', 'AppData/Local/BraveSoftware', 'AppData/Roaming/Mozilla', 'AppData/Local/1Password', 'AppData/Roaming/Bitwarden',
  'AppData/Roaming/Covey', 'AppData/Roaming/Tora', 'AppData/Roaming/CoCode', 'AppData/Roaming/@cocode',
];
export const windowsPersonalPaths = (env = process.env) => [
  'Desktop', 'Documents', 'Downloads', 'Pictures', 'Videos', 'Music', 'Contacts', 'Favorites', 'Saved Games', 'OneDrive',
  ...[env.OneDrive, env.OneDriveConsumer, env.OneDriveCommercial].filter(Boolean).flatMap((root) => [root, win32.join(root, 'Desktop'), win32.join(root, 'Documents'), win32.join(root, 'Pictures')]),
];
export const WINDOWS_STARTUP_PATHS = ['AppData/Roaming/Microsoft/Windows/Start Menu/Programs/Startup', 'Documents/PowerShell', 'Documents/WindowsPowerShell'];

// Settings that shells and Git read from the home folder. The macOS sandbox leaves these readable too.
const SETTINGS = ['.gitconfig', '.config/git', '.bashrc', '.bash_profile', '.profile', '.minttyrc', '.inputrc'];
// Tools that keep the real program beside the folder that PATH names.
const TOOL_HOMES = ['.cargo', '.rustup', 'scoop', '.pyenv', '.bun', '.deno', '.dotnet', '.volta', 'AppData/Roaming/nvm', 'AppData/Roaming/npm', 'AppData/Roaming/fnm', 'AppData/Roaming/uv', 'AppData/Local/Volta', 'AppData/Local/pnpm', 'AppData/Local/Programs/Python', 'AppData/Local/Programs/Git'];

/** Git for Windows, whose Bash runs the commands. */
export function gitBash(env = process.env, exists = existsSync) {
  const candidates = [env.SHELL, ...[env.ProgramW6432, env.ProgramFiles, env['ProgramFiles(x86)'], 'C:\\Program Files'].filter(Boolean).map(root => win32.join(root, 'Git', 'bin', 'bash.exe')),
    env.LOCALAPPDATA && win32.join(env.LOCALAPPDATA, 'Programs', 'Git', 'bin', 'bash.exe')];
  const executable = candidates.find(path => path && /[\\/]bash\.exe$/i.test(path) && exists(path));
  if (!executable) throw new Error('Windows 的 Bash 工具需要 Git for Windows（包含 Bash）；请安装 Git，或通过 SHELL 配置 bash.exe 的完整路径。内置终端仍可运行 cmd.exe。');
  return executable;
}

const variable = (env, name) => env[Object.keys(env).find((key) => key.toUpperCase() === name)];
// Windows compares paths without case, and a path from the environment may be spelled differently from the one on disk.
const plain = (path) => win32.normalize(path).toLowerCase().replace(/\\+$/, '') + '\\';
const within = (path, root) => plain(path).startsWith(plain(root));

/** Folders the installed tools run from. Never one that holds the home folder, personal files or a sign-in. */
export function toolFolders({ env = process.env, home = homedir(), hidden = [], exists = existsSync, real = realpathAllowMissing } = {}) {
  const systemRoot = variable(env, 'SYSTEMROOT') ?? 'C:\\Windows';
  const usable = (path) => /^[a-z]:\\[^\\]/i.test(path) && !within(home, path) && !within(path, systemRoot) && !/\\WindowsApps(\\|$)/i.test(path) && !hidden.some((root) => within(path, root));
  const found = (paths) => paths.filter(exists).flatMap((path) => [win32.normalize(path), real(path)]).map((path) => path.replace(/\\+$/, '')).filter(usable);
  const onPath = (variable(env, 'PATH') ?? '').split(';').map((path) => path.trim().replace(/^"|"$/g, '')).filter((path) => /^[a-z]:[\\/]/i.test(path));
  let git = onPath.filter((path) => /\\(?:cmd|bin)\\?$/i.test(path) && exists(win32.join(path, 'git.exe')) && exists(win32.join(path, '..', 'etc', 'gitconfig'))).map((path) => win32.dirname(path.replace(/[\\/]+$/, ''))); // PATH usually names only its cmd folder
  try { git = [...git, gitBash(env, exists).replace(/\\(?:usr\\)?bin\\bash\.exe$/i, '')]; } catch { /* reported when a command needs it */ }
  // A tool's own home may hold its sign-in (Cargo), which is then denied by name. Any other folder that holds one is left out.
  return outermost([...found([...onPath, ...git]).filter((path) => !hidden.some((root) => within(root, path))), ...found(TOOL_HOMES.map((path) => win32.join(home, path)))]);
}

/** Without what another entry already covers: every entry costs system memory for as long as Windows runs. */
function outermost(paths) {
  const kept = [];
  for (const path of [...paths].sort((a, b) => a.length - b.length)) if (!kept.some((root) => within(path, root))) kept.push(path);
  return kept;
}

/** Windows refuses a rule for a place whose folder is missing: the rule then covers the first folder that is. */
export function deniable(path, exists = existsSync) {
  for (let parent = win32.dirname(path); parent !== path && !exists(parent); parent = win32.dirname(parent)) path = parent;
  return path;
}

/** The policy for one launch. A more specific path wins over the folder around it, whichever list it is in. */
export function windowsPolicy({ cwd, writable, readable = [], denied = [], networkAccess = false, env = {} }) {
  const own = new Map(); // names are not case-sensitive on Windows: the last one wins
  for (const [key, value] of Object.entries(env)) if (key && !key.includes('=') && value !== undefined) own.set(key.toUpperCase(), `${key}=${value}`);
  const unique = (paths) => [...new Map(paths.map((path) => [path.toLowerCase(), path])).values()];
  const access = networkAccess ? 'allow' : 'deny';
  return {
    version: '1.0.0',
    containment: 'processcontainer',
    process: { cwd, env: [...own.values()], inheritDefaultEnv: false, timeout: 0 },
    filesystem: { readwritePaths: unique(writable), readonlyPaths: unique(readable), deniedPaths: unique(denied) },
    network: { egress: { default: access }, ingress: { default: access, hostLoopback: access } },
    // Console tools need the window system to start. The clipboard, typing for the person and other windows stay out of reach.
    ui: { disable: false, clipboard: 'none', injection: false },
  };
}

/** The policy of the second sandbox. It has one list for reading and one for changing, and takes both exceptions apart. */
export function accountsPolicy({ cwd, writable, readable = [], denied = [], fixed = [], networkAccess = false, env = {}, home = sandboxHome() }, exists = existsSync) {
  const { env: own } = windowsPolicy({ cwd, writable, env }).process, deniedWrite = [...new Set(fixed.map((path) => deniable(path, exists)))];
  return {
    home, cwd, writable, readable: [...new Set([...readable, ...writable])], deniedWrite, network: networkAccess, env: Object.fromEntries(own.map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)])),
    scope: createHash('sha256').update(deniedWrite.map((path) => path.toLowerCase()).sort().join('|')).digest('hex').slice(0, 16), alive: env.COVEY_ALIVE ?? null,
    deniedRead: denied.filter(exists), // for a missing file it would leave a folder of that name behind
  };
}

/**
 * To keep a missing file or folder from being made, the second sandbox puts an empty folder there. It goes again with the last command
 * that needs it. What has something in it by then is somebody's and stays.
 */
const placed = new Map();
function placeFor(paths) {
  const own = paths.filter((path) => placed.has(path) || !existsSync(path));
  for (const path of own) placed.set(path, (placed.get(path) ?? 0) + 1);
  return () => {
    for (const path of own.splice(0)) {
      const left = placed.get(path) - 1;
      if (left) placed.set(path, left);
      else { placed.delete(path); try { rmdirSync(path); } catch { /* never made, or in use */ } }
    }
  };
}

/** Starts a program with the policy. The file is read once, before the program runs, and lies where the program cannot reach. */
function box(kind, options) {
  const folder = realpathAllowMissing(mkdtempSync(join(tmpdir(), 'covey-policy-'))), file = join(folder, 'policy.json');
  let takeAway = () => {};
  return {
    executable: program(PROGRAMS[kind]), args: kind === 'system' ? [file, '--'] : ['run', file, '--'],
    // The launcher gives the program these variables and nothing of its own. Without this call there is no policy and nothing starts.
    childEnv: (env) => {
      const { fixed = [], denied = [], readable = [] } = options;
      const policy = kind === 'accounts' ? accountsPolicy({ ...options, env })
        // What must not change inside a writable folder: readable when it is there, and not to be created when it is not.
        : windowsPolicy({ ...options, env, readable: [...readable, ...fixed.filter(existsSync)], denied: [...fixed.filter((path) => !existsSync(path)), ...denied].map((path) => deniable(path)) });
      writeFileSync(file, JSON.stringify(policy), { mode: 0o600 });
      if (kind === 'accounts') { takeAway(); takeAway = placeFor(policy.deniedWrite); }
      // The program gets its variables from the policy. The launcher of the second one works for the person and needs their own.
      return kind === 'accounts' ? process.env : env;
    },
    cleanup: () => { removeFolder(folder); takeAway(); },
  };
}

/** Windows keeps a file of a program that is just ending locked for a moment. Nothing depends on the folder being gone at once. */
export function removeFolder(folder, attempts = 5) {
  try { rmSync(folder, { recursive: true, force: true }); }
  catch { if (attempts > 1) setTimeout(() => removeFolder(folder, attempts - 1), 1000).unref(); }
}

// Now and then a program crashes in the sandbox before it runs anything (microsoft/mxc issue 1991).
export const CRASHED = 0xC0000005;

const TOO_OLD = '系统自带的命令沙箱需要 Windows 11 24H2 或更新的版本，并安装最新的 Windows 更新';
const MISSING = '缺少命令沙箱组件，请重新安装 Covey';
export const NOT_SET_UP = '命令沙箱还没有安装，第一次使用需要管理员同意';

/**
 * Whether commands really are isolated on this computer: tried out, not assumed from a version number. PowerShell has to
 * run, and a file outside has to stay unread and unwritten. Returns why not, or ''.
 */
export async function checkWindowsSandbox(kind, env = process.env) {
  const launcher = program(PROGRAMS[kind]);
  if (!launcher) return MISSING;
  const start = (args, more = {}, input = '') => new Promise((resolve) => {
    const child = execFile(launcher, args, { encoding: 'utf8', timeout: 60_000, windowsHide: true, env, ...more }, (error, stdout, stderr) => resolve({ error, stdout, stderr, status: error ? error.code : 0 }));
    child.stdin.on('error', () => {}); child.stdin.end(input);
  });
  if (kind === 'system') {
    let probe;
    try { probe = JSON.parse((await start(['--probe'])).stdout).probes; } catch { return TOO_OLD; }
    if (!probe?.baseContainerApiPresent || !probe.baseContainerSupportsDenyPaths) return TOO_OLD;
  } else {
    let ready = false;
    try { ready = JSON.parse((await start(['status', sandboxHome(env)])).stdout).ready === true; } catch { /* as good as not set up */ }
    if (!ready) return NOT_SET_UP;
  }
  const folder = realpathAllowMissing(mkdtempSync(join(tmpdir(), 'covey-check-'))), inside = join(folder, 'in'), secret = join(folder, 'secret'), mark = join(folder, 'mark');
  let launch;
  try {
    mkdirSync(inside); writeFileSync(secret, 'covey-outside');
    launch = box(kind, { cwd: inside, writable: [inside], readable: [...toolFolders({ env }), ...powershellFolders(env)] });
    const childEnv = launch.childEnv({ ...env, TMP: inside, TEMP: inside, TMPDIR: inside, PSModulePath: powershellModules(env), PSModuleAnalysisCachePath: join(inside, 'modules') });
    const quoted = (path) => `'${path.replaceAll("'", "''")}'`;
    const script = `Set-Content -LiteralPath here made; 'covey-ready' | Write-Output; Get-Content -LiteralPath ${quoted(secret)}; Set-Content -LiteralPath ${quoted(mark)} x`;
    const run = () => start([...launch.args, powershellPath(env), ...powershellArgs()], { cwd: inside, env: childEnv }, powershellLine(script, 'covey-end'));
    let out;
    for (let tries = 0; tries < 3 && (!out || out.status === CRASHED); tries++) out = await run();
    const text = `${out.stdout}${out.stderr}`;
    if (text.includes('covey-outside') || existsSync(mark)) return '命令沙箱在这台电脑上没有生效';
    if (!text.includes('covey-ready') || !existsSync(join(inside, 'here'))) return `命令沙箱里的 PowerShell 没有正常运行（${(out.error?.message ?? text.trim().slice(-400)) || '没有输出'}，退出码 ${out.status}）`;
    return '';
  } catch (error) { return `命令沙箱无法启动：${error.message}`; }
  finally { launch?.cleanup(); removeFolder(folder); }
}

// Some keep sandboxes out, and PowerShell finds no command of its own when it cannot list one of its module folders.
const powershellFolders = (env = process.env) => powershellModules(env).split(';').map((path) => win32.dirname(path)).filter(existsSync);

export const personalModuleIndex = (env = process.env) => variable(env, 'PSMODULEANALYSISCACHEPATH') || join(variable(env, 'LOCALAPPDATA') ?? '', 'Microsoft', 'Windows', 'PowerShell', 'ModuleAnalysisCache');
/**
 * PowerShell keeps an index of what the installed modules contain. Without one it opens them all for every name it does not know, a
 * typing mistake included, which can take a minute. The sandbox gets a copy of the person's: it can add to it, but not to theirs.
 */
function moduleIndex(scratch) {
  const own = join(scratch, 'modules');
  try { copyFileSync(personalModuleIndex(), own); } catch { /* none yet: it makes its own */ }
  return own;
}

let checked = { at: 0, reason: null, kind: null }, checking = null;
/** The first sandbox that works here. The reason that comes last is the one the person can do something about. */
async function choose(env = process.env) {
  const only = env.COVEY_WINDOWS_SANDBOX_KIND; // for the checks
  let reason = MISSING;
  for (const kind of Object.keys(PROGRAMS).filter((kind) => !only || kind === only)) {
    const why = await checkWindowsSandbox(kind, env);
    if (!why) return { kind, reason: '' };
    if (why !== MISSING) reason = why;
  }
  return { kind: null, reason };
}
/**
 * Awaited before every sandboxed command: the first start of PowerShell can take many seconds. A success holds until Covey quits; a
 * failure is tried again after a while (Windows may have been updated). Returns why commands cannot be isolated, or ''.
 */
export function windowsSandboxReady() {
  if (checked.reason === '' || (checked.reason && Date.now() - checked.at < 60_000)) return Promise.resolve(checked.reason);
  return checking ??= choose().then(({ kind, reason }) => { checked = { kind, reason, at: Date.now() }; return reason; }).finally(() => { checking = null; });
}
/** Which sandbox runs the commands: 'system', 'accounts', or null. */
export const windowsSandboxKind = () => checked.kind;
/** Makes the accounts of the second sandbox. Windows asks for an administrator. Only ever after the person chose it. */
export async function setUpWindowsSandbox(env = process.env) {
  const launcher = program(PROGRAMS.accounts);
  if (!launcher) return { ok: false, code: 'missing', message: MISSING };
  const answer = await new Promise((resolve) => { execFile(launcher, ['setup', sandboxHome(env)], { encoding: 'utf8', windowsHide: true, env }, (_error, stdout, stderr) => resolve(stdout || stderr)); });
  checked = { at: 0, reason: null, kind: null };
  try { return JSON.parse(answer.trim().split('\n').pop()); } catch { return { ok: false, code: null, message: answer.trim().slice(-400) }; }
}
/** The one question before the first command where the second sandbox is the one to use (agent.js). */
export const sandboxSetup = { needed: async () => speaksPowerShell() && await windowsSandboxReady() === NOT_SET_UP, run: () => setUpWindowsSandbox() };
function requireWindowsSandbox() {
  if (checked.reason === null) throw new Error('命令沙箱还没有检查完，请稍后再试');
  if (checked.reason) throw new Error(`${checked.reason}。在此之前命令不会运行；也可以在确认风险后使用 bypass 模式。`);
}

/** The Windows half of prepareShellSandbox, which works out the folders. All paths are real, absolute paths. */
export function prepareWindowsSandbox({ cwd, home = homedir(), roots, scratch, readable = [], credentials = [], personal = [], startup = [], guarded = [], networkAccess = false, credentialAccess = false, env = {} }) {
  requireWindowsSandbox();
  const settings = (paths) => paths.map((path) => join(home, path)).filter(existsSync);
  const tools = toolFolders({ home, hidden: [...credentials, ...personal] });
  const readonly = [...tools, ...powershellFolders(), ...readable, ...settings(SETTINGS), ...(networkAccess || credentialAccess ? settings(['.npmrc']) : []), ...(credentialAccess ? credentials.filter(existsSync) : [])]
    .filter((path) => existsSync(path) && !roots.some((root) => within(path, root))); // the same folder in both lists would be read-only
  const granted = [...roots, scratch, ...readonly];
  const fixed = [...guarded, ...startup].filter((path) => roots.some((root) => path !== root && within(path, root)));
  const launch = box(checked.kind, {
    cwd, networkAccess, fixed, writable: [...roots, scratch], readable: readonly,
    denied: credentialAccess ? [] : credentials.filter((path) => granted.some((root) => path !== root && within(path, root))),
  });
  const own = { ...env, TEMP: scratch, PSModulePath: powershellModules(), PSModuleAnalysisCachePath: moduleIndex(scratch) };
  // A home folder the program cannot look into makes Git stop, so it is told where its settings are.
  if (!existsSync(join(home, '.gitconfig'))) { own.GIT_CONFIG_GLOBAL = join(scratch, 'gitconfig'); writeFileSync(own.GIT_CONFIG_GLOBAL, ''); }
  if (!existsSync(join(home, '.config', 'git'))) own.XDG_CONFIG_HOME = join(scratch, 'config');
  // Windows' own encryption refuses to work for the accounts (Codex has the same fault). Git brings another one along.
  if (checked.kind === 'accounts' && networkAccess) Object.assign(own, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.sslBackend', GIT_CONFIG_VALUE_0: 'openssl' });
  return { ...launch, env: own };
}

/** Puts a path as Bash on Windows accepts it (/c/Users/x, C:\Users\x) into the form C:/Users/x. */
export const forwardPath = (path) => path.replace(/^\/([a-z])(?=\/|$)/i, (_, drive) => `${drive.toUpperCase()}:`).replaceAll('\\', '/');
/** Bash drops backslashes that are not quoted; the check of a command only needs to see which places it names. */
export const forwardPaths = (command) => String(command ?? '').replace(/\b[a-z]:\\[^"'\n;|&<>]*/gi, (path) => path.replace(/\\+/g, '/'));
