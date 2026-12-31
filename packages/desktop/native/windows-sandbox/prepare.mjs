#!/usr/bin/env node
// Puts together the source of Covey's Windows sandbox programs: Codex at one fixed commit, with the changes below, and launcher/.
//   node packages/desktop/native/windows-sandbox/prepare.mjs <empty folder> [existing Codex checkout]
//   node packages/desktop/native/windows-sandbox/prepare.mjs --digest    one number for everything the programs are made from
// Every change has to fit exactly. A new Codex version that moved something stops here instead of building half changed.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE = { url: 'https://github.com/openai/codex.git', commit: 'cfbdbdcc4a6308425c91e70d30fca332f1bdd530' };
// Only what the sandbox needs, found by following its Cargo.toml.
const CRATES = ['windows-sandbox-rs', 'protocol', 'async-utils', 'execpolicy-rules', 'ext/items', 'network-policy-types', 'utils/absolute-path', 'utils/cache', 'utils/cached-str', 'utils/image', 'utils/json-equality', 'utils/model-facing-id', 'utils/path-uri', 'utils/process', 'utils/pty', 'utils/redacted-string', 'utils/string', 'utils/cargo-bin'];
const own = dirname(fileURLToPath(import.meta.url)), out = resolve(process.argv[2] ?? ''), given = process.argv[3];
if (process.argv[2] === '--digest') {
  const hash = createHash('sha256');
  // Git may give a text other line ends on Windows.
  for (const name of ['prepare.mjs', 'Cargo.lock', 'launcher/Cargo.toml', 'launcher/src/main.rs', 'no-http/lib.rs', 'no-telemetry/lib.rs']) hash.update(`${name}\n${readFileSync(join(own, name), 'utf8').replaceAll('\r\n', '\n')}\n`);
  console.log(hash.digest('hex'));
  process.exit(0);
}
if (!process.argv[2] || existsSync(out) && readdirSync(out).length) throw new Error('Name an empty folder');
mkdirSync(out, { recursive: true });

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const codex = given ?? join(out, '.codex');
if (!given) { git('init', '-q', codex); git('-C', codex, 'fetch', '-q', '--depth', '1', SOURCE.url, SOURCE.commit); git('-C', codex, 'checkout', '-q', 'FETCH_HEAD'); }
if (git('-C', codex, 'rev-parse', 'HEAD') !== SOURCE.commit || git('-C', codex, 'status', '--porcelain')) throw new Error('Not the expected Codex source');

const from = join(codex, 'codex-rs'), text = (path) => readFileSync(path, 'utf8');
for (const crate of CRATES) cpSync(join(from, crate), join(out, crate), { recursive: true });
for (const file of ['LICENSE', 'NOTICE']) cpSync(join(codex, file), join(out, file));
cpSync(join(own, 'launcher'), join(out, 'launcher'), { recursive: true });
// Codex's build settings. They put Microsoft's C++ runtime into the programs: not every computer has it.
cpSync(join(from, '.cargo', 'config.toml'), join(out, '.cargo', 'config.toml'));
if (!text(join(out, '.cargo', 'config.toml')).includes('+crt-static')) throw new Error('The C++ runtime would no longer be built in');

// The workspace, with the web client and the telemetry replaced by empty stand-ins.
const standIn = (folder, name, dependencies) => {
  mkdirSync(join(out, folder, 'src'), { recursive: true });
  writeFileSync(join(out, folder, 'Cargo.toml'), `[package]\nname = "${name}"\nversion = "0.0.0"\nedition = "2024"\nlicense = "Apache-2.0"\n\n[dependencies]\n${dependencies}\n`);
  cpSync(join(own, folder, 'lib.rs'), join(out, folder, 'src', 'lib.rs'));
};
standIn('no-telemetry', 'codex-otel', 'serde = { workspace = true, features = ["derive"] }');
standIn('no-http', 'codex-http-client', 'http = { workspace = true }');
let workspace = text(join(from, 'Cargo.toml'));
const members = [...CRATES, 'no-telemetry', 'no-http', 'launcher'];
workspace = workspace.replace(/^members = \[[\s\S]*?^\]/m, `members = [\n${members.map((one) => `    "${one}",`).join('\n')}\n]`)
  .replace(/^codex-otel = .*$/m, 'codex-otel = { path = "no-telemetry" }').replace(/^codex-http-client = .*$/m, 'codex-http-client = { path = "no-http" }');
