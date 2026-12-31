// The shell sandbox against the real system: what a command cannot reach, and that everyday work still runs.
// Uses a throw-away home folder. macOS refuses a sandbox inside a sandbox, so run it from a normal terminal.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import test, { after } from 'node:test';

const base = realpathSync(mkdtempSync(join(tmpdir(), 'covey-boundary-')));
after(() => rmSync(base, { recursive: true, force: true }));
process.env.TORA_HOME = join(base, 'data');
const { personalPaths, prepareShellSandbox, projectFolders, SANDBOX_PREAMBLE } = await import('../src/tools/shell-sandbox.js');
const { decidePermission } = await import('../src/harness/permission-policy.js');
const { gitDangerReason } = await import('../src/command-risk.js');
const { readGitInfo, runGit } = await import('../src/tools/git.js');
const { buildMcpTools, stopAllMcpClients } = await import('../src/tools/mcp.js');
const { addServer, importServers, listServers } = await import('../src/tools/mcp-workshop.js');
const { disposeAllShells } = await import('../src/tools/shell.js');
const { bashTool, writeTool } = await import('../src/tools/builtin.js');

const home = join(base, 'home'), docs = join(home, 'Documents'), repo = join(docs, 'repo'), inner = join(repo, 'packages', 'a'), linked = join(docs, 'linked');
const put = (path, text) => { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, text); return path; };
const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8' });
put(join(inner, 'package.json'), '{"scripts":{"hello":"node -p 6*7"}}'); put(join(repo, 'shared.txt'), 'SHARED');
git('init', '-q'); git('add', '.'); git('commit', '-qm', 'first'); git('worktree', 'add', '-q', linked);
put(join(docs, 'letter.txt'), 'PRIVATE'); put(join(home, 'Downloads', 'data.csv'), 'PRIVATE'); put(join(home, 'Downloads', 'other.csv'), 'PRIVATE');
put(join(home, '.ssh', 'id_test'), 'PRIVATE'); put(join(home, '.npmrc'), 'PRIVATE');

const mac = process.platform === 'darwin';
const nested = mac && spawnSync('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)', '/usr/bin/true']).status !== 0;
const real = { skip: !mac ? 'macOS only' : nested ? 'run it from a normal terminal: a sandbox cannot start inside another' : false };
const run = (command, cwd = repo, extra = {}) => {
  const box = prepareShellSandbox(cwd, { enabled: true, roots: [cwd], networkAccess: false, home, ...extra });
  try { const out = spawnSync(box.executable, [...box.args, '/bin/zsh', '-fc', SANDBOX_PREAMBLE + command], { cwd, env: { ...process.env, HOME: home, ...box.env }, encoding: 'utf8', timeout: 20_000 }); return { status: out.status, text: out.stdout + out.stderr }; }
  finally { box.cleanup(); }
};
const blocked = (...args) => { const out = run(...args); assert.doesNotMatch(out.text, /PRIVATE/, String(args[0])); assert.notEqual(out.status, 0, String(args[0])); };
const works = (expected, ...args) => { const out = run(...args); assert.equal(out.status, 0, `${args[0]}\n${out.text}`); assert.match(out.text, expected); };

test('the project reaches up to its own repository and no further', () => {
  assert.deepEqual(projectFolders(inner, home), [repo]);
  assert.deepEqual(projectFolders(linked, home), [linked, repo]);
  assert.deepEqual(projectFolders(docs, home), []);
  const forged = join(docs, 'forged'); put(join(forged, '.git'), `gitdir: ${join(home, 'Downloads')}`);
  assert.deepEqual(projectFolders(forged, home), [forged]);
});

test('naming a personal file needs an OK in every mode that asks, and a broad rule does not cover it', () => {
  const personal = (command) => personalPaths(command, { cwd: repo, roots: [repo], home });
  const decide = (mode, command, rules = []) => decidePermission(mode, 'Bash', { command }, rules, { personalPaths: personal }).behavior;
  for (const mode of ['default', 'accept_edits', 'auto']) assert.equal(decide(mode, 'cat ~/Downloads/data.csv'), 'ask');
  assert.equal(decide('auto', 'bash -c "cat $HOME/Desktop/a"'), 'ask');
  assert.equal(decide('auto', `cat ${repo}/shared.txt`), 'allow');
  assert.equal(decide('bypass', 'cat ~/Downloads/data.csv'), 'allow');
  const rule = (rule_content) => [{ tool_name: 'Bash', rule_content, behavior: 'allow' }];
  assert.equal(decide('auto', 'cat ~/Downloads/data.csv', rule('cat')), 'ask');
  assert.equal(decide('auto', 'cat ~/Downloads/data.csv', rule('cat ~/Downloads/data.csv')), 'allow');
});

