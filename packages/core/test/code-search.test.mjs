import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';

const base = realpathSync(mkdtempSync(join(tmpdir(), 'covey-search-')));
process.env.TORA_HOME = join(base, 'home');
const { grepTool, globTool } = await import('../src/tools/builtin.js');
const { searchTool, searchIndex, buildSemanticIndex } = await import('../src/tools/semantic.js');
after(() => rmSync(base, { recursive: true, force: true }));
let count = 0;
function project(files) {
  const cwd = join(base, `p${++count}`);
  for (const [path, text] of Object.entries(files)) { mkdirSync(join(cwd, path, '..'), { recursive: true }); writeFileSync(join(cwd, path), text); }
  return { cwd, sandboxRoots: [cwd] };
}

test('a search sees edits, new files and deletions made since the last one', async () => {
  const ctx = project({ 'a.js': 'export function alphaThing() {}\n', 'b.js': '// alphaThing is used here\n' });
  assert.equal(searchIndex(ctx.cwd, 'alphaThing').hits[0].line, 1);
  writeFileSync(join(ctx.cwd, 'a.js'), '// one\n// two\nexport function alphaThing() {}\n');
  writeFileSync(join(ctx.cwd, 'c.js'), 'alphaThing();\n');
  rmSync(join(ctx.cwd, 'b.js'));
  const { hits } = searchIndex(ctx.cwd, 'alphaThing');
  assert.deepEqual([hits[0].file, hits[0].line, hits[0].definition], ['a.js', 3, true]);
  assert.deepEqual(hits.map(h => h.file).sort(), ['a.js', 'c.js']);
  assert.equal(buildSemanticIndex(ctx.cwd).reused, 2);
});

test('a rare word outweighs common ones, and a definition is found behind many uses', async () => {
  const noise = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`n${i}.js`, 'const user = load(user, state);\n'.repeat(40)]));
  const ctx = project({ ...noise, 'z.js': 'quarantineUser(user);\n'.repeat(30) + 'function quarantineUser(user) {}\n' });
  const text = await searchTool.execute({ query: 'quarantineUser state', limit: 3 }, ctx, {});
  assert.match(text.split('\n')[1], /★ z\.js:31/);
});

test('Search stays inside the workspace', async () => {
  const ctx = project({ 'a.js': 'x' });
  assert.equal((await searchTool.execute({ query: 'x', path: '../..' }, ctx, { structuredErrors: true })).ok, false);
});

test('Grep and Glob look at sources first and say what they left out', async () => {
  const ctx = project({ 'src/a.js': 'needle\n', 'dist/a.js': 'needle\n', 'build/only.js': 'hidden\n' });
  const found = await grepTool.execute({ pattern: 'needle' }, ctx, {});
  assert.match(found, /^src\/a\.js:1: needle\n（没有搜索生成目录 .*dist/);
  assert.match(await grepTool.execute({ pattern: 'needle', path: 'dist' }, ctx, {}), /^dist\/a\.js:1/);
  assert.match(await grepTool.execute({ pattern: 'hidden' }, ctx, {}), /^build\/only\.js:1/);
  assert.match(await globTool.execute({ pattern: 'dist/*.js' }, ctx, {}), /^dist\/a\.js(\n（|$)/);
  assert.doesNotMatch((await globTool.execute({ pattern: '**/*.js' }, ctx, {})).split('\n（')[0], /dist/);
});

test('a runaway pattern is stopped and explained, and the app keeps responding', async () => {
  const ctx = project({ 'a.txt': 'a'.repeat(60) + '!\n' });
  const started = performance.now();
  const result = await grepTool.execute({ pattern: '(a+)+$' }, ctx, { structuredErrors: true });
  assert.equal(result.meta.failure.kind, 'timeout');
  assert.match(result.text, /a\.txt/);
  assert.ok(performance.now() - started < 4000);
});

test('a search over many files can be stopped and does not block', async () => {
  const ctx = project(Object.fromEntries(Array.from({ length: 1500 }, (_, i) => [`f${i}.txt`, 'some ordinary text\n'.repeat(200)])));
  const stop = new AbortController();
  let ticks = 0;
  const timer = setInterval(() => { if (++ticks === 2) stop.abort(); }, 1);
  await assert.rejects(grepTool.execute({ pattern: 'nothing(here|there)+' }, { ...ctx, signal: stop.signal }, {}), { code: 'ABORTED' });
  clearInterval(timer);
});
