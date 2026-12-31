import { client, getBaseUrl, getUserId, ApiError, extractError } from './client';
import type { ChatModelConfig, PermissionMode } from './types';

/** Where a thread stands for the person: with changes to look at, waiting for them, at work, at rest, or set aside. */
export type ThreadGroup = 'review' | 'needs_you' | 'working' | 'idle' | 'done';
export interface ThreadModel { chat_model_config: ChatModelConfig; model_source: 'official' | 'custom' }
export type ThreadState = 'queued' | 'running' | 'paused' | 'failed' | 'stopped' | 'finished';
export type ThreadAccess = 'none' | 'read' | 'copy' | 'folder';
export interface TokenUse { input: number; output: number }

export interface ProjectThread {
	/** The conversation's id. */
	id: string;
	title: string;
	state: ThreadState;
	group: ThreadGroup;
	running: boolean;
	unread: boolean;
	access: ThreadAccess;
	folder: string | null;
	/** Why a queued thread has not started. */
	waiting: 'slot' | 'folder' | 'after' | 'offline' | 'paused' | 'blocked' | null;
	/** What it asks the person right now. */
	asks: { action: 'approval' | 'question'; tool: string; detail: string } | null;
	/** Another thread is changing the same folder; messages wait for it. */
	occupied_by: { id: string; title: string } | null;
	error: { kind: 'offline' | 'quota' | 'restart' | 'user' | 'steps' | 'error'; message: string } | null;
	/** Changed in its copy and not in the folder yet. */
	changes: { files: number; added: number; removed: number; error?: string } | null;
	summary: string;
	usage: TokenUse;
	after?: string[];
	created_at: string;
	updated_at: string;
	pinned_at?: string | null;
	/** The step of its plan it is at, while it works. */
	step: { text: string; at: number; of: number } | null;
	done_at: string | null;
	brief?: string;
	result?: string;
}

export interface ProjectMemoryEntry { id: string; content: string; source: 'user' | 'coordinator' | 'thread'; thread_id: string | null; updated_at: string }
export interface ProjectFile { id: string; name: string; size: number; source: 'user' | 'coordinator' | 'thread'; thread_id: string | null; revision: number; updated_at: string }

/** A page of the person's own beside the threads, in Markdown. */
export interface ProjectView { id: string; title: string; content: string; updated_at: string }
export interface ProjectNotify { on: boolean; coordinator: boolean; threads: 'needs_you' | 'all' | 'off' }

/** What the person sets for a project. */
interface ProjectSettings {
	icon: string;
	notify: ProjectNotify;
	/** ask: a command that needs the network asks for it; off: it is refused. */
	network: 'ask' | 'off';
	/** Folders that take a thread's changes without asking. */
	trusted_folders: string[];
	/** Goes on by itself when the official allowance is back. */
	continue_after_reset: boolean;
	/** Other projects may read this one; and both may send each other messages. */
	readable: boolean;
	messages: boolean;
}
export interface ProjectSummary extends ProjectSettings {
	id: string;
	name: string;
	archived_at: string | null;
	goal: string;
	instructions: string;
	folders: string[];
	missing_folders: string[];
	permission_mode: PermissionMode;
	/** The model of new threads; null: the coordinator's. */
	thread_model?: ThreadModel | null;
	workspace_mode: 'covey' | 'corvo';
	agent_id: string;
	chat_session_id: string;
	paused: { reason: 'restart' | 'offline' | 'quota' | 'user'; at: string; back_at?: string | null } | null;
	counts: Record<ThreadGroup, number>;
	/** Things that wait for the person. */
	attention: number;
	chat: { running: boolean; waiting: boolean };
	rounds_used_up: boolean;
	created_at: string;
	updated_at: string;
}
export interface Project extends ProjectSummary {
	threads: ProjectThread[];
	memory: ProjectMemoryEntry[];
	files: ProjectFile[];
	views: ProjectView[];
	limits: { goal: number; instructions: number };
	usage_total: TokenUse;
}
export interface ProjectInput extends Partial<Omit<ProjectSettings, 'notify'>> {
	notify?: Partial<ProjectNotify>;
	archived?: boolean;
	name?: string;
	goal?: string;
	instructions?: string;
	folders?: string[];
	permission_mode?: PermissionMode;
	thread_model?: ThreadModel | null;
}
export interface CreateProjectInput extends ProjectInput {
	agent_id: string;
	workspace_mode: 'covey' | 'corvo';
	locale: string;
	chat_model_config: ChatModelConfig | null;
	model_source: 'official' | 'custom';
}
export interface ThreadChange { path: string; status: 'added' | 'modified' | 'deleted'; added: number; removed: number; diff: string; binary?: boolean }
export interface ThreadChanges { folder: string | null; changes: ThreadChange[]; can_undo: boolean }
export interface DeliverResult { applied: string[]; merged: string[]; conflicts: string[]; unresolved: string[] }

