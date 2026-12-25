import { client } from './client';
import type { SuggestRequest } from '@/lib/smartInput';

/** Ghost text from the local core; '' whenever there is nothing good or anything failed. */
export async function fetchSuggestion(request: SuggestRequest, signal: AbortSignal): Promise<string> {
	const response = await client.stream('/chat/suggest', { method: 'POST', body: request, signal, silent: true, timeoutMs: 10_000 });
	const data = await response.json() as { suggestion?: unknown };
	return typeof data.suggestion === 'string' ? data.suggestion : '';
}
