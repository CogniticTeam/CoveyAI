// The image service: /tochat/images/v1. Contract: docs/image-generation/protocol-v1.md (shared with iOS).
// Pictures are never public links: every read carries the account token, and nothing secret goes into a URL.
import i18n from '@/i18n';
import { SERVICE_LANGUAGES, serviceMessage } from '@/lib/serviceError';
import { getToken } from '@/utils/authStore';
import { cloudFetch } from '@/utils/modelSync';

const ROOT = '/tochat/images/v1';

export type ImageCompany = { id: string; name: string };
export type ImageResolution = {
	id: string;
	default?: boolean;
	sizes?: Record<string, { width: number; height: number }>;
	usage?: { multiple?: number | null; fiveHourPercent?: number | null };
};
export type ImageModel = {
	id: string;
	name: string;
	tagline?: string;
	provider: ImageCompany;
	allowed: boolean;
	minimumPlan?: string | null;
	capabilities: { maxInputImages?: number; edit?: boolean; imageToImage?: boolean };
	aspectRatios: string[];
	resolutions: ImageResolution[];
};
export type ImageCapabilities = {
	enabled: boolean;
	defaultModel: string | null;
	models: ImageModel[];
	transit?: ImageCompany[];
	limits?: { uploadBytes?: number; uploadPixels?: number; uploadTypes?: string[]; promptCharacters?: number };
};
export type ImageTemplate = {
	id: string;
	category: string;
	title: string;
	prompt: string;
	aspectRatio: string;
	needsPhoto: boolean;
	thumb: string | null;
	image: string | null;
};
export type ImageTemplateCatalog = { categories: { id: string; title: string }[]; templates: ImageTemplate[] };
export type RemoteImage = {
	id: string;
	kind: 'generated' | 'upload';
	width: number;
	height: number;
	mimeType?: string;
	bytes?: number;
	aiGenerated?: boolean;
	visibleLabel?: boolean;
	jobId?: string | null;
	parentId?: string | null;
	prompt?: string | null;
	model?: string | null;
	createdAt: number;
	deleted?: boolean;
};
export type ImageJobState = 'preparing' | 'queued' | 'generating' | 'editing' | 'previewing' | 'finalizing' | 'completed' | 'failed' | 'cancelled';
export type ImageJob = {
	id: string;
	state: ImageJobState;
	kind: 'generate' | 'edit';
	seq: number;
	model: string;
	prompt: string;
	aspectRatio: string;
	expectedSize: { width: number; height: number } | null;
	cancellable: boolean;
	refundOnCancel: boolean;
	images: RemoteImage[];
	error: { code: string; detail?: string; retryable?: boolean; resetAt?: string | number | null } | null;
	allowance?: 'charged' | 'refunded' | 'none' | null;
	timings: { createdAt: number; startedAt?: number | null; finishedAt?: number | null };
};
export type ImageInput = { imageId: string; role: 'base' | 'reference' };
export type ImageJobRequest = { model: string; prompt: string; inputs: ImageInput[]; aspectRatio: string; resolution?: string };
export type ImagePage = { images: RemoteImage[]; nextCursor: string | null };
/** Whether pictures leave the app with the readable "made by AI" mark, and the text that is agreed to when they do not. */
export type ImageWatermark = { visible: boolean; notice: { version: string; language: string; title: string; body: string } };
export type ImageVariant = 'thumb' | 'preview' | 'original';

const TERMINAL: readonly ImageJobState[] = ['completed', 'failed', 'cancelled'];
export const isFinished = (job: Pick<ImageJob, 'state'>) => TERMINAL.includes(job.state);

/** `code` decides what the page does; `message` is in the interface language. */
export class ImageServiceError extends Error {
	readonly code: string;
	readonly status: number;
	readonly requiredPlan?: string;
	constructor(code: string, status = 0, message = '', requiredPlan?: string) {
		super(message);
		this.code = code;
		this.status = status;
		this.requiredPlan = requiredPlan;
	}
	/** Nothing came back, so the service may or may not have received the request. */
	get isConnection() { return this.status === 0 && this.code === 'network'; }
}

type RequestOptions = RequestInit & { timeout?: number };

