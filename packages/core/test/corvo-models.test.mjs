// Corvo 不提供官方 Claude：旧对话不会悄悄换模型，而是说明原因并等用户选择。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'covey-corvo-models-'));
process.env.TORA_HOME = home;
const { sessionModelRefusal } = await import('../src/workspace-models.js');
const { createSessionRecord, saveSessionRecord, loadSessionRecord, listAgents } = await import('../src/asapi/store.js');
const { startChatRun } = await import('../src/asapi/bridge.js');
const { adoptDesktopModel } = await import('../src/asapi/imported-session.js');
after(() => rmSync(home, { recursive: true, force: true }));

const official = model => ({ type: 'tora_official', credential_id: 'tora-official', model, parameters: {} });
const own = { type: 'anthropic', credential_id: 'my-key', model: 'claude-opus-5-6', parameters: {} };

test('只拦 Corvo 里的官方 Claude', () => {
	assert.match(sessionModelRefusal({ chat_model_config: official('claude-opus-5-6') }), /Covey 模式/);
	assert.match(sessionModelRefusal({ chat_model_config: official('claude-haiku-5-5'), title_language: 'en-US' }), /^Official Claude/);
	assert.match(sessionModelRefusal({ chat_model_config: official('claude-haiku-5-5'), title_language: 'zh-HK' }), /請換/);
	assert.equal(sessionModelRefusal({ chat_model_config: official('claude-opus-5-6'), workspace_mode: 'covey' }), '');
	assert.equal(sessionModelRefusal({ chat_model_config: official('deepseek-flash') }), '');
	assert.equal(sessionModelRefusal({ chat_model_config: own }), '', '用户自己的密钥');
});

test('旧的 Corvo 对话拒绝运行，模型和历史不变', () => {
	const agent = listAgents()[0];
	const record = createSessionRecord({ agent_id: agent.id, chat_model_config: official('claude-opus-5-6'), coveyCfg: {} });
	saveSessionRecord(record);
	assert.match(startChatRun(record.id, agent, { userText: '继续' }, {}).error, /请换一个模型/);
	const after = loadSessionRecord(record.id);
	assert.equal(after.config.chat_model_config.model, 'claude-opus-5-6');
	assert.equal(after.display.length, 0);
});

test('导入的对话跳过官方 Claude', () => {
	const agent = listAgents()[0];
	const chosen = createSessionRecord({ agent_id: agent.id, chat_model_config: official('claude-opus-5-6'), coveyCfg: {} });
	chosen.config.workspace_mode = 'covey';
	saveSessionRecord(chosen);
	const imported = { config: { chat_model_config: null } };
	assert.equal(adoptDesktopModel(imported), false);
	saveSessionRecord(createSessionRecord({ agent_id: agent.id, chat_model_config: official('deepseek-flash'), coveyCfg: {} }));
	assert.equal(adoptDesktopModel(imported), true);
	assert.equal(imported.config.chat_model_config.model, 'deepseek-flash');
});
