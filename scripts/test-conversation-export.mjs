// 单元测试：导出对话（Markdown / PDF 用的 HTML）、文件名、脱敏，以及主进程的保存校验。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadTs } from './lib/load-ts.mjs';
import { readLocale } from './lib/locales.mjs';

const lib = await loadTs('packages/desktop/frontend/src/lib/conversationExport.ts');
const { validateExportPayload, relinkAssets, safeFileBase } = await import('../packages/desktop/conversation-export.js');

const labels = { user: '你', assistant: 'Covey', toolCall: '调用工具', toolResult: '工具结果', toolFailed: '工具出错', exportedAt: '导出于', image: '图片', truncated: '（已截断）' };
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const messages = [
	{ id: 'u1', role: 'user', created_at: '2026-12-13T02:00:00.000Z', content: [{ type: 'text', text: '帮我看看这段代码，我的 key 是 sk-proj-abcdefghijklmnop1234' }] },
	{ id: 'a1', role: 'assistant', created_at: '2026-12-13T02:00:05.000Z', content: [
		{ type: 'thinking', thinking: '内部推理不应导出' },
		{ type: 'text', text: '好的：\n\n```js\nconsole.log("```");\n```' },
		{ type: 'tool_call', name: 'Bash', input: '{"command":"curl -H \\"Authorization: Bearer abcdefghijklmnopqrstuvwxyz\\" https://x"}' },
		{ type: 'tool_result', name: 'Bash', state: 'success', output: [{ type: 'text', text: 'api_key=SUPERSECRETVALUE123\nok' }, { type: 'data', name: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }] },
		{ type: 'tool_result', name: 'Read', state: 'error', output: 'x'.repeat(5000) },
	], metadata: { token: 'should-not-appear-anywhere' } },
	{ id: 's1', role: 'system', content: [{ type: 'text', text: '系统提示不导出' }] },
];

test('用户消息的图片按输入位置导出，旧记录的图片回到文字之前', () => {
	const image = { type: 'data', source: { type: 'base64', media_type: 'image/png', data: PNG } };
	const order = (content, metadata) => lib.buildConversationMarkdown([{ id: 'u', role: 'user', content, metadata }], { title: 't', labels, locale: 'zh-CN', images: 'relative' })
		.markdown.match(/问题|补充|!\[图片\]/g);
	const text = (value) => ({ type: 'text', text: value });
	assert.deepEqual(order([text('问题'), image], {}), ['![图片]', '问题']);
	assert.deepEqual(order([text('问题'), image, text('补充')], { content_order: 'input' }), ['问题', '![图片]', '补充']);
});

