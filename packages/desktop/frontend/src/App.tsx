import { QueryClientProvider } from '@tanstack/react-query';
import { lazy, Suspense, type CSSProperties } from 'react';
import { Toaster } from 'sonner';

import { AccountPresence } from '@/components/auth/AccountPresence';
import { LogoLoader } from '@/components/auth/LoginAnimation';
import { LoginGate } from '@/components/auth/LoginGate';
import { RegionNotice } from '@/components/auth/RegionNotice';
import { WindowDragRegion } from '@/components/layout/WindowDragRegion';
import { QuickAskNotice } from '@/components/settings/QuickAskNotice';
import {HotUIBridge,HotUIErrorBoundary} from '@/components/updates/HotUIBridge';
import { useTranslation } from '@/i18n/useI18n';
import { queryClient } from '@/lib/query-client';

// 登录页只加载认证所需代码，工作区在身份校验通过后再载入。
const loadWorkspace = () => import('./Workspace');
const Workspace = lazy(loadWorkspace);
const PermissionOnboarding = lazy(() => import('@/components/permissions/PermissionOnboarding').then(module => ({ default: module.PermissionOnboarding })));
const WhatsNew = lazy(() => import('@/components/updates/ReleaseNotesDialog').then(module => ({ default: module.WhatsNewAfterUpdate })));

export default function App() {
	const { t } = useTranslation();
	return (
		<QueryClientProvider client={queryClient}>
			<HotUIBridge />
			<WindowDragRegion data-testid="global-window-drag-region" className="fixed inset-x-0 top-0 z-[200] h-4" />
			<HotUIErrorBoundary>
				<RegionNotice><LoginGate preload={loadWorkspace}>
					{/* Wait for the startup session check before polling or opening account events. */}
					<AccountPresence>
						<Suspense fallback={<div className="grid h-screen place-items-center bg-background"><LogoLoader /></div>}>
							<Workspace />
							<WhatsNew />
							<QuickAskNotice />
							<PermissionOnboarding />
						</Suspense>
					</AccountPresence>
				</LoginGate></RegionNotice>
			</HotUIErrorBoundary>
			{/* Plain toasts take the app's colors, so they are dark in dark mode. */}
			<Toaster containerAriaLabel={t('common.notifications')} richColors position="top-right" style={{ '--normal-bg': 'var(--popover)', '--normal-text': 'var(--popover-foreground)', '--normal-border': 'var(--border)' } as CSSProperties} />
		</QueryClientProvider>
	);
}
