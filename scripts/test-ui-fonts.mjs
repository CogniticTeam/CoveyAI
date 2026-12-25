// 界面字体测试：字体文件与样式一致、常用字齐全、许可证随包，真实界面里每类文字用对字体。
// 先构建前端：npm --prefix packages/desktop/frontend run build
import { strict as assert } from 'node:assert';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { startHarness } from './lib/desktop-ui-harness.mjs';

const dist = join(import.meta.dirname, '../packages/desktop/frontend/dist');
const css = readFileSync(join(dist, 'fonts/fonts.css'), 'utf8');

// 1. 文件：样式引用的都在、没有多余的、不引用外部地址、体积有上限。
const referenced = new Set([...css.matchAll(/url\('\.\/([^']+)'\)/g)].map(match => match[1]));
const present = readdirSync(join(dist, 'fonts')).filter(name => name.endsWith('.woff2'));
assert.deepEqual([...referenced].sort(), present.sort(), '样式与字体文件一一对应');
assert.ok(!/https?:/.test(css), '字体只从本地加载');
const bytes = present.reduce((sum, name) => sum + statSync(join(dist, 'fonts', name)).size, 0);
assert.ok(bytes < 24 * 1024 * 1024, `字体总体积 ${(bytes / 1048576).toFixed(1)} MB`);
for (const name of ['ibm-plex-sans', 'instrument-sans', 'jetbrains-mono']) assert.match(readFileSync(join(dist, `licenses/${name}.txt`), 'utf8'), /SIL OPEN FONT LICENSE/i);

// 2. 字符：GBK 与 Big5 的汉字都在字体范围内，每个字重都一样。
const covered = (family, weight) => {
	const set = new Set();
	for (const [, block] of css.matchAll(/@font-face\{([^}]*)\}/g)) {
		if (!block.includes(`'${family}'`) || !block.includes(`font-weight:${weight}`)) continue;
		for (const part of block.match(/unicode-range:([^;]+)/)[1].split(',')) {
			const [from, to = from] = part.replace('U+', '').split('-').map(value => parseInt(value, 16));
			for (let u = from; u <= to; u++) { assert.ok(!set.has(u), `U+${u.toString(16)} 重复分包`); set.add(u); }
		}
	}
	return set;
};
const legacy = encoding => {
	const decoder = new TextDecoder(encoding), set = new Set();
	for (let lead = 0x81; lead <= 0xfe; lead++) for (let trail = 0x40; trail <= 0xfe; trail++) {
		const text = decoder.decode(Uint8Array.of(lead, trail));
		if (/^[\u4e00-\u9fa5]$/u.test(text)) set.add(text.codePointAt(0));
	}
	return set;
};
for (const weight of ['400', '500', '600 700']) {
	const sc = covered('Covey Han SC', weight), tc = covered('Covey Han TC', weight);
	const missing = [...legacy('gbk')].filter(u => !sc.has(u) && !tc.has(u));
	assert.ok(missing.length <= 24, `GBK 缺 ${missing.length} 字，须回退系统字体`);
	assert.deepEqual([...legacy('big5')].filter(u => !tc.has(u) && !sc.has(u)), [], 'Big5 不缺字');
}

// 3. 真实界面：用 Chrome 报告的实际绘制字体核对。
const T = '2026-12-23T12:00:00.000Z';
const answer = '## 字体检查\n\n中文与 English 混排，共 123 项——包含“引号”……\n\n繁體內容：骨、直、過、關。生僻字 㛃𠮷，表情 😀，符号 ① → ≥。\n\n| 项目 | 数量 |\n|---|---:|\n| 甲 | 111.10 |\n| 乙 | 888.88 |\n\n行内 `a => b` 代码\n\n```js\nconst a = () => 1 === 1; // 注释\n```\n\n$$E = mc^2$$';
const h = await startHarness('ui-fonts');
try {
	const { userMsg, assistantMsgShell } = await import('../packages/core/src/asapi/protocol.js');
	const agent = await h.agent();
	const reply = assistantMsgShell('font-reply');
	Object.assign(reply, { created_at: T, finished_at: T, content: [{ id: 'font-text', type: 'text', text: answer, created_at: T, finished_at: T }] });
	const session = await h.seedSession({ agentId: agent.id, name: '字体检查 Fonts', display: [userMsg('检查一下字体'), reply] });
	const bridge = () => ({ onMenuCommand: cb => { window.__menu = cb; return () => {}; } });

	for (const { locale, lang, theme, han } of [
		{ locale: 'zh', theme: 'light', han: 'Covey Han SC' },
		{ locale: 'zh', lang: 'zh-TW', theme: 'dark', han: 'Covey Han TC' },
		{ locale: 'zh', lang: 'zh-HK', theme: 'light', han: 'Covey Han TC' },
		{ locale: 'en', theme: 'light', han: 'Covey Han SC' },
	]) {
		const tag = lang ?? locale;
		const { page, errors } = await h.openPage({ locale, theme, bridge, storage: lang ? { tora_language_preference: lang } : {}, path: `/chat/${agent.id}/${session}` });
		const outside = [];
		page.on('request', request => { if (request.resourceType() === 'font' && !request.url().startsWith(h.base)) outside.push(request.url()); });
		await page.locator('[data-role=assistant] table').waitFor({ timeout: 20000 });
		await page.evaluate(async () => { await document.fonts.ready; await new Promise(resolve => setTimeout(resolve, 300)); await document.fonts.ready; });
		assert.deepEqual(await page.evaluate(() => [...document.fonts].filter(face => face.status === 'error').map(face => face.family)), [], '字体文件都能解析');

		const cdp = await page.context().newCDPSession(page);
		await cdp.send('DOM.enable'); await cdp.send('CSS.enable');
		const { root } = await cdp.send('DOM.getDocument', { depth: 0 });
		const drawn = async selector => {
			const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
			assert.ok(nodeId, `找不到 ${selector}`);
			return (await cdp.send('CSS.getPlatformFontsForNode', { nodeId })).fonts.filter(font => font.isCustomFont).map(font => font.familyName.replace(/ (Regular|Medium|SemiBold)$/, ''));
		};
		const text = await drawn('[data-role=assistant] p');
		assert.ok(text.includes('Instrument Sans') && text.includes(han), `${tag} 正文字体：${text}`);
		assert.equal(text.includes(han.replace('Han', 'Punct')) || text.includes('Covey Punct SC') || text.includes('Covey Punct TC'), locale === 'zh', `${tag} 破折号与省略号`);
		const code = await drawn('[data-role=assistant] [data-streamdown=code-block-body] code span span');
		assert.ok(code.includes('JetBrains Mono') && !code.includes('Instrument Sans'), `${tag} 代码字体：${code}`);

		const layout = await page.evaluate(() => {
			const cells = [...document.querySelectorAll('[data-role=assistant] tbody td:last-child')].map(cell => { const range = document.createRange(); range.selectNodeContents(cell); return Math.round(range.getBoundingClientRect().width * 10); });
			const input = document.querySelector('textarea');
			return { cells, input: getComputedStyle(input).fontFamily, body: getComputedStyle(document.body).fontFamily, katex: !!document.querySelector('.katex') };
		});
		assert.equal(layout.cells[0], layout.cells[1], '表格数字等宽');
		assert.equal(layout.input, layout.body, '输入框与正文同一字体');
		assert.ok(layout.katex, '公式正常渲染');
		await h.shot(page, `fonts-chat-${tag}-${theme}.png`);

		await page.evaluate(() => window.__menu('settings'));
		await page.locator('[data-settings-panel]').waitFor();
		await page.waitForTimeout(400); // 等弹窗动画结束
		const clipped = await page.locator('[data-settings-nav]').evaluateAll(items => items.flatMap(item => [item, ...item.querySelectorAll('*')]).filter(el => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible').map(el => el.textContent));
		assert.deepEqual(clipped, [], `${tag} 设置导航没有截断`);
		await h.shot(page, `fonts-settings-${tag}-${theme}.png`);
		assert.deepEqual(outside, [], '不向外部请求字体');
		assert.deepEqual(errors, []);
		await page.close();
	}
	console.log(`界面字体测试通过：${present.length} 个字体文件，${(bytes / 1048576).toFixed(1)} MB`);
} finally {
	await h.close();
}
