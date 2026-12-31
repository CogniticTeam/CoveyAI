import i18n from '@/i18n';

const HAN = /\p{Script=Han}/u;

/** What an answer's `code` means, as a text of the interface. The same meanings as AppErrorText.swift on iOS. */
const CODES: Record<string, string> = {
	unauthorized: 'serviceError.signedOut', session_expired: 'serviceError.signedOut',
	account_banned: 'authFlow.errors.account_unavailable', banned: 'authFlow.errors.account_unavailable',
	rate_limited: 'serviceError.tooOften', auth_rate_limited: 'serviceError.tooOften',
	not_found: 'serviceError.notFound', share_gone: 'serviceError.notFound',
	age_check_required: 'reminder.onHold', region_unavailable: 'regionNotice.title', network: 'authFlow.errors.network',
	invalid_code: 'authFlow.errors.invalid_code', email_cooldown: 'authFlow.errors.email_cooldown',
	email_unavailable: 'authFlow.errors.email_unavailable', email_dispatch_busy: 'authFlow.errors.email_dispatch_busy',
	contact_email_missing: 'settings.account.delete.useApp', qq_deletion_proof_required: 'settings.account.delete.useApp',
	apple_deletion_proof_required: 'settings.account.delete.useApp', apple_revocation_failed: 'serviceError.confirmIdentity',
	apple_revocation_unavailable: 'settings.account.delete.failed',
	too_large: 'serviceError.shareTooLong', too_many: 'serviceError.shareLimit',
	subscription_required: 'serviceError.plan', model_pool_exhausted: 'serviceError.allowance',
	content_blocked_prompt: 'serviceError.imagePrompt', content_blocked_input: 'serviceError.imageInput', content_blocked_output: 'serviceError.imageOutput',
	provider_busy: 'serviceError.imageBusy', image_service_unavailable: 'serviceError.imageBusy',
	provider_timeout: 'serviceError.imageTimeout', queue_timeout: 'serviceError.imageTimeout',
	interrupted: 'serviceError.imageInterrupted', queue_full: 'serviceError.imageQueue', image_service_disabled: 'serviceError.imageOff',
	image_failed: 'serviceError.imageFailed', prompt_too_long: 'serviceError.imagePromptLong', upload_too_large: 'images.error.size', upload_type_unsupported: 'images.error.type',
	upload_invalid: 'serviceError.imageUnusable', image_reference_missing: 'serviceError.imageMissing', image_reference_invalid: 'serviceError.imageMissing',
};

const byStatus = (status: number): string => {
	if (status === 401) return 'serviceError.signedOut';
	if (status === 403) return 'serviceError.forbidden';
	if (status === 404 || status === 410) return 'serviceError.notFound';
	if (status === 408 || status === 504) return 'serviceError.timedOut';
	if (status === 409) return 'serviceError.changed';
	if (status === 429) return 'serviceError.tooOften';
	return status >= 500 ? 'serviceError.unavailable' : 'authFlow.errors.request_failed';
};

/**
 * The account service words most of its answers in Simplified Chinese only. Those are shown as they are in that
 * interface; every other language gets a text of its own for the code, or for the status. The picture and voice services
 * also write Traditional Chinese and English: `languages` says for which interfaces the service's own words will do.
 */
export function serviceMessage({ code, status = 0, detail }: { code?: string | null; status?: number; detail?: string | null }, languages = /^zh$/): string {
	const said = detail?.trim() ?? '', language = i18n.language;
	if (said && languages.test(language) && HAN.test(said) === language.startsWith('zh')) return said;
	return i18n.t((code && Object.hasOwn(CODES, code) && CODES[code]) || byStatus(status));
}

/** Languages the picture and voice services write themselves. */
export const SERVICE_LANGUAGES = /^(?:en|zh)(?:-|$)/;
