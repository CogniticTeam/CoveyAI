import { useEffect, useState } from 'react';

import { Row } from '@/components/dialog/settings/shared';
import { Switch } from '@/components/ui/switch';
import { useTranslation } from '@/i18n/useI18n';

export type ComputerOverlayState = { settings: { enabled: boolean }; shortcut: string; platform: string };

type Bridge = {
	getComputerOverlay?: () => Promise<ComputerOverlayState | null>;
	setComputerOverlay?: (patch: { enabled: boolean }) => Promise<ComputerOverlayState | null>;
};
const bridge = () => (window as unknown as { toraWindow?: Bridge }).toraWindow;

/**
 * Settings → Permissions & privacy → Computer use: show Covey's virtual pointer and status bar on screen
 * while it operates the computer. macOS only (the Computer tool exists only there).
 */
export function ComputerOverlaySection() {
	const { t } = useTranslation();
	const [state, setState] = useState<ComputerOverlayState | null>(null);

	useEffect(() => {
		void bridge()?.getComputerOverlay?.().then(next => next && setState(next));
	}, []);

	if (!state || state.platform !== 'darwin' || !bridge()?.setComputerOverlay) return null;
	const apply = async (enabled: boolean) => {
		const next = await bridge()?.setComputerOverlay?.({ enabled });
		if (next) setState(next);
	};

	return (
		<Row data-computer-overlay-section title={t('computerOverlay.showTitle')} description={t('computerOverlay.showDesc', { shortcut: state.shortcut })}>
			<Switch size="sm" data-testid="computer-overlay-enabled" aria-label={t('computerOverlay.showTitle')}
				checked={state.settings.enabled} onCheckedChange={value => void apply(value)} />
		</Row>
	);
}
