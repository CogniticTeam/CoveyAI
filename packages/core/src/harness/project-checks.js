// Which checks a project offers, read from its manifests. Nothing is executed here and no project
// script is evaluated: a suggestion is only a command line the model may run through Bash, with the
// usual permission check.
import { closeSync, constants, existsSync, fstatSync, openSync, readSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { isInside } from '../security.js';
import { simpleCommandTokens } from '../tools/shell-argv.js';

const MAX_MANIFEST_BYTES = 256 * 1024;

function readManifest(path) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const stat = fstatSync(fd);
    if (!stat.isFile() || !stat.size || stat.size > MAX_MANIFEST_BYTES) return null;
    const buffer = Buffer.alloc(stat.size);
    return readSync(fd, buffer, 0, stat.size, 0) === stat.size ? buffer.toString('utf8') : null;
  } catch { return null; }
  finally { if (fd !== undefined) closeSync(fd); }
}

const PLACEHOLDER = /no test specified/i;

function nodeChecks(dir) {
  const text = readManifest(join(dir, 'package.json'));
  if (text === null) return null;
  let pkg;
  try { pkg = JSON.parse(text); } catch { return []; }
  const scripts = pkg?.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
  const usable = name => typeof scripts[name] === 'string' && scripts[name].trim() && !PLACEHOLDER.test(scripts[name]);
  const manager = /^(npm|pnpm|yarn|bun)@/.exec(pkg.packageManager)?.[1]
    ?? (existsSync(join(dir, 'pnpm-lock.yaml')) ? 'pnpm' : existsSync(join(dir, 'yarn.lock')) ? 'yarn' : 'npm');
  const checks = [];
  if (usable('test')) checks.push({ kind: 'test', command: `${manager} test` });
  const types = ['typecheck', 'type-check', 'check-types', 'tsc'].find(usable);
  if (types) checks.push({ kind: 'types', command: `${manager} run ${types}` });
  else if (existsSync(join(dir, 'tsconfig.json')) && existsSync(join(dir, 'node_modules', '.bin', 'tsc'))) checks.push({ kind: 'types', command: 'npx tsc --noEmit' });
  if (usable('lint')) checks.push({ kind: 'lint', command: `${manager} run lint` });
  if (!checks.length && usable('build')) checks.push({ kind: 'build', command: `${manager} run build` });
  return checks;
}

function pythonChecks(dir) {
  const names = ['pyproject.toml', 'pytest.ini', 'setup.cfg', 'tox.ini', 'setup.py', 'requirements.txt'];
  if (!names.some(name => existsSync(join(dir, name)))) return null;
  const configured = existsSync(join(dir, 'pytest.ini')) || /\[tool\.pytest|\[tool:pytest\]/.test(`${readManifest(join(dir, 'pyproject.toml')) ?? ''}\n${readManifest(join(dir, 'setup.cfg')) ?? ''}`);
  const hasTests = ['tests', 'test'].some(name => {
    try { return readdirSync(join(dir, name)).some(file => /^test_.*\.py$|_test\.py$|^conftest\.py$/.test(file)); } catch { return false; }
  });
  return configured || hasTests ? [{ kind: 'test', command: 'python3 -m pytest -q' }] : [];
}

const DETECTORS = [
  nodeChecks,
  pythonChecks,
  dir => existsSync(join(dir, 'Cargo.toml')) ? [{ kind: 'test', command: 'cargo test' }] : null,
  dir => existsSync(join(dir, 'go.mod')) ? [{ kind: 'test', command: 'go test ./...' }] : null,
  dir => existsSync(join(dir, 'Package.swift')) ? [{ kind: 'test', command: 'swift test' }] : null,
  dir => /^test\s*:/m.test(readManifest(join(dir, 'Makefile')) ?? '') ? [{ kind: 'test', command: 'make test' }] : null,
];

/**
 * The checks closest to a changed file: its own package first, then the ones around it, up to the workspace.
 * @returns {Array<{kind: 'test'|'types'|'lint'|'build', command: string, directory: string}>} `directory` is relative to root
 */
export function projectChecks(root, path = '') {
  const start = dirname(resolve(root, path || 'x'));
  for (let dir = isInside(start, root) ? start : root; ; dir = dirname(dir)) {
    const found = DETECTORS.map(detect => detect(dir)).filter(Boolean).flat();
    if (found.length) return found.map(check => ({ ...check, directory: relative(root, dir) }));
    if (dir === root || dirname(dir) === dir) return [];
  }
}

// What a command checks, for the record of what was verified. Tests are recognised in verification-feedback.js.
const KINDS = [
  ['types', /^(?:(?:npx|bunx|pnpm(?: exec)?|yarn)\s+)?(?:tsc|vue-tsc|svelte-check|mypy|pyright)(?=\s|$)|^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:typecheck|type-check|check-types|tsc)(?=\s|$)|^(?:cargo\s+check|go\s+vet)(?=\s|$)|^python3?\s+-m\s+(?:mypy|py_compile|compileall)(?=\s|$)|^node\s+--check(?=\s|$)/],
  ['lint', /^(?:(?:npx|bunx|pnpm(?: exec)?|yarn)\s+)?(?:eslint|biome|oxlint|ruff|flake8|pylint|golangci-lint|swiftlint|shellcheck)(?=\s|$)|^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?lint(?=\s|$)|^cargo\s+clippy(?=\s|$)/],
  ['build', /^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?build(?=\s|$)|^(?:cargo|go|swift|dotnet)\s+build(?=\s|$)|^(?:make|xcodebuild|(?:\.\/)?gradlew?\s+(?:build|assemble)|mvn\s+(?:compile|package))(?=\s|$)|^(?:npx\s+)?(?:vite|webpack|rollup|next)\s+build(?=\s|$)/],
];

/** @returns {null | 'types'|'lint'|'build'} only for a command whose exit code is the check's own */
export function checkKind(command) {
  const argv = simpleCommandTokens(String(command ?? '').replace(/\s+2>&1\s*$/, ''));
  if (!argv || argv.some(arg => /^(?:--help|-h|--version|--fix|--write|clean)$/.test(arg))) return null;
  const line = argv.join(' ');
  return KINDS.find(([, pattern]) => pattern.test(line))?.[0] ?? null;
}
