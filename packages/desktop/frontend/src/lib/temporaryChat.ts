import { currentRoute } from '@/lib/runtime';

/**
 * Temporary chats: the core keeps them in memory only (core/src/asapi/temporary-sessions.js),
 * so they are in no list, search or file, and are gone once ended. The id says which kind it is.
 */
export const isTemporarySession = (id: string | null | undefined): id is string => !!id?.startsWith('temp-');

/** A temporary chat that has not started yet; it gets its id with the first message. */
export const temporaryDraftPath = (agentId: string) => `/chat/${agentId}?temporary=1`;

/** The running temporary chat a path shows, if any. */
export function temporaryChatIn(pathname: string): { agentId: string; sessionId: string } | null {
	const match = /^\/chat\/([\w-]+)\/(temp-[\w-]+)/.exec(pathname);
	return match ? { agentId: match[1], sessionId: match[2] } : null;
}

/** Whether the screen shows a temporary chat, started or not: nothing typed there may be written to disk. */
export const onTemporaryChat = () =>
	!!temporaryChatIn(currentRoute().pathname) || new URLSearchParams(currentRoute().search).get('temporary') === '1';
