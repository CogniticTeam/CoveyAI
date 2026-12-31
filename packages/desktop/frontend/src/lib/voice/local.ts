// What reading aloud keeps on this computer for the signed-in account: the chosen voice, and the agreement to send text to
// Breeze.
import type { Voice, VoiceCapabilities } from '@/api/voice';
import { consentVersion } from '@/lib/remoteContentState';
import { getEmail, getToken, getUsername } from '@/utils/authStore';

const voiceAccount = () => (getToken() ? getEmail() || getUsername() || '' : '');
const key = (name: string) => `covey.voice.${name}.${voiceAccount()}`;
const CHANGED = 'covey-voice-settings';

function load<T>(name: string): T | null {
	try { return voiceAccount() ? JSON.parse(localStorage.getItem(key(name)) ?? 'null') as T | null : null; } catch { return null; }
}
function save(name: string, value: unknown) {
	if (!voiceAccount()) return;
	try { localStorage.setItem(key(name), JSON.stringify(value)); } catch { /* Full or blocked: asked or chosen again next time. */ }
	window.dispatchEvent(new Event(CHANGED));
}

/** `voice` is null while replies are read by Covey's own voice, which costs nothing. */
export type Reading = { voice: Voice | null; speed: number; live: boolean };
const NONE: Reading = { voice: null, speed: 1, live: false };
/** A voice that is not offered any more counts as none. */
export const offered = (voice: Voice | null | undefined): Voice | null => savedService()?.voices?.find(item => item.id === voice?.id) ?? null;
export function readingSettings(): Reading {
	const saved = { ...NONE, ...load<Partial<Reading>>('reading') };
	return { ...saved, voice: offered(saved.voice) };
}
export const saveReading = (change: Partial<Reading>) => save('reading', { ...readingSettings(), ...change });

/** Asked once for each company that receives text, and again when the text asked with has changed. */
const agreement = (provider: string) => provider + consentVersion('speech.consent.body', 'speech.consent.usage');
export const agreedTo = (provider: string) => (load<string[]>('consent') ?? []).includes(agreement(provider));
export const agreeTo = (provider: string) => save('consent', [...new Set([...(load<string[]>('consent') ?? []), agreement(provider)])]);

export const savedService = () => load<VoiceCapabilities>('service') ?? undefined;
export const saveService = (value: VoiceCapabilities) => { if (JSON.stringify(savedService()) !== JSON.stringify(value)) save('service', value); };

export function onVoiceSettings(listener: () => void) {
	window.addEventListener(CHANGED, listener);
	window.addEventListener('tora-auth-changed', listener);
	return () => { window.removeEventListener(CHANGED, listener); window.removeEventListener('tora-auth-changed', listener); };
}
