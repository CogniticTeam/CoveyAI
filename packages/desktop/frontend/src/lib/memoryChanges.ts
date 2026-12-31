import type { ToolCallWithResult } from '@/components/chat/tool-renderers/types';

export interface MemoryChange { id: string; content?: string }

/** What a reply saved, changed or deleted in memory; the last word on each memory counts. */
export function memoryChanges(calls: ToolCallWithResult[]): MemoryChange[] {
	const changes = new Map<string, MemoryChange>();
	for (const { result } of calls) {
		const memory = result?.state === 'success' ? result.metadata?.memory as { id?: unknown; content?: unknown } | undefined : undefined;
		if (typeof memory?.id !== 'string') continue;
		changes.set(memory.id, { id: memory.id, content: typeof memory.content === 'string' ? memory.content : undefined });
	}
	return [...changes.values()];
}