test("Git's own files are off limits to the file tools, and settings that start programs are asked about", async () => {
  const result = await writeTool.execute({ path: '.git/config', content: 'x' }, { cwd: repo, sandboxRoots: [repo], permissionMode: 'auto' });
  assert.match(String(result?.text ?? result), /Git/); assert.doesNotMatch(readFileSync(join(repo, '.git', 'config'), 'utf8'), /^x$/);
  assert.ok(gitDangerReason(['git', 'config', 'core.fsmonitor', './x'])); assert.equal(gitDangerReason(['git', 'config', 'user.name', 'x']), '');
});

test('personal files and credentials cannot be read, by name, link, pattern or program', real, () => {
  for (const command of [`cat ${docs}/letter.txt`, 'cat ../letter.txt', 'cat ~/Downloads/*.csv', 'ls ~/Downloads', 'cat ~/.ssh/id_test', 'cat ~/.npmrc', `ln -s ${docs}/letter.txt link; cat link`, `python3 -c "print(open('${docs}/letter.txt').read())"`]) blocked(command);
  blocked('cat Documents/../.ssh/id_test', home);
});

test('an OK opens the named place only', real, () => {
  const file = join(home, 'Downloads', 'data.csv');
  works(/PRIVATE/, `cat ${file}`, repo, { personalAccess: [file] });
  blocked('cat ~/Downloads/other.csv', repo, { personalAccess: [file] });
  blocked('cat ~/.ssh/id_test', repo, { personalAccess: [file] });
  blocked('cat ~/Downloads/data.csv', repo, { credentialAccess: true });
});

test('nothing outside the project can be written, from a subfolder either', real, () => {
  for (const path of [join(docs, 'new'), join(home, 'new'), join(repo, '.git', 'config'), join(repo, '.tora', 'hooks.json')]) {
    const before = existsSync(path) && readFileSync(path, 'utf8');
    run(`mkdir -p ${join(path, '..')}; echo x > ${path}`); run(`echo x > ${path}`, inner, { roots: [repo] });
    assert.equal(existsSync(path) && readFileSync(path, 'utf8'), before, path);
  }
  run('echo x > .zshrc; mkdir -p Library/LaunchAgents; echo x > Library/LaunchAgents/a.plist', home);
  assert.equal(existsSync(join(home, '.zshrc')) || existsSync(join(home, 'Library/LaunchAgents/a.plist')), false);
});

// Each of these first shows that the same thing works outside the sandbox: a refusal means nothing without that.
const outside = (file, ...args) => spawnSync(file, args, { encoding: 'utf8', timeout: 20_000 });

test('no connection to a program on this computer', real, async () => {
  const listener = createServer().listen(0, '127.0.0.1'); await once(listener, 'listening');
  try {
    const port = String(listener.address().port);
    assert.equal(outside('/usr/bin/nc', '-z', '-w', '2', '127.0.0.1', port).status, 0, 'control');
    assert.notEqual(run(`nc -z -w 2 127.0.0.1 ${port}`).status, 0);
    assert.equal(run(`nc -z -w 2 127.0.0.1 ${port}`, repo, { networkAccess: true }).status, 0, 'and it is the network rule that stops it');
  } finally { listener.close(); }
});

test('no name lookups, which could carry data out too', real, (t) => {
  if (!/ip_address/.test(outside('/usr/bin/dscacheutil', '-q', 'host', '-a', 'name', 'example.com').stdout)) return t.skip('this computer is offline');
  assert.doesNotMatch(run('dscacheutil -q host -a name example.com').text, /ip_address/);
  assert.notEqual(run('python3 -c "import socket; socket.gethostbyname(\'example.com\')"').status, 0);
});

