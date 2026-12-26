import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useBlocker, useLocation } from 'react-router-dom';

import { sessionApi, type SessionView } from '@/api';
import { DeleteDialog } from '@/components/dialog/DeleteDialog';
import { temporarySessionKey } from '@/hooks/useSessions';
import { useTranslation } from '@/i18n/useI18n';
import { temporaryChatIn } from '@/lib/temporaryChat';
import { sessionWorkspaceMode, setWorkspaceMode } from '@/lib/workspaceMode';

/** Leaving a temporary chat ends it: asks first, because it cannot be restored, then deletes it. */
export function TemporaryChatGuard() {
	const { t } = useTranslation();
	const queryClient = useQueryClient();
	const { pathname } = useLocation();
	const blocker = useBlocker(({ currentLocation, nextLocation }) => {
		const open = temporaryChatIn(currentLocation.pathname);
		return !!open && temporaryChatIn(nextLocation.pathname)?.sessionId !== open.sessionId
			// Reached with the back button after it ended: there is nothing left to lose.
			&& queryClient.getQueryState(temporarySessionKey(open.agentId, open.sessionId))?.status !== 'error';
	});

	const shown = useRef(temporaryChatIn(pathname));
	useEffect(() => {
		const previous = shown.current;
		shown.current = temporaryChatIn(pathname);
		if (!previous || previous.sessionId === shown.current?.sessionId) return;
		queryClient.removeQueries({ queryKey: temporarySessionKey(previous.agentId, previous.sessionId) });
		void sessionApi.delete(previous.sessionId, previous.agentId).catch(() => {});
	}, [pathname, queryClient]);

	const stay = () => {
		if (blocker.state !== 'blocked') return;
		blocker.reset();
		// The sidebar may already have switched mode on the way out.
		const open = temporaryChatIn(pathname);
		const view = open && queryClient.getQueryData<SessionView>(temporarySessionKey(open.agentId, open.sessionId));
		if (view) setWorkspaceMode(sessionWorkspaceMode(view.session.config));
	};

	return (
		<DeleteDialog
			open={blocker.state === 'blocked'}
			onOpenChange={open => { if (!open) stay(); }}
			title={t('temporaryChat.confirmTitle')}
			description={t('temporaryChat.confirmDescription')}
			confirmLabel={t('temporaryChat.confirm')}
			onConfirm={async () => { if (blocker.state === 'blocked') blocker.proceed(); }}
		/>
	);
}
