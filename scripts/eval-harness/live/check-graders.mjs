// The long tasks without a model: untouched, none may pass; with the work done by hand, each must.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tasks from './tasks-long.mjs';

let wrong = 0;
for (const task of tasks) {
  const cwd = mkdtempSync(join(tmpdir(), 'covey-grade-'));
  task.setup(cwd);
  const passes = extra => { const checks = task.verify(cwd, extra); return [Object.values(checks).every(Boolean), Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name)]; };
  const [early] = passes({ tools: [], all: '' });
  const all = task.solution(cwd);
  const [right, missing] = passes({ all, tools: [{ name: 'Bash', text: 'ok   删除后读不到' }] });
  if (early || !right) wrong++;
  console.log(`${!early && right ? 'ok  ' : 'BAD '} ${task.id}${early ? ' passes untouched' : ''}${missing.length ? ' missing: ' + missing.join('、') : ''}`);
  rmSync(cwd, { recursive: true, force: true });
}
process.exit(wrong ? 1 : 0);
