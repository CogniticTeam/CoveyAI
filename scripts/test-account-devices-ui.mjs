// 无头 UI 测试：设置 → 账号里的「已登录的设备」和「注销账号」。所有账号接口都在本地模拟，
// 不会碰线上账号；真实注销只能用测试账号手动试。
import { strict as assert } from 'node:assert';
import { startHarness } from './lib/desktop-ui-harness.mjs';

const THIS_DEVICE = '11111111-2222-4333-8444-555555555555';
const json = body => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

const h = await startHarness('account-devices');
try {
	for (const { locale, theme, apple } of [{ locale: 'zh', theme: 'dark', apple: false }, { locale: 'en', theme: 'light', apple: true }]) {
		const zh = locale === 'zh';
		const { page, errors } = await h.openPage({
			locale, theme, storage: { covey_desktop_device_id: THIS_DEVICE },
			bridge: { toString: () => '() => ({ onMenuCommand: cb => { window.__menu = cb; return () => {}; } })' },
		});
		const now = Date.now();
		let devices = [
			{ id: THIS_DEVICE, name: 'Mac', platform: 'macos', updated_at: now },
			{ id: 'phone-1', name: 'iPhone 17 Pro', platform: 'ios', updated_at: now - 2 * 3600_000 },
			{ id: 'win-1', name: zh ? 'Windows 台式机' : 'Windows PC', platform: 'windows', updated_at: now - 6 * 86400_000 },
		];
		const calls = [];
		const api = url => url.hostname === 'api.cogniticteam.com';
		await page.route(url => api(url) && url.pathname === '/auth/me', route => route.fulfill(json({ id: 'ui-test', username: 'Mahiro', email: 'ui-test@example.invalid' })));
		await page.route(url => api(url) && url.pathname.startsWith('/mobile/devices'), route => {
			const request = route.request(), path = new URL(request.url()).pathname;
			calls.push(`${request.method()} ${path}`);
			if (request.method() === 'GET') return route.fulfill(json({ devices }));
			if (request.method() === 'DELETE') { devices = devices.filter(device => `/mobile/devices/${device.id}` !== path); return route.fulfill(json({ ok: true })); }
			return route.fulfill(json({ ok: true }));
		});
		await page.route(url => api(url) && url.pathname.startsWith('/account/deletion/'), route => {
			const path = new URL(route.request().url()).pathname;
			calls.push(`${route.request().method()} ${path}`);
			if (path.endsWith('/capability')) return route.fulfill(json({ appleRequired: apple, revocationAvailable: apple, emailRequired: !apple }));
			return route.fulfill(json({ ok: true }));
		});
		await page.route(url => api(url) && url.pathname === '/account', route => {
			calls.push(`${route.request().method()} /account ${route.request().postData()}`);
			return route.fulfill(json({ ok: true }));
		});

		await page.waitForFunction(() => typeof window.__menu === 'function');
		await page.evaluate(() => window.__menu('settings'));
		await page.getByRole('button', { name: zh ? '账号' : 'Account', exact: true }).first().click();
		const section = page.getByTestId('account-devices');
		await section.getByText('iPhone 17 Pro').waitFor({ state: 'visible' });
		await section.scrollIntoViewIfNeeded();
		await section.getByText(zh ? '此设备' : 'This device', { exact: true }).waitFor({ state: 'visible' });
		await page.waitForTimeout(300);
		await h.shot(section, `account-devices-${locale}-${theme}.png`);

		// 退出另一台设备：先确认，再调用接口，列表更新。
		const phoneRow = section.locator('div.flex.items-center').filter({ hasText: 'iPhone 17 Pro' }).filter({ has: page.getByRole('button') }).last();
		await phoneRow.getByRole('button').click();
		const confirm = page.getByRole('dialog').last();
		await confirm.waitFor({ state: 'visible' });
		assert.equal(calls.filter(call => call.startsWith('DELETE')).length, 0, 'nothing happens before confirming');
		await confirm.getByRole('button', { name: zh ? '退出' : 'Sign out', exact: true }).click();
		await section.getByText('iPhone 17 Pro').waitFor({ state: 'detached' });
		assert.ok(calls.includes('DELETE /mobile/devices/phone-1'));
		assert.equal(await section.getByText(zh ? 'Windows 台式机' : 'Windows PC').count(), 1);

		// 注销账号：二次确认（验证码 + 勾选）才可提交。
		await page.getByRole('button', { name: zh ? '注销账号…' : /Delete account/ }).first().click();
		const dialog = page.getByRole('dialog').filter({ hasText: zh ? '无法恢复' : "can't be recovered" }).last();
		await dialog.waitFor({ state: 'visible' });
		if (apple) {
			await dialog.getByText(/iOS/).waitFor({ state: 'visible' });
			assert.equal(await dialog.getByRole('button', { name: /Delete permanently|Permanently delete/i }).count(), 0, 'Apple / QQ accounts are sent to the app');
		} else {
			const submit = dialog.getByRole('button', { name: '永久注销' });
			assert.equal(await submit.isDisabled(), true);
			await dialog.getByRole('button', { name: /发送|获取/ }).click();
			await page.waitForFunction(() => true);
			await dialog.locator('#delete-account-code').fill('123456');
			assert.equal(await submit.isDisabled(), true, 'the checkbox is still needed');
			await dialog.getByRole('checkbox').check();
			await h.shot(dialog, `account-delete-${locale}-${theme}.png`);
			await submit.click();
			await page.waitForFunction(() => !localStorage.getItem('tora_auth_token'), null, { timeout: 10000 });
			assert.ok(calls.includes('POST /account/deletion/code'));
			assert.ok(calls.some(call => call === 'DELETE /account {"confirmation":"DELETE","code":"123456"}'), calls.join('\n'));
		}
		assert.deepEqual(errors, []);
		await page.close();
	}
	console.log('account devices and deletion UI: ok');
} finally {
	await h.close();
}
