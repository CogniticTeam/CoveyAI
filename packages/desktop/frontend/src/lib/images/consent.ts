// Which companies the account has agreed to send descriptions and pictures to. The service names them; a name it adds
// later is asked about again, and an earlier agreement is never stretched to cover it.
import { imageAccount } from './localData';
import type { ImageCapabilities, ImageCompany, ImageModel } from '@/api/images';
import { consentVersion } from '@/lib/remoteContentState';

const key = () => `covey.images.consent.${imageAccount()}`;

function agreed(): string[] {
	try {
		const value = JSON.parse(localStorage.getItem(key()) ?? '[]') as unknown;
		return Array.isArray(value) ? value.filter(item => typeof item === 'string') : [];
	} catch { return []; }
}

export type ImageRecipient = ImageCompany & { role: 'maker' | 'carrier' };

/** What the agreement is kept under: the company, what it does, and the wording that was shown. */
const agreement = ({ role, id }: ImageRecipient) => `${role}.${id}${consentVersion(`images.consent.${role}`)}`;

/** Who would receive the request and has not been agreed to yet. */
export function missingConsent(model: ImageModel, capabilities: ImageCapabilities): ImageRecipient[] {
	const known = agreed();
	return [
		{ ...model.provider, role: 'maker' as const },
		...(capabilities.transit ?? []).map(company => ({ ...company, role: 'carrier' as const })),
	].filter(company => !known.includes(agreement(company)));
}

export function saveConsent(recipients: ImageRecipient[]) {
	const all = new Set([...agreed(), ...recipients.map(agreement)]);
	try { localStorage.setItem(key(), JSON.stringify([...all])); } catch { /* Asked again next time. */ }
}
