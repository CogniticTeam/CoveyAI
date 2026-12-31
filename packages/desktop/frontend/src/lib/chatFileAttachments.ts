/**
 * Chat attachments: every file is read on this machine (core POST /attachments/extract) and sent as
 * text, so text-only models such as the official DeepSeek can answer about PDFs, spreadsheets, Word
 * documents and screenshots. A model that reads images still receives images as images.
 */
import type { ContentBlock, DataBlock } from '@agentscope-ai/agentscope/message';

import { ApiError, client } from '@/api/client';
import i18n from '@/i18n';

export const MAX_CHAT_ATTACHMENTS = 10;

/** File-picker filter: everything the extractor understands. */
export const CHAT_ATTACHMENT_ACCEPT = [
	'image/*', '.pdf', '.xlsx', '.docx', '.pptx', '.csv', '.tsv', '.txt', '.md', '.markdown', '.json', '.jsonl', '.yaml', '.yml',
	'.xml', '.html', '.htm', '.log', '.ini', '.toml', '.js', '.mjs', '.ts', '.tsx', '.jsx', '.py', '.go', '.rs', '.java',
	'.kt', '.swift', '.c', '.h', '.cpp', '.cs', '.php', '.rb', '.sh', '.sql', '.css', '.vue', '.tex', '.srt',
];

export interface ExtractedAttachment {
	kind: 'pdf' | 'xlsx' | 'docx' | 'pptx' | 'text' | 'image';
	text?: string;
	chars?: number;
	/** Set for Word, Excel and PowerPoint files picked from disk, so a changed copy can be made. */
	path?: string;
	meta?: { pages?: number; slides?: number; sheets?: number; rows?: number; ocr?: boolean; truncated?: boolean };
}
/** A data block carrying extracted text (sent) or its summary (history). */
export type AttachmentBlock = DataBlock & { extracted?: ExtractedAttachment };

const IMAGE_EXTENSION = /\.(png|jpe?g|gif|webp)$/i;
const imageMime = (file: File) =>
	/^image\/(?:jpeg|png|gif|webp)$/i.test(file.type) ? file.type
		: IMAGE_EXTENSION.test(file.name) ? `image/${file.name.toLowerCase().match(IMAGE_EXTENSION)![1].replace('jpg', 'jpeg')}`
			: null;

/** Absolute path of a dropped / picked file in the desktop app (Electron `webUtils`), or ''. */
function pathOf(file: File): string {
	const bridge = (window as unknown as { toraWindow?: { getPathForFile?: (file: File) => string } }).toraWindow;
	try { return bridge?.getPathForFile?.(file) || ''; } catch { return ''; }
}

function readBase64(file: File): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => typeof reader.result === 'string'
			? resolve(reader.result.slice(reader.result.indexOf(',') + 1))
			: reject(new Error(i18n.t('common.error')));
		reader.onerror = () => reject(new Error(i18n.t('common.error')));
		reader.readAsDataURL(file);
	});
}

/** Pasted screenshots come without a useful name. */
export function attachmentName(file: File, index = 0): string {
	if (file.name && file.name !== 'image.png') return file.name;
	const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '');
	return `${/^zh-/i.test(i18n.language) ? '截圖' : i18n.language === 'zh' ? '截图' : 'screenshot'}-${stamp}${index ? `-${index + 1}` : ''}.${(file.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`;
}

/**
 * Turns a file into the block a message carries. Throws an Error whose message is shown to the
 * person when the file can't be read.
 */
export async function processChatAttachment(file: File, { acceptsImages, name }: { acceptsImages: boolean; name?: string }): Promise<ContentBlock> {
	const displayName = name || file.name || 'file';
	const created_at = new Date().toISOString();
	const image = imageMime(file);
	if (image && acceptsImages) {
		return {
			id: crypto.randomUUID(), type: 'data', name: displayName, created_at,
			source: { type: 'base64', media_type: image, data: await readBase64(file) },
		};
	}
	const path = pathOf(file);
	const body = path ? { path, name: displayName } : { name: displayName, media_type: file.type, data: await readBase64(file) };
	let extracted: ExtractedAttachment & { text: string };
	try {
		extracted = await client.post('/attachments/extract', body, undefined, { silent: true });
	} catch (error) {
		throw new Error(error instanceof ApiError ? error.detail : error instanceof Error ? error.message : String(error));
	}
	const block: AttachmentBlock = {
		id: crypto.randomUUID(), type: 'data', name: displayName, created_at,
		source: { type: 'url', url: `covey-attachment:${encodeURIComponent(displayName)}`, media_type: file.type || image || 'application/octet-stream' },
		extracted: { kind: extracted.kind, text: extracted.text, meta: extracted.meta ?? {}, chars: extracted.text.length, ...(extracted.path ? { path: extracted.path } : {}) },
	};
	return block as ContentBlock;
}

const KIND_LABEL: Record<ExtractedAttachment['kind'], string> = { pdf: 'PDF', xlsx: 'Excel', docx: 'Word', pptx: 'PPT', text: '', image: '' };

/** Short description under an attachment's name, e.g. "PDF · 12 页 · 已识别文字". */
export function attachmentSummary(
	block: AttachmentBlock,
	t: (key: string, options?: Record<string, unknown>) => string,
	fallback: string,
): string {
	const extracted = block.extracted;
	if (!extracted) return fallback;
	const meta = extracted.meta ?? {};
	const parts = [KIND_LABEL[extracted.kind] || fallback];
	if (meta.pages) parts.push(t('attachments.pages', { count: meta.pages }));
	if (meta.slides) parts.push(t('attachments.pages', { count: meta.slides }));
	if (meta.sheets) parts.push(t('attachments.sheets', { count: meta.sheets }));
	if (meta.ocr) parts.push(t('attachments.ocr'));
	if (meta.truncated) parts.push(t('attachments.truncated'));
	return parts.filter(Boolean).join(' · ');
}
