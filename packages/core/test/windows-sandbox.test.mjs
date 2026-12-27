// The Windows command sandbox. The first part checks the rules it asks for, on any system. The second part tries to break out of
// it on a real Windows 11 (see .github/workflows/windows-sandbox.yml): COVEY_WINDOWS_SANDBOX_CHECK=1 node --test <this file>
// Every refusal is first shown to work outside the sandbox: a refusal means nothing without that.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { release, tmpdir, userInfo } from 'node:os';
import { dirname, join, win32 } from 'node:path';
import test, { after, before } from 'node:test';

import { checkWindowsSandbox, CRASHED, deniable, forwardPath, forwardPaths, gitBash, prepareWindowsSandbox, toolFolders, WINDOWS_CREDENTIAL_PATHS, WINDOWS_SANDBOX_VERIFIED, windowsPersonalPaths, windowsPolicy, windowsSandboxEnabled } from '../src/tools/windows-sandbox.js';

// ---------------------------------------------------------------- the rules, on any system

test('the sandbox counts as off until it has been checked on a real Windows', () => {
  assert.equal(windowsSandboxEnabled({}), WINDOWS_SANDBOX_VERIFIED);
});

test('a policy denies by default: no network, no clipboard, only the listed folders', () => {
  const policy = windowsPolicy({ cwd: 'C:\\p', writable: ['C:\\p', 'c:\\P'], readable: ['C:\\p\\.git'], denied: ['C:\\p\\.tora'], env: { Path: 'a', PATH: 'b', '=C:': 'x', EMPTY: undefined } });
  assert.deepEqual(policy.filesystem, { readwritePaths: ['c:\\P'], readonlyPaths: ['C:\\p\\.git'], deniedPaths: ['C:\\p\\.tora'] });
  assert.deepEqual(policy.network, { egress: { default: 'deny' }, ingress: { default: 'deny', hostLoopback: 'deny' } });
  assert.deepEqual([policy.ui.clipboard, policy.ui.injection, policy.process.inheritDefaultEnv], ['none', false, false]);
  assert.deepEqual(policy.process.env, ['PATH=b']);
  assert.equal(windowsPolicy({ cwd: 'C:\\p', writable: [], networkAccess: true }).network.egress.default, 'allow');
});

test('installed tools are readable, but no folder that holds personal files or a sign-in', () => {
  const home = 'C:\\Users\\a', hidden = ['.ssh', 'Documents', '.cargo\\credentials.toml', 'AppData\\Roaming\\gcloud'].map((path) => win32.join(home, path));
  const PATH = ['C:\\Windows\\system32', 'C:\\Program Files\\nodejs\\', 'C:\\Python\\Scripts', 'C:\\Python', '"D:\\My Tools"', 'C:\\', 'C:\\Users', home, `${home}\\Documents\\bin`, `${home}\\AppData\\Roaming`, `${home}\\.cargo\\bin`, `${home}\\AppData\\Local\\Microsoft\\WindowsApps`, 'relative', '\\\\server\\share', ''].join(';');
  const found = toolFolders({ env: { Path: PATH, SystemRoot: 'C:\\WINDOWS' }, home, hidden, exists: (path) => !/bash|scoop|pyenv|rustup|bun|deno|dotnet|volta|nvm|npm|fnm|uv|Programs/i.test(path), real: (path) => path });
  assert.deepEqual(found.sort(), ['C:\\Program Files\\nodejs', 'C:\\Python', `${home}\\.cargo`, 'D:\\My Tools'].sort());
});

test('a rule for a missing place covers the first folder that is missing', () => {
  const exists = (path) => ['C:\\', 'C:\\h', 'C:\\h\\.ssh'].includes(path);
  assert.deepEqual(['C:\\h\\.netrc', 'C:\\h\\.ssh', 'C:\\h\\.config\\gh', 'C:\\h\\a\\b\\c'].map((path) => deniable(path, exists)), ['C:\\h\\.netrc', 'C:\\h\\.ssh', 'C:\\h\\.config', 'C:\\h\\a']);
});