// Without its C parts, so that no C compiler for Windows is needed. Only Codex's picture code uses it, which never runs here.
if (!/^blake3 = "([^"]+)"$/m.test(workspace)) throw new Error('blake3 is declared differently now');
workspace = workspace.replace(/^blake3 = ("[^"]+")$/m, 'blake3 = { version = $1, features = ["pure"] }');
// Replacements for parts of Codex that are not here. Cargo would download every one of them, a browser engine included.
workspace = workspace.replace(/^\[patch\.[^\]]*\]$[\s\S]*?(?=^\[(?!patch\.)|(?![\s\S]))/gm, '');
if (/^\[patch/m.test(workspace)) throw new Error('A replacement is left in the workspace');
writeFileSync(join(out, 'Cargo.toml'), workspace);
for (const file of ['rust-toolchain.toml', 'Cargo.lock']) cpSync(existsSync(join(own, file)) ? join(own, file) : join(from, file), join(out, file));

// Names that Windows keeps for the whole computer. With Codex's own, Covey and an installed Codex would take over each other's accounts and rules.
const NAMES = [
  ['CodexSandbox', 'CoveySandbox'], ['codex_sandbox_', 'covey_sandbox_'], ['codex_wfp_', 'covey_wfp_'], ['Codex Sandbox Offline', 'Covey Sandbox Offline'], ['Codex Windows Sandbox WFP', 'Covey Windows Sandbox WFP'],
  ['SOFTWARE\\OpenAI\\Codex\\', 'SOFTWARE\\CogniticTeam\\Covey\\'], ['OpenAI.CoveySandbox', 'CogniticTeam.CoveySandbox'], ['pipe\\codex-runner-', 'pipe\\covey-runner-'],
  ['codex-command-runner', 'covey-command-runner'], ['codex-windows-sandbox-setup', 'covey-windows-sandbox-setup'], ['CodexLastStop', 'CoveyLastStop'], ['Codex sandbox internal group', 'Covey sandbox internal group'],
];
const files = readdirSync(join(out, 'windows-sandbox-rs'), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile() && /\.(?:rs|toml|manifest)$/.test(entry.name)).map((entry) => join(entry.parentPath, entry.name));
const seen = new Map(NAMES.map(([old]) => [old, 0]));
let keys = 0;
for (const file of files) {
  let content = text(file);
  for (const [old, name] of NAMES) { const parts = content.split(old); seen.set(old, seen.get(old) + parts.length - 1); content = parts.join(name); }
  // Windows finds its network filters by these numbers. Covey's are made from Codex's, so they stay the same from build to build.
  if (/[\\/]wfp(?:\.rs$|[\\/])/.test(file)) content = content.replace(/from_u128\((0x[\da-f_]{30,})\)/g, (_all, key) => {
    keys++; const hex = createHash('sha256').update(`covey:${key}`).digest('hex'); return `from_u128(0x${hex.slice(0, 8)}_${hex.slice(8, 12)}_4${hex.slice(13, 16)}_a${hex.slice(17, 20)}_${hex.slice(20, 32)})`;
  });
  writeFileSync(file, content);
  const name = NAMES.reduce((now, [old, next]) => now.split(old).join(next), basename(file));
  if (name !== basename(file)) renameSync(file, join(dirname(file), name));
}
// Two rules of Covey's own.
const change = (path, old, next) => { const file = join(out, 'windows-sandbox-rs', 'src', path), content = text(file); if (content.split(old).length !== 2) throw new Error(`Not where it was: ${old}`); writeFileSync(file, content.replace(old, () => next)); };
// A command that is over takes with it what it started. Codex lets that go on, and nobody would end it.
change('bin/command_runner/win.rs', 'job.preserve_descendants()', 'job.terminate()');
// Bans on changing a file stay on it for the identity they were made for. Commands with other bans (a commit may change .git) get another.
change('cap.rs', 'codex_home.join("cap_sid")', 'codex_home.join(format!("cap_sid{}", std::env::var("COVEY_SANDBOX_SCOPE").unwrap_or_default()))');
for (const [old, count] of seen) if (!count) throw new Error(`Nothing is called ${old} any more`);
if (keys !== 14) throw new Error(`Expected 14 filter numbers, found ${keys}`);
rmSync(join(out, 'windows-sandbox-rs', 'BUILD.bazel'), { force: true });
if (!given) rmSync(codex, { recursive: true, force: true });
console.log(`Ready: ${out}`);
