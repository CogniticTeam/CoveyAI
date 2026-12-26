// Times the local work a task waits for, on a generated project, in the checkout given by --root.
// node scripts/eval-harness/perf.mjs [--root <checkout>] [--runs 5]
// "freeze" is the longest stretch in which the process, which the app's window shares, answered nothing else.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? fallback : process.argv[i + 1]; };
const root = resolve(arg('root', join(dirname(fileURLToPath(import.meta.url)), '../..'))), runs = Number(arg('runs', 5));
const base = realpathSync(mkdtempSync(join(tmpdir(), 'covey-perf-')));
process.env.TORA_HOME = join(base, 'home');
const core = path => import(pathToFileURL(join(root, 'packages/core/src', path)).href);
const { grepTool } = await core('tools/builtin.js'), { searchTool } = await core('tools/semantic.js'), { snapshot } = await core('tools/checkpoint.js');
const results = {};
async function measure(name, work) {
  let freeze = 0, last = performance.now();
  const timer = setInterval(() => { const now = performance.now(); freeze = Math.max(freeze, now - last - 1); last = now; }, 1);
  await new Promise(done => setTimeout(done, 5));
  const started = performance.now();
  await work();
  const ms = performance.now() - started;
  await new Promise(done => setTimeout(done, 5));
  clearInterval(timer);
  (results[name] ??= []).push([ms, freeze]);
}
try {
  for (let run = 0; run < runs; run++) {
    const cwd = join(base, `p${run}`), ctx = { cwd, sandboxRoots: [cwd] }, sessionId = `s${run}`;
    for (let i = 0; i < 3000; i++) {
      const path = join(cwd, 'src', `d${i % 60}`, `file${i}.js`);
      if (i < 60) mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, Array.from({ length: 120 }, (_, n) => `export function handler${i}_${n}(request) { return request.value + ${n}; }`).join('\n'));
    }
    await measure('grep, no match', () => grepTool.execute({ pattern: 'missing(Name|Thing)\\d+' }, ctx, {}));
    await measure('code search, first', () => searchTool.execute({ query: 'handler request' }, ctx, {}));
    await measure('code search, again', () => searchTool.execute({ query: 'handler17_5' }, ctx, {}));
    await measure('checkpoint, first', () => snapshot(cwd, { sessionId, turn: 1 }));
    writeFileSync(join(cwd, 'src/d0/file0.js'), 'changed');
    await measure('checkpoint, after one edit', () => snapshot(cwd, { sessionId, turn: 2 }));
    rmSync(cwd, { recursive: true, force: true });
  }
  const median = values => Math.round(values.sort((a, b) => a - b)[values.length >> 1]);
  console.log(JSON.stringify(Object.fromEntries(Object.entries(results).map(([name, rows]) => [name, { ms: median(rows.map(r => r[0])), freezeMs: median(rows.map(r => r[1])) }])), null, 1));
} finally { rmSync(base, { recursive: true, force: true }); }