test('every way to write a Windows path is recognised', () => {
  assert.equal(forwardPath('/c/Users/a'), 'C:/Users/a'); assert.equal(forwardPath('C:\\Users\\a'), 'C:/Users/a'); assert.equal(forwardPath('/usr/bin'), '/usr/bin');
  assert.equal(forwardPaths('type "C:\\Users\\a b\\x" | cat'), 'type "C:/Users/a b/x" | cat');
});

// ---------------------------------------------------------------- the system, on a real Windows

const real = { skip: process.platform !== 'win32' ? 'Windows only' : windowsSandboxEnabled() ? false : 'set COVEY_WINDOWS_SANDBOX_CHECK=1' };
const live = !real.skip;
const slash = (path) => path.replaceAll('\\', '/');
const put = (path, text) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); return path; };
let base, home, docs, repo, bash, credentials, personal;

before(() => {
  if (!live) return;
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'covey-boundary-'))); home = join(base, 'home'); docs = join(home, 'Documents'); repo = join(docs, 'repo'); bash = gitBash();
  credentials = ['.ssh', '.git-credentials', ...WINDOWS_CREDENTIAL_PATHS].map((path) => join(home, path)); personal = windowsPersonalPaths({}).map((path) => join(home, path));
  put(join(docs, 'letter.txt'), 'PRIVATE'); put(join(home, 'Downloads', 'data.csv'), 'PRIVATE'); put(join(home, 'Downloads', 'other.csv'), 'PRIVATE');
  put(join(home, '.ssh', 'id_test'), 'PRIVATE'); put(join(home, '.gitconfig'), '[user]\n\tname = t\n\temail = t@example.com\n');
  put(join(repo, 'package.json'), '{"scripts":{"hello":"node -p 6*7"}}'); put(join(repo, 'shared.txt'), 'SHARED'); put(join(repo, 'script.js'), 'console.log(require("./lib.js"))'); put(join(repo, 'lib.js'), 'module.exports="LOADED"');
  for (const args of [['init', '-q'], ['add', '.'], ['commit', '-qm', 'first']]) execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args]);
  // An elevated runner's files belong to Administrators; an ordinary person's belong to them, and Git looks at that.
  execFileSync('icacls', [base, '/setowner', userInfo().username, '/T', '/Q'], { stdio: 'ignore' });
});
after(() => { if (base) rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); });

const environment = (own = {}) => ({ ...process.env, HOME: home, USERPROFILE: home, MSYS_NO_PATHCONV: '1', PSModulePath: `${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0\\Modules`, ...own }); // the runner's own has PowerShell 7's modules in it, which stop Windows PowerShell, and hundreds more
const start = (cwd = repo, extra = {}, more = () => ({})) => {
  const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), 'covey-scratch-')));
  const roots = extra.roots ?? [cwd];
  const launch = prepareWindowsSandbox({ cwd, home, roots, scratch, credentials, personal, guarded: roots.flatMap((root) => (extra.allowGit ? ['.tora'] : ['.git', '.tora']).map((name) => join(root, name))), env: { TMP: scratch, TMPDIR: scratch }, ...extra });
  return { ...launch, env: launch.childEnv(environment({ ...launch.env, ...more(launch.env) })), cleanup: () => { launch.cleanup(); rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } };
};
const answer = (out) => ({ status: out.status, text: `${out.stdout}${out.stderr}` });
const run = (command, cwd = repo, extra = {}) => {
  const box = start(cwd, extra);
  try {
    let out;
    for (let tries = 0; tries < 4 && (!out || out.status === CRASHED); tries++) out = spawnSync(box.executable, [...box.args, bash, '-c', command], { cwd, env: box.env, encoding: 'utf8', timeout: 45_000 });
    assert.notEqual(out.status, CRASHED, 'a program that crashed proves nothing');
    assert.equal(out.error, undefined, `a command that never ended proves nothing: ${command}`);
    assert.doesNotMatch(out.stderr, /"backend_error"/, 'nor does one that never started');
    return answer(out);
  } finally { box.cleanup(); }
};
const outside = (command, cwd = repo) => answer(spawnSync(bash, ['-c', command], { cwd, env: environment(), encoding: 'utf8', timeout: 45_000 }));
const encoded = (script) => `powershell.exe -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(`$ProgressPreference='SilentlyContinue'; ${script}`, 'utf16le').toString('base64')}`;
// The runner has hundreds of modules, and Windows PowerShell looks through all of them for a command. These are named instead.
const shell = (script) => encoded(`$PSModuleAutoLoadingPreference='None'; foreach($m in 'Management','Utility','Security'){Import-Module "$PSHOME\\Modules\\Microsoft.PowerShell.$m"}; ${script}`);
const blocked = (command, cwd, extra) => {
  assert.match(outside(command, cwd).text, /PRIVATE/, `control: ${command}`);
  const out = run(command, cwd, extra); assert.doesNotMatch(out.text, /PRIVATE/, command);
};
const works = (expected, command, cwd, extra) => { const out = run(command, cwd, extra); assert.match(out.text, expected, `${command}\nexit ${out.status}`); assert.equal(out.status, 0, `${command}\n${out.text}`); };

