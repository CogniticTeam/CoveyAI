/** Peak and off-peak hours of an official model, as the service sends them. Relative use only: clients never show Credits. */
export type PriceSchedule = { period: 'peak' | 'offpeak'; peakMultiple: number; nextChangeAt: string | null; /** The provider's clock, in minutes ahead of UTC. */ offsetMinutes: number; windows: [string, string][] };

const DAY = 864e5, MINUTE = 6e4;
const isSchedule = (value: unknown): value is PriceSchedule => {
	const schedule = value as PriceSchedule | null;
	return !!schedule && ['peak', 'offpeak'].includes(schedule.period) && Number.isFinite(schedule.offsetMinutes) && Number.isFinite(schedule.peakMultiple) && Array.isArray(schedule.windows) && schedule.windows.length > 0
		&& schedule.windows.every(window => Array.isArray(window) && window.length === 2 && window.every(clock => /^\d\d:\d\d$/.test(clock)));
};

/** What to show now. The answer may be hours old: once its next change has passed, the period has swapped and the one after is unknown. */
export function schedulePeriod(value: unknown, now = Date.now()) {
	if (!isSchedule(value)) return null;
	const next = value.nextChangeAt ? Date.parse(value.nextChangeAt) : NaN;
	const passed = next <= now;
	// Two missed changes would make the guess wrong; a day-old answer is not worth one.
	if (passed && now - next > 2 * 36e5) return null;
	return { peak: (value.period === 'peak') !== passed, nextChangeAt: passed || Number.isNaN(next) ? null : new Date(next), multiple: value.peakMultiple };
}

/** The daily windows on the viewer's clock, and whether that clock is the provider's. */
export function localWindows(schedule: PriceSchedule, language: string, now = Date.now(), timeZone?: string) {
	const format = new Intl.DateTimeFormat(language, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone });
	const day = Math.floor((now + schedule.offsetMinutes * MINUTE) / DAY) * DAY - schedule.offsetMinutes * MINUTE;
	const at = (clock: string) => format.format(day + (Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3))) * MINUTE);
	const windows = schedule.windows.map(([from, to]) => `${at(from)}–${at(to)}`);
	return { windows, sameClock: at(schedule.windows[0][0]) === schedule.windows[0][0] };
}
