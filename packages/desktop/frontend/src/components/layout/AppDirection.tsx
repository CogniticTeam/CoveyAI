import { Direction } from 'radix-ui';
import type { ReactNode } from 'react';

import { isRightToLeft } from '@/i18n';
import { useTranslation } from '@/i18n/useI18n';

/** Tells menus, sliders and tabs which way the interface runs, for their arrow keys and alignment. */
export function AppDirection({ children }: { children: ReactNode }) {
	const { i18n } = useTranslation();
	return <Direction.Provider dir={isRightToLeft(i18n.language) ? 'rtl' : 'ltr'}>{children}</Direction.Provider>;
}
