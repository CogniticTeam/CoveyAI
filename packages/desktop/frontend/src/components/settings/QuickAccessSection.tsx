import { RotateCcw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import { Row } from '@/components/dialog/settings/shared';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { Switch } from '@/components/ui/switch';
import { useTranslation } from '@/i18n/useI18n';
import { acceleratorFromEvent, acceleratorLabel, acceleratorText, quickAccessBridge as bridge, shortcutProblemKey, type QuickAccessSettings, type QuickAccessState, type ShortcutStatus } from '@/lib/quickAccess';
import { cn } from '@/lib/utils';

function Keys({ accelerator, platform }: { accelerator: string; platform: string }) {
	return <span className="flex items-center gap-1">{acceleratorLabel(accelerator, platform).map((part, index) => <Kbd key={index}>{part}</Kbd>)}</span>;
}

/** One global shortcut: its switch, the keys (recorded by pressing them) and what is wrong with them, if anything. */
function ShortcutRow({ testId, title, platform, enabled, shortcut, initial, status, apply }: {
	testId: string;
	title: string;
	platform: string;
	enabled: boolean;
	shortcut: string;
	initial: string;
	status: ShortcutStatus;
	/** Resolves to the change that was refused, if it was. */
	apply: (change: { enabled?: boolean; shortcut?: string }) => Promise<{ shortcut: string; status: ShortcutStatus } | null>;
}) {
	const { t } = useTranslation();
	const [recording, setRecording] = useState(false);
	const [refused, setRefused] = useState<{ status: ShortcutStatus; shortcut: string } | null>(null);
	const change = useCallback(async (next: { enabled?: boolean; shortcut?: string }) => {
		setRefused(null);
		setRefused(await apply(next));
	}, [apply]);

	useEffect(() => {
		if (!recording) return;
		const onKey = (event: KeyboardEvent) => {
			event.preventDefault();
			event.stopPropagation();
			if (event.key === 'Escape' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) { setRecording(false); return; }
			const accelerator = acceleratorFromEvent(event, platform);
			if (!accelerator) return;
			setRecording(false);
			void change({ shortcut: accelerator, enabled: true });
		};
		window.addEventListener('keydown', onKey, true);
		return () => window.removeEventListener('keydown', onKey, true);
	}, [recording, platform, change]);

	const problem = refused ?? (enabled && status !== 'ok' && status !== 'off' ? { status, shortcut } : null);
	return (
		<div data-settings-row data-quick-access-section className="flex min-h-11 flex-col justify-center gap-1 border-b border-border py-2.5 last:border-b-0">
			<div className="flex items-center justify-between gap-6">
				<div className="min-w-0">
					<div className="text-sm text-foreground">{title}</div>
					{recording && <div className="mt-0.5 text-[12px] leading-[18px] text-muted-foreground">{t('quickAccess.recordingHint')}</div>}
				</div>
				<div className="flex shrink-0 items-center gap-2">
					{/* The keys only matter while the shortcut is on. */}
					{enabled && <>
						{shortcut !== initial && (
							<Button variant="ghost" size="icon-sm" aria-label={t('quickAccess.reset')} title={t('quickAccess.reset')} onClick={() => void change({ shortcut: initial })}>
								<RotateCcw />
							</Button>
						)}
						<button
							type="button"
							data-testid={`${testId}-recorder`}
							onClick={() => { setRefused(null); setRecording(value => !value); }}
							onBlur={() => setRecording(false)}
							aria-label={t('quickAccess.change')}
							className={cn('flex h-7 min-w-28 items-center justify-center rounded-md border border-border bg-background px-2.5 text-sm outline-none transition-colors hover:bg-row-hover focus-visible:ring-2 focus-visible:ring-ring',
								recording && 'border-primary ring-2 ring-primary/25')}
						>
							{recording ? <span className="text-muted-foreground">{t('quickAccess.recording')}</span> : <Keys accelerator={shortcut} platform={platform} />}
						</button>
					</>}
					<Switch size="sm" aria-label={title} checked={enabled} onCheckedChange={value => { setRecording(false); void change({ enabled: value }); }} />
				</div>
			</div>
			{problem && (
				<p role="alert" data-testid={`${testId}-problem`} className="text-[12px] leading-[18px] text-destructive">
					{t(shortcutProblemKey(problem.status), { keys: acceleratorText(problem.shortcut, platform) })}
				</p>
			)}
		</div>
	);
}

/**
 * Settings → General → "Open Covey from anywhere": the global shortcuts for the main window and for quick ask, and the
 * menu bar / tray icon. Desktop only.
 */
export function QuickAccessSection() {
	const { t } = useTranslation();
	const [state, setState] = useState<QuickAccessState | null>(null);
	useEffect(() => { void bridge()?.getQuickAccess?.().then(next => next && setState(next)); }, []);

	const apply = useCallback(async (patch: Partial<QuickAccessSettings>) => {
		const next = await bridge()?.setQuickAccess?.(patch);
		if (next) setState(next);
		return next?.rejected ?? null;
	}, []);
	const applyMain = useCallback(({ enabled, shortcut }: { enabled?: boolean; shortcut?: string }) =>
		apply({ ...(enabled === undefined ? {} : { shortcutEnabled: enabled }), ...(shortcut ? { shortcut } : {}) }), [apply]);
	const applyAsk = useCallback(({ enabled, shortcut }: { enabled?: boolean; shortcut?: string }) =>
		apply({ ...(enabled === undefined ? {} : { askEnabled: enabled }), ...(shortcut ? { askShortcut: shortcut } : {}) }), [apply]);

	if (!state || !bridge()?.setQuickAccess) return null;
	const { settings, defaults, platform } = state;
	const mac = platform === 'darwin';
	return (
		<>
			<ShortcutRow testId="quick-access" title={t('quickAccess.shortcutTitle')} platform={platform}
				enabled={settings.shortcutEnabled} shortcut={settings.shortcut} initial={defaults.shortcut} status={state.shortcutStatus} apply={applyMain} />
			{settings.askShortcut && defaults.askShortcut && (
				<ShortcutRow testId="quick-ask" title={t('quickAsk.title')} platform={platform}
					enabled={settings.askEnabled === true} shortcut={settings.askShortcut} initial={defaults.askShortcut} status={state.askStatus ?? 'off'} apply={applyAsk} />
			)}
			<Row title={t(mac ? 'quickAccess.menuBarTitle' : 'quickAccess.trayTitle')}>
				<Switch size="sm" aria-label={t(mac ? 'quickAccess.menuBarTitle' : 'quickAccess.trayTitle')} checked={settings.trayEnabled} onCheckedChange={value => void apply({ trayEnabled: value })} />
			</Row>
		</>
	);
}
