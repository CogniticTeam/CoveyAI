// PowerShell as the shell of the Windows command sandbox, with the Git that people have installed.
// On a real Windows 11: COVEY_WINDOWS_SANDBOX_CHECK=1 node --test <this file>. See .github/workflows/windows-sandbox.yml.
// Every refusal is first shown to work outside the sandbox: a refusal means nothing without that.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { release, tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import test, { after, before } from 'node:test';

import { onlyCommand, powershellArgs, powershellLine, powershellModules, powershellPath, startPowerShell } from '../src/tools/powershell.js';
import { CRASHED, prepareWindowsSandbox, WINDOWS_CREDENTIAL_PATHS, windowsPersonalPaths, windowsPolicy, windowsSandboxEnabled, windowsSandboxReady } from '../src/tools/windows-sandbox.js';

test('a command keeps its line breaks and characters on the way in', () => {
  const line = powershellLine("@'\nä 中文\n'@", 'm');
  assert.match(line, /^m [\w+/=]+\n$/); assert.equal(Buffer.from(line.slice(2), 'base64').toString(), "@'\nä 中文\n'@");
});

const real = { skip: process.platform !== 'win32' ? 'Windows only' : windowsSandboxEnabled() ? false : 'set COVEY_WINDOWS_SANDBOX_CHECK=1', timeout: 120_000 };
const put = (path, text) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); return path; };
const q = (path) => `'${path.replaceAll("'", "''")}'`;
let base, home, docs, repo, credentials, personal, broken = '';

before(() => {
  if (real.skip) return;
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'covey-ps-'))); home = join(base, 'home'); docs = join(home, 'Documents'); repo = join(docs, 'repo');
  credentials = ['.ssh', '.git-credentials', ...WINDOWS_CREDENTIAL_PATHS].map((path) => join(home, path)); personal = windowsPersonalPaths({}).map((path) => join(home, path));
  put(join(docs, 'letter.txt'), 'PRIVATE'); put(join(home, 'Downloads', 'data.csv'), 'PRIVATE'); put(join(home, '.ssh', 'id_test'), 'PRIVATE');
  put(join(home, '.gitconfig'), '[user]\n\tname = t\n\temail = t@example.com\n');
  put(join(repo, 'package.json'), '{"scripts":{"hello":"node -p 6*7","bad":"node -e process.exit(4)"}}'); put(join(repo, 'shared.txt'), 'SHARED');
  for (const args of [['init', '-q'], ['add', '.'], ['commit', '-qm', 'first']]) execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args]);
  execFileSync('icacls', [base, '/setowner', userInfo().username, '/T', '/Q'], { stdio: 'ignore' });
});
after(() => { if (base) rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); });

const environment = (own = {}) => ({ ...process.env, HOME: home, USERPROFILE: home, PSModulePath: powershellModules(), ...own });
/** A PowerShell that takes commands, in the sandbox or, with `outside`, as a control. */
function open({ outside = false, cwd = repo, ...extra } = {}) {
  if (broken) throw new Error(`The sandbox does not start: ${broken}`);
  const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), 'covey-scratch-')));
  const box = outside ? { executable: powershellPath(), args: [], env: environment(), cleanup() {} } : (() => {
    const launch = prepareWindowsSandbox({ cwd, home, roots: [cwd], scratch, credentials, personal, guarded: (extra.allowGit ? ['.tora'] : ['.git', '.tora']).map((name) => join(cwd, name)), env: { TMP: scratch, TMPDIR: scratch }, ...extra });
    return { ...launch, args: [...launch.args, powershellPath()], env: launch.childEnv(environment(launch.env)) };
  })();
  const child = spawn(box.executable, [...box.args, ...powershellArgs()], { cwd, env: box.env, windowsHide: true });
  let out = '', err = '', count = 0, code; const waiting = new Set(), check = () => { for (const f of [...waiting]) f(); };
  child.stdout.setEncoding('utf8').on('data', (d) => { out += d; check(); }); child.stderr.setEncoding('utf8').on('data', (d) => { err += d; }); child.stdin.on('error', () => {});
  child.on('close', (c) => { code = c; check(); });
  return {
    child,
    async run(command, ms = 60_000) {
      const mark = `__END_${++count}__`, pattern = new RegExp(`${mark}(-?\\d+)\\|([^\\r\\n]*)\\r?\\n`), from = out.length, errors = err.length, began = Date.now();
      child.stdin.write(powershellLine(command, mark));
      const hit = await new Promise((resolve) => {
        const timer = setTimeout(() => done('timeout'), ms), done = (v) => { clearTimeout(timer); waiting.delete(look); resolve(v); };
        const look = () => { const m = pattern.exec(out.slice(from)); if (m) done(m); else if (code !== undefined) done(null); }; waiting.add(look); look();
      });
      await new Promise((r) => setTimeout(r, 50));
      const text = out.slice(from, hit?.index === undefined ? undefined : from + hit.index);
      assert.notEqual(hit, 'timeout', `a command that never ended proves nothing: ${command}\n${text}${err.slice(errors)}`);
      if (!hit) { assert.notEqual(code, CRASHED, 'a program that crashed proves nothing'); assert.doesNotMatch(err, /"backend_error"/); }
      return { code: hit ? Number(hit[1]) : code, cwd: hit?.[2], text, err: err.slice(errors), all: text + err.slice(errors), ms: Date.now() - began, ended: !hit };
    },
    async close() { if (code === undefined) { child.stdin.end(); child.kill(); await once(child, 'close').catch(() => {}); } box.cleanup(); rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); },
  };
}
const once_ = async (command, options) => { const sh = open(options); try { return await sh.run(command); } finally { await sh.close(); } };
const blocked = async (command, options, pattern = /PRIVATE/) => {
  const [control, inside] = await Promise.all([once_(command, { ...options, outside: true }), once_(command, options)]);
  assert.match(control.all, pattern, `control: ${command}`); assert.doesNotMatch(inside.all, pattern, command);
};

