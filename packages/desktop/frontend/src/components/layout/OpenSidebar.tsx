import { SidebarTrigger, useSidebar } from '@/components/ui/sidebar';
import { useTranslation } from '@/i18n/useI18n';
import { IN_BROWSER } from '@/lib/runtime';

/** Brings the sidebar back where it can be put away: in the web chat, and always on a phone. The desktop's stays open. */
export function OpenSidebar({ className }: { className?: string }) {
	const { t } = useTranslation();
	const { isMobile, open } = useSidebar();
	if (!IN_BROWSER || (open && !isMobile)) return null;
	return <SidebarTrigger data-testid="open-sidebar" className={className} aria-label={t('nav.showSidebar')} />;
}
