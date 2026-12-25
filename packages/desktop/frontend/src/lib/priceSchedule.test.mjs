import assert from 'node:assert/strict';
import test from 'node:test';

import { localWindows, schedulePeriod } from './priceSchedule.ts';

const schedule = { period: 'offpeak', peakMultiple: 2, nextChangeAt: '2026-12-24T01:00:00.000Z', offsetMinutes: 480, windows: [['09:00', '12:00'], ['14:00', '18:00']] };
const next = Date.parse(schedule.nextChangeAt);

test('the period swaps when its change passes, and an old answer says nothing', () => {
	assert.deepEqual(schedulePeriod(schedule, next - 1), { peak: false, nextChangeAt: new Date(next), multiple: 2 });
	assert.deepEqual(schedulePeriod(schedule, next), { peak: true, nextChangeAt: null, multiple: 2 });
	assert.equal(schedulePeriod(schedule, next + 3 * 36e5), null);
	for (const bad of [undefined, null, {}, { ...schedule, period: 'x' }, { ...schedule, windows: [] }, { ...schedule, windows: [['9', '10']] }]) assert.equal(schedulePeriod(bad, next), null);
	assert.equal(schedulePeriod({ ...schedule, nextChangeAt: null }, next).nextChangeAt, null);
});

test('peak hours are shown on the viewer’s own clock', () => {
	assert.deepEqual(localWindows(schedule, 'zh', next, 'Asia/Shanghai'), { windows: ['09:00–12:00', '14:00–18:00'], sameClock: true });
	assert.deepEqual(localWindows(schedule, 'en', next, 'America/New_York'), { windows: ['20:00–23:00', '01:00–05:00'], sameClock: false });
	assert.deepEqual(localWindows(schedule, 'en', next, 'Asia/Kolkata').windows, ['06:30–09:30', '11:30–15:30']);
});
