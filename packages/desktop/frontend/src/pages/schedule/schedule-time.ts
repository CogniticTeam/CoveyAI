import type { ScheduleData, ScheduleRecord } from '@/api';
import { currentFormat } from '@/i18n';

/** When a task runs, as the form asks for it. */
export interface ScheduleTime {
	/** `custom` is a rule the form cannot show, such as one from an older version; it is kept as it is. */
	frequency: 'once' | 'daily' | 'weekdays' | 'weekly' | 'monthly' | 'custom';
	/** HH:mm */
	time: string;
	/** YYYY-MM-DD, for `once` */
	date: string;
	/** 0 is Sunday, for `weekly` */
	weekday: number;
	/** 1–31, for `monthly` */
	day: number;
	cron: string;
}

export const LOCAL_TIMEZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
export const WEEKDAY_KEYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;

const two = (value: number | string) => String(value).padStart(2, '0');
export const toDateText = (date: Date) => `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
/** The day as the computer's calendar shows it; noon, so that no zone moves it to another day. */
export const fromDateText = (text: string) => new Date(`${text.slice(0, 10)}T12:00:00`);

/** Every day at nine; for the other rhythms, starting tomorrow. */
export function newScheduleTime(now = new Date()): ScheduleTime {
	const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
	return { frequency: 'daily', time: '09:00', date: toDateText(next), weekday: next.getDay(), day: next.getDate(), cron: '' };
}

export function readScheduleTime(data: Pick<ScheduleData, 'cron_expression' | 'once_at'>): ScheduleTime {
	const base = { ...newScheduleTime(), cron: data.cron_expression };
	if (data.once_at) return { ...base, frequency: 'once', date: data.once_at.slice(0, 10), time: data.once_at.slice(11, 16) };
	const [minute = '', hour = '', day = '', month = '', weekday = '', ...rest] = data.cron_expression.trim().split(/\s+/);
	if (rest.length || !/^\d+$/.test(minute) || !/^\d+$/.test(hour) || month !== '*') return { ...base, frequency: 'custom' };
	const time = `${two(hour)}:${two(minute)}`;
	if (day === '*' && weekday === '*') return { ...base, time, frequency: 'daily' };
	if (day === '*' && weekday === '1-5') return { ...base, time, frequency: 'weekdays' };
	if (day === '*' && /^[0-6]$/.test(weekday)) return { ...base, time, frequency: 'weekly', weekday: Number(weekday) };
	if (/^\d+$/.test(day) && weekday === '*') return { ...base, time, frequency: 'monthly', day: Number(day) };
	return { ...base, frequency: 'custom' };
}

export function toScheduleRule(value: ScheduleTime): Pick<ScheduleData, 'cron_expression' | 'once_at'> {
	const [hour, minute] = value.time.split(':').map(Number);
	const at = `${minute} ${hour}`;
	switch (value.frequency) {
		case 'once': {
			const [, month, day] = value.date.split('-').map(Number);
			return { cron_expression: `${at} ${day} ${month} *`, once_at: `${value.date}T${value.time}` };
		}
		case 'daily': return { cron_expression: `${at} * * *`, once_at: null };
		case 'weekdays': return { cron_expression: `${at} * * 1-5`, once_at: null };
		case 'weekly': return { cron_expression: `${at} * * ${value.weekday}`, once_at: null };
		case 'monthly': return { cron_expression: `${at} ${value.day} * *`, once_at: null };
		case 'custom': return { cron_expression: value.cron, once_at: null };
	}
}

/** The clock of a time zone now, as `YYYY-MM-DDTHH:mm`; it compares with `once_at` as text. */
export function nowIn(timeZone: string): string {
	return new Date().toLocaleString('sv-SE', { timeZone }).replace(' ', 'T').slice(0, 16);
}

const clock = (time: string) =>
	new Date(`2026-01-01T${time}:00`).toLocaleTimeString(currentFormat(), { hour: '2-digit', minute: '2-digit' });

/** "Weekly · Mon · 09:00", with the time zone when it is not the computer's. */
export function describeScheduleTime(data: ScheduleData, t: (key: string) => string): string {
	const value = readScheduleTime(data);
	const parts = {
		once: () => [fromDateText(value.date).toLocaleDateString(currentFormat(), { dateStyle: 'medium' }), clock(value.time)],
		daily: () => [t('schedule.freqDaily'), clock(value.time)],
		weekdays: () => [t('schedule.brief.weekdays'), clock(value.time)],
		weekly: () => [t('schedule.freqWeekly'), t(`schedule.${WEEKDAY_KEYS[value.weekday]}`), clock(value.time)],
		monthly: () => [t('schedule.freqMonthly'), `${value.day}${t('schedule.dayOfMonthSuffix')}`, clock(value.time)],
		custom: () => [t('schedule.freqCustom'), value.cron],
	}[value.frequency]();
	return parts.join(' · ') + (data.timezone && data.timezone !== LOCAL_TIMEZONE ? ` (${data.timezone})` : '');
}

/** A moment in the computer's own time zone. */
export const formatMoment = (iso: string) => new Date(iso).toLocaleString(currentFormat(), { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Whether a one-time task has had its moment, or a repeating one its last day. */
export const isOver = (data: ScheduleData) => {
	const now = nowIn(data.timezone || LOCAL_TIMEZONE);
	return data.once_at ? data.once_at <= now : !!data.ended_at && data.ended_at.slice(0, 10) < now.slice(0, 10);
};

/** Under way, also while it waits for an answer. */
export const isScheduleRunning = (schedule: ScheduleRecord) => schedule.last_run?.status === 'running' || schedule.last_run?.status === 'needs_action';
