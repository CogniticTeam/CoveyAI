import { RotateCcw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { Switch } from '@/components/ui/switch';
import { useTranslation } from '@/i18n/useI18n';
import { acceleratorFromEvent, acceleratorLabel, type QuickAccessSettings, type QuickAccessState, type ShortcutStatus } from '@/lib/quickAccess';
import { cn } from '@/lib/utils';

type Bridge = {
	getQuickAccess?: () => Promise<QuickAccessState | null>;
	setQuickAccess?: (patch: Partial<QuickAccessSettings>) => Promise<QuickAccessState | null>;
};
const bridge = () => (window as unknown as { toraWindow?: Bridge }).toraWindow;

function Keys({ accelerator, platform }: { accelerator: string; platform: string }) {
	return <span className="flex items-center gap-1">{acceleratorLabel(accelerator, platform).map((part, index) => <Kbd key={index}>{part}</Kbd>)}</span>;
}

/**
 * Settings → General → "Open Covey from anywhere": the global shortcut
 * (recorded by pressing it) and the menu bar / tray icon. Desktop only.
 */
export function QuickAccessSection() {
	const { t } = useTranslation();
	const [state, setState] = useState<QuickAccessState | null>(null);
	const [recording, setRecording] = useState(false);
	const [problem, setProblem] = useState<{ status: ShortcutStatus; shortcut: string } | null>(null);

	useEffect(() => { void bridge()?.getQuickAccess?.().then(next => next && setState(next)); }, []);

	const apply = useCallback(async (patch: Partial<QuickAccessSettings>) => {
		const next = await bridge()?.setQuickAccess?.(patch);
		if (!next) return;
		setState(next);
		setProblem(next.rejected ? { status: next.rejected.status, shortcut: next.rejected.shortcut } : null);
	}, []);

	useEffect(() => {
		if (!recording || !state) return;
		const onKey = (event: KeyboardEvent) => {
			event.preventDefault();
			event.stopPropagation();
			if (event.key === 'Escape' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) { setRecording(false); return; }
			const accelerator = acceleratorFromEvent(event, state.platform);
			if (!accelerator) return;
			setRecording(false);
			void apply({ shortcut: accelerator, shortcutEnabled: true });
		};
		window.addEventListener('keydown', onKey, true);
		return () => window.removeEventListener('keydown', onKey, true);
	}, [recording, state, apply]);

	if (!state || !bridge()?.setQuickAccess) return null;
	const { settings, platform } = state;
	const mac = platform === 'darwin';
	const status = problem?.status ?? (settings.shortcutEnabled && state.shortcutStatus !== 'ok' ? state.shortcutStatus : null);
	const statusShortcut = problem?.shortcut ?? settings.shortcut;

	return (
		<section data-quick-access-section aria-labelledby="settings-quick-access-title" className="pt-6">
			<h3 id="settings-quick-access-title" className="text-sm font-medium text-foreground">{t('quickAccess.title')}</h3>
			<p className="mt-1 text-[13px] leading-5 text-muted-foreground">{t('quickAccess.desc')}</p>
			<div className="mt-2">
				<div data-settings-row className="flex min-h-14 items-center justify-between gap-6 border-b border-border py-3">
					<div className="min-w-0">
						<div className="text-sm text-foreground">{t('quickAccess.shortcutTitle')}</div>
						<div className="mt-1 text-[13px] leading-5 text-muted-foreground">{t('quickAccess.shortcutDesc')}</div>
					</div>
					<Switch size="sm" aria-label={t('quickAccess.shortcutTitle')} checked={settings.shortcutEnabled} onCheckedChange={value => { setProblem(null); void apply({ shortcutEnabled: value }); }} />
				</div>
				<div data-settings-row className="flex min-h-14 flex-col justify-center gap-2 border-b border-border py-3">
					<div className="flex items-center justify-between gap-6">
						<div className="min-w-0">
							<div className="text-sm text-foreground">{t('quickAccess.keysTitle')}</div>
							<div className="mt-1 text-[13px] leading-5 text-muted-foreground">{recording ? t('quickAccess.recordingHint') : t('quickAccess.keysDesc')}</div>
						</div>
						<div className="flex shrink-0 items-center gap-2">
							<button
								type="button"
								data-testid="quick-access-recorder"
								disabled={!settings.shortcutEnabled}
								onClick={() => { setProblem(null); setRecording(value => !value); }}
								onBlur={() => setRecording(false)}
								aria-label={t('quickAccess.change')}
								className={cn('flex h-8 min-w-36 items-center justify-center rounded-lg border border-border bg-background px-3 text-sm outline-none transition-colors hover:bg-row-hover focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50',
									recording && 'border-primary ring-2 ring-primary/25')}
							>
								{recording ? <span className="text-muted-foreground">{t('quickAccess.recording')}</span> : <Keys accelerator={settings.shortcut} platform={platform} />}
							</button>
							{settings.shortcut !== state.defaults.shortcut && (
								<Button variant="ghost" size="icon-sm" aria-label={t('quickAccess.reset')} title={t('quickAccess.reset')} disabled={!settings.shortcutEnabled}
									onClick={() => { setProblem(null); void apply({ shortcut: state.defaults.shortcut }); }}>
									<RotateCcw />
								</Button>
							)}
						</div>
					</div>
					{status && status !== 'off' && status !== 'ok' && (
						<p role="alert" data-testid="quick-access-problem" className="text-[13px] leading-5 text-destructive">
							{t(`quickAccess.problem.${status}`, { keys: acceleratorLabel(statusShortcut, platform).join(mac ? '' : '+') })}
						</p>
					)}
				</div>
				<div data-settings-row className="flex min-h-14 items-center justify-between gap-6 py-3">
					<div className="min-w-0">
						<div className="text-sm text-foreground">{t(mac ? 'quickAccess.menuBarTitle' : 'quickAccess.trayTitle')}</div>
						<div className="mt-1 text-[13px] leading-5 text-muted-foreground">{t(mac ? 'quickAccess.menuBarDesc' : 'quickAccess.trayDesc')}</div>
					</div>
					<Switch size="sm" aria-label={t(mac ? 'quickAccess.menuBarTitle' : 'quickAccess.trayTitle')} checked={settings.trayEnabled} onCheckedChange={value => void apply({ trayEnabled: value })} />
				</div>
			</div>
		</section>
	);
}
