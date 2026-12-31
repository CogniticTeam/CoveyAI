import { ReminderPages } from './Reminder';
import { formatLocale } from '@/i18n';
import { useTranslation } from '@/i18n/useI18n';

/** The four pages before the notice of an unsupported region, when it was found while Covey was in use. */
export function RegionReminder({ region, onDone }: { region: string; onDone: () => void }) {
	const { t, i18n } = useTranslation();
	let place = region;
	if (region === 'CN') place = t('reminder.mainland'); // Hong Kong, Macao and Taiwan are supported.
	else try { place = new Intl.DisplayNames([formatLocale(i18n.language)], { type: 'region' }).of(region) || region; } catch { /* the code */ }
	return <ReminderPages onDone={onDone} pages={[
		{ id: 'region1', shape: 'wave', text: t('reminder.region1') },
		{ id: 'region2', shape: 'globe', text: t('reminder.region2', { place, interpolation: { escapeValue: false } }) },
		{ id: 'region3', shape: 'apart', text: t('reminder.region3') },
		{ id: 'region4', shape: 'closed', text: t('reminder.region4') },
	]} />;
}