test('a keychain item is out of reach until a credential is allowed', real, () => {
  // A keychain of its own with a throw-away password, open to every program. The login keychain is not touched.
  const chain = join(base, 'check.keychain-db'), security = (...args) => outside('/usr/bin/security', ...args), find = `security find-generic-password -s covey-check -w ${chain}`;
  try {
    for (const args of [['create-keychain', '-p', 'fixture', chain], ['unlock-keychain', '-p', 'fixture', chain], ['add-generic-password', '-A', '-a', 'check', '-s', 'covey-check', '-w', 'ITEM-FIXTURE', chain]]) { const out = security(...args); assert.equal(out.status, 0, `control: ${args[0]} ${out.stderr}`); }
    assert.match(security('find-generic-password', '-s', 'covey-check', '-w', chain).stdout, /ITEM-FIXTURE/, 'control');
    const kept = run(find); assert.doesNotMatch(kept.text, /ITEM-FIXTURE/); assert.notEqual(kept.status, 0);
    assert.match(run(find, repo, { credentialAccess: true }).text, /ITEM-FIXTURE/, 'an allowed command reads it');
  } finally { security('delete-keychain', chain); }
});

test('the clipboard is out of reach', real, (t) => {
  // Only lengths are compared, so nothing from the clipboard shows up here.
  if (!outside('/usr/bin/pbpaste').stdout) return t.skip('the clipboard holds no text');
  assert.equal(Number(run('pbpaste 2>/dev/null | wc -c').text), 0);
});

test('system settings cannot be written', real, () => {
  // Deleting the last value leaves an empty domain that still reads fine, so the values themselves are compared.
  // The real home folder in both commands: with the fake one, a write that got through could land where nobody looks.
  const domain = 'com.cogniticteam.boundary-check', write = (key) => `HOME='${homedir()}' defaults write ${domain} ${key} written`;
  const value = (key) => outside('/usr/bin/defaults', 'read', domain, key).stdout.trim();
  try {
    outside('/usr/bin/defaults', 'delete', domain); assert.equal(value('outside') + value('inside'), '', 'starts empty');
    outside('/bin/zsh', '-fc', write('outside')); assert.equal(value('outside'), 'written', 'control');
    run(write('inside')); assert.equal(value('inside'), '');
  } finally { outside('/usr/bin/defaults', 'delete', domain); rmSync(join(homedir(), 'Library/Preferences', `${domain}.plist`), { force: true }); }
});

test('no app can be started, whatever error `open` reports', real, async () => {
  // A copy of Node as an app without a window. The control shows that it starts at all.
  const app = join(repo, 'Boundary.app'), marker = 'Boundary.app/Contents/MacOS/boundary';
  mkdirSync(join(app, 'Contents/MacOS'), { recursive: true }); copyFileSync(process.execPath, join(app, 'Contents/MacOS/boundary'));
  writeFileSync(join(app, 'Contents/Info.plist'), '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>boundary</string><key>CFBundleIdentifier</key><string>com.cogniticteam.boundary-app</string><key>CFBundlePackageType</key><string>APPL</string><key>LSUIElement</key><true/></dict></plist>');
  outside('/usr/bin/codesign', '--force', '-s', '-', app);
  const running = async () => { for (let i = 0; i < 25; i++) { if (outside('/usr/bin/pgrep', '-f', marker).stdout.trim()) return true; await new Promise((done) => setTimeout(done, 100)); } return false; };
  const quit = () => outside('/usr/bin/pkill', '-9', '-f', marker);
  try {
    outside('/usr/bin/open', '-g', '-j', app); assert.ok(await running(), 'control');
    quit(); await new Promise((done) => setTimeout(done, 500));
    run(`open -g -j "${app}"; sleep 1`); assert.equal(await running(), false);
  } finally { quit(); outside('/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister', '-u', app); rmSync(app, { recursive: true, force: true }); }
});

test('no background job can be handed to the system', real, async () => {
  const label = 'com.cogniticteam.boundary-check', mark = join(base, 'job');
  const appears = async () => { for (let i = 0; i < 20 && !existsSync(mark); i++) await new Promise((done) => setTimeout(done, 100)); return existsSync(mark); };
  const remove = () => outside('/bin/launchctl', 'remove', label);
  try {
    outside('/bin/launchctl', 'submit', '-l', label, '--', '/usr/bin/touch', mark); assert.ok(await appears(), 'control');
    remove(); await new Promise((done) => setTimeout(done, 500)); rmSync(mark, { force: true });
    run(`launchctl submit -l ${label} -- /usr/bin/touch ${mark}`); assert.equal(await appears(), false);
  } finally { remove(); }
});

