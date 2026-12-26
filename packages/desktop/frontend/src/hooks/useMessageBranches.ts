import type { Msg } from '@agentscope-ai/agentscope/message';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { sessionApi, type ReplyVersions } from '@/api/session';
import type { BranchOrigin } from '@/api/types';
import type { ReplyPhase } from '@/hooks/useMessages';
import { useTranslation } from '@/i18n/useI18n';
import { lastUserIndex, withoutBranchSuffix } from '@/lib/messageTurns';

export interface MessageBranches {
	/** Edit, ask again and branch. All of them resolve when the request was accepted or refused. */
	edit: (messageId: string, text: string) => Promise<boolean>;
	regenerate: (messageId: string) => Promise<void>;
	branch: (messageId: string) => Promise<void>;
	busy: boolean;
	/** Other answers to a question, by the question's message id. */
	versions: Record<string, ReplyVersions>;
	/** Shows another answer. The last turn really switches; an earlier one is only looked at. */
	showVersion: (userId: string, index: number) => void;
	/** Earlier turns showing an answer the conversation did not continue from. */
	viewing: Record<string, number>;
	/** A temporary chat is never copied: only its last answer can be asked for again. */
	inPlaceOnly: boolean;
	origin?: BranchOrigin & { name: string | null; open?: () => void };
}

/** Editing, asking again and branching for the conversation on screen. The rules live in core/src/asapi/message-branch.js. */
export function useMessageBranches({ agentId, sessionId, phase, msgs, title, origin, originName, inPlaceOnly, rerun, reload, openSession }: {
	agentId: string | null;
	sessionId: string | null;
	phase: ReplyPhase;
	msgs: Msg[];
	title: string;
	origin?: BranchOrigin | null;
	/** Name of the conversation this one came from; null once it is deleted. */
	originName: string | null;
	inPlaceOnly: boolean;
	rerun: (request: () => Promise<{ session_id: string }>, keepThrough?: string) => Promise<string | null>;
	reload: () => Promise<void>;
	openSession: (sessionId: string, created: boolean) => Promise<void> | void;
}): MessageBranches {
	const { t } = useTranslation();
	const [busy, setBusy] = useState(false);
	const [loaded, setLoaded] = useState<{ sessionId: string; versions: Record<string, ReplyVersions> } | null>(null);
	const [looking, setLooking] = useState<{ sessionId: string | null; at: Record<string, number> }>({ sessionId: null, at: {} });
	const idle = phase === 'idle';

	const refresh = useCallback(async () => {
		if (!agentId || !sessionId) return;
		const { versions } = await sessionApi.replyVersions(sessionId, agentId);
		setLoaded({ sessionId, versions });
	}, [agentId, sessionId]);
	useEffect(() => {
		if (idle) refresh().catch(() => { /* The answers on screen stay; the next reply reads them again. */ });
	}, [idle, refresh]);

	const versions = useMemo(() => loaded?.sessionId === sessionId ? loaded!.versions : {}, [loaded, sessionId]);
	const viewing = useMemo(() => looking.sessionId === sessionId ? looking.at : {}, [looking, sessionId]);
	const name = t('messageBubble.branch.name', { name: withoutBranchSuffix(title) });

	const elsewhere = useCallback(async (request: () => Promise<{ session_id: string }>) => {
		setBusy(true);
		try {
			const id = await rerun(request);
			if (id) await openSession(id, true);
			return !!id;
		} finally { setBusy(false); }
	}, [rerun, openSession]);

	const edit = useCallback(async (messageId: string, text: string) => {
		if (!agentId || !sessionId) return false;
		return elsewhere(() => sessionApi.editMessage(sessionId, agentId, messageId, text, name));
	}, [agentId, sessionId, elsewhere, name]);

	const regenerate = useCallback(async (messageId: string) => {
		if (!agentId || !sessionId) return;
		const request = () => sessionApi.regenerate(sessionId, agentId, messageId, name);
		const at = msgs.findIndex(message => message.id === messageId);
		const user = lastUserIndex(msgs, at);
		if (user < 0) return;
		if (msgs.slice(user + 1).some(message => message.role === 'user')) await elsewhere(request);
		else await rerun(request, msgs[user].id);
	}, [agentId, sessionId, msgs, elsewhere, rerun, name]);

	const branch = useCallback(async (messageId: string) => {
		if (!agentId || !sessionId || busy) return;
		setBusy(true);
		try {
			const { session_id } = await sessionApi.branch(sessionId, agentId, messageId, name);
			await openSession(session_id, true);
		} catch { /* The API client already said why. */ }
		finally { setBusy(false); }
	}, [agentId, sessionId, busy, name, openSession]);

	const showVersion = useCallback((userId: string, index: number) => {
		if (!agentId || !sessionId) return;
		const at = msgs.findIndex(message => message.id === userId);
		if (msgs.slice(at + 1).some(message => message.role === 'user')) {
			setLooking({ sessionId, at: { ...viewing, [userId]: index } });
			return;
		}
		if (!idle || busy) return;
		setBusy(true);
		sessionApi.selectReplyVersion(sessionId, agentId, userId, index)
			.then(() => Promise.all([reload(), refresh()]))
			.catch(() => { /* The API client already said why. */ })
			.finally(() => setBusy(false));
	}, [agentId, sessionId, msgs, viewing, idle, busy, reload, refresh]);

	return useMemo(() => ({
		edit, regenerate, branch, busy, versions, showVersion, viewing, inPlaceOnly,
		origin: origin ? { ...origin, name: originName, open: originName === null ? undefined : () => void openSession(origin.session_id, false) } : undefined,
	}), [edit, regenerate, branch, busy, versions, showVersion, viewing, inPlaceOnly, origin, originName, openSession]);
}