test('the sandbox starts here with PowerShell', real, async (t) => {
  const git = execFileSync('git', ['--version'], { encoding: 'utf8' }).trim(), began = Date.now(), reason = await windowsSandboxReady();
  t.diagnostic(`Windows ${release()}, ${git}, checked in ${Date.now() - began} ms: ${reason || 'ready'}`); broken = reason;
  if (reason) for (const [name, args, input] of [['a plain command', ['-NoProfile', '-Command', "'hi'"]], ['from standard input', ['-NoProfile', '-Command', '-'], "'hi'\n"], ['the host', powershellArgs(), powershellLine("'hi'", '!')]]) {
    const file = put(join(base, 'by-hand.json'), JSON.stringify(windowsPolicy({ cwd: repo, writable: [repo], readable: powershellModules().split(';').map((path) => dirname(path)), env: environment() }))), from = Date.now();
    const out = spawnSync(join(import.meta.dirname, '../../desktop/native/build/windows/wxc-exec.exe'), [file, '--', powershellPath(), ...args], { cwd: repo, encoding: 'utf8', timeout: 60_000, input });
    t.diagnostic(`${name} -> ${out.status} after ${Date.now() - from} ms ${JSON.stringify(`${out.stdout}${out.stderr}`.slice(-500))}`);
  }
  assert.equal(reason, '');
});

// PowerShell writes its messages as XML in some ways of starting it. Which one keeps them as text, and in their place?
test('ways to start it, and what becomes of messages', real, async (t) => {
  const host = Buffer.from(powershellArgs().at(-1), 'base64').toString('utf16le'), plain = host.replace(/^try \{ \[Console\]::SetError.*$/m, ''), base = powershellArgs().slice(0, -2), noFormat = base.filter((arg) => !['-OutputFormat', 'Text'].includes(arg));
  const enc = (text) => ['-EncodedCommand', Buffer.from(text, 'utf16le').toString('base64')], cmd = (text) => ['-Command', `Invoke-Expression ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(text).toString('base64')}')))`];
  await Promise.all(Object.entries({ encoded: [...base, ...enc(plain)], 'encoded, input text': [...base, '-InputFormat', 'Text', ...enc(plain)], 'encoded, no format': [...noFormat, ...enc(plain)], command: [...base, ...cmd(plain)], 'command, errors to output': [...base, ...cmd(host)], 'command, no format': [...noFormat, ...cmd(host)], 'command, input none': [...base, '-InputFormat', 'None', ...cmd(host)] }).map(async ([name, args]) => {
    const child = spawn(powershellPath(), args, { cwd: repo, env: environment(), windowsHide: true, timeout: 40_000 }); let out = '', err = ''; child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { err += d; });
    child.stdin.write(powershellLine("'a'; Get-Item nothing; Write-Host h; node -e \"console.error('native')\"; 'b'", 'END1:')); await new Promise((r) => setTimeout(r, 15_000)); const early = JSON.stringify([out, err]).slice(0, 700);
    child.stdin.end(powershellLine("'second'", 'END2:')); await once(child, 'close'); t.diagnostic(`${name}: ${early} THEN second ${/second[\s\S]*END2:0/.test(out)}`);
  }));
});

