import { Moon } from 'lucide-react';
import { useEffect, useState } from 'react';

import { isQuietTime, type NotificationKind, type QuietHours } from '../../../../notification-policy.js';
import { Switch } from '@/components/ui/switch';
import { useTranslation } from '@/i18n/useI18n';
import { loadSoundSettings, saveSoundSettings, type SoundEvent, type SoundSettings } from '@/lib/sound';
import {
	loadNotificationKinds,
	loadQuietHours,
	NOTIFICATION_SETTINGS_EVENT,
	saveNotificationKinds,
	saveQuietHours,
	systemMessageNotificationsEnabled,
} from '@/lib/systemNotifications';
import { cn } from '@/lib/utils';

type Row = { key: string; sound: SoundEvent; soundField: 'replyDone' | 'error' | 'needConfirm' | 'send'; notification?: NotificationKind };
const ROWS: Row[] = [
	{ key: 'completed', sound: 'reply_done', soundField: 'replyDone', notification: 'completed' },
	{ key: 'failed', sound: 'error', soundField: 'error', notification: 'failed' },
	{ key: 'needsAction', sound: 'need_confirm', soundField: 'needConfirm', notification: 'needs_action' },
	{ key: 'send', sound: 'send', soundField: 'send' },
];

const hasDesktopNotifications = () => !!(window as { toraWindow?: { setTaskNotificationsEnabled?: unknown } }).toraWindow?.setTaskNotificationsEnabled;

function snapshot() {
	return { sound: loadSoundSettings(), kinds: loadNotificationKinds(), quiet: loadQuietHours(), notifications: systemMessageNotificationsEnabled() };
}

/**
 * Settings → General → "Alerts by event": one switch per event for the
 * sound and for the system notification, plus quiet hours shared by both.
 * The master switches above (sound, system notifications) still win.
 */
