import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const home = mkdtempSync(join(tmpdir(), 'tora-memory-plan-'));
process.env.TORA_HOME = home;
const { saveMemory, saveMemoryConfig, loadMemoryConfig, listMemories, MemoryValidationError } = await import('../src/asapi/memory.js');
after(() => rmSync(home, { recursive: true, force: true }));

test('a free plan keeps 20 memories; updates still work; Chat+ lifts the cap', () => {
  assert.equal(loadMemoryConfig().plan_memory_limit, null);
  saveMemoryConfig({ plan_memory_limit: 20 });
  for (let i = 0; i < 20; i++) saveMemory({ content: `第 ${i} 条完全不同的记忆内容 ${'x'.repeat(i)}` + String.fromCharCode(0x4e00 + i * 37) }, { desktop: true });
  assert.equal(listMemories().length, 20);
  assert.throws(() => saveMemory({ content: '第二十一条新的记忆' }, { desktop: true }), (error) => error instanceof MemoryValidationError && /免费版最多保存 20 条记忆/.test(error.message));
  // The same memory again is an update, not a new one.
  assert.equal(saveMemory({ content: listMemories()[0].content }, { desktop: true }).deduped, true);
  saveMemoryConfig({ plan_memory_limit: null });
  saveMemory({ content: '升级后可以继续保存' }, { desktop: true });
  assert.equal(listMemories().length, 21);
  saveMemoryConfig({ plan_memory_limit: 'many' });
  assert.equal(loadMemoryConfig().plan_memory_limit, null);
});
