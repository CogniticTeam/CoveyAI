import { ChevronDown } from 'lucide-react';
import { lazy, Suspense, useState } from 'react';

import { LANGUAGE_OPTIONS, normalizeLanguage } from '@/i18n';
import { useTranslation } from '@/i18n/useI18n';
import { cn } from '@/lib/utils';

const LanguageDialog = lazy(async () => ({ default: (await import('./LanguageDialog')).LanguageDialog }));

/**
 * A compact pill showing the current language. It opens the shared language dialog,
 * with "Auto-detect" (follow the system language) as an extra choice.
 */
export function LanguagePopover({ className }: {
	className?: string;
	align?: 'start' | 'center' | 'end';
	side?: 'top' | 'bottom';
}) {
	const { i18n, t } = useTranslation();
	const [open, setOpen] = useState(false);
	const language = normalizeLanguage(i18n.language) ?? 'en-US';
	const currentName = LANGUAGE_OPTIONS.find(option => option.value === language)?.nativeName ?? language;

	return <>
		<button type="button" aria-label={t('settings.general.language.title')} aria-haspopup="dialog" aria-expanded={open}
			onClick={() => setOpen(true)}
			className={cn('app-no-drag inline-flex h-8 items-center gap-1.5 rounded-xl border border-border bg-background px-3 text-sm text-foreground transition-colors hover:bg-muted/60 aria-expanded:bg-muted/60', className)}>
			<span>{currentName}</span>
			<ChevronDown className="size-4 text-muted-foreground" aria-hidden="true" />
		</button>
		{open && <Suspense fallback={null}><LanguageDialog allowAuto onClose={() => setOpen(false)} /></Suspense>}
	</>;
}
