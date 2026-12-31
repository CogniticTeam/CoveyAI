import { RotateCcw } from 'lucide-react';
import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { Switch } from '@/components/ui/switch';
import { useTranslation } from '@/i18n/useI18n';
import { defaultShortcut, pushToTalkProblem, usePushToTalk, writePushToTalk, type PushToTalkProblem } from '@/lib/pushToTalk';
import { acceleratorFromEvent, acceleratorLabel, type QuickAccessState } from '@/lib/quickAccess';
import { cn } from '@/lib/utils';

type Bridge = { platform?: string; getQuickAccess?: () => Promise<QuickAccessState | null> };
const bridge = () => (window as unknown as { toraWindow?: Bridge }).toraWindow;
const hasVoice = () => Boolean((window as unknown as { toraVoice?: unknown }).toraVoice);

/**
 * Settings → General → "Hold to talk": the in-window shortcut that records
 * while held. Rejects combinations the system, Covey's menus or the
 * quick-open global shortcut already use. Desktop only.
 */
export function PushToTalkSection() {
	const { t } = useTranslation();
	const [platform] = useState(() => bridge()?.platform ?? 'darwin');
	const settings = usePushToTalk(platform);
	const [recording, setRecording] = useState(false);
	const [problem, setProblem] = useState<{ status: PushToTalkProblem; shortcut: string } | null>(null);
	const [quickOpen, setQuickOpen] = useState<string | null>(null);
	const [quickAsk, setQuickAsk] = useState<string | null>(null);
	const mac = platform === 'darwin';

	useEffect(() => {
		void bridge()?.getQuickAccess?.().then(state => {
			if (state?.settings.shortcutEnabled) setQuickOpen(state.settings.shortcut);
			if (state?.settings.askEnabled) setQuickAsk(state.settings.askShortcut ?? null);
		}).catch(() => {});
	}, [recording]);

	useEffect(() => {
		if (!recording) return;
		const onKey = (event: KeyboardEvent) => {
			event.preventDefault();
			event.stopPropagation();
			if (event.key === 'Escape' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) { setRecording(false); return; }
			const accelerator = acceleratorFromEvent(event, platform);
			if (!accelerator) return;
			setRecording(false);
			const status = pushToTalkProblem(accelerator, platform, quickOpen, quickAsk);
			if (status) { setProblem({ status, shortcut: accelerator }); return; }
			setProblem(null);
			writePushToTalk({ enabled: true, shortcut: accelerator });
		};
		window.addEventListener('keydown', onKey, true);
		return () => window.removeEventListener('keydown', onKey, true);
	}, [recording, platform, quickOpen, quickAsk]);

	if (!hasVoice()) return null;
	const fallback = defaultShortcut(platform);
	// The quick-open shortcut may have been changed to this one after it was chosen.
	const clash = settings.enabled && !problem && pushToTalkProblem(settings.shortcut, platform, quickOpen, quickAsk);
	const shown = problem ?? (clash ? { status: clash, shortcut: settings.shortcut } : null);

	return (
		<div data-settings-row data-push-to-talk-section className="flex min-h-11 flex-col justify-center gap-1 border-b border-border py-2.5 last:border-b-0">
			<div className="flex items-center justify-between gap-6">
				<div className="min-w-0">
					<div className="text-sm text-foreground">{t('pushToTalk.title')}</div>
					{recording && <div className="mt-0.5 text-[12px] leading-[18px] text-muted-foreground">{t('pushToTalk.recordingHint')}</div>}
				</div>
				<div className="flex shrink-0 items-center gap-2">
					{settings.enabled && <>
						{settings.shortcut !== fallback && (
							<Button variant="ghost" size="icon-sm" aria-label={t('pushToTalk.reset')} title={t('pushToTalk.reset')}
								onClick={() => { setProblem(null); writePushToTalk({ ...settings, shortcut: fallback }); }}>
								<RotateCcw />
							</Button>
						)}
						<button
							type="button"
							data-testid="push-to-talk-recorder"
							onClick={() => { setProblem(null); setRecording(value => !value); }}
							onBlur={() => setRecording(false)}
							aria-label={t('pushToTalk.change')}
							className={cn('flex h-7 min-w-28 items-center justify-center rounded-md border border-border bg-background px-2.5 text-sm outline-none transition-colors hover:bg-row-hover focus-visible:ring-2 focus-visible:ring-ring',
								recording && 'border-primary ring-2 ring-primary/25')}
						>
							{recording
								? <span className="text-muted-foreground">{t('pushToTalk.recording')}</span>
								: <span className="flex items-center gap-1">{acceleratorLabel(settings.shortcut, platform).map((part, index) => <Kbd key={index}>{part}</Kbd>)}</span>}
						</button>
					</>}
					<Switch size="sm" aria-label={t('pushToTalk.enabledTitle')} checked={settings.enabled}
						onCheckedChange={value => { setProblem(null); setRecording(false); writePushToTalk({ ...settings, enabled: value }); }} />
				</div>
			</div>
			{shown && (
				<p role="alert" data-testid="push-to-talk-problem" className="text-[12px] leading-[18px] text-destructive">
					{t(`pushToTalk.problem.${shown.status}`, { keys: acceleratorLabel(shown.shortcut, platform).join(mac ? '' : '+') })}
				</p>
			)}
		</div>
	);
}