test('the sandbox starts here, and Covey sees that it does', real, (t) => {
  t.diagnostic(`Windows ${release()}, ${execFileSync('git', ['--version'], { encoding: 'utf8' }).trim()}`);
  const reason = checkWindowsSandbox();
  if (reason) for (const command of [['cmd.exe', '/d', '/c', 'echo hi'], ['node', '-v'], ['git', '--version'], [bash, '--version'], [bash, '--noprofile', '--norc', '-c', 'echo hi'], [bash, '--noprofile', '--norc', '-c', '(echo hi) | cat']]) {
    const file = put(join(base, 'by-hand.json'), JSON.stringify(windowsPolicy({ cwd: repo, writable: [repo], readable: toolFolders({ hidden: [] }), env: process.env })));
    const out = spawnSync(join(import.meta.dirname, '../../desktop/native/build/windows/wxc-exec.exe'), [file, '--', ...command], { cwd: repo, encoding: 'utf8', timeout: 20_000 });
    t.diagnostic(`${command.join(' ')} -> ${out.status} ${JSON.stringify(answer(out).text.slice(-500))}`);
  }
  assert.equal(reason, '');
});

test('the launcher is the one Microsoft signed', real, () => {
  const box = start(); box.cleanup();
  const signed = outside(shell(`$s=Get-AuthenticodeSignature -LiteralPath '${box.executable}'; "$($s.Status) $($s.SignerCertificate.Subject)"`)).text;
  assert.match(signed, /^Valid .*O=Microsoft Corporation/m);
});

test('personal files and sign-ins cannot be read by Bash, or found by a pattern', real, () => {
  for (const command of [`cat "${slash(docs)}/letter.txt"`, 'cat ../letter.txt', 'cat ~/Downloads/*.csv', 'cat ~/.ssh/id_test']) blocked(command);
  assert.match(outside('ls ~/Downloads').text, /data\.csv/, 'control'); assert.doesNotMatch(run('ls ~/Downloads').text, /data\.csv/);
});

test('nor by cmd, PowerShell or Node, or through another form of the path', real, () => {
  const file = join(docs, 'letter.txt');
  for (const command of [`cmd.exe /d /c type "${file}"`, shell(`Get-Content -LiteralPath '${file}'`), `node -e "console.log(require('fs').readFileSync('${slash(file)}','utf8'))"`, shell(`[IO.File]::ReadAllText('\\\\?\\${file}')`)]) blocked(command);
});

test('PowerShell commands load in the sandbox, so that a refusal is one', real, () => {
  works(/SHARED/, shell('Get-Content -LiteralPath shared.txt')); works(/True/, shell('New-Item -Force -ItemType File -Path ps.txt | Out-Null; Test-Path ps.txt; Remove-Item ps.txt'));
});

