import { lazy, Suspense } from 'react';
import { createBrowserRouter, createHashRouter, Navigate, RouterProvider } from 'react-router-dom';

import { RouteError } from '@/components/error/RouteError';
import { AppLayout } from '@/components/layout/AppLayout';
import { UploadProvider } from '@/context/UploadContext';
import i18n from '@/i18n';
import { HASH_ROUTES, offers } from '@/lib/runtime';
import { ChatPage } from '@/pages/chat';

// 聊天是首屏，保留同步加载；其余独立工作台按路由再取，避免账号页、知识库、
// MCP/Skill 市场等重依赖阻塞一次对话的启动与输入。
const BrowserPage = lazy(async () => ({ default: (await import('@/pages/browser')).BrowserPage }));
const CredentialPage = lazy(async () => ({ default: (await import('@/pages/credential')).CredentialPage }));
const ImagesPage = lazy(async () => ({ default: (await import('@/pages/images')).ImagesPage }));
const KnowledgePage = lazy(async () => ({ default: (await import('@/pages/knowledge')).KnowledgePage }));
const ProjectsPage = lazy(async () => ({ default: (await import('@/pages/projects')).ProjectsPage }));
const ProjectPage = lazy(async () => ({ default: (await import('@/pages/projects/ProjectPage')).ProjectPage }));
const SchedulePage = lazy(async () => ({ default: (await import('@/pages/schedule')).SchedulePage }));
const MCPHubPage = lazy(async () => ({ default: (await import('./pages/mcp')).MCPHubPage }));
const SkillHubPage = lazy(async () => ({ default: (await import('./pages/skill')).SkillHubPage }));

function PageLoading() {
	return <div className="grid h-full min-h-40 place-items-center text-sm text-muted-foreground" role="status">{i18n.t('common.loading')}</div>;
}

const router = (HASH_ROUTES ? createHashRouter : createBrowserRouter)([
	{
		element: <AppLayout />,
		errorElement: <RouteError />,
		children: [
			{
				// Content-level boundary: a crash in a page replaces only
				// the Outlet area, so AppLayout (the icon rail / nav) stays
				// usable. The parent route keeps its own errorElement as a
				// last-resort catch-all for AppLayout/AppSidebar crashes.
				errorElement: <RouteError />,
				children: [
					{ path: '/', element: <Navigate to="/chat" replace /> },
					{
						path: '/chat/:agentId?/:sessionId?/:memberId?',
						element: <ChatPage />,
					},
					// Covey Chat was removed; old links open a new Covey Code task.
					{ path: '/tochat/*', element: <Navigate to="/chat?new=1" replace /> },
					// 多模型议会和超级代理已下线；旧链接回到新对话。
					{ path: '/council/*', element: <Navigate to="/chat?new=1" replace /> },
					{ path: '/superagent/*', element: <Navigate to="/chat?new=1" replace /> },
					...(offers('programs') ? [
						{ path: '/projects', element: <Suspense fallback={<PageLoading />}><ProjectsPage /></Suspense> },
						{ path: '/projects/:projectId', element: <Suspense fallback={<PageLoading />}><ProjectPage /></Suspense> },
					] : []),
					{ path: '/schedule', element: <Suspense fallback={<PageLoading />}><SchedulePage /></Suspense> },
					{ path: '/channel', element: <Navigate to="/chat" replace /> },
					{ path: '/credential', element: <Suspense fallback={<PageLoading />}><CredentialPage /></Suspense> },
					{ path: '/mcp', element: <Suspense fallback={<PageLoading />}><MCPHubPage /></Suspense> },
					{ path: '/mcp/:hubId', element: <Suspense fallback={<PageLoading />}><MCPHubPage /></Suspense> },
					{ path: '/skill', element: <Suspense fallback={<PageLoading />}><SkillHubPage /></Suspense> },
					{ path: '/skill/:hubId', element: <Suspense fallback={<PageLoading />}><SkillHubPage /></Suspense> },
					{ path: '/browser', element: <Suspense fallback={<PageLoading />}><BrowserPage /></Suspense> },
					{ path: '/images', element: <Suspense fallback={<PageLoading />}><ImagesPage /></Suspense> },
					{ path: '/music', element: <Navigate to="/chat" replace /> },
					{ path: '/polls/*', element: <Navigate to="/chat" replace /> },
					{ path: '/knowledge', element: <Suspense fallback={<PageLoading />}><KnowledgePage /></Suspense> },
					{ path: '/knowledge/:kbId', element: <Suspense fallback={<PageLoading />}><KnowledgePage /></Suspense> },
				],
			},
		],
	},
]);

function Workspace() {
	return (
		<UploadProvider>
			<RouterProvider router={router} />
		</UploadProvider>
	);
}

export default Workspace;
