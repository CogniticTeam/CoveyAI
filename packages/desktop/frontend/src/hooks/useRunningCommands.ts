import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { agentsApi, commandsApi } from '@/api/commands';

interface Source<T> {
	list: (sessionId: string) => Promise<{ items: T[] }>;
	stop: (sessionId: string, id: string) => Promise<{ items: T[] }>;
}

/** What a conversation keeps running. The local service owns it; an event on the stream calls ``refresh``. */
function useRunning<T>(source: Source<T>, sessionId: string | null) {
	const [state, setState] = useState<{ sessionId: string; items: T[] } | null>(null);
	const active = useRef(sessionId), latest = useRef(0);
	useLayoutEffect(() => { active.current = sessionId; }, [sessionId]);

	const show = useCallback(async (id: string, request: Promise<{ items: T[] }>) => {
		const ticket = ++latest.current, { items } = await request;
		if (id === active.current && ticket === latest.current) setState({ sessionId: id, items });
	}, []);
	const refresh = useCallback(() => {
		if (sessionId) void show(sessionId, source.list(sessionId)).catch(() => { /* the next change reads it again */ });
	}, [sessionId, show, source]);
	useEffect(() => { refresh(); }, [refresh]);
	const stop = useCallback(async (id: string) => { if (sessionId) await show(sessionId, source.stop(sessionId, id)); }, [sessionId, show, source]);

	return { items: state && state.sessionId === sessionId ? state.items : [], refresh, stop };
}

/** Commands in the background (``commands_updated``). */
export const useRunningCommands = (sessionId: string | null) => useRunning(commandsApi, sessionId);
/** Sub-agents in the background (``agents_updated``). */
export const useRunningAgents = (sessionId: string | null) => useRunning(agentsApi, sessionId);
