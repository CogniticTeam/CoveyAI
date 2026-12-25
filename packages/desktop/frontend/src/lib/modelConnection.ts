// Connection check for a custom model endpoint. It reads the provider's model
// list through the local runtime, so the key only travels to that provider.
// Failures come back as a reason the page can explain, never as raw upstream text.

export type ConnectionFailure = 'key' | 'noList' | 'rateLimit' | 'provider' | 'network';
export type ConnectionResult = { ok: true; models: string[] } | { ok: false; reason: ConnectionFailure };

export interface ConnectionTarget {
	baseURL: string;
	apiKey: string;
	provider: string;
	protocol: string;
}

export function connectionFailure(status: number | undefined, provider: string): ConnectionFailure {
	if (!status) return 'network';
	// Gemini answers an invalid key with 400 instead of 401.
	if (status === 401 || status === 403 || (status === 400 && provider === 'google')) return 'key';
	if (status === 404 || status === 405) return 'noList';
	if (status === 429) return 'rateLimit';
	return 'provider';
}

export async function checkModelConnection(server: string, target: ConnectionTarget): Promise<ConnectionResult> {
	try {
		const response = await fetch(`${server}/admin/models`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(target),
			signal: AbortSignal.timeout(15000),
		});
		const body = await response.json() as { models?: unknown; upstreamStatus?: number };
		if (!response.ok) return { ok: false, reason: connectionFailure(body.upstreamStatus, target.provider) };
		const models = Array.isArray(body.models) ? body.models.filter((id): id is string => typeof id === 'string') : [];
		return { ok: true, models: [...new Set(models)] };
	} catch {
		return { ok: false, reason: 'network' };
	}
}