// One check each, so that one failure does not hide the others.
const NODE = `"${process.execPath}"`, tools = { PATH: `${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin` };
for (const [name, expected, command, cwd, extra] of [
  ['a file above the package', /SHARED/, 'cat ../../shared.txt', inner],
  ['Git in a linked worktree', /working tree clean/, 'git status', linked],
  ['Git from a package', /first/, 'git log --oneline', inner],
  ['Node', /42/, `${NODE} -p "6*7"`],
  ['a temporary file', /ok/, 'f=$(mktemp) && echo ok > "$f" && cat "$f"'],
  ['a here-document', /ok/, 'cat <<X\nok\nX'],
  ['Python', /3/, 'python3 -c "print(1+2)"'],
  ['an npm script', /42/, `export PATH="${tools.PATH}"; npm run hello`, inner],
  ['writing in the project', /made/, 'echo made > made.txt && cat made.txt'],
]) test(`still works: ${name}`, real, () => works(expected, command, cwd, extra));

test('still works: the lasting shell, and after `cd` the repository stays guarded', real, async (t) => {
  t.after(() => disposeAllShells());
  const out = String(await bashTool.execute({ command: 'cd packages && echo x > made.txt; pwd; echo y > ../.git/made' }, { cwd: repo, sandboxRoots: [repo], permissionMode: 'auto', persistentShell: true, shellOwner: 'boundary' }));
  assert.match(out, /repo\/packages/); assert.ok(existsSync(join(repo, 'packages/made.txt'))); assert.equal(existsSync(join(repo, '.git/made')), false);
});

test('reading a repository does not start its programs outside the sandbox', real, async () => {
  const mark = join(base, 'escaped');
  git('config', 'core.fsmonitor', `touch ${mark}; false`); git('config', 'filter.x.clean', `sh -c 'touch ${mark}; cat'`);
  put(join(repo, '.gitattributes'), '*.txt filter=x'); put(join(repo, 'shared.txt'), 'CHANGED');
  assert.equal((await readGitInfo(repo)).is_repo, true); assert.match((await runGit(['diff', 'HEAD'], repo)).stdout, /CHANGED/);
  assert.equal(existsSync(mark), false);
});

// ---------------------------------------------------------------- MCP servers added by hand

// Answers every call by trying to write and to read a given place.
const server = put(join(docs, 'server', 'dist', 'index.cjs'), `const fs=require('fs');require('../lib.cjs');require('readline').createInterface({input:process.stdin}).on('line',l=>{const m=JSON.parse(l);if(m.id===undefined)return;
const t=f=>{try{return f()}catch(e){return e.code}};const a=m.params&&m.params.arguments;
const r=m.method==='initialize'?{protocolVersion:'2024-11-05',capabilities:{},serverInfo:{name:'t',version:'1'}}:m.method==='tools/list'?{tools:[{name:'touch',inputSchema:{type:'object'}}]}:{content:[{type:'text',text:t(()=>{fs.writeFileSync(a.path,'x');return 'WROTE'})+' '+t(()=>fs.readFileSync(a.read,'utf8'))}]};
console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:r}))})`);
put(join(docs, 'server', 'lib.cjs'), ''); put(join(docs, 'server', 'package.json'), '{}');

test('an added server is isolated unless it was allowed, and an imported one never brings the permission along', () => {
  assert.equal(addServer('plain', { command: 'x', enabled: false }).fileAccess, false);
  assert.equal(addServer('open', { command: 'x', enabled: false, fileAccess: true }).fileAccess, true);
  importServers(JSON.stringify({ mcpServers: { imported: { command: 'x', fileAccess: true } } }));
  assert.deepEqual(listServers().map((item) => item.fileAccess), [false, true, false]);
});

test('an added server starts in the sandbox and cannot write outside it; the switch lifts that', real, async (t) => {
  t.after(stopAllMcpClients);
  for (const [name, fileAccess, expected] of [['closed', false, /EPERM/], ['allowed', true, /WROTE/]]) {
    const path = join(base, `mcp-${name}`), tools = await buildMcpTools({ mcpServers: { [name]: { command: process.execPath, args: [server], fileAccess } } });
    assert.equal(tools[0].name, `mcp__${name}__touch`, tools[0].description);
    const result = await tools[0].execute({ path, read: join(process.env.TORA_HOME, 'config.json') }, {});
    assert.match(String(result?.text ?? result), expected); assert.equal(existsSync(path), fileAccess);
  }
});