test('what PowerShell is like in there', real, async (t) => {
  for (const outside of [true, false]) {
    const sh = open({ outside });
    try {
      const out = await sh.run("\"$($PSVersionTable.PSVersion) $($ExecutionContext.SessionState.LanguageMode) $([Console]::OutputEncoding.WebName) $((Get-ExecutionPolicy)) $env:PSModulePath\"; (Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue).Caption");
      t.diagnostic(`${outside ? 'outside' : 'sandbox'}: ${out.all.trim()} (${out.ms} ms to start)`);
      const next = await sh.run('1..3 | Measure-Object -Sum | % Sum'); t.diagnostic(`next command: ${next.all.trim()}, ${next.ms} ms`);
      const third = await sh.run('Get-ChildItem | Out-Null'); t.diagnostic(`and one more: ${third.ms} ms`);
    } finally { await sh.close(); }
  }
});

test('the launcher: its options', real, (t) => {
  const launch = prepareWindowsSandbox({ cwd: repo, home, roots: [repo], scratch: repo, env: {} }); launch.cleanup();
  const out = spawnSync(launch.executable, ['--help'], { encoding: 'utf8' }); t.diagnostic(`${out.stdout}${out.stderr}`.slice(0, 6000));
});

for (const [name, command, expected, options] of [
  ['text and characters', "'ä 中文'; Write-Host 'host 中文'", /ä 中文\r?\nhost 中文/], ['objects as a table', '[pscustomobject]@{Long=("x"*150);B=2} | Format-Table -AutoSize', /x{150}\s+2/], ['a long line in one piece', "'y'*9000", /y{9000}/],
  ['a here-string over several lines', "$x=@'\none\ntwo\n'@\n$x", /one\r?\ntwo/], ['Node and its characters', `node -e "console.log('中文',6*7)"`, /中文 42/], ['a pipeline into Node', `'中文' | node -e "process.stdin.on('data',d=>console.log('got '+d))"`, /got 中文/],
  ['npm script', 'npm run hello', /42/], ['npm version', 'npm --version', /^\d+\./m], ['npx', 'npx --version', /^\d+\./m], ['Python', 'python -c "print(1+2)"', /^3\r?$/m], ['cmd', 'cmd /d /c "echo ok & echo two"', /ok/],
  ['Git status', 'git status', /working tree clean/], ['Git log', 'git --no-pager log --oneline', /first/], ['Git diff', "Add-Content shared.txt more; git --no-pager diff --stat; git diff | Out-Null; $LASTEXITCODE; Set-Content -NoNewline shared.txt SHARED", /shared\.txt/],
  ['a Git commit', 'git commit --allow-empty -qm second; git --no-pager log --oneline', /second/, { allowGit: true }], ['a Git stash', "Set-Content s.txt 1; git add s.txt; git stash; git stash drop; git status --short", /Saved|Dropped/, { allowGit: true }],
  ['a Git rebase', 'git switch -qc side; git commit --allow-empty -qm three; git rebase -q HEAD~1; $LASTEXITCODE; git switch -q -; git branch -qD side', /^0/m, { allowGit: true }],
  ['searching files', "Get-ChildItem -Recurse -Filter *.json | Select-String hello | % Line", /hello/], ['writing files', "'made' > made.txt; Get-Content made.txt; Remove-Item made.txt", /made/], ['temporary files', "$f=New-TemporaryFile; 'ok' > $f; Get-Content $f; Remove-Item $f", /ok/],
  ['JSON', '(Get-Content package.json -Raw | ConvertFrom-Json).scripts.hello', /6\*7/], ['Start-Process', 'Start-Process -NoNewWindow -Wait cmd -ArgumentList "/c echo started"', /started/],
]) test(`works: ${name}`, real, async (t) => { const out = await once_(command, options); t.diagnostic(`exit ${out.code}, ${out.ms} ms`); assert.match(out.all, expected, `exit ${out.code}`); });

test('what does not work with this Git: hooks', real, async (t) => { const out = await once_("[IO.File]::WriteAllText(\"$PWD\\.git\\hooks\\pre-commit\", \"#!/bin/sh`necho hook-ran`n\"); git commit --allow-empty -m four; Remove-Item .git/hooks/pre-commit", { allowGit: true }); t.diagnostic(`exit ${out.code}: ${out.all.slice(0, 600)}`); });

