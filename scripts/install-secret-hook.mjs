#!/usr/bin/env node
// Install a local pre-commit hook that runs scripts/scan-secrets.mjs --staged in every worktree of this clone.
// Local only (hooks are never committed). Remove with: rm "$(git rev-parse --git-common-dir)/hooks/pre-commit"
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

const MARK = '# covey-secret-scan';
const top = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
let common = execFileSync('git', ['rev-parse', '--git-common-dir'], { encoding: 'utf8' }).trim();
if (!isAbsolute(common)) common = join(top, common);
const hooksPath = (() => { try { return execFileSync('git', ['config', 'core.hooksPath'], { encoding: 'utf8' }).trim(); } catch { return ''; } })();
const dir = hooksPath ? (isAbsolute(hooksPath) ? hooksPath : join(top, hooksPath)) : join(common, 'hooks');
const hook = join(dir, 'pre-commit');
const body = `${MARK}
# Each worktree scans its own staged files; a checkout without the scanner is skipped.
root="$(git rev-parse --show-toplevel)"
if [ -f "$root/scripts/scan-secrets.mjs" ]; then
  node "$root/scripts/scan-secrets.mjs" --staged || {
    echo "Commit refused by the secret scan. If this is a false positive, mark the value as a fixture or use git commit --no-verify." >&2
    exit 1
  }
fi
`;
if (existsSync(hook)) {
  const current = readFileSync(hook, 'utf8');
  if (current.includes(MARK)) { console.log(`Already installed: ${hook}`); process.exit(0); }
  writeFileSync(hook, `${current.trimEnd()}\n\n${body}`);
  console.log(`Appended the secret scan to the existing hook: ${hook}`);
} else {
  writeFileSync(hook, `#!/bin/sh\n${body}`);
  console.log(`Installed: ${hook}`);
}
chmodSync(hook, 0o755);