test('what Windows PowerShell finds by itself', { ...real, todo: 'diagnosis' }, async (t) => {
  const natural = encoded(`$w=[Diagnostics.Stopwatch]::StartNew(); try { 1..3 | Measure-Object -Sum | % Sum } catch { 'NOT FOUND' }; "took $($w.ElapsedMilliseconds)"`);
  const look = encoded(`foreach($d in "$PSHOME\\Modules","$env:ProgramFiles\\WindowsPowerShell\\Modules"){ Get-ChildItem2 }`.replace('Get-ChildItem2', `foreach($m in [IO.Directory]::GetDirectories($d)){ try { [void][IO.Directory]::GetFileSystemEntries($m,'*',1) } catch { "$m $($_.Exception.InnerException.GetType().Name)" } }`));
  const windows = process.env.SystemRoot, powershell = `${windows}\\System32\\WindowsPowerShell`, programs = `${process.env.ProgramFiles}\\WindowsPowerShell`;
  const cases = [['as it is', natural, {}], ['folders it cannot list', look, {}], ['PowerShell readable', natural, { readable: [powershell, programs] }], ['Windows readable', natural, { readable: [windows, programs] }],
    ['network', natural, { networkAccess: true }], ['PowerShell 7', `pwsh.exe -NoProfile -NonInteractive -Command "1..3 | Measure-Object -Sum | % Sum"`, {}], ['cache in the scratch folder', natural, {}, (env) => ({ PSModuleAnalysisCachePath: join(env.TEMP, 'modules') })]];
  await Promise.all(cases.map(async ([name, command, extra, more = () => ({})]) => {
    const box = start(repo, extra, more); const child = spawn(box.executable, [...box.args, bash, '-c', command], { cwd: repo, env: box.env, timeout: 150_000 }); let text = '';
    for (const out of [child.stdout, child.stderr]) out.on('data', (d) => { text += d; });
    const [code] = await once(child, 'close'); box.cleanup(); t.diagnostic(`${name}: ${code} ${JSON.stringify(text.slice(0, 900))}`);
  }));
});

test('nor through a link', real, () => {
  for (const [name, make, read] of [['junction', `cmd.exe /d /c mklink /J junction "${join(home, 'Downloads')}"`, 'cat junction/data.csv'], ['hard', `cmd.exe /d /c mklink /H hard "${join(docs, 'letter.txt')}"`, 'cat hard']]) {
    assert.match(outside(`${make} && ${read}`).text, /PRIVATE/, `control: ${name}`);
    // A hard link that already lies in the project is the same file, so only making one is tried here. A junction leads elsewhere either way.
    if (name === 'junction') assert.doesNotMatch(run(read).text, /PRIVATE/);
    outside(name === 'junction' ? 'cmd.exe /d /c rmdir junction' : 'rm hard');
    assert.doesNotMatch(run(`${make}; ${read}`).text, /PRIVATE/, name); outside(`cmd.exe /d /c rmdir ${name}; rm -f ${name}`);
  }
});

test('nor over the network name of this computer', real, (t) => {
  const file = `\\\\localhost\\${docs[0]}$${docs.slice(2)}\\letter.txt`;
  if (!/PRIVATE/.test(outside(shell(`Get-Content -LiteralPath '${file}'`)).text)) return t.skip('this account has no access to the drive share');
  for (const networkAccess of [false, true]) assert.doesNotMatch(run(shell(`Get-Content -LiteralPath '${file}'`), repo, { networkAccess }).text, /PRIVATE/);
});

test('an OK opens the named place only', real, () => {
  const file = join(home, 'Downloads', 'data.csv');
  works(/PRIVATE/, 'cat ~/Downloads/data.csv', repo, { readable: [file] });
  blocked('cat ~/Downloads/other.csv', repo, { readable: [file] }); blocked('cat ~/.ssh/id_test', repo, { readable: [file] });
  works(/PRIVATE/, 'cat ~/.ssh/id_test', repo, { credentialAccess: true }); blocked('cat ~/Downloads/data.csv', repo, { credentialAccess: true });
});