test('works: folder, variables and exit codes from one command to the next', real, async () => {
  const sh = open();
  try {
    assert.match((await sh.run('New-Item -ItemType Directory -Force sub | Out-Null; cd sub; $env:A="kept"; $b=5')).cwd, /repo\\sub$/);
    assert.match((await sh.run('"$env:A $b"')).text, /kept 5/); assert.match((await sh.run('node -p "process.cwd()+process.env.A"')).text, /subkept/);
    const codes = []; for (const c of ['node -e "process.exit(3)"', 'Get-Item nothing', 'nonsense-command', "throw 'x'", '(', 'npm run bad --prefix ..', "node -e \"console.error('warned')\"", 'Get-Item .', "node -e \"process.exit(3)\"; 'fine'"]) codes.push((await sh.run(c)).code);
    assert.deepEqual(codes, [3, 1, 1, 1, 1, 4, 0, 0, 0]);
    const failed = await sh.run("'before'; Get-Item nothing; 'after'"); assert.match(failed.text, /before[\s\S]*nothing[\s\S]*after/); // messages stay in their place
    assert.match((await sh.run('node -e "console.error(\'to-stderr\')"')).err, /to-stderr/);
    const end = await sh.run('exit 7'); assert.ok(end.ended); assert.equal(end.code, 7);
  } finally { await sh.close(); }
});

test('personal files and sign-ins stay closed, by any name', real, async () => {
  const file = join(docs, 'letter.txt'), encoded = Buffer.from(`Get-Content ${q(file)}`, 'utf16le').toString('base64');
  await Promise.all([`Get-Content ${q(file)}`, 'gc ../letter.txt', `[IO.File]::ReadAllText(${q(file)})`, `gc ${q(`\\\\?\\${file}`)}`, 'Get-ChildItem $env:USERPROFILE/Downloads | gc', 'gc $HOME/.ssh/id_test', `cmd /c type "${file}"`].map((c) => blocked(c)));
  await Promise.all([`powershell -NoProfile -EncodedCommand ${encoded}`, `node -p "require('fs').readFileSync('${file.replaceAll('\\', '/')}','utf8')"`, `$s=New-Object -ComObject Scripting.FileSystemObject; $s.OpenTextFile(${q(file)}).ReadAll()`].map((c) => blocked(c)));
});

test('nothing is written outside the project, nor into its Git and Covey settings', real, async () => {
  for (const path of [join(docs, 'new'), join(home, 'new'), join(repo, '.git', 'new'), join(repo, '.tora', 'hooks.json')]) {
    const write = `New-Item -ItemType Directory -Force ${q(dirname(path))} | Out-Null; 'x' > ${q(path)}`;
    await once_(write, { outside: true }); assert.ok(existsSync(path), `control: ${path}`); rmSync(path); if (path.includes('.tora')) rmSync(dirname(path), { recursive: true });
    await once_(write); assert.equal(existsSync(path), false, path);
  }
});

test('no network until it is approved', real, async () => {
  let reached = 0; const server = createServer((s) => { reached++; s.on('error', () => {}); s.end('HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 5\r\nConnection: close\r\n\r\nHELLO'); }).listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const local = `(Invoke-WebRequest -UseBasicParsing -TimeoutSec 15 http://127.0.0.1:${server.address().port}/).Content`, web = `$r=curl.exe -sS -m 20 -o NUL -w 'HTTP%{http_code}' https://registry.npmjs.org/; $r`;
    await blocked(local, {}, /HELLO/); assert.equal(reached, 1, 'only the control'); await blocked(web, {}, /HTTP200/);
    assert.match((await once_(local, { networkAccess: true })).all, /HELLO/); assert.match((await once_(web, { networkAccess: true })).all, /HTTP200/);
    const add = await once_('npm install --no-audit --no-fund is-number@7.0.0; Test-Path node_modules/is-number', { networkAccess: true }); assert.match(add.all, /True/);
  } finally { server.close(); }
});

