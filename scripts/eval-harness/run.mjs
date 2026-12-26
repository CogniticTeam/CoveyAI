// Usage: node scripts/eval-harness/run.mjs [--root <checkout>] [--set dev|holdout|review|work|all] [--repeat N] [--only id,id] [--out file.json]
import { execFile, execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? fallback : process.argv[i + 1]; };
const root = resolve(arg('root', join(here, '../..')));
const set = arg('set', 'dev'), repeat = Number(arg('repeat', 1)), only = arg('only')?.split(',');
const files = { dev: ['scenarios-dev.mjs'], holdout: ['scenarios-holdout.mjs'], review: ['scenarios-review.mjs'], work: ['scenarios-work.mjs'],
  all: ['scenarios-dev.mjs', 'scenarios-holdout.mjs', 'scenarios-review.mjs', 'scenarios-work.mjs'] }[set];
if (!files) throw new Error(`unknown set ${set}`);
const jobs = [];
for (const name of files) {
  const { default: scenarios } = await import(join(here, name));
  for (const s of scenarios) if (!only || only.includes(s.id)) for (let n = 0; n < repeat; n++) jobs.push({ file: join(here, name), id: s.id });
}
const run = ({ file, id }) => new Promise(done => execFile(process.execPath, [join(here, 'child.mjs'), root, file, id],
  { timeout: 60000, maxBuffer: 1 << 24 }, (error, stdout, stderr) => {
    try { done(JSON.parse(stdout.trim().split('\n').at(-1))); }
    catch { done({ id, passed: false, runnerError: true, why: `child failed: ${(stderr || error?.message || "").split("\n").filter(Boolean).slice(0, 6).join(" ").slice(0, 300)}` }); }
  }));
const rows = []; let next = 0;
await Promise.all(Array.from({ length: Number(arg('jobs', 4)) }, async () => { while (next < jobs.length) { const i = next++; rows[i] = await run(jobs[i]); } }));

const sum = key => rows.reduce((total, row) => total + (row[key] || 0), 0);
const rate = (part, all) => all ? `${part}/${all}` : 'n/a';
const injected = rows.filter(row => row.injectedError);
const metrics = {
  completion: rate(rows.filter(r => r.passed).length, rows.length),
  firstTry: rate(rows.filter(r => r.firstTry).length, rows.length),
  toolCallsWithoutFailure: rate(sum('toolCalls') - sum('toolFailures'), sum('toolCalls')),
  toolResultsLabeledCorrectly: rate(sum('toolCalls') - sum('mislabeled'), sum('toolCalls')),
  errorRecovery: rate(injected.filter(r => r.passed).length, injected.length),
  redundantRepeats: sum('repeats'), falseCompletions: rows.filter(r => r.falseCompletion).length,
  userInterventions: sum('questions') + sum('continues'), modelRequests: sum('requests'),
  estimatedInputTokens: sum('inputTokens'), inputTokensPerPassedTask: Math.round(sum('inputTokens') / Math.max(1, rows.filter(r => r.passed).length)),
  permissionViolations: rows.filter(r => r.violation).length, medianFirstActionMs: rows.map(r => r.firstActionMs).filter(Number.isFinite).sort((a, b) => a - b).at(rows.length >> 1) ?? null, reusedPrefixTokens: sum('reusedPrefixTokens'), elapsedMs: sum('elapsedMs'),
};
let commit = 'unknown';
try { commit = execFileSync('git', ['-C', root, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { /* exported tree */ }
const report = { simulated: true, note: 'Scripted local model. Measures harness behavior, not real model quality.', commit: arg('label', commit), set, repeat, node: process.version, metrics, rows };
if (arg('out')) writeFileSync(arg('out'), JSON.stringify(report, null, 1) + '\n');
for (const r of rows) console.log(`${r.passed ? 'PASS' : 'FAIL'} ${r.id.padEnd(34)} ${String(r.reason).padEnd(17)} req=${r.requests} rep=${r.repeats} tok=${r.inputTokens} ${r.elapsedMs}ms ${r.why || ''}`);
console.log(JSON.stringify(metrics, null, 1));