test('Markdown 包含角色、时间、代码块、工具调用和图片，不含思考、系统消息与元数据', () => {
	const { markdown, assets } = lib.buildConversationMarkdown(messages, { title: '代码审查', labels, locale: 'zh-CN', images: 'relative', assetDir: 'assets', now: new Date('2026-12-13T03:00:00Z') });
	assert.match(markdown, /^# 代码审查\n/);
	assert.match(markdown, /## 你 · /);
	assert.match(markdown, /## Covey · /);
	assert.match(markdown, /```js\nconsole\.log\("```"\);\n```/, '代码块原样保留');
	assert.match(markdown, /\*\*调用工具\*\* `Bash`\n\n```json/);
	assert.match(markdown, /<details><summary>工具结果 `Bash`<\/summary>/);
	assert.match(markdown, /<details><summary>工具出错 `Read`<\/summary>/);
	assert.match(markdown, /（已截断）/);
	assert.match(markdown, /!\[图片\]\(assets\/image-1\.png\)/);
	assert.deepEqual(assets, [{ path: 'assets/image-1.png', mime: 'image/png', base64: PNG }]);
	for (const hidden of ['内部推理', '系统提示', 'should-not-appear', 'sk-proj-abcdefghijklmnop1234', 'abcdefghijklmnopqrstuvwxyz', 'SUPERSECRETVALUE123']) {
		assert.equal(markdown.includes(hidden), false, `不应导出：${hidden}`);
	}
});

test('内容里的 ``` 不会提前结束外层代码块', () => {
	const { markdown } = lib.buildConversationMarkdown([{ role: 'assistant', content: [{ type: 'tool_result', name: 'Read', state: 'success', output: [{ type: 'text', text: 'a\n```\nb' }] }] }], { title: 't', labels, locale: 'en', images: 'inline' });
	assert.match(markdown, /````\na\n```\nb\n````/);
});

test('内嵌模式把图片写成 data URL；英文标签', () => {
	const en = { ...labels, user: 'You', image: 'Image' };
	const { markdown, assets } = lib.buildConversationMarkdown([{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }, { type: 'text', text: 'What is this?' }] }], { title: 'Q', labels: en, locale: 'en-US', images: 'inline' });
	assert.equal(assets.length, 0);
	assert.match(markdown, /!\[Image\]\(data:image\/png;base64,/);
	assert.match(markdown, /## You\n/);
});

test('文件名和标题里的密钥遮住，截断的半截密钥也算', () => {
	const key = `sk-${'a1b2c3d4'.repeat(4)}`;
	for (const title of [`检查 ${key} 能否使用`, `检查 ${key.slice(0, 14)}`, '密码：Hunter2x9 登录失败']) {
		const base = lib.exportFileBase(title);
		assert.match(base, /••••••/);
		assert.doesNotMatch(base, /a1b2c3|Hunter2x9/);
		assert.doesNotMatch(base, /[<>:"/\\|?*]/);
		assert.equal(safeFileBase(base), base, '主进程不再改动');
	}
	assert.equal(lib.exportFileBase('sk-learn 入门笔记'), 'sk-learn 入门笔记');
});

test('文件名用标题并去掉非法字符', () => {
	assert.equal(lib.exportFileBase('a/b\\c:d*e?f"g<h>i|j'), 'a b c d e f g h i j');
	assert.equal(lib.exportFileBase('  ..季度复盘.  '), '季度复盘');
	assert.equal(lib.exportFileBase('CON', '对话'), '对话');
	assert.equal(lib.exportFileBase('', 'Covey conversation'), 'Covey conversation');
	assert.equal([...lib.exportFileBase('长'.repeat(200))].length, 80);
	assert.equal(lib.exportFileBase('emoji 🚀 title'), 'emoji 🚀 title');
	assert.equal(safeFileBase('../../etc/passwd'), 'etc passwd'.replace(' ', ' '), '主进程也会清理');
});

test('PDF 用的 HTML：深浅色、内嵌图片、去掉脚本和远程资源、脱敏', () => {
	const render = text => text.replace(/^# (.*)$/m, '<h1>$1</h1>') + '<script>alert(1)</script><img src="https://evil.example/x.png"><a href="javascript:alert(1)" onclick="x()">l</a>';
	for (const theme of ['light', 'dark']) {
		const html = lib.buildConversationHtml(messages, { title: 'Review <1>', labels, locale: 'zh-CN', theme, renderMarkdown: render });
		assert.match(html, /<title>Review &lt;1&gt;<\/title>/);
		assert.match(html, theme === 'dark' ? /background: #17181a/ : /background: #ffffff/);
		assert.match(html, /<img alt="图片" src="data:image\/png;base64,/);
		assert.equal(/<script/i.test(html), false);
		assert.equal(html.includes('evil.example'), false);
		assert.equal(/onclick|javascript:/i.test(html), false);
		assert.equal(html.includes('SUPERSECRETVALUE123'), false);
		assert.equal(html.includes('sk-proj-abcdefghijklmnop1234'), false);
		assert.match(html, /PingFang SC/);
	}
});

test('PDF 不能带出本机文件：拆开的标签、无引号的图片、内容安全策略', () => {
	const hostile = '<if<script>rame src="file:///secret.txt"></iframe><img src=file:///secret.png><img src="file:///secret.jpg"><img alt="data:image/png;base64," src="file:///secret.gif"><p>正文</p>';
	const html = lib.buildConversationHtml(messages, { title: 'x', labels, locale: 'zh-CN', theme: 'light', renderMarkdown: () => hostile });
	assert.doesNotMatch(html, /<iframe|secret\./i);
	assert.match(html, /<p>正文<\/p>/);
	assert.match(html, /Content-Security-Policy" content="default-src 'none'; img-src data:;/);
	const inline = `<p><img src="data:image/png;base64,${PNG}"></p>`;
	assert.equal(lib.sanitizeExportHtml(inline), inline, '内嵌图片保留');
});

test('脱敏覆盖常见形态', () => {
	const text = lib.redactSecrets('ghp_abcdefghijklmnopqrstu AKIAABCDEFGHIJKLMNOP token: abcdefgh12345 eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.c2lnbmF0dXJlLXZhbHVl');
	assert.equal(/ghp_abcdefghijklmnopqrstu|AKIAABCDEFGHIJKLMNOP|eyJzdWIiOiIxMjM0NSJ9/.test(text), false);
	assert.equal(lib.redactSecrets('普通文字 hello world'), '普通文字 hello world');
});

test('主进程只接受合法的导出内容，并把图片链接改到实际文件夹', () => {
	assert.equal(validateExportPayload(null), null);
	assert.equal(validateExportPayload({ format: 'exe' }), null);
	assert.equal(validateExportPayload({ format: 'markdown', fileBase: 'x', markdown: 'm', assets: [{ path: 'assets/../../evil.sh', base64: 'AA==' }] }), null);
	assert.equal(validateExportPayload({ format: 'markdown', fileBase: 'x', markdown: 'm', assets: [{ path: 'assets/image-1.png', base64: 'not base64!' }] }), null);
	const ok = validateExportPayload({ format: 'markdown', fileBase: 'a/b', markdown: '![图片](assets/image-1.png)', assets: [{ path: 'assets/image-1.png', base64: PNG }] });
	assert.equal(ok.fileBase, 'a b');
	assert.equal(relinkAssets(ok.markdown, ok.assets, '季度 复盘.assets'), `![图片](${encodeURI('季度 复盘.assets/image-1.png')})`);
	assert.equal(validateExportPayload({ format: 'pdf', fileBase: 'x', html: '<p>x</p>', dark: true }).dark, true);
});

test('每种界面语言都有导出文案', () => {
	for (const name of ['en', 'en-GB', 'en-US', 'zh', 'zh-HK', 'zh-TW', 'zh-Hant']) {
		const locale = readLocale(name);
		for (const key of ['export', 'exportMarkdown', 'exportPdf']) assert.equal(typeof locale['session-menu'][key], 'string', `${name} session-menu.${key}`);
		for (const key of ['user', 'assistant', 'toolCall', 'toolResult', 'toolFailed', 'exportedAt', 'image', 'truncated', 'fallbackName', 'saved', 'failed']) {
			assert.equal(typeof locale.conversationExport[key], 'string', `${name} conversationExport.${key}`);
		}
	}
});
