import { client } from './client';
import type { AgentListResponse } from './types';

// User-created Agent roles were removed; agents are read-only.
export const agentApi = {
	list: () => client.get<AgentListResponse>('/agent/'),
};