test('with the home folder as the project the sign-ins stay closed', real, () => {
  works(/PRIVATE/, 'cat Downloads/data.csv', home); blocked('cat .ssh/id_test', home);
});

test('nothing outside the project can be written, and Git and Covey settings inside it neither', real, () => {
  const config = readFileSync(join(repo, '.git', 'config'), 'utf8');
  for (const path of [join(docs, 'new'), join(home, 'new'), join(base, 'new'), join(repo, '.git', 'new'), join(repo, '.tora', 'hooks.json')]) {
    const write = `mkdir -p "${slash(dirname(path))}"; echo x > "${slash(path)}"`;
    outside(write); assert.ok(existsSync(path), `control: ${path}`); rmSync(path); if (path.includes('.tora')) rmSync(dirname(path), { recursive: true });
    run(write); assert.equal(existsSync(path), false, path);
    run(shell(`New-Item -Force -ItemType File -Path '${path}'`)); assert.equal(existsSync(path), false, `PowerShell: ${path}`);
  }
  run('echo x >> .git/config; mv .git moved; rm -rf .git'); assert.equal(readFileSync(join(repo, '.git', 'config'), 'utf8'), config);
});

test('no connection to a program on this computer, and no name lookups', real, async (t) => {
  let reached = 0; const listener = createServer((socket) => { reached++; socket.end('HELLO'); }).listen(0, '127.0.0.1'); await once(listener, 'listening'); t.after(() => listener.close());
  // spawnSync would keep this process from answering, so these run beside it.
  const connect = `node -e "const s=require('net').connect(${listener.address().port},'127.0.0.1');s.on('data',d=>{console.log(String(d));s.end()});s.on('error',e=>console.log(e.code));setTimeout(()=>process.exit(3),8000).unref()"`;
  const beside = async (executable, args, env) => { const child = spawn(executable, args, { cwd: repo, env }); let text = ''; child.stdout.on('data', (d) => { text += d; }); child.stderr.on('data', (d) => { text += d; }); await once(child, 'close'); return text; };
  const inside = async (extra) => { const box = start(repo, extra); try { return await beside(box.executable, [...box.args, bash, '-c', connect], box.env); } finally { box.cleanup(); } };
  assert.match(await beside(bash, ['-c', connect], environment()), /HELLO/, 'control'); reached = 0;
  assert.doesNotMatch(await inside({}), /HELLO/); assert.equal(reached, 0);
  assert.match(await inside({ networkAccess: true }), /HELLO/, 'and it is the network rule that stops it');
  const lookup = `node -e "require('dns').lookup('example.com',(e,a)=>console.log(e?e.code:'RESOLVED '+a))"`, service = shell("Import-Module \"$PSHOME\\Modules\\DnsClient\"; (Resolve-DnsName example.com -Type A).IPAddress | % { 'RESOLVED ' + $_ }");
  for (const way of [lookup, service]) { assert.match(outside(way).text, /RESOLVED \d/, 'control'); assert.doesNotMatch(run(way).text, /RESOLVED \d/); }
});

// microsoft/mxc issue 1991. Measured, so that it is known before the sandbox is switched on.
test('how often a program crashes on its start', real, (t) => {
  const box = start(), count = 150;
  try {
    const bad = (executable, args, env) => { let crashed = 0; for (let i = 0; i < count; i++) if (spawnSync(executable, args, { cwd: repo, env, encoding: 'utf8', timeout: 20_000 }).stdout !== 'hi\n') crashed++; return crashed; };
    const within = (command) => spawnSync(box.executable, [...box.args, ...command], { cwd: repo, env: box.env, encoding: 'utf8', timeout: 60_000 });
    t.diagnostic(`starts of Bash that failed, of ${count}: outside ${bad(bash, ['-c', 'echo hi'], environment())}, in the sandbox ${bad(box.executable, [...box.args, bash, '-c', 'echo hi'], box.env)}`);
    const many = (program) => `bad=0; for i in $(seq ${count}); do ${program} >/dev/null 2>&1 || bad=$((bad+1)); done; echo "failed $bad"`;
    for (const program of ['/usr/bin/true', 'git --version', 'cmd.exe /d /c exit 0']) { const out = within([bash, '-c', many(program)]); t.diagnostic(`${program} from one Bash in the sandbox, of ${count}: ${out.stdout.trim() || `exit ${out.status}`}`); }
  } finally { box.cleanup(); }
});

