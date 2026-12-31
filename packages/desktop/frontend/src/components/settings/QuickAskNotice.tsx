import { useEffect } from 'react';
import { toast } from 'sonner';

import i18n from '@/i18n';
import { openSettings } from '@/lib/openSettings';
import { acceleratorText, quickAccessBridge, shortcutProblemKey } from '@/lib/quickAccess';

const TOLD_KEY = 'covey:quick-ask-problem:v1';

/** Says once, for each choice of keys, that the quick ask shortcut could not be registered; Settings keeps saying it. */
export function QuickAskNotice() {
	useEffect(() => {
		void quickAccessBridge()?.getQuickAccess?.().then(state => {
			const keys = state?.settings.askShortcut;
			if (!keys || !state.askStatus || ['ok', 'off'].includes(state.askStatus) || localStorage.getItem(TOLD_KEY) === keys) return;
			localStorage.setItem(TOLD_KEY, keys);
			toast(i18n.t('quickAsk.title'), {
				description: i18n.t(shortcutProblemKey(state.askStatus), { keys: acceleratorText(keys, state.platform) }),
				duration: 10_000, action: { label: i18n.t('quickAccess.change'), onClick: () => openSettings('general') },
			});
		});
	}, []);
	return null;
}
