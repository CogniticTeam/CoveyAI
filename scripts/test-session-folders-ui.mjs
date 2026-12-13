// 无头 UI 测试：对话文件夹（新建、菜单移入、拖入、筛选、与置顶共存、重命名、删除不删对话、重启保持、中英文浅深色）。
import { strict as assert } from 'node:assert';
import { sessionRow, startHarness } from './lib/desktop-ui-harness.mjs';

const h = await startHarness('folders');
const rowNames = page => page.locator('[data-session-delete]').evaluateAll(rows => rows.map(row => row.querySelector('[data-sidebar="menu-button"] span.truncate')?.textContent?.trim()));
const chip = (page, name) => page.locator('[data-folder-chip]').filter({ hasText: name });

try {
	const agent = await h.agent();
	const names = ['周报整理', 'Q4 预算复盘', '旅行计划', '读书笔记', '接口重构方案'];
	const ids = {};
	for (const [index, name] of names.entries()) ids[name] = await h.seedSession({ agentId: agent.id, name, updatedAt: new Date(Date.UTC(2026, 11, 1 + index, 8)).toISOString() });
	const pinned = h.store.loadSessionRecord(ids['周报整理']);
	pinned.config.pinned_at = '2026-12-10T00:00:00.000Z';
	h.store.saveSessionRecord(pinned, { touch: false });

	{
		const { page, errors } = await h.openPage({ locale: 'zh', theme: 'light' });
		await page.locator('[data-session-delete]').first().waitFor({ state: 'visible' });
		assert.equal(await page.getByTestId('folder-filter').count(), 0, '没有文件夹时不显示筛选条');
		assert.equal(await page.locator('[data-session-delete][draggable="true"]').count(), 0);

		// 1. 新建文件夹。
		await page.getByTestId('new-folder').click();
		await page.getByRole('dialog').getByRole('textbox').fill('工作');
		await page.getByRole('dialog').getByRole('button', { name: '确认' }).click();
		await chip(page, '工作').waitFor({ state: 'visible' });

		// 2. 菜单：移到文件夹 → 工作；移到文件夹 → 新建文件夹…（新建后直接移入）。
		await sessionRow(page, 'Q4 预算复盘').click({ button: 'right' });
		await page.getByTestId('session-move').hover();
		await page.getByRole('menuitem', { name: '工作' }).click();
		await page.waitForFunction(id => document.querySelector(`[data-session-delete="${id}"]`)?.dataset.folder, ids['Q4 预算复盘']);
		assert.match(await chip(page, '工作').textContent(), /工作1$/, '文件夹显示对话数');
		await page.getByRole('menu').first().waitFor({ state: 'detached' }).catch(() => {});
		await page.waitForTimeout(200);
		await sessionRow(page, '旅行计划').click({ button: 'right' });
		await page.waitForTimeout(300);
		await page.getByTestId('session-move').hover();
		await page.getByRole('menuitem', { name: '新建文件夹…' }).click();
		await page.getByRole('dialog').getByRole('textbox').fill('个人');
		await page.getByRole('dialog').getByRole('button', { name: '确认' }).click();
		await chip(page, '个人').waitFor({ state: 'visible' });
		await page.waitForFunction(id => document.querySelector(`[data-session-delete="${id}"]`)?.dataset.folder, ids['旅行计划']);

		// 3. 拖入：把置顶的「周报整理」拖到「工作」上。
		await sessionRow(page, '周报整理').dragTo(chip(page, '工作'));
		await page.waitForFunction(id => document.querySelector(`[data-session-delete="${id}"]`)?.dataset.folder, ids['周报整理']);
		const folder = h.store.loadSessionRecord(ids['周报整理']).config.folder_id;
		assert.match(folder, /^fld_/);
		assert.equal(h.store.loadSessionRecord(ids['周报整理']).updated_at, new Date(Date.UTC(2026, 11, 1, 8)).toISOString(), '移入文件夹不改最近活动');

		// 4. 按文件夹筛选：置顶仍在最前。
		await chip(page, '工作').click();
		await page.waitForFunction(() => document.querySelectorAll('[data-session-delete]').length === 2);
		assert.deepEqual(await rowNames(page), ['周报整理', 'Q4 预算复盘']);
		assert.equal(await sessionRow(page, '周报整理').getByTestId('session-pin-mark').count(), 1);
		await page.mouse.move(900, 500);
		await page.waitForTimeout(250);
		await h.shot(page, 'folders-zh-light.png');
		await chip(page, '未归类').click();
		await page.waitForFunction(() => document.querySelectorAll('[data-session-delete]').length === 2);
		assert.deepEqual(await rowNames(page), ['接口重构方案', '读书笔记']);

		// 5. 右键文件夹：重命名；删除「个人」后对话还在，回到未归类。
		await chip(page, '工作').click({ button: 'right' });
		await page.getByRole('menuitem', { name: '重命名' }).click();
		await page.getByRole('dialog').getByRole('textbox').fill('工作项目');
		await page.getByRole('dialog').getByRole('button', { name: '确认' }).click();
		await chip(page, '工作项目').waitFor({ state: 'visible' });
		await chip(page, '个人').click();
		await chip(page, '个人').click({ button: 'right' });
		await page.waitForTimeout(150);
		await h.shot(page, 'folders-zh-menu.png');
		await page.getByRole('menuitem', { name: '删除文件夹' }).click();
		await page.getByRole('alertdialog').or(page.getByRole('dialog')).getByText('里面的对话不会被删除').waitFor({ state: 'visible' });
		await page.getByRole('button', { name: '删除文件夹' }).last().click();
		await chip(page, '个人').waitFor({ state: 'detached' });
		assert.equal(await chip(page, '全部').getAttribute('aria-pressed'), 'true', '删掉正在筛选的文件夹后回到全部');
		assert.ok(h.store.loadSessionRecord(ids['旅行计划']), '对话没有被删除');
		assert.equal('folder_id' in h.store.loadSessionRecord(ids['旅行计划']).config, false);
		assert.equal((await rowNames(page)).length, 5);
		assert.deepEqual(errors, []);
		await page.close();
	}

	// 6. 重启本机服务后保持；英文深色。
	await h.restart();
	{
		const { page, errors } = await h.openPage({ locale: 'en', theme: 'dark', storage: { 'covey:sidebar-folder-filter:v1': h.store.loadSessionRecord(ids['周报整理']).config.folder_id } });
		await chip(page, '工作项目').waitFor({ state: 'visible' });
		assert.equal(await chip(page, '工作项目').getAttribute('aria-pressed'), 'true', '筛选存在本机');
		await page.waitForFunction(() => document.querySelectorAll('[data-session-delete]').length === 2);
		await sessionRow(page, 'Q4 预算复盘').click({ button: 'right' });
		await page.getByTestId('session-move').hover();
		await page.getByRole('menuitem', { name: 'Remove from folder' }).click();
		await page.waitForFunction(() => document.querySelectorAll('[data-session-delete]').length === 1);
		await page.mouse.move(900, 500);
		await chip(page, 'Unfiled').waitFor({ state: 'visible' });
		await page.waitForTimeout(250);
		await h.shot(page, 'folders-en-dark.png');
		assert.deepEqual(errors, []);
		await page.close();
	}
	console.log('session folders UI: ok');
} finally {
	await h.close();
}