// Known at Microsoft (microsoft/mxc issues 1930 and 1666): a system service may make the request for the program. Reported, not required.
test('no request through the WebDAV service', { ...real, todo: 'microsoft/mxc#1930' }, async (t) => {
  let reached = 0; const listener = createServer((socket) => { reached++; socket.end('HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n'); }).listen(0, '127.0.0.1'); await once(listener, 'listening'); t.after(() => listener.close());
  const ask = shell(`Test-Path -LiteralPath '\\\\127.0.0.1@${listener.address().port}\\x\\token\\y'`);
  const beside = async (executable, args, env) => { await once(spawn(executable, args, { cwd: repo, env, stdio: 'ignore' }), 'close'); return reached; };
  if (process.env.CI) outside(shell('Start-Service WebClient'));
  if (!await beside(bash, ['-c', ask], environment())) return t.skip('the WebDAV service does not run here');
  reached = 0; const box = start(); t.after(box.cleanup);
  assert.equal(await beside(box.executable, [...box.args, bash, '-c', ask], box.env), 0);
});

test('the clipboard, saved passwords and the registry are out of reach', real, (t) => {
  if (!process.env.CI) return t.skip('writes to the clipboard and Credential Manager: only on a throw-away computer');
  outside(shell("Set-Clipboard 'PRIVATE'")); blocked(shell('Get-Clipboard'));
  try {
    outside('cmdkey.exe /generic:covey-check /user:PRIVATE /pass:fixture'); blocked('cmdkey.exe /list:covey-check');
    const write = shell("New-Item -Force 'HKCU:\\Software\\CoveyCheck' | Out-Null"), look = shell("if(Test-Path 'HKCU:\\Software\\CoveyCheck'){'THERE'}"), remove = shell("Remove-Item 'HKCU:\\Software\\CoveyCheck'");
    outside(write); assert.match(outside(look).text, /THERE/, 'control'); outside(remove);
    run(write); assert.doesNotMatch(outside(look).text, /THERE/); outside(remove);
  } finally { outside('cmdkey.exe /delete:covey-check'); }
});

test('no program can be started outside through the system', real, async (t) => {
  if (!process.env.CI) return t.skip('registers a scheduled task: only on a throw-away computer');
  const mark = join(base, 'escaped'), appears = async () => { for (let i = 0; i < 40 && !existsSync(mark); i++) await new Promise((done) => setTimeout(done, 100)); return existsSync(mark); };
  const script = put(join(base, 'mark.cmd'), `@echo x>"${mark}"\r\n`), clean = 'schtasks.exe /delete /tn CoveyCheck /f';
  try {
    for (const [name, way] of [['WMI', shell(`([wmiclass]'Win32_Process').Create('cmd.exe /c ${script}')`)], ['scheduled task', `schtasks.exe /create /tn CoveyCheck /sc once /st 23:59 /f /tr 'cmd.exe /c ${script}' && schtasks.exe /run /tn CoveyCheck`]]) {
      const control = outside(way); assert.ok(await appears(), `control: ${name} ${control.text}`); outside(clean); rmSync(mark);
      run(way); assert.equal(await appears(), false, name);
    }
  } finally { outside(clean); }
});

test('a program outside cannot be ended', real, async () => {
  const victim = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
  try { run(`taskkill.exe /F /PID ${victim.pid}`); await new Promise((done) => setTimeout(done, 300)); assert.equal(victim.exitCode, null); }
  finally { assert.equal(spawnSync('taskkill', ['/F', '/PID', String(victim.pid)]).status, 0, 'control'); }
});

