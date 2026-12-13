import { client } from './client';

/** A sidebar folder for conversations, kept by the local server. */
export interface SessionFolder {
	id: string;
	name: string;
	created_at: string;
	updated_at?: string;
}

export const sessionFolderApi = {
	list: () => client.get<{ folders: SessionFolder[] }>('/session-folders'),
	create: (name: string) => client.post<SessionFolder>('/session-folders', { name }),
	rename: (id: string, name: string) => client.patch<SessionFolder>(`/session-folders/${encodeURIComponent(id)}`, { name }),
	/** Conversations in it stay; they just leave the folder. */
	remove: (id: string) => client.delete<{ status: string; cleared: number }>(`/session-folders/${encodeURIComponent(id)}`),
};
