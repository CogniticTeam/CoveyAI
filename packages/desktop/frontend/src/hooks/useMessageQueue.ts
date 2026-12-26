import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

import { ApiError } from '@/api/client';
import { messageQueueApi, type NewQueuedMessage, type QueuedMessage } from '@/api/messageQueue';
import i18n from '@/i18n';

const NONE: QueuedMessage[] = [];

/**
 * The messages waiting behind a conversation's running reply. The local service owns and sends them,
 * so this only mirrors its list: every change answers with the new one, and ``queue_updated`` on the
 * event stream calls ``refresh``.
 */
export function useMessageQueue(agentId: string | null, sessionId: string | null) {
	const [state, setState] = useState<{ sessionId: string; items: QueuedMessage[] } | null>(null);
	// Answers can arrive out of order; only the newest request may set the list.
	const latest = useRef(0);
	const active = useRef(sessionId);
	useLayoutEffect(() => { active.current = sessionId; }, [sessionId]);

	const run = useCallback(async (id: string, request: Promise<{ items: QueuedMessage[] }>) => {
		// An edit saved while leaving a conversation answers after the next one is open.
		if (id !== active.current) { await request; return; }
		const ticket = ++latest.current;
		const { items } = await request;
		if (ticket === latest.current) setState({ sessionId: id, items });
	}, []);

	const refresh = useCallback(() => {
		if (sessionId) void run(sessionId, messageQueueApi.list(sessionId)).catch(() => { /* the next change reads it again */ });
	}, [sessionId, run]);

	useEffect(() => { refresh(); }, [refresh]);

	/** Runs a change; false when it was refused (the reason is shown). */
	const change = useCallback(async (make: (id: string) => Promise<{ items: QueuedMessage[] }>) => {
		if (!sessionId) return false;
		try {
			await run(sessionId, make(sessionId));
			return true;
		} catch (error) {
			const code = error instanceof ApiError ? error.code : undefined;
			toast.error(i18n.t(code === 'queue_full' ? 'messageQueue.full' : code === 'queue_item_gone' ? 'messageQueue.gone' : code === 'steer_refused' ? 'messageQueue.steerRefused' : 'messageQueue.failed'));
			refresh();
			return false;
		}
	}, [sessionId, run, refresh]);

	const items = state && state.sessionId === sessionId ? state.items : NONE;
	return useMemo(() => ({
		items,
		refresh,
		enqueue: async (message: NewQueuedMessage) => !!agentId && change((id) => messageQueueApi.add(id, agentId, message)),
		update: (itemId: string, body: Parameters<typeof messageQueueApi.update>[2]) => change((id) => messageQueueApi.update(id, itemId, body)),
		remove: (itemId: string) => change((id) => messageQueueApi.remove(id, itemId)),
		steer: (itemId: string) => change((id) => messageQueueApi.steer(id, itemId)),
		release: (itemId?: string) => change((id) => messageQueueApi.release(id, itemId)),
		reorder: (ids: string[]) => {
			// Shown at once, so a dropped row does not jump back while the request is out.
			setState((current) => current && { ...current, items: ids.flatMap((id) => current.items.filter((item) => item.id === id)) });
			return change((id) => messageQueueApi.reorder(id, ids));
		},
	}), [items, refresh, change, agentId]);
}

export type MessageQueueState = ReturnType<typeof useMessageQueue>;
