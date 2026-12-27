/**
 * What signing in needs from the platform it runs on. This is Covey Desktop; the web chat replaces this file with
 * website/tochat/src/adapters/signInPlatform.ts. Everything else about signing in is the same code on both.
 */
export type PasskeyResult = { ok: true; response: unknown } | { ok: false; error: { code: string; message?: string; nativeCode?: number } };
export type SystemPasskey = { run: (purpose: 'login' | 'register', options: unknown) => Promise<PasskeyResult> };

/** 'desktop' opens the system browser and waits; 'web' leaves the page and comes back to it. */
export const signInClient: 'desktop' | 'web' = 'desktop';

/** The system's own passkey window (signed macOS builds), or null: then the browser takes over. */
export const systemPasskey = (): SystemPasskey | null =>
	(window as unknown as { toraWindow?: { passkeyNative?: SystemPasskey | null } }).toraWindow?.passkeyNative ?? null;
