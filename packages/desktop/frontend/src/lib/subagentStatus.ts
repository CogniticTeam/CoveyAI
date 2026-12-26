import { useSyncExternalStore } from 'react';

/** What a running sub-agent is doing right now. Lives only while its reply streams; history shows the result. */
export interface SubagentStatus {
	tool: string;
	target: string;
}

const current = new Map<string, SubagentStatus>();
const listeners = new Set<() => void>();
const changed = () => { for (const listener of listeners) listener(); };

export function noteSubagent(name: string, value: { id?: string | null; tool?: string; target?: string }) {
	if (!value.id) return;
	if (name === 'subagent_progress') current.set(value.id, { tool: value.tool ?? '', target: value.target ?? '' });
	else if (!current.delete(value.id)) return;
	changed();
}

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export const useSubagentStatus = (id: string) => useSyncExternalStore(subscribe, () => current.get(id) ?? null);
