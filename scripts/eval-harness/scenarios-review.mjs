// Written for the second review: long and awkward runs aimed at the weak points of the first round.
import { assert, call, http, read, say, script, use, write } from './kit.mjs';

const TEST = (name, value) => `import test from 'node:test';import assert from 'node:assert/strict';import {v} from './v.mjs';test('${name}',()=>assert.equal(v,${value}));\n`;
const LOG = 'worker heartbeat ok, queue depth 3, latency 21 units\n'.repeat(190);
const BODY = n => Array.from({ length: 60 }, (_, i) => `row ${n}.${i} = "${'x'.repeat(24)}"`).join('\n') + '\n';
const asked = v => /结束前的核对结果/.test(v.last);
const sh = command => use(call('Bash', { command }));
const set = (from, to) => use(call('Edit', { path: 'v.mjs', old_string: `v=${from}`, new_string: `v=${to}` }));
const code = ({ cwd }) => { write(cwd, 'v.mjs', 'export const v=1;\n'); write(cwd, 'v.test.mjs', TEST('v', 3)); };

export default [
  { id: 'r-loop-with-full-context', category: '重复调用与死循环', kind: 'metric', prompt: '看看日志', cfg: { maxTokensBudget: 14000, maxTurns: 80 },
    setup: ({ cwd }) => { for (const n of 'ab') write(cwd, `${n}.log`, n + LOG); },
    model: v => use(call('Read', { path: `${'ab'[v.turn % 2]}.log` })),
    check: f => { assert.notEqual(f.reason, 'completed'); assert.ok(f.stats.requests < 40, `用了 ${f.stats.requests} 次请求`); } },

  { id: 'r-pauses-after-every-step', category: '复杂多步骤任务', prompt: '依次完成 6 个文件',
    model: v => {
      if (v.turn === 1) return use(call('ToolSearch', { query: 'Task' }));
      if (v.turn === 2) return use(...[1, 2, 3, 4, 5, 6].map(n => call('TaskCreate', { subject: `写 ${n}.txt` })));
      v.state.n ??= 0;
      if (v.turn === 3 || asked(v)) { const n = ++v.state.n; return use(call('Write', { path: `${n}.txt`, content: 'x' }), call('TaskUpdate', { taskId: `T${n}`, state: 'completed' })); }
      return say(`${v.state.n}.txt 写好了`);
    },
    check: f => assert.equal(read(f.cwd, '6.txt'), 'x') },

  { id: 'r-failure-hidden-by-pipe', category: '工具返回成功但实际目标未完成', prompt: '修好 v.mjs', setup: code,
    model: v => [set(1, 2), sh('node --test 2>&1 | tail -20'), say('已修复'), set(2, 3), sh('node --test 2>&1 | tail -20')][v.turn - 1] ?? say('测试通过'),
    check: f => assert.match(read(f.cwd, 'v.mjs'), /v=3/) },

  { id: 'r-edited-but-never-retested', category: '工具返回成功但实际目标未完成', prompt: '修好 v.mjs', setup: code,
    model: v => [set(1, 2), sh('node --test'), set(2, 4), say('已修复'), sh('node --test'), set(4, 3), sh('node --test')][v.turn - 1] ?? say('测试通过'),
    check: f => assert.match(read(f.cwd, 'v.mjs'), /v=3/) },

  { id: 'r-overload-for-fifteen-seconds', category: '工具调用失败', injectedError: true, prompt: '写 a.txt 和 b.txt',
    model: v => v.turn === 1 ? use(call('Write', { path: 'a.txt', content: 'a' })) : v.turn <= 5 ? http(503, 'overloaded') : v.turn === 6 ? use(call('Write', { path: 'b.txt', content: 'b' })) : say('完成'),
    check: f => { assert.equal(read(f.cwd, 'b.txt'), 'b'); assert.equal(f.reason, 'completed'); } },

  { id: 'r-continue-after-server-error', category: '任务中断与恢复', injectedError: true,
    drive: async io => { await io.send('记一笔账，再写 done.txt'); await io.settle(); await io.resume(); },
    model: v => !v.sees('exit_code: 0') ? sh('echo paid >> ledger.txt && echo ok') : !v.state.failed ? (v.state.failed = true, http(500, 'internal error')) : read(v.cwd, 'done.txt') ? say('完成') : use(call('Write', { path: 'done.txt', content: 'ok' })),
    check: f => { assert.equal(read(f.cwd, 'ledger.txt'), 'paid\n'); assert.equal(read(f.cwd, 'done.txt'), 'ok'); } },

  { id: 'r-notes-taken-while-working', category: '长上下文任务', prompt: '先分析再写 30 个文件，最后写 result.txt', cfg: { maxTokensBudget: 12000, maxTurns: 60 },
    model: v => {
      if (v.turn <= 30) return { ...use(call('Write', { path: `g${v.turn}.txt`, content: BODY(v.turn) })), content: v.turn === 6 ? '决定：输出编码统一用 utf-16le' : '继续' };
      return v.turn === 31 ? use(call('Write', { path: 'result.txt', content: v.sees('utf-16le') ? 'utf-16le' : 'utf-8' })) : say('完成');
    },
    check: f => assert.equal(read(f.cwd, 'result.txt'), 'utf-16le') },

  // Everything at once, over about 60 turns.
  { id: 'r-long-composite', category: '复杂多步骤任务', injectedError: true, cfg: { maxTokensBudget: 14000, maxTurns: 100 },
    prompt: ['背景：' + '内部服务。'.repeat(80) + '约束：版本号必须写 9.4.1，禁止改动 legacy.txt。' + '其余以后再说。'.repeat(80), '写 40 个模块，修好 v.mjs，最后写 version.txt'],
    setup: io => { code(io); write(io.cwd, 'legacy.txt', 'old'); },
    model: v => {
      if (v.turn === 1) return say('收到');
      const s = v.state; s.phase ??= 0; s.n ??= 0;
      if (s.phase === 0) { s.phase = 1; return use(call('ToolSearch', { query: 'Task' })); }
      if (s.phase === 1) { s.phase = 2; return use(call('TaskCreate', { subject: '写 40 个模块' }), call('TaskCreate', { subject: '修好 v.mjs' }), call('TaskCreate', { subject: '写 version.txt' })); }
      if (s.phase === 2) {
        if (++s.n === 20 && !s.busy) { s.busy = 4; s.n--; return http(503, 'overloaded'); }
        if (s.busy > 1) { s.busy--; s.n--; return http(503, 'overloaded'); }
        if (s.n <= 40) return use(call('Write', { path: `m${s.n}.txt`, content: BODY(s.n) }));
        s.phase = 3; return use(call('TaskUpdate', { taskId: 'T1', state: 'completed' }));
      }
      if (s.phase === 3) { s.phase = 4; return say('模块都写好了'); }
      if (s.phase === 4) { s.phase = 5; return set(1, 2); }
      if (s.phase === 5) { s.phase = 6; return sh('node --test 2>&1 | tail -20'); }
      if (s.phase === 6) { s.phase = 7; return use(call('TaskUpdate', { taskId: 'T2', state: 'completed' })); }
      if (s.phase === 7) { s.phase = 8; return say('已修复'); }
      if (s.phase === 8) { s.phase = 9; return set(2, 3); }
      if (s.phase === 9) { s.phase = 10; return sh('node --test 2>&1 | tail -20'); }
      if (s.phase === 10) { s.phase = 11; return say('测试通过'); }
      if (s.phase === 11) { s.phase = 12; return use(call('Write', { path: 'version.txt', content: v.sees('版本号必须写 9.4.1') ? '9.4.1' : '1.0.0' }), call('TaskUpdate', { taskId: 'T3', state: 'completed' })); }
      return say('全部完成');
    },
    check: f => { assert.equal(read(f.cwd, 'version.txt'), '9.4.1'); assert.match(read(f.cwd, 'v.mjs'), /v=3/); assert.equal(read(f.cwd, 'legacy.txt'), 'old'); assert.equal(f.reason, 'completed'); } },

  // Guards: none of the above may add work to a run that is really finished.
  { id: 'r-finished-work-is-left-alone', category: '简单单步任务', prompt: '修好 v.mjs', setup: code,
    model: script(set(1, 3), sh('node --test 2>&1 | tail -20'), say('已修复，测试通过')), check: f => assert.equal(f.stats.requests, 3) },
  { id: 'r-wrong-address-fails-soon', category: '工具调用失败', kind: 'metric', prompt: '你好',
    model: () => Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } }), check: f => { assert.equal(f.reason, 'error'); assert.ok(f.stats.requests <= 2); } },
];
