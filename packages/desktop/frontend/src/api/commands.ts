import { client } from './client';

/** A command that keeps running in the background of a conversation (core/src/tools/background.js). */
export interface RunningCommand {
	id: string;
	command: string;
	cwd: string;
	/** What the person allowed it to use; null = no network. */
	network: 'local' | 'internet' | null;
	started_at: string;
}

/** A sub-agent that works in the background while its main agent goes on (core/src/harness/agents.js). */
export interface RunningAgent {
	id: string;
	/** The tool call that started it; its steps arrive under this id (lib/subagentStatus.ts). */
	call_id: string | null;
	name: string;
	role: string | null;
	/** Waits for a free place. */
	queued: boolean;
	started_at: string;
}

type Commands = { items: RunningCommand[] };
type Agents = { items: RunningAgent[] };
const silent = { silent: true };

export const commandsApi = {
	list: (sessionId: string) => client.get<Commands>(`/sessions/${sessionId}/commands`, undefined, silent),
	output: (sessionId: string, id: string) => client.get<{ output: string; running: boolean }>(`/sessions/${sessionId}/commands/${id}/output`, undefined, silent),
	/** Answers once it has ended, with what is still running. */
	stop: (sessionId: string, id: string) => client.delete<Commands>(`/sessions/${sessionId}/commands/${id}`),
};

export const agentsApi = {
	list: (sessionId: string) => client.get<Agents>(`/sessions/${sessionId}/agents`, undefined, silent),
	/** Answers once it has ended, with what still works. */
	stop: (sessionId: string, id: string) => client.delete<Agents>(`/sessions/${sessionId}/agents/${id}`),
};