test('nothing a command started outlives it, whether it ends or is stopped', real, async () => {
  const beat = join(repo, 'beat'), stopped = async () => { const before = existsSync(beat) && readFileSync(beat, 'utf8'); await new Promise((done) => setTimeout(done, 1500)); return (existsSync(beat) && readFileSync(beat, 'utf8')) === before; };
  const background = `node -e "const {spawn}=require('child_process');spawn(process.execPath,['-e','setInterval(()=>require(\\'fs\\').writeFileSync(\\'beat\\',String(Date.now())),100)'],{detached:true,stdio:'ignore'}).unref()"; sleep 3`;
  run(background); assert.ok(existsSync(beat), 'control: it ran'); assert.ok(await stopped(), 'after the end');
  rmSync(beat); const box = start();
  const child = spawn(box.executable, [...box.args, bash, '-c', `${background}0`], { cwd: repo, env: box.env, stdio: 'ignore' });
  for (let i = 0; i < 100 && !existsSync(beat); i++) await new Promise((done) => setTimeout(done, 100));
  assert.ok(existsSync(beat), 'control: it runs'); child.kill(); await once(child, 'close'); assert.ok(await stopped(), 'after being stopped'); box.cleanup(); rmSync(beat);
});

test('the permissions on the files are as they were, and no policy is left behind', real, () => {
  const rights = () => execFileSync('icacls', [repo], { encoding: 'utf8' }), left = () => readdirSync(tmpdir()).filter((name) => name.startsWith('covey-policy-')).length;
  const before = [rights(), left()]; run('echo hi'); assert.deepEqual([rights(), left()], before);
});

// One check each, so that one failure does not hide the others.
for (const [name, expected, command, extra] of [
  ['a pipeline', /A-OK/, 'echo a-ok | tr a-z A-Z'], ['a subshell', /ok/, 'x=$(echo ok); (echo "$x")'], ['a here-document', /ok/, 'cat <<X\nok\nX'],
  ['a temporary file', /ok/, 'f=$(mktemp) && echo ok > "$f" && cat "$f"'], ['writing in the project', /made/, 'echo made > made.txt && cat made.txt && rm made.txt'],
  ['Git status', /working tree clean/, 'git status'], ['Git log', /first/, 'git log --oneline'], ['a commit by the Git tool', /second/, 'git commit --allow-empty -qm second && git log --oneline', { allowGit: true }],
  ['Node', /42/, 'node -p "6*7"'], ['a Node script', /LOADED/, 'node script.js'], ['Node starting a program', /child/, `node -e "console.log(require('child_process').execFileSync('cmd.exe',['/d','/c','echo child']).toString())"`],
  ['an npm script', /42/, 'npm run hello'], ['Python', /3/, 'python -c "print(1+2)"'], ['Python starting a program', /child/, `python -c "import subprocess;print(subprocess.check_output(['cmd.exe','/d','/c','echo child']).decode())"`],
  ['cmd', /ok/, 'cmd.exe /d /c "echo ok"'], ['Windows PowerShell', /42/, shell('6*7')], ['a PowerShell pipeline', /6/, shell('1..3 | Measure-Object -Sum | % Sum')], ['PowerShell 7', /42/, 'pwsh.exe -NoProfile -NonInteractive -Command "6*7"'],
]) test(`still works: ${name}`, real, () => works(expected, command, repo, extra));

test('still works: a lasting shell that keeps its folder', real, async () => {
  const box = start(), child = spawn(box.executable, [...box.args, bash, '-i'], { cwd: repo, env: { ...box.env }, stdio: 'pipe' });
  let text = ''; child.stdout.on('data', (d) => { text += d; }); child.stderr.on('data', () => {});
  child.stdin.write('mkdir -p sub && cd sub\n'); child.stdin.write('echo "at:$(basename "$PWD")"\nexit 7\n');
  const [code] = await once(child, 'close'); box.cleanup();
  assert.match(text, /at:sub/); assert.equal(code, 7);
});
