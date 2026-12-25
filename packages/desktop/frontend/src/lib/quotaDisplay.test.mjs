import assert from 'node:assert/strict';
import test from 'node:test';

import { allowanceItems, allowanceLevel, nextResetDelay, shortResetTime, tightestAllowance, usableCards } from './quotaDisplay.ts';

const window = (key, remainingPercent, resetAt = null) => ({ key, remainingPercent, resetAt });
const monthly = { source: 'monthly', month: '2026-12', limitCredits: 300, usedCredits: 270, remainingCredits: 30, remainingPercent: 10, resetsAt: '2027-01-01T00:00:00Z', exhausted: false };

test('only allowances the service reports are listed', () => {
	assert.deepEqual(allowanceItems(null), []);
	assert.deepEqual(allowanceItems({ windows: [] }), []);
	assert.deepEqual(allowanceItems({ sharedPool: true, windows: [window('fiveHour', 40), window('week', 90)] }).map(item => item.key), ['fiveHour', 'week']);
});

test('the monthly Covey allowance only counts without the shared one', () => {
	assert.deepEqual(allowanceItems({ windows: [] }, monthly).map(item => item.key), ['covey']);
	assert.deepEqual(allowanceItems({ sharedPool: true, windows: [window('week', 90)] }, monthly).map(item => item.key), ['week']);
	assert.deepEqual(allowanceItems({ windows: [] }, { source: 'subscription', exhausted: false }), []);
});

test('the ring follows the allowance with the least left', () => {
	assert.equal(tightestAllowance([]), null);
	assert.equal(tightestAllowance([window('fiveHour', 80), window('week', 12)]).key, 'week');
	assert.equal(tightestAllowance([window('fiveHour', 100), window('week', 100)]).key, 'fiveHour');
});

test('levels read as remaining, not used', () => {
	assert.equal(allowanceLevel(100), 'normal');
	assert.equal(allowanceLevel(21), 'normal');
	assert.equal(allowanceLevel(20), 'low');
	assert.equal(allowanceLevel(0.4), 'low');
	assert.equal(allowanceLevel(0), 'empty');
});

test('return times are short and never in the past', () => {
	const now = new Date(2026, 11, 23, 12).getTime();
	assert.equal(shortResetTime(null, 'en', now), null);
	assert.equal(shortResetTime(new Date(now - 1000).toISOString(), 'en', now), null);
	assert.doesNotMatch(shortResetTime(new Date(2026, 11, 23, 19).toISOString(), 'en', now), /Dec/);
	assert.match(shortResetTime(new Date(2026, 11, 30, 19).toISOString(), 'en', now), /Dec 30/);
	assert.match(shortResetTime(new Date(2026, 11, 30, 19).toISOString(), 'zh', now), /12月30日/);
});

test('the next refresh waits for the earliest return', () => {
	const at = ms => new Date(ms).toISOString();
	assert.equal(nextResetDelay([window('week', 5)], 1000), null);
	assert.equal(nextResetDelay([window('fiveHour', 5, at(500)), window('week', 5, at(9000)), window('month', 5, at(4000))], 1000), 3000);
});

test('only cards that still work are offered, soonest expiry first', () => {
	const card = (id, status, expires_at) => ({ id, status, expires_at });
	assert.deepEqual(usableCards(undefined, 10), []);
	assert.deepEqual(usableCards([card('late', 'available', 90), card('used', 'used', 50), card('past', 'available', 5), card('soon', 'available', 20)], 10).map(entry => entry.id), ['soon', 'late']);
});
