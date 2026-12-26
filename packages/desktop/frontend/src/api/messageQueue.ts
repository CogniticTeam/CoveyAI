import type { ContentBlock } from '@agentscope-ai/agentscope/message';

import { client } from './client';
import type { ChatModelConfig } from './types';

export interface QueuedSkill {
	id: string;
	name: string;
	display_name?: string | null;
}

/** A message waiting for the running reply; kept by the local service (core/src/asapi/message-queue.js). */
export interface QueuedMessage {
	id: string;
	created_at: string;
	content: ContentBlock[];
	skills: QueuedSkill[];
	chat_model_config: ChatModelConfig | null;
	/** Why it is not sent by itself; null = goes out in turn. */
	held: 'interrupted' | 'failed' | 'restart' | null;
	editing: boolean;
	/** Why sending it was refused. */
	error?: string;
	/** Will be answered with a deep research. */
	research?: boolean;
}

export interface NewQueuedMessage {
	view_mode: 'tocode' | 'tochat';
	content: ContentBlock[];
	auto_context: ContentBlock[];
	skills: QueuedSkill[];
	chat_model_config: ChatModelConfig | null;
	held: boolean;
	research?: boolean;
}

type Queue = { items: QueuedMessage[] };
const silent = { silent: true };

export const messageQueueApi = {
	list: (sessionId: string) => client.get<Queue>(`/sessions/${sessionId}/queue`, undefined, silent),
	add: (sessionId: string, agentId: string, { content, ...message }: NewQueuedMessage) =>
		client.post<Queue>(`/sessions/${sessionId}/queue`, {
			...message, agent_id: agentId, input: { role: 'user', content }, selected_skill_ids: message.skills.map((skill) => skill.id),
		}, undefined, silent),
	update: (sessionId: string, id: string, body: { text?: string; remove_blocks?: string[]; editing?: boolean }) =>
		client.patch<Queue>(`/sessions/${sessionId}/queue/${id}`, body, undefined, silent),
	reorder: (sessionId: string, ids: string[]) => client.patch<Queue>(`/sessions/${sessionId}/queue/order`, { ids }, undefined, silent),
	/** Lets paused messages go out again: one of them first, or all in order. */
	release: (sessionId: string, itemId?: string) =>
		client.post<Queue>(`/sessions/${sessionId}/queue/release`, itemId ? { item_id: itemId } : {}, undefined, silent),
	/** Gives a waiting message to the task under way instead of sending it afterwards. */
	steer: (sessionId: string, itemId: string) => client.post<Queue>(`/sessions/${sessionId}/queue/steer`, { item_id: itemId }, undefined, silent),
	remove: (sessionId: string, id: string) => client.delete<Queue>(`/sessions/${sessionId}/queue/${id}`),
};
