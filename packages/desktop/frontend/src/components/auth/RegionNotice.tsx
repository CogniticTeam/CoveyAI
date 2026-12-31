import { useEffect, useState, type ReactNode } from 'react';

import { BrandLogo } from '@/components/auth/LoginAnimation';
import { AgeReminder } from '@/components/reminder/AgeReminder';
import { RegionReminder } from '@/components/reminder/RegionReminder';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n/useI18n';
import { ageReminderDone, regionReminderRead, useAccess } from '@/lib/regionAccess';

/**
 * Shown over the app where Covey is not offered. The way on leads to the conversations, the plan and the account, which
 * stay open; the composer then says why nothing can be sent (ChatViewport). When the region was found during use, the
 * reminder is read first; it leaves this notice behind.
 */
export function RegionNotice({ children }: { children: ReactNode }) {
	const { t } = useTranslation();
	const { closed, reminder, age, held } = useAccess();
	const [read, setRead] = useState(false);
	useEffect(() => { if (!closed) setRead(false); }, [closed]);
	const shown = closed && !read;
	return <>
		{/* Kept mounted, so that a draft and an open page are still there afterwards. */}
		<div className="contents" inert={shown}>{children}</div>
		{shown && (
			<div data-testid="region-notice" className="fixed inset-0 z-[150] overflow-y-auto bg-background text-foreground" role="alertdialog" aria-modal="true" aria-labelledby="region-notice-title" aria-describedby="region-notice-body">
				<div className="app-drag fixed inset-x-0 top-0 h-10" aria-hidden="true" />
				<main className="app-no-drag mx-auto flex min-h-full w-full max-w-md flex-col items-center justify-center px-8 py-14 text-center">
					<BrandLogo />
					<h1 id="region-notice-title" className="mt-7 text-xl font-semibold leading-snug text-balance">{t('regionNotice.title')}</h1>
					<p id="region-notice-body" className="mt-3 text-sm leading-6 text-pretty text-muted-foreground">{t('regionNotice.body')}</p>
					<Button className="mt-7" onClick={() => setRead(true)}>{t('regionNotice.view')}</Button>
				</main>
			</div>
		)}
		{reminder ? <RegionReminder region={reminder} onDone={regionReminderRead} /> : age && !closed ? <AgeReminder held={held} onDone={ageReminderDone} /> : null}
	</>;
}