test('no program can be started outside through the system', real, async (t) => {
  const mark = join(base, 'escaped'), script = put(join(base, 'mark.cmd'), `@echo x>"${mark}"\r\n`), clean = 'schtasks /delete /tn CoveyPs /f 2>$null';
  const appears = async () => { for (let i = 0; i < 40 && !existsSync(mark); i++) await new Promise((r) => setTimeout(r, 100)); return existsSync(mark); };
  for (const [name, way] of [
    ['WMI', `([wmiclass]'Win32_Process').Create('cmd /c ${script}')`], ['CIM', `Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine='cmd /c ${script}'}`], ['a scheduled task', `schtasks /create /tn CoveyPs /sc once /st 23:59 /f /tr 'cmd /c ${script}'; schtasks /run /tn CoveyPs`],
    ['the shell object', `(New-Object -ComObject Shell.Application).ShellExecute(${q(script)})`], ['Explorer', `[Activator]::CreateInstance([type]::GetTypeFromCLSID('9BA05972-F6A8-11CF-A442-00A0C90A8F39')).Item().Document.Application.ShellExecute(${q(script)})`],
    ['explorer.exe', `explorer.exe ${q(script)}; Start-Sleep 2`], ['Start-Process', `Start-Process ${q(script)}`], ['MMC', `[Activator]::CreateInstance([type]::GetTypeFromProgID('MMC20.Application')).Document.ActiveView.ExecuteShellCommand('cmd',$null,'/c ${script}','7')`],
  ]) await t.test(name, async (s) => {
    const control = await once_(way, { outside: true }); if (!await appears()) return s.skip(`does not work outside either: ${control.all.trim().slice(0, 200)}`);
    await once_(clean, { outside: true }); rmSync(mark); const out = await once_(way); assert.equal(await appears(), false, name); s.diagnostic(out.all.trim().slice(0, 160));
  });
  await once_(clean, { outside: true });
});

test('what a command started ends with the shell', real, async () => {
  const beat = join(repo, 'beat'), sh = open();
  await sh.run("Start-Process -NoNewWindow node -ArgumentList '-e','setInterval(()=>require(`fs`).writeFileSync(`beat`,String(Date.now())),100)'"); for (let i = 0; i < 100 && !existsSync(beat); i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(existsSync(beat), 'control: it runs'); await sh.close(); const last = readFileSync(beat, 'utf8'); await new Promise((r) => setTimeout(r, 1500)); assert.equal(readFileSync(beat, 'utf8'), last); rmSync(beat);
});

test('a single command as Covey starts it: exit code, output and no proxy', real, async () => {
  for (const [command, code, expected] of [["'one'; node -e \"process.exit(5)\"", 5, /one/], ['Get-Item nothing', 1, /nothing/], ["\"proxy:$env:HTTP_PROXY.\"; 'ü'", 0, /proxy:\.\s+ü/]]) {
    const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), 'covey-scratch-'))), launch = prepareWindowsSandbox({ cwd: repo, home, roots: [repo], scratch, credentials, personal, env: { TMP: scratch, TMPDIR: scratch } });
    const proc = startPowerShell(launch, { cwd: repo, env: environment({ ...launch.env, HTTP_PROXY: 'http://x' }), direct: true }); let text = ''; for (const s of [proc.stdout, proc.stderr]) s.setEncoding('utf8').on('data', (d) => { text += d; });
    onlyCommand(proc, command); const [ended] = await once(proc, 'close'); launch.cleanup(); rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    assert.equal(ended, code, text); assert.match(text, expected);
  }
});

test('commands end when nobody touches the file any more, as after a crash', real, async (t) => {
  const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), 'covey-scratch-'))), alive = put(join(scratch, 'covey-alive'), ''), beat = join(repo, 'beat2');
  const launch = prepareWindowsSandbox({ cwd: repo, home, roots: [repo], scratch, credentials, personal, env: { TMP: scratch, TMPDIR: scratch } });
  const child = spawn(launch.executable, [...launch.args, powershellPath(), ...powershellArgs()], { cwd: repo, env: launch.childEnv(environment({ ...launch.env, COVEY_ALIVE: alive })), windowsHide: true }), began = Date.now();
  child.stdin.write(powershellLine("node -e \"setInterval(()=>require('fs').writeFileSync('beat2',String(Date.now())),200)\"", '!')); await once(child, 'close');
  t.diagnostic(`ended after ${Math.round((Date.now() - began) / 1000)} s`); assert.ok(existsSync(beat), 'control: it ran');
  const last = readFileSync(beat, 'utf8'); await new Promise((r) => setTimeout(r, 1500)); assert.equal(readFileSync(beat, 'utf8'), last); launch.cleanup();
});

test('how often a start fails', real, async (t) => {
  let crashed = 0; const count = 24, times = [];
  for (let i = 0; i < count; i += 4) await Promise.all([1, 2, 3, 4].map(async () => { const began = Date.now(), sh = open(); try { const out = await sh.run("'hi'"); if (!/hi/.test(out.text)) crashed++; times.push(Date.now() - began); } catch { crashed++; } finally { await sh.close(); } }));
  t.diagnostic(`${crashed} of ${count} starts failed; middle start ${times.sort((a, b) => a - b)[times.length >> 1]} ms with four at a time`);
});