const send = (path: string, options?: RequestOptions) => sendTo(ROOT + path, options);
async function sendTo(path: string, { timeout = 30000, signal, ...init }: RequestOptions = {}): Promise<Response> {
	const token = getToken();
	let response: Response;
	try {
		response = await cloudFetch(path, {
			...init,
			headers: { 'accept-language': i18n.language, ...init.headers },
			signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout),
		});
	} catch (error) {
		if (signal?.aborted) throw error;
		throw new ImageServiceError('network');
	}
	// An answer for the account that was signed in before must not reach the next one.
	if (token !== getToken()) throw new DOMException('Account changed', 'AbortError');
	if (response.ok) return response;
	const body = await response.json().catch(() => null) as { code?: string; detail?: string; requiredPlan?: string } | null;
	throw new ImageServiceError(body?.code ?? 'internal_error', response.status, serviceMessage({ ...body, status: response.status }, SERVICE_LANGUAGES), body?.requiredPlan);
}

async function read<T>(path: string, options?: RequestOptions): Promise<T> {
	const response = await send(path, options);
	try { return await response.json() as T; }
	catch (error) {
		if (options?.signal?.aborted) throw error;
		throw new ImageServiceError('network');
	}
}

const post = (body?: unknown, key?: string): RequestOptions => ({
	method: 'POST', headers: key ? { 'idempotency-key': key } : {}, body: JSON.stringify(body ?? {}),
});

export const newRequestKey = () => crypto.randomUUID();

export const imagesApi = {
	capabilities: (signal?: AbortSignal) => read<ImageCapabilities>('/capabilities', { signal }),
	templates: (signal?: AbortSignal) => read<ImageTemplateCatalog>('/templates', { signal }),
	library: (cursor: string | null, signal?: AbortSignal) =>
		read<ImagePage>(`/images?kind=generated&limit=60${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { signal }),
	upload: (file: Blob) => read<RemoteImage>('/uploads', { method: 'POST', headers: { 'content-type': file.type }, body: file, timeout: 120000 }),
	/** The same key may be sent again after a lost connection: the service makes one picture for one key. */
	create: (request: ImageJobRequest, key: string) => read<ImageJob>('/jobs', post(request, key)),
	retry: (jobId: string, key: string) => read<ImageJob>(`/jobs/${jobId}/retry`, post(undefined, key)),
	cancel: (jobId: string) => read<ImageJob>(`/jobs/${jobId}/cancel`, post()),
	job: (jobId: string, signal?: AbortSignal) => read<ImageJob>(`/jobs/${jobId}`, { signal }),
	activeJobs: (signal?: AbortSignal) => read<{ jobs: ImageJob[] }>('/jobs?active=1', { signal }).then(body => body.jobs),
	/** Open until the job ends; the caller watches for silence. */
	events: (jobId: string, signal: AbortSignal) =>
		send(`/jobs/${jobId}/events`, { signal, headers: { accept: 'text/event-stream' }, timeout: 30 * 60_000, cache: 'no-store' }),
	content: (id: string, variant: ImageVariant, signal?: AbortSignal) =>
		send(`/images/${id}/content?variant=${variant}`, { signal, cache: 'no-store', timeout: 60000 }).then(response => response.blob()),
	/** The file to keep. Its bytes stay as they are, because they carry the hidden AI label. */
	download: (id: string) => send(`/images/${id}/download`, { cache: 'no-store', timeout: 120000 })
		.then(async response => ({ blob: await response.blob(), marked: response.headers.get('x-covey-visible-label') !== '0' })),
	/** null while the service does not offer the choice: then nothing about it is shown. */
	watermark: (signal?: AbortSignal) => read<ImageWatermark>('/watermark', { signal })
		.catch(error => { if (error instanceof ImageServiceError && error.status === 404) return null; throw error; }),
	/** `agreed` is the text that was on the screen; without it the mark comes back. */
	setWatermark: (agreed: ImageWatermark['notice'] | null) => read<ImageWatermark>('/watermark', {
		method: 'PUT', body: JSON.stringify(agreed ? { visible: false, noticeVersion: agreed.version, noticeLanguage: agreed.language } : { visible: true }),
	}),
	/**
	 * Files a report where the team reads those from iOS. The picture is on the server already; its number leads there.
	 * These pictures belong to no conversation, so the page stands in for one.
	 */
	report: (image: RemoteImage, comment: string) => sendTo('/mobile/reports', post({
		conversationID: 'desktop-images', messageID: image.id, versionID: image.id, category: 'unsafe', comment,
		content: `image: ${image.id}\nmodel: ${image.model ?? ''}\nprompt: ${image.prompt ?? ''}`,
	})).then(() => undefined),
	remove: (id: string) => send(`/images/${id}`, { method: 'DELETE' }).then(() => undefined),
};
