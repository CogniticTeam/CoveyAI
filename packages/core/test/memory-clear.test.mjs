// What long-term memory refuses to keep, and clearing it by scope.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';

const home = mkdtempSync(join(tmpdir(), 'covey-memory-test-'));
process.env.TORA_HOME = home;
after(() => rmSync(home, { recursive: true, force: true }));

const memory = await import('../src/asapi/memory.js');

test('memory content that looks like a credential is refused', () => {
	assert.throws(() => memory.saveMemory({ content: '我的 OpenAI key 是 sk-proj-abcdefghijklmnopqrstuv', scope: 'global' }), memory.MemoryValidationError);
	assert.throws(() => memory.saveMemory({ content: '数据库密码：hunter2hunter2', scope: 'global' }), memory.MemoryValidationError);
	assert.equal(memory.looksSecret('回答先给结论，再分点说明'), false);
});

test('clearMemories clears by scope', () => {
	memory.saveMemory({ content: '全局 A', scope: 'global' });
	memory.saveMemory({ content: '项目 B', scope: 'project', project_key: home }, { desktop: true });
	assert.equal(memory.clearMemories({ scope: 'project', projectKey: home }), 1);
	assert.deepEqual(memory.listMemories().map(m => m.content), ['全局 A']);
	assert.equal(memory.clearMemories(), 1);
	assert.equal(memory.listMemories().length, 0);
});
