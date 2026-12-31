import { formatLocale } from '@/i18n';

/** How long ago, as short as the language allows: "6分钟前", "3h ago". */
export function shortAgo(at: string, language: string, now = Date.now()): string {
	const minutes = Math.max(0, Math.floor((now - Date.parse(at)) / 60_000));
	const format = new Intl.RelativeTimeFormat(formatLocale(language), { numeric: 'auto', style: 'narrow' });
	if (minutes < 1) return format.format(0, 'second');
	if (minutes < 60) return format.format(-minutes, 'minute');
	return minutes < 1440 ? format.format(-Math.floor(minutes / 60), 'hour') : format.format(-Math.floor(minutes / 1440), 'day');
}
