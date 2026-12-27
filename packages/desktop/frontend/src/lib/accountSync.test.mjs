// Desktop side of the iOS ↔ Desktop plan and Credits sync.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';

const ts = createRequire(new URL('../../package.json', import.meta.url))('typescript');
const source = readFileSync(new URL('./accountSync.ts', import.meta.url), 'utf8');
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2023 } }).outputText;

function load() {
	const fired = [];
	const window = { dispatchEvent: event => fired.push(event.type) };
	const module = { exports: {} };
	runInNewContext(code, { module, exports: module.exports, window, Event: class { constructor(type) { this.type = type; } } });
	return { sync: module.exports, fired };
}

test('service events map to plan or Credits refreshes; other events are ignored', () => {
	const { sync, fired } = load();
	assert.equal(sync.accountEventChange('subscription-changed'), 'subscription');
	assert.equal(sync.accountEventChange('quota-changed'), 'quota');
	for (const other of ['messages-changed', 'sync-changed', 'ready', undefined, 42]) assert.equal(sync.accountEventChange(other), null);
	sync.announceAccountChange('subscription');
	sync.announceAccountChange('quota');
	assert.deepEqual(fired, ['tora-subscription-changed', 'tora-quota-changed']);
});

test('local refreshes (focus, blocked composer) are throttled; service events are not', () => {
	const { sync, fired } = load();
	const start = 1_000_000;
	assert.equal(sync.requestQuotaRefresh(start), true);
	assert.equal(sync.requestQuotaRefresh(start + 500), false);
	assert.equal(sync.requestQuotaRefresh(start + sync.LOCAL_REFRESH_GAP_MS - 1), false);
	assert.equal(sync.requestQuotaRefresh(start + sync.LOCAL_REFRESH_GAP_MS), true);
	sync.announceAccountChange('quota');
	sync.announceAccountChange('quota');
	assert.deepEqual(fired, ['tora-quota-changed', 'tora-quota-changed', 'tora-quota-changed', 'tora-quota-changed']);
	assert.ok(sync.BLOCKED_QUOTA_REFRESH_MS > sync.LOCAL_REFRESH_GAP_MS);
});

test('a plan bought, renewed or expired elsewhere is noticed from /auth/me; the first read and account switches are not', () => {
	const { sync } = load();
	const free = { accountKey: 'api|1', planId: null, source: null, expiresAt: null };
	const pro = { accountKey: 'api|1', planId: 'pro', source: 'app-store', expiresAt: '2027-01-21T00:00:00.000Z' };
	assert.equal(sync.entitlementChanged(null, free), false);
	assert.equal(sync.entitlementChanged(free, { ...free }), false);
	assert.equal(sync.entitlementChanged(free, pro), true, 'purchase on iOS');
	assert.equal(sync.entitlementChanged(pro, { ...pro, expiresAt: '2027-02-21T00:00:00.000Z' }), true, 'renewal');
	assert.equal(sync.entitlementChanged(pro, { ...pro, planId: 'max5' }), true, 'upgrade');
	assert.equal(sync.entitlementChanged(pro, free), true, 'expiry or refund');
	assert.equal(sync.entitlementChanged(pro, { ...free, accountKey: 'api|2' }), false, 'another account');
	assert.equal(sync.entitlementChanged(pro, null), false);
});

test('Desktop wires every trigger to the shared signals', () => {
	const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
	const presence = read('../components/auth/AccountPresence.tsx');
	assert.match(presence, /accountEventChange\(event\.type\)/);
	assert.match(presence, /entitlementChanged\(entitlement, read\)/);
	// Electron window focus does not fire visibilitychange, so focus must ask explicitly.
	assert.match(presence, /const focus = \(\) => \{ void refresh\(\); requestQuotaRefresh\(\); \}/);
	const quota = read('../hooks/useAccountQuota.ts');
	assert.match(quota, /refetchOnMount: 'always'/);
	assert.match(quota, /addEventListener\(QUOTA_CHANGED, refresh\)/);
	assert.match(quota, /addEventListener\(SUBSCRIPTION_CHANGED, refresh\)/);
	const models = read('../hooks/useAvailableModels.ts');
	assert.match(models, /addEventListener\(QUOTA_CHANGED, quotaChanged\)/);
	assert.match(models, /addEventListener\(SUBSCRIPTION_CHANGED, changed\)/);
	const composer = read('../pages/chat/ChatViewport.tsx');
	assert.match(composer, /if\(!builtinBlocked\|\|modelNotInMode\|\|phase!=='idle'\)return;/);
});
