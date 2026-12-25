// 无头 Chrome：桌面端更新页的五种状态（有新版本、下载中、下载完成、失败、强制更新），中英文、浅深色。
// 主进程的更新桥用假数据代替：真实的下载和重启安装只能在签名的打包版里手动验证。
// 需要先构建前端：npm --prefix packages/desktop/frontend run build
// 截图目录：TORA_SCREENSHOT_DIR（默认不截图）。
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';

import { startHarness } from './lib/desktop-ui-harness.mjs';

const notes = readFileSync(new URL('../docs/releases/v1.1.4.md', import.meta.url), 'utf8');
const releaseNotes = { version: '1.1.4', title: 'Covey 1.1.4', notes, url: 'https://cogniticteam.com/products/tora/', status: 'ready' };
const states = {
	available: { version: '1.1.4', platform: 'darwin', status: 'downloading', percent: 0, releaseNotes },
	downloading: { version: '1.1.4', platform: 'darwin', status: 'downloading', percent: 38, bytesPerSecond: 4_200_000, totalBytes: 214_000_000, transferredBytes: 81_300_000, progressAt: 'NOW', releaseNotes },
	ready: { version: '1.1.4', platform: 'darwin', status: 'ready', percent: 100, releaseNotes },
	error: { version: '1.1.4', platform: 'darwin', status: 'error', percent: 0, releaseNotes },
	manual: { version: '1.1.4', platform: 'darwin', status: 'manual', percent: 0, message: null, releaseNotes: null },
};
const expected = {
	available: { buttons: ['quit', 'disabled-install'] },
	downloading: { buttons: ['quit', 'disabled-install'] },
	ready: { buttons: ['quit', 'install'] },
	error: { buttons: ['quit', 'download', 'retry'] },
	manual: { buttons: ['quit', 'download'] },
};

const harness = await startHarness('required-update');
try {
	for (const [name, state] of Object.entries(states)) {
		for (const locale of ['zh', 'en']) {
			for (const theme of ['light', 'dark']) {
				const bridge = `() => {
					const state = ${JSON.stringify(state)};
					if (state.progressAt === 'NOW') state.progressAt = Date.now();
					window.__updateActions = [];
					return {
						getAppVersion: () => '1.1.3',
						getRequiredUpdate: () => state,
						onRequiredUpdate: () => () => {},
						updateAction: async action => { window.__updateActions.push(action); },
						getReleaseNotes: async () => state.releaseNotes,
						openReleaseNotes: async () => true,
					};
				}`;
				const { page, errors } = await harness.openPage({ locale, theme, bridge });
				const root = page.locator('[data-required-update]');
				await root.waitFor({ timeout: 15_000 });
				const phase = await root.getAttribute('data-required-update');
				assert.equal(phase, name === 'available' ? 'preparing' : name, `${name} phase`);
				const text = await root.innerText();
				assert.match(text, /1\.1\.3/, 'current version shown');
				assert.match(text, /1\.1\.4/, 'new version shown');
				if (state.releaseNotes) {
					await page.locator('[data-release-notes-body] li').first().waitFor({ timeout: 15_000 });
					const body = await page.locator('[data-release-notes-body]').innerText();
					if (locale === 'zh') {
						assert.match(body, /新增对话搜索/);
						assert.doesNotMatch(body, /Search conversations/);
					} else {
						assert.match(body, /Search conversations/);
						assert.doesNotMatch(body, /新增对话搜索/);
					}
					assert.doesNotMatch(body, /Covey Desktop v1\.1\.4|简体中文 · English/);
				}
				const buttons = page.locator('[data-required-update] footer button');
				assert.equal(await buttons.count(), expected[name].buttons.length, `${name} button count`);
				if (name === 'ready') {
					await buttons.last().click();
					assert.deepEqual(await page.evaluate(() => window.__updateActions), ['install']);
				}
				if (name === 'error') {
					await buttons.last().click();
					await buttons.nth(1).click();
					assert.deepEqual(await page.evaluate(() => window.__updateActions), ['retry', 'download']);
				}
				if (name === 'manual') {
					await buttons.last().click();
					await buttons.first().click();
					assert.deepEqual(await page.evaluate(() => window.__updateActions), ['download', 'quit']);
				}
				if (name === 'available' || name === 'downloading') assert.equal(await buttons.last().isDisabled(), true);
				await page.waitForTimeout(300);
				await harness.shot(page, `update-${name}-${locale}-${theme}.png`);
				assert.deepEqual(errors, []);
				await page.close();
				console.log(`ok ${name} ${locale} ${theme}`);
			}
		}
	}
} finally {
	await harness.close();
}
