import { MotionConfig, motion } from 'framer-motion';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Outlet, useLocation } from 'react-router-dom';

import { hasFreshlyCreated } from '@/api/session';
import { TemporaryChatGuard } from '@/components/chat/TemporaryChatGuard';
import { SubscriptionCelebrationNotice } from '@/components/dialog/SubscriptionCelebrationNotice';
import { TokenMilestoneDialog } from '@/components/dialog/TokenMilestoneDialog';
import { AppSidebar } from '@/components/layout/AppSidebar';
import { OpenSidebar } from '@/components/layout/OpenSidebar';
import { NewYearMoment } from '@/components/season/NewYear';
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar';
import { useMacFullscreen } from '@/hooks/useMacFullscreen';
import { useMotionSettings } from '@/hooks/useMotionSettings';
import { IN_BROWSER } from '@/lib/runtime';

const ROUTE_MOTION = {
	off: { initial: { opacity: 1, y: 0 }, duration: 0 },
	gentle: { initial: { opacity: 0, y: 6 }, duration: 0.3 },
	standard: { initial: { opacity: 0, y: 6 }, duration: 0.24 },
	fast: { initial: { opacity: 0, y: 4 }, duration: 0.16 },
} as const;

export function AppLayout() {
	const location = useLocation();
	// Creating the first session changes only its URL, not the conversation.
	// Remounting here discards the optimistic user message before /chat accepts it.
	const [previous, setPrevious] = useState({ path: location.pathname, key: location.pathname });
	const createdRoute = /^\/(chat)\/([^/]+)\/([^/]+)\/?$/.exec(location.pathname);
	const previousPath = previous.path.replace(/\/+$/, '');
	const adoptsDraft = createdRoute && hasFreshlyCreated(createdRoute[3]) &&
		(previousPath === `/${createdRoute[1]}/${createdRoute[2]}` || previousPath === `/${createdRoute[1]}`);
	const routeKey = previous.path === location.pathname || adoptsDraft ? previous.key : location.pathname;
	if (previous.path !== location.pathname) {
		setPrevious({ path: location.pathname, key: routeKey });
	}
	// macOS keeps its window buttons at the left, where a right-to-left interface has the page instead of the sidebar.
	const fullscreen = useMacFullscreen(), windowBridge = (window as unknown as { toraWindow?: { platform?: string; hasNativeTitlebar?: boolean } }).toraWindow;
	const windowLights = windowBridge?.platform === 'darwin' && !windowBridge.hasNativeTitlebar && !fullscreen;
	const { effective, pageEnabled } = useMotionSettings();
	const routeMotion = ROUTE_MOTION[pageEnabled ? effective : 'off'];
	// A project's page holds its chat, with the same title row.
	const inChat = /^\/(?:chat|projects\/[^/]+)/.test(location.pathname);
	const contentRef = useRef<HTMLDivElement>(null);
	const previousSection = useRef(location.pathname.split('/')[1]);
	useEffect(() => {
		const section = location.pathname.split('/')[1];
		if (previousSection.current === section) return;
		previousSection.current = section;
		const frame = requestAnimationFrame(() => contentRef.current?.focus({ preventScroll: true }));
		return () => cancelAnimationFrame(frame);
	}, [location.pathname]);
	return (
		<div className="app-wallpaper h-screen flex" data-window-lights={windowLights || undefined} data-chat={inChat || undefined}>
			<MotionConfig reducedMotion={effective === 'off' ? 'always' : 'user'}>
				{/* The web chat's sidebar can close, so the page beside it needs its exact width. */}
				<SidebarProvider style={IN_BROWSER ? { '--sidebar-width': '18rem' } as CSSProperties : undefined}>
					<AppSidebar />
					<SidebarInset className="flex-1 overflow-hidden bg-transparent p-0">
						{/* The conversation has its own in the title row. */}
						{!inChat && <OpenSidebar className="ms-3 mt-2 shrink-0 self-start" />}
						{/* 始终只挂载一个 Outlet。退出页也会读取新路由，保留它会造成
						   标题、输入框和订阅重复。首次建会话只接管地址，保留消息；其它切换与导航高亮同步轻淡入。 */}
						<motion.div
							ref={contentRef}
							key={routeKey}
							data-app-route-content
							tabIndex={-1}
							initial={routeMotion.duration === 0 ? false : routeMotion.initial}
							animate={{ opacity: 1, y: 0 }}
							transition={{ duration: routeMotion.duration, ease: [0.22, 1, 0.36, 1] }}
							className="app-stage min-h-0 w-full flex-1 overflow-hidden outline-none"
						>
							<Outlet />
						</motion.div>
					</SidebarInset>
					<TemporaryChatGuard />
					<TokenMilestoneDialog />
					<SubscriptionCelebrationNotice />
					<NewYearMoment />
				</SidebarProvider>
			</MotionConfig>
		</div>
	);
}
