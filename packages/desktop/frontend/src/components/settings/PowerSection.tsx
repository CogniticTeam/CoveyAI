import { useEffect, useState } from 'react';

import { Row } from '@/components/dialog/settings/shared';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { useTranslation } from '@/i18n/useI18n';

export type PowerSettings = { preventSleep: boolean; lidClosed: boolean };
export type LidStatus = 'off' | 'waiting' | 'authorizing' | 'ready' | 'denied' | 'error' | 'system' | 'leftover';
export type PowerState = {
	settings: PowerSettings;
	platform: string;
	lidSupported: boolean;
	working: number;
	blocking: boolean;
	lid: LidStatus;
	onBattery: boolean;
};

type Bridge = {
	getPower?: () => Promise<PowerState | null>;
	setPower?: (patch: Partial<PowerSettings>) => Promise<PowerState | null>;
	restoreSystemSleep?: () => Promise<PowerState | null>;
	onPowerChange?: (cb: (state: PowerState) => void) => () => void;
};
const bridge = () => (window as unknown as { toraWindow?: Bridge }).toraWindow;

/** One status line under the lid switch, or null when there is nothing to say. */
function lidStatusKey(state: PowerState): string | null {
	const { settings, lid } = state;
	if (!settings.preventSleep || !settings.lidClosed) return null;
	if (lid === 'denied' || lid === 'error' || lid === 'system' || lid === 'authorizing') return `power.lidStatus.${lid}`;
	if (state.onBattery) return 'power.lidStatus.battery';
	if (lid === 'ready' && state.working > 0) return 'power.lidStatus.active';
	return null;
}

/**
 * Settings → General → "Power": keep the computer awake while tasks run,
 * and (macOS) keep them going with the lid closed. Desktop only.
 */
export function PowerSection() {
	const { t } = useTranslation();
	const [state, setState] = useState<PowerState | null>(null);

	useEffect(() => {
		void bridge()?.getPower?.().then(next => next && setState(next));
		return bridge()?.onPowerChange?.(next => setState(next));
	}, []);

	if (!state || !bridge()?.setPower) return null;
	const apply = async (patch: Partial<PowerSettings>) => {
		const next = await bridge()?.setPower?.(patch);
		if (next) setState(next);
	};
	const { settings } = state;
	const statusKey = lidStatusKey(state);
	const warn = state.lid === 'denied' || state.lid === 'error';

	return (
		<>
			<Row data-power-section title={t('power.preventSleepTitle')} description={t('power.preventSleepDesc')}>
				<Switch size="sm" data-testid="power-prevent-sleep" aria-label={t('power.preventSleepTitle')} checked={settings.preventSleep}
					onCheckedChange={value => void apply({ preventSleep: value })} />
			</Row>
			{/* Depends on the switch above: shown only while it is on. The saved value is kept either way. */}
			{state.lidSupported && settings.preventSleep && (
				<div data-settings-row className="flex min-h-11 flex-col justify-center gap-1 border-b border-border py-2.5 last:border-b-0">
					<div className="flex items-center justify-between gap-6">
						<div className="min-w-0">
							<div className="text-sm text-foreground">{t('power.lidTitle')}</div>
							<div className="mt-0.5 text-[12px] leading-[18px] text-muted-foreground">{t('power.lidDesc')}</div>
						</div>
						<Switch size="sm" data-testid="power-lid" aria-label={t('power.lidTitle')} checked={settings.lidClosed}
							onCheckedChange={value => void apply({ lidClosed: value })} />
					</div>
					{statusKey && (
						<p data-testid="power-lid-status" role={warn ? 'alert' : undefined}
							className={warn ? 'text-[12px] leading-[18px] text-destructive' : 'text-[12px] leading-[18px] text-muted-foreground'}>
							{t(statusKey)}
						</p>
					)}
				</div>
			)}
			{state.lid === 'leftover' && (
				<Row title={<span role="alert" className="text-destructive">{t('power.leftover')}</span>}>
					<Button variant="outline" size="sm" onClick={() => void bridge()?.restoreSystemSleep?.().then(next => next && setState(next))}>
						{t('power.restore')}
					</Button>
				</Row>
			)}
		</>
	);
}
