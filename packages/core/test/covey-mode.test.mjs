// Covey 模式：默认「自动授权」规则、会话标记、官方请求头与额度耗尽后的普通聊天回退。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'covey-mode-core-'));
process.env.TORA_HOME = home;
const { decidePermission, COVEY_MODE_GUIDE } = await import('../src/agent.js');
const { coveyPlainChatBody, COVEY_PLAIN_CHAT_NOTE, createClient } = await import('../src/model.js');
after(() => rmSync(home, { recursive: true, force: true }));

const beh = (tool, args = {}, mode = 'auto', rules = []) => decidePermission(mode, tool, args, rules, { desktopApprovals: true }).behavior;

test('自动授权：联网搜索、读文件、工作目录内写代码、普通命令无需确认', () => {
	assert.equal(beh('WebSearch', { query: 'covey' }), 'allow');
	assert.equal(beh('WebFetch', { url: 'https://example.com' }), 'allow');
	assert.equal(beh('Read', { path: 'src/a.js' }), 'allow');
	assert.equal(beh('Write', { path: 'src/a.js', content: 'x' }), 'allow');
	assert.equal(beh('Edit', { path: 'src/a.js', old_string: 'a', new_string: 'b' }), 'allow');
	for (const command of ['npm test', 'node build.mjs', 'ls -la', 'git status', 'python3 script.py', 'curl -s https://example.com']) {
		assert.equal(beh('Bash', { command }), 'allow', command);
	}
	assert.equal(beh('Git', { subcommand: 'commit', args: ['-m', 'x'] }), 'allow');
	assert.equal(beh('Browser', { action: 'open', url: 'https://example.com' }), 'allow');
	assert.equal(beh('mcp__github__get_issue', { number: 1 }), 'allow');
});

test('自动授权：发送邮件消息、删除文件、推送部署需要确认', () => {
	for (const command of ['rm -rf build', 'rm notes.txt', 'git push origin main', 'sendmail a@example.com < m.txt',
		'osascript -e "tell app \\"Messages\\" to send"', 'vercel deploy --prod', 'kubectl apply -f prod.yaml',
		'terraform apply', 'wrangler deploy', 'ssh deploy@host', 'scp dist.zip user@host:/srv', 'rsync -a dist/ host:/srv/', 'npm publish']) {
		assert.equal(beh('Bash', { command }), 'ask', command);
	}
	assert.equal(beh('Git', { subcommand: 'push', args: ['origin', 'main'] }), 'ask');
	// 过长的命令不逐条匹配规则，直接请用户确认，也不会卡住界面
	const began = performance.now();
	assert.equal(beh('Bash', { command: 'echo ' + 'rsync '.repeat(40000) }), 'ask');
	assert.ok(performance.now() - began < 2000);
	for (const tool of ['mcp__gmail__send_message', 'mcp__slack__post_message', 'mcp__gmail__reply', 'mcp__drive__delete_file', 'mcp__github__merge_pull_request']) {
		assert.equal(beh(tool, {}), 'ask', tool);
	}
	// 敏感路径与凭证同样要确认
	assert.equal(beh('Read', { path: '~/.ssh/id_rsa' }), 'ask');
	assert.equal(beh('Bash', { command: 'cat ~/.aws/credentials' }), 'ask');
});

test('自动授权：用户的禁止规则仍然生效，精确放行规则可以覆盖确认', () => {
	const deny = { tool_name: 'WebFetch', rule_content: '', behavior: 'deny', source: 'userSettings' };
	assert.equal(beh('WebFetch', { url: 'https://example.com' }, 'auto', [deny]), 'deny');
	const allowDeploy = { tool_name: 'Bash', rule_content: 'wrangler deploy', behavior: 'allow', source: 'userSettings' };
	assert.equal(beh('Bash', { command: 'wrangler deploy' }, 'auto', [allowDeploy]), 'allow');
	const broad = { tool_name: 'Bash', rule_content: 'wrangler', behavior: 'allow', source: 'userSettings' };
	assert.equal(beh('Bash', { command: 'wrangler deploy' }, 'auto', [broad]), 'ask', '宽泛前缀不能顺带放行部署');
});

test('Corvo 的权限模式不受影响', () => {
	assert.equal(beh('Write', { path: 'a.js' }, 'default'), 'ask');
	assert.equal(beh('WebSearch', { query: 'x' }, 'default'), 'ask');
	assert.equal(beh('Bash', { command: 'npm test' }, 'accept_edits'), 'ask');
	assert.equal(beh('Bash', { command: 'vercel deploy --prod' }, 'bypass'), 'allow');
});

test('Covey 模式提示词说明聊天与工作合一与授权规则', () => {
	assert.match(COVEY_MODE_GUIDE, /既能日常聊天/);
	assert.match(COVEY_MODE_GUIDE, /发送邮件或消息/);
});

