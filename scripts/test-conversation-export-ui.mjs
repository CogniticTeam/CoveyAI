// 无头 UI 测试：侧栏「更多」/右键 → 导出 → Markdown / PDF。
// 用临时本机服务和无头 Chrome，不弹 Electron 窗口；保存框由桥接替身接住，PDF 用 Chrome 按同一份 HTML 打印。
// 需要先构建前端：npm --prefix packages/desktop/frontend run build。截图目录：TORA_SCREENSHOT_DIR。
import { strict as assert } from 'node:assert';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import zlib from 'node:zlib';
import { sessionRow, shots, startHarness } from './lib/desktop-ui-harness.mjs';

// 一张 96×48 的渐变色块（运行时生成的合法 PNG），验证图片被内嵌进 PDF。
const PNG = solidPng(96, 48);
function solidPng(width, height) {
	const chunk = (type, data) => {
		const body = Buffer.concat([Buffer.from(type), data]);
		const size = Buffer.alloc(4); size.writeUInt32BE(data.length);
		const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(body) >>> 0);
		return Buffer.concat([size, body, crc]);
	};
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
	const rows = [];
	for (let y = 0; y < height; y++) {
		rows.push(0);
		for (let x = 0; x < width; x++) rows.push(58 + x, 109 + y, 240);
	}
	return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(Buffer.from(rows))), chunk('IEND', Buffer.alloc(0))]).toString('base64');
}

const display = lang => [
	{ id: 'u1', role: 'user', name: 'user', created_at: '2026-12-13T02:00:00.000Z', content: [{ type: 'text', text: lang === 'zh' ? '帮我写一个读取 JSON 的函数，并解释一下。我的测试 token 是 sk-proj-ABCDEFGHIJKLMNOP1234' : 'Write a function that reads JSON and explain it. My test token is sk-proj-ABCDEFGHIJKLMNOP1234' }] },
	{ id: 'a1', role: 'assistant', name: 'assistant', created_at: '2026-12-13T02:00:09.000Z', content: [
		{ type: 'text', text: lang === 'zh' ? '下面是一个**简单**的实现：\n\n```js\nimport { readFileSync } from "node:fs";\n\nexport function readJson(path) {\n  return JSON.parse(readFileSync(path, "utf8"));\n}\n```\n\n| 参数 | 说明 |\n| --- | --- |\n| path | 文件路径 |\n\n> 文件不存在时会抛出错误。' : 'Here is a **simple** version:\n\n```js\nimport { readFileSync } from "node:fs";\n\nexport function readJson(path) {\n  return JSON.parse(readFileSync(path, "utf8"));\n}\n```\n\n| Param | Meaning |\n| --- | --- |\n| path | File path |\n\n> It throws when the file is missing.' },
		{ type: 'tool_call', id: 't1', name: 'Bash', input: '{"command":"node -e \\"console.log(1)\\""}', state: 'finished' },
		{ type: 'tool_result', id: 't1', name: 'Bash', state: 'success', output: [{ type: 'text', text: '1' }, { type: 'data', name: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }] },
	] },
];

const h = await startHarness('export');
try {
	const agent = await h.agent();
	await h.seedSession({ agentId: agent.id, name: '读取 JSON / 函数: 示例?', display: display('zh'), updatedAt: '2026-12-12T08:00:00.000Z' });
	await h.seedSession({ agentId: agent.id, name: 'Read JSON helper', display: display('en'), updatedAt: '2026-12-11T08:00:00.000Z' });
	const bridge = () => ({
		exportConversation: async payload => { window.__coveyCalls.push(payload); return { status: 'saved', name: `${payload.fileBase}.${payload.format === 'pdf' ? 'pdf' : 'md'}` }; },
	});

	for (const { locale, theme, name } of [{ locale: 'zh', theme: 'light', name: '读取 JSON / 函数: 示例?' }, { locale: 'en', theme: 'dark', name: 'Read JSON helper' }]) {
		const { page, errors } = await h.openPage({ locale, theme, bridge });
		await page.locator('[data-session-delete]').first().waitFor({ state: 'visible' });
		const zh = locale === 'zh';

		// 「更多」菜单 → 导出 → Markdown
		await sessionRow(page, name).hover();
		await sessionRow(page, name).locator('[data-sidebar="menu-action"]').click();
		await page.getByTestId('session-export').hover();
		await page.getByRole('menuitem', { name: 'Markdown', exact: true }).waitFor({ state: 'visible' });
		await page.waitForTimeout(250);
		await h.shot(page, `export-menu-${locale}-${theme}.png`);
		await page.getByRole('menuitem', { name: 'Markdown', exact: true }).click();
		await page.waitForFunction(() => window.__coveyCalls.length === 1);
		const md = (await page.evaluate(() => window.__coveyCalls[0]));
		assert.equal(md.format, 'markdown');
		assert.equal(md.fileBase, zh ? '读取 JSON 函数 示例' : 'Read JSON helper', '文件名去掉非法字符');
		assert.match(md.markdown, zh ? /## 你 · / : /## You · /);
		assert.match(md.markdown, /```js\nimport \{ readFileSync \}/);
		assert.match(md.markdown, /!\[[^\]]+\]\(assets\/image-1\.png\)/);
		assert.equal(md.assets.length, 1);
		assert.equal(md.markdown.includes('ABCDEFGHIJKLMNOP1234'), false, '不导出密钥');
		await page.getByText(zh ? '已导出「读取 JSON 函数 示例.md」' : 'Exported “Read JSON helper.md”').waitFor({ state: 'visible' });

		// 右键 → 导出 → PDF
		await sessionRow(page, name).click({ button: 'right' });
		await page.getByTestId('session-export').hover();
		await page.getByRole('menuitem', { name: 'PDF', exact: true }).click();
		await page.waitForFunction(() => window.__coveyCalls.length === 2);
		const pdf = await page.evaluate(() => window.__coveyCalls[1]);
		assert.equal(pdf.format, 'pdf');
		assert.equal(pdf.dark, theme === 'dark');
		assert.equal(pdf.html.includes('ABCDEFGHIJKLMNOP1234'), false);
		assert.equal(/<script/i.test(pdf.html), false);
		assert.deepEqual(errors, []);
		await page.close();

		// 用 Chrome 打印同一份 HTML（Electron 的 printToPDF 也是 Chromium 打印）。
		const preview = await h.browser.newPage({ viewport: { width: 794, height: 1123 }, deviceScaleFactor: 2, javaScriptEnabled: false });
		await preview.setContent(pdf.html, { waitUntil: 'load' });
		const bytes = await preview.pdf({ printBackground: true, preferCSSPageSize: true });
		assert.ok(bytes.length > 10_000, 'PDF 已生成');
		assert.equal(bytes.subarray(0, 4).toString(), '%PDF');
		if (shots) {
			writeFileSync(join(shots, `export-${locale}-${theme}.pdf`), bytes);
			writeFileSync(join(shots, `export-${locale}-${theme}.md`), md.markdown);
			await preview.screenshot({ path: join(shots, `export-pdf-page-${locale}-${theme}.png`) });
		}
		await preview.close();
	}
	console.log('conversation export UI: ok');
} finally {
	await h.close();
}
