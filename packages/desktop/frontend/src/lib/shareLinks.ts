/**
 * Read-only share links: a snapshot of a conversation's visible text, published on the account
 * service (`/shares`, `/s/:id`). Only user and assistant text is sent: thinking, tool calls,
 * tool results and attachments stay on this computer, and credential-shaped text is masked.
 */
import { MASK, maskSecrets as maskText } from '../../../../core/src/secret-text.js';
import { sessionApi } from '@/api/session';
import i18n from '@/i18n';
import { serviceMessage } from '@/lib/serviceError';
import { cloudFetch } from '@/utils/modelSync';

export interface ShareLink {
	id: string;
	url: string;
	title: string;
	message_count: number;
	views?: number;
	created_at: number;
}

type Message = { role?: string; content?: unknown };

/** Masks credentials with the same rules as the chat; a public page keeps none of their characters. */
export const maskSecrets = (text: string) => maskText(text, { mask: () => MASK });

/** The page title is public too; an automatic title can be the start of a message, cut inside a key. */
export const shareTitle = (title: string) => maskText(title, { clipped: true, mask: () => MASK });

/** The visible text of each user / assistant message, in order. */
export function shareSnapshot(messages: Message[]): { role: 'user' | 'assistant'; text: string }[] {
	const out: { role: 'user' | 'assistant'; text: string }[] = [];
	for (const message of messages) {
		if (message.role !== 'user' && message.role !== 'assistant') continue;
		const blocks = Array.isArray(message.content) ? message.content : typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : [];
		const text = blocks
			.filter((block): block is { type: string; text: string } => !!block && typeof block === 'object' && (block as { type?: string }).type === 'text' && typeof (block as { text?: unknown }).text === 'string')
			.map((block) => block.text)
			.join('\n\n')
			.trim();
		if (text) out.push({ role: message.role, text: maskSecrets(text) });
	}
	return out;
}

async function cloud<T>(path: string, init?: RequestInit): Promise<T> {
	const response = await cloudFetch(path, init);
	const body = await response.json().catch(() => ({}));
	if (!response.ok) {
		const { code, detail } = body as { code?: string; detail?: string };
		throw new Error(serviceMessage({ code, detail, status: response.status }));
	}
	return body as T;
}

export async function createShareLink({ sessionId, agentId, title }: { sessionId: string; agentId: string; title: string }): Promise<ShareLink> {
	const { messages } = await sessionApi.messages(sessionId, agentId);
	const snapshot = shareSnapshot(messages as unknown as Message[]);
	if (!snapshot.length) throw new Error(i18n.t('sessionImport.error.no_chat_messages'));
	return cloud<ShareLink>('/shares', { method: 'POST', body: JSON.stringify({ title: shareTitle(title), messages: snapshot, source: 'desktop' }) });
}

export const listShareLinks = () => cloud<{ shares: ShareLink[] }>('/shares').then((body) => body.shares ?? []);
export const revokeShareLink = (id: string) => cloud<{ ok: boolean }>(`/shares/${encodeURIComponent(id)}`, { method: 'DELETE' });