test('额度用完后的普通聊天请求不带任何工具', () => {
	const body = coveyPlainChatBody({
		model: 'deepseek-flash', tools: [{ type: 'function', function: { name: 'Bash' } }], tool_choice: 'auto',
		messages: [
			{ role: 'system', content: 'base' },
			{ role: 'user', content: '帮我看看目录' },
			{ role: 'assistant', content: '', tool_calls: [{ id: 't1', type: 'function', function: { name: 'Bash', arguments: '{}' } }] },
			{ role: 'tool', tool_call_id: 't1', content: 'a.txt' },
			{ role: 'assistant', content: '目录里有 a.txt', tool_calls: [{ id: 't2', type: 'function', function: { name: 'Read', arguments: '{}' } }] },
			{ role: 'tool', tool_call_id: 't2', content: 'hello' },
			{ role: 'user', content: '谢谢' },
		],
	});
	assert.equal(JSON.parse(JSON.stringify(body)).tools, undefined);
	assert.equal(JSON.parse(JSON.stringify(body)).tool_choice, undefined);
	assert.deepEqual(body.messages.map(m => m.role), ['system', 'user', 'assistant', 'user']);
	assert.ok(body.messages[0].content.endsWith(COVEY_PLAIN_CHAT_NOTE));
	assert.equal(body.messages[2].tool_calls, undefined);
	assert.ok(!body.messages.some(m => m.role === 'tool'));
});

test('Covey 模式的官方请求带 x-covey-mode；额度用完时改发不带工具的普通聊天', async () => {
	const realFetch = globalThis.fetch;
	const seen = [];
	globalThis.fetch = async (_url, options) => {
		const body = JSON.parse(options.body);
		seen.push({ headers: options.headers, body });
		if (body.tools) return new Response(JSON.stringify({ code: 'covey_allowance_exhausted', detail: '本月 Covey 额度已用完' }), { status: 429, headers: { 'content-type': 'application/json' } });
		return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: '好的' }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
	};
	try {
		const { chatCompletion } = await import('../src/model.js');
		const client = createClient({ baseURL: 'https://api.example.invalid/tochat/v1', apiKey: 'fixture', model: 'deepseek-flash', provider: 'tochat-official', protocol: 'chat', appMode: 'tocode', tochatMode: 'work', coveyMode: true });
		const result = await chatCompletion(client, { messages: [{ role: 'system', content: 's' }, { role: 'user', content: '你好' }], tools: [{ type: 'function', function: { name: 'Bash', description: 'x', parameters: { type: 'object', properties: {} } } }] });
		assert.equal(seen.length, 2);
		assert.equal(seen[0].headers['x-covey-mode'], 'covey');
		assert.ok(seen[0].body.tools);
		assert.equal(seen[1].body.tools, undefined);
		assert.equal(seen[1].headers['x-covey-mode'], 'covey');
		assert.equal((result.message ?? result).content, '好的');
		// Corvo（没有 coveyMode）不带该请求头，也不会回退。
		seen.length = 0;
		const corvo = createClient({ baseURL: 'https://api.example.invalid/tochat/v1', apiKey: 'fixture', model: 'deepseek-flash', provider: 'tochat-official', protocol: 'chat', appMode: 'tocode', tochatMode: 'work' });
		await assert.rejects(chatCompletion(corvo, { messages: [{ role: 'user', content: '你好' }], tools: [{ type: 'function', function: { name: 'Bash', description: 'x', parameters: { type: 'object', properties: {} } } }] }));
		assert.equal(seen.length, 1);
		assert.equal(seen[0].headers['x-covey-mode'], undefined);
	} finally {
		globalThis.fetch = realFetch;
	}
});

test('Covey 模式不向模型提供内置浏览器（Browser / WebPreview），Corvo 照旧；电脑操作不受影响', async t => {
	const { runAgent, COVEY_EXCLUDED_TOOLS } = await import('../src/agent.js');
	const { setModelFetcher } = await import('../src/model-transport.js');
	assert.deepEqual([...COVEY_EXCLUDED_TOOLS].sort(), ['Browser', 'WebPreview']);
	assert.match(COVEY_MODE_GUIDE, /没有内置浏览器和知识库/);
	const toolsFor = async (coveyMode) => {
		const requests = [];
		setModelFetcher(async (_url, init) => {
			requests.push(JSON.parse(init.body));
			return Response.json({ choices: [{ message: { role: 'assistant', content: '好' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
		});
		const cfg = { baseURL: 'https://harness.invalid/v1', apiKey: 'fixture', model: 'fixture', thinking: false, vision: true,
			hooksEnabled: false, injectProjectContext: false, repoMapInject: false, checkpointEnabled: false, mcpServers: {},
			maxTurns: 2, maxTokensBudget: 24000, ...(coveyMode ? { coveyMode: true } : {}) };
		for await (const _event of runAgent({ cwd: home, permissionMode: 'auto', cfg, messages: [{ role: 'user', content: '你好' }] })) { /* drain */ }
		const first = requests.find(body => body.tools);
		return { names: new Set((first?.tools ?? []).map(tool => tool.function?.name ?? tool.name)), system: first?.messages?.[0]?.content ?? '' };
	};
	t.after(() => setModelFetcher(null));
	const covey = await toolsFor(true);
	const corvo = await toolsFor(false);
	assert.ok(corvo.names.has('Browser'), 'Corvo 仍有 Browser');
	assert.ok(corvo.names.has('WebPreview'), 'Corvo 仍有 WebPreview');
	assert.ok(!covey.names.has('Browser'));
	assert.ok(!covey.names.has('WebPreview'));
	for (const name of ['Bash', 'Read', 'WebSearch']) assert.ok(covey.names.has(name), name);
	if (process.platform === 'darwin') assert.equal(covey.names.has('Computer'), corvo.names.has('Computer'), 'Computer 工具两种模式一致');
	assert.ok(String(covey.system).includes('Covey 模式'));
});
