import { client } from './client';

/**
 * One long-term memory record (core 侧 `~/.tora/asapi/memories.json`，
 * 见 packages/core/src/asapi/memory.js）。跨会话注入 system 提示词，
 * 来源：用户在对话中要求（tool）/ 自动记忆（distill）/ 手动创建（manual，API 强制）。
 */
export interface MemoryRecord {
	id: string;
	content: string;
	/** `profile` is about the person: name, place, age … */
	kind: 'profile' | 'preference' | 'fact' | 'pitfall' | 'convention';
	scope: 'global' | 'project';
	/** 归一化后的项目绝对路径；scope=global 时为空串 */
	project_key: string;
	source: string;
	pinned: boolean;
	created_at: string;
	updated_at: string;
	origin?: { session_id: string; message_id: string };
}

export interface MemoryConfig {
	/** The assistant saves on its own what is worth remembering. */
	auto_save_enabled: boolean;
	inject_enabled: boolean;
}

export const memoryApi = {
	/** ?q= 走服务端评分检索；否则全量列表，可按 scope / project_key 过滤 */
	list: (params?: Record<string, string>) =>
		client.get<{ memories: MemoryRecord[]; total?: number }>('/memories', params),
	add: (body: { content: string; kind?: string; scope?: string; project_key?: string; pinned?: boolean }) =>
		client.post<{ status: string; memory: MemoryRecord; deduped: boolean }>('/memories', body),
	update: (id: string, patch: Partial<Pick<MemoryRecord, 'content' | 'kind' | 'scope' | 'project_key' | 'pinned'>>) =>
		client.patch<{ status: string; memory: MemoryRecord }>(`/memories/${id}`, patch),
	remove: (id: string) => client.delete<{ status: string }>(`/memories/${id}`),
	/** 一键清除：scope 缺省为全部；project 可带 project_key */
	clear: (params?: { scope?: 'global' | 'project'; project_key?: string }) =>
		client.delete<{ status: string; removed: number }>('/memories', params as Record<string, string> | undefined),
	getOrigin: (id: string) => client.get<{ origin: { text: string } | null }>(`/memories/${id}/origin`, undefined, { silent: true }),
	getConfig: () => client.get<MemoryConfig>('/memory-config'),
	saveConfig: (cfg: Partial<MemoryConfig>) => client.post<MemoryConfig>('/memory-config', cfg),
};