const quiet = { silent: true };
const of = (id: string) => `/projects/${id}`;
const thread = (id: string, threadId: string) => `/projects/${id}/threads/${threadId}`;

/** Failures are worded by the caller (lib/projectError.ts), so every request is silent. */
export const projectApi = {
	list: () => client.get<{ projects: ProjectSummary[] }>('/projects/', {}, quiet),
	get: (id: string) => client.get<Project>(of(id), {}, quiet),
	create: (body: CreateProjectInput) => client.post<Project>('/projects/', body, undefined, quiet),
	update: (id: string, body: ProjectInput) => client.patch<Project>(of(id), body, undefined, quiet),
	remove: (id: string) => client.delete(of(id)),
	pause: (id: string) => client.post<Project>(`${of(id)}/pause`, {}, undefined, quiet),
	resume: (id: string) => client.post<Project>(`${of(id)}/continue`, {}, undefined, quiet),
	newChat: (id: string) => client.post<Project>(`${of(id)}/chat`, {}, undefined, quiet),

	restart: (id: string) => client.post<Project>(`${of(id)}/restart`, {}, undefined, quiet),

	addView: (id: string, title: string) => client.post<Project>(`${of(id)}/views`, { title }, undefined, quiet),
	renameView: (id: string, viewId: string, title: string) => client.patch<Project>(`${of(id)}/views/${viewId}`, { title }, undefined, quiet),
	removeView: (id: string, viewId: string) => client.delete<Project>(`${of(id)}/views/${viewId}`),

	thread: (id: string, threadId: string) => client.get<ProjectThread>(thread(id, threadId), {}, quiet),
	updateThread: (id: string, threadId: string, body: { title?: string; done?: boolean; pinned?: boolean }) => client.patch<ProjectThread>(thread(id, threadId), body, undefined, quiet),
	removeThread: (id: string, threadId: string) => client.delete(thread(id, threadId)),
	stopThread: (id: string, threadId: string) => client.post<ProjectThread>(`${thread(id, threadId)}/stop`, {}, undefined, quiet),
	continueThread: (id: string, threadId: string) => client.post<ProjectThread>(`${thread(id, threadId)}/continue`, {}, undefined, quiet),
	seen: (id: string, threadId: string) => client.post<ProjectThread>(`${thread(id, threadId)}/seen`, {}, undefined, quiet),
	changes: (id: string, threadId: string) => client.get<ThreadChanges>(`${thread(id, threadId)}/changes`, {}, quiet),
	deliver: (id: string, threadId: string, skipConflicts = false) => client.post<DeliverResult>(`${thread(id, threadId)}/deliver`, { skip_conflicts: skipConflicts }, undefined, quiet),
	undo: (id: string, threadId: string) => client.post<{ restored: string[]; kept: string[] }>(`${thread(id, threadId)}/undo`, {}, undefined, quiet),
	discard: (id: string, threadId: string) => client.post<ProjectThread>(`${thread(id, threadId)}/discard`, {}, undefined, quiet),

	addMemory: (id: string, content: string) => client.post<Project>(`${of(id)}/memory`, { content }, undefined, quiet),
	updateMemory: (id: string, memoryId: string, content: string) => client.patch<Project>(`${of(id)}/memory/${memoryId}`, { content }, undefined, quiet),
	removeMemory: (id: string, memoryId: string) => client.delete<Project>(`${of(id)}/memory/${memoryId}`),
	clearMemory: (id: string) => client.delete<Project>(`${of(id)}/memory`),

	addFile: async (id: string, file: File): Promise<Project> => {
		const url = new URL(`${of(id)}/files`, getBaseUrl());
		url.searchParams.set('name', file.name);
		const res = await fetch(url, { method: 'POST', headers: { 'X-User-ID': getUserId(), 'Content-Type': 'application/octet-stream' }, body: file });
		if (!res.ok) { const { detail, code } = await extractError(res); throw new ApiError(res.status, detail, code); }
		return res.json() as Promise<Project>;
	},
	removeFile: (id: string, fileId: string) => client.delete<Project>(`${of(id)}/files/${fileId}`),
	fileText: (id: string, fileId: string) => client.get<{ text: string; truncated: boolean }>(`${of(id)}/files/${fileId}/text`, {}, quiet),
	fileBlob: async (id: string, fileId: string): Promise<Blob> => {
		const res = await client.stream(`${of(id)}/files/${fileId}`, { silent: true });
		return res.blob();
	},
};