export function NotificationPreferencesSection() {
	const { t } = useTranslation();
	const [state, setState] = useState(snapshot);
	const [now, setNow] = useState(() => new Date());
	const desktop = hasDesktopNotifications();

	useEffect(() => {
		const refresh = () => setState(snapshot());
		window.addEventListener(NOTIFICATION_SETTINGS_EVENT, refresh);
		const timer = window.setInterval(() => setNow(new Date()), 30_000);
		return () => { window.removeEventListener(NOTIFICATION_SETTINGS_EVENT, refresh); window.clearInterval(timer); };
	}, []);

	const setSound = (patch: Partial<SoundSettings>) => saveSoundSettings({ ...loadSoundSettings(), ...patch });
	const setQuiet = (patch: Partial<QuietHours>) => saveQuietHours({ ...loadQuietHours(), ...patch });
	const { sound, kinds, quiet, notifications } = state;
	const quietNow = isQuietTime(now, quiet);
	const crossesMidnight = quiet.start > quiet.end;

	return (
		<section data-notification-preferences aria-labelledby="settings-alerts-title" className="pt-6">
			<h3 id="settings-alerts-title" className="text-sm font-medium text-foreground">{t('alertSettings.title')}</h3>
			<p className="mt-1 text-[13px] leading-5 text-muted-foreground">{t('alertSettings.desc')}</p>
			<table className="mt-3 w-full border-collapse text-sm" data-testid="alert-matrix">
				<thead>
					<tr className="text-left text-xs text-muted-foreground">
						<th className="py-2 font-normal">{t('alertSettings.event')}</th>
						<th className="w-24 py-2 text-center font-normal">{t('alertSettings.sound')}</th>
						{desktop && <th className="w-24 py-2 text-center font-normal">{t('alertSettings.notification')}</th>}
					</tr>
				</thead>
				<tbody>
					{ROWS.map(row => (
						<tr key={row.key} data-alert-row={row.key} className="border-t border-border">
							<td className="py-3 pr-4">
								<div className="text-foreground">{t(`alertSettings.events.${row.key}.title`)}</div>
								<div className="mt-0.5 text-[13px] leading-5 text-muted-foreground">{t(`alertSettings.events.${row.key}.desc`)}</div>
							</td>
							<td className="py-3 text-center">
								<Switch size="sm" aria-label={`${t(`alertSettings.events.${row.key}.title`)} · ${t('alertSettings.sound')}`}
									checked={sound[row.soundField]} disabled={!sound.enabled}
									onCheckedChange={value => setSound({ [row.soundField]: value })} />
							</td>
							{desktop && (
								<td className="py-3 text-center">
									{row.notification ? (
										<Switch size="sm" aria-label={`${t(`alertSettings.events.${row.key}.title`)} · ${t('alertSettings.notification')}`}
											checked={kinds[row.notification]} disabled={!notifications}
											onCheckedChange={value => saveNotificationKinds({ ...loadNotificationKinds(), [row.notification!]: value })} />
									) : <span className="text-muted-foreground" aria-label={t('alertSettings.noNotification')}>—</span>}
								</td>
							)}
						</tr>
					))}
				</tbody>
			</table>
			{(!sound.enabled || (desktop && !notifications)) && (
				<p className="mt-1 text-[12px] leading-5 text-muted-foreground">{t('alertSettings.mastersNote')}</p>
			)}

			<div className="mt-4 rounded-xl border border-border px-4 py-1" data-testid="quiet-hours">
				<div className="flex min-h-14 items-center justify-between gap-6 py-2">
					<div className="flex min-w-0 items-start gap-2.5">
						<Moon className={cn('mt-0.5 size-4 shrink-0', quietNow ? 'text-primary' : 'text-muted-foreground')} aria-hidden />
						<div className="min-w-0">
							<div className="text-sm text-foreground">{t('alertSettings.quiet.title')}</div>
							<div className="mt-1 text-[13px] leading-5 text-muted-foreground" data-testid="quiet-hours-status">
								{quiet.enabled
									? quietNow ? t('alertSettings.quiet.activeNow') : t(crossesMidnight ? 'alertSettings.quiet.rangeOvernight' : 'alertSettings.quiet.range', { start: quiet.start, end: quiet.end })
									: t('alertSettings.quiet.desc')}
							</div>
						</div>
					</div>
					<Switch size="sm" aria-label={t('alertSettings.quiet.title')} checked={quiet.enabled} onCheckedChange={value => setQuiet({ enabled: value })} />
				</div>
				{quiet.enabled && (
					<>
						<div className="flex flex-wrap items-center gap-3 border-t border-border py-3 text-sm">
							<label className="flex items-center gap-2">
								<span className="text-muted-foreground">{t('alertSettings.quiet.from')}</span>
								<input type="time" required value={quiet.start} aria-label={t('alertSettings.quiet.from')}
									onChange={event => event.target.value && setQuiet({ start: event.target.value })}
									className="h-8 rounded-md border border-border bg-background px-2 text-sm tabular-nums text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring [color-scheme:light] dark:[color-scheme:dark]" />
							</label>
							<label className="flex items-center gap-2">
								<span className="text-muted-foreground">{t('alertSettings.quiet.to')}</span>
								<input type="time" required value={quiet.end} aria-label={t('alertSettings.quiet.to')}
									onChange={event => event.target.value && setQuiet({ end: event.target.value })}
									className="h-8 rounded-md border border-border bg-background px-2 text-sm tabular-nums text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring [color-scheme:light] dark:[color-scheme:dark]" />
							</label>
							{crossesMidnight && <span className="text-xs text-muted-foreground">{t('alertSettings.quiet.nextDay')}</span>}
						</div>
						<div className="flex min-h-12 items-center justify-between gap-6 border-t border-border py-2">
							<div className="min-w-0">
								<div className="text-sm text-foreground">{t('alertSettings.quiet.allowNeedsAction')}</div>
								<div className="mt-1 text-[13px] leading-5 text-muted-foreground">{t('alertSettings.quiet.allowNeedsActionDesc')}</div>
							</div>
							<Switch size="sm" aria-label={t('alertSettings.quiet.allowNeedsAction')} checked={quiet.allowNeedsAction} onCheckedChange={value => setQuiet({ allowNeedsAction: value })} />
						</div>
					</>
				)}
			</div>
		</section>
	);
}
