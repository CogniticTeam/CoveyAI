// 无头 UI 测试：对话内查找（⌘F、命中数、上一个/下一个、Esc）和全文搜索（片段高亮、点击定位到消息）。
// 需要先构建前端：npm --prefix packages/desktop/frontend run build。截图目录：TORA_SCREENSHOT_DIR。
import { strict as assert } from 'node:assert';
import { startHarness } from './lib/desktop-ui-harness.mjs';

const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
const msg = (id, role, text, minute) => ({ id, role, name: role, created_at: `2026-12-13T02:${String(minute).padStart(2, '0')}:00.000Z`, content: [{ type: 'text', text }] });
const filler = n => Array.from({ length: n }, (_, i) => msg(`f${i}`, i % 2 ? 'assistant' : 'user', i % 2 ? `第 ${i} 段说明：这里是一些无关的背景信息，用来把目标消息推到屏幕外。`.repeat(3) : `问题 ${i}：继续`, i));

const h = await startHarness('find-search');
const currentMessage = page => page.evaluate(() => {
	const current = CSS.highlights.get('covey-find-current');
	if (!current) return null;
	const [range] = [...current];
	const element = range.startContainer.parentElement;
	const box = element.getBoundingClientRect();
	return { id: element.closest('[data-message-id]')?.dataset.messageId, text: range.toString(), visible: box.top >= 0 && box.bottom <= innerHeight };
});
const highlightCount = page => page.evaluate(() => (CSS.highlights.get('covey-find')?.size ?? 0) + (CSS.highlights.get('covey-find-current')?.size ?? 0));

try {
	const agent = await h.agent();
	const release = await h.seedSession({ agentId: agent.id, name: '发布流程整理', updatedAt: '2026-12-12T08:00:00.000Z', display: [
		msg('r1', 'user', '下周要 Deploy 新版本，先列一下步骤', 0),
		msg('r2', 'assistant', '好的。步骤：1. 备份数据库；2. deploy 到预发；3. 验证后再 ＤＥＰＬＯＹ 到生产。', 1),
		...filler(16),
		msg('r3', 'user', '如果出问题怎么回滚数据库？', 40),
		msg('r4', 'assistant', '回滚分两步：先停写入，再从备份恢复数据库。Rollback 前务必通知值班同事。', 41),
	] });
	await h.seedSession({ agentId: agent.id, name: 'Weekly notes', updatedAt: '2026-12-11T08:00:00.000Z', display: [msg('w1', 'user', 'Summarize the database migration and rollback plan', 0), msg('w2', 'assistant', 'The rollback plan restores the   DATABASE snapshot.', 1)] });

	// 1. 中文浅色：对话内查找。
	{
		const { page, errors } = await h.openPage({ locale: 'zh', theme: 'light', path: `/chat/${agent.id}/${release}` });
		await page.locator('[data-message-id="r4"]').waitFor({ state: 'attached' });
		await page.keyboard.press(`${mod}+f`);
		const bar = page.getByTestId('find-in-conversation');
		await bar.waitFor({ state: 'visible' });
		await bar.getByRole('textbox').fill('deploy');
		await page.waitForFunction(() => document.querySelector('[data-testid="find-count"]')?.textContent === '1/3');
		assert.equal(await highlightCount(page), 3, '大小写和全角都算命中');
		await page.keyboard.press('Enter');
		await page.waitForFunction(() => document.querySelector('[data-testid="find-count"]')?.textContent === '2/3');
		assert.equal((await currentMessage(page)).text, 'deploy');
		await page.keyboard.press('Enter');
		assert.equal((await currentMessage(page)).text, 'ＤＥＰＬＯＹ');
		await page.keyboard.press('Shift+Enter');
		await page.waitForFunction(() => document.querySelector('[data-testid="find-count"]')?.textContent === '2/3');
		await bar.getByRole('textbox').fill('回滚 数据库');
		await page.waitForFunction(() => /^\d+\/\d+$/.test(document.querySelector('[data-testid="find-count"]')?.textContent ?? ''));
		await page.keyboard.press(`${mod}+g`);
		const now = await currentMessage(page);
		assert.ok(now.visible, '跳到的命中在视野内');
		await page.waitForTimeout(300);
		await h.shot(page, 'find-zh-light.png');
		await bar.getByRole('textbox').fill('不存在的词');
		await page.waitForFunction(() => document.querySelector('[data-testid="find-count"]')?.textContent === '无结果');
		await page.keyboard.press('Escape');
		await bar.waitFor({ state: 'detached' });
		assert.equal(await highlightCount(page), 0, '关闭后清除高亮');

		// 2. 全文搜索：片段高亮，回车打开并定位到命中的消息。
		await page.keyboard.press(`${mod}+k`);
		const search = page.getByTestId('conversation-search');
		await search.waitFor({ state: 'visible' });
		await search.getByRole('combobox').fill('回滚　数据库');
		const option = search.getByRole('option').filter({ hasText: '发布流程整理' });
		await option.locator('mark[data-search-hit]').first().waitFor({ state: 'visible' });
		const marks = await option.locator('mark[data-search-hit]').allTextContents();
		assert.ok(marks.includes('回滚') && marks.includes('数据库'), `片段里两个词都高亮：${marks}`);
		assert.equal(await search.getByRole('option').filter({ hasText: 'Weekly notes' }).count(), 0, '中文词不命中英文对话');
		await page.waitForTimeout(250);
		await h.shot(page, 'search-zh-light.png');
		await search.getByRole('combobox').press('Enter');
		await bar.waitFor({ state: 'visible' });
		await page.waitForFunction(() => {
			const current = CSS.highlights.get('covey-find-current');
			return current && [...current][0]?.startContainer.parentElement.closest('[data-message-id]')?.dataset.messageId === 'r4';
		});
		assert.equal(await bar.getByRole('textbox').inputValue(), '回滚　数据库');
		assert.ok((await currentMessage(page)).visible, '定位到的消息在视野内');
		await page.waitForTimeout(300);
		await h.shot(page, 'search-landed-zh-light.png');
		assert.deepEqual(errors, []);
		await page.close();
	}

	// 3. 英文深色：大小写、多余空白；所有词都要命中。
	{
		const { page, errors } = await h.openPage({ locale: 'en', theme: 'dark', path: `/chat/${agent.id}/${release}` });
		await page.locator('[data-message-id="r4"]').waitFor({ state: 'attached' });
		await page.keyboard.press(`${mod}+k`);
		const search = page.getByTestId('conversation-search');
		await search.getByRole('combobox').fill('ROLLBACK   database');
		await search.getByRole('option').filter({ hasText: 'Weekly notes' }).locator('mark[data-search-hit]').first().waitFor({ state: 'visible' });
		assert.equal(await search.getByRole('option').filter({ hasText: '发布流程整理' }).count(), 0, '只有 Rollback 没有 database 的对话不算命中');
		await page.waitForTimeout(250);
		await h.shot(page, 'search-en-dark.png');
		await search.getByRole('option').filter({ hasText: 'Weekly notes' }).click();
		const bar = page.getByTestId('find-in-conversation');
		await bar.waitFor({ state: 'visible' });
		await page.waitForFunction(() => document.querySelector('[data-testid="find-count"]')?.textContent === '3/4');
		assert.equal((await currentMessage(page)).id, 'w2', '落在最相关（两个词都有）的消息');
		await page.waitForTimeout(300);
		await h.shot(page, 'find-en-dark.png');
		assert.deepEqual(errors, []);
		await page.close();
	}
	console.log('find + search UI: ok');
} finally {
	await h.close();
}
