/**
 * Export one conversation as Markdown or as the HTML page the desktop shell
 * prints to PDF. Pure functions only: the caller fetches the messages and
 * hands the result to the save dialog, so everything here is unit-testable.
 *
 * Nothing secret leaves through an export: text passes through the same
 * credential rules as the chat (core/src/secret-text.js), and message metadata (tokens,
 * model configs, file paths of tool outputs) is never written.
 */

import { orderedUserContent } from './messageOrder';
import { MASK, maskSecrets } from '../../../../core/src/secret-text.js';

type Block = Record<string, unknown> & { type: string };
export type ExportMessage = {
	id?: string;
	role?: string;
	name?: string;
	content?: unknown;
	created_at?: string | null;
	metadata?: unknown;
};

export type ExportLabels = {
	user: string;
	assistant: string;
	toolCall: string;
	toolResult: string;
	toolFailed: string;
	exportedAt: string;
	image: string;
	truncated: string;
};

export type ExportAsset = { path: string; mime: string; base64: string };

const MAX_TOOL_INPUT = 2000;
const MAX_TOOL_OUTPUT = 4000;
const MAX_FILE_BASE = 80;

// ---------------------------------------------------------------- redaction

/** Masks anything that looks like a credential, with the same rules as the chat. Files leave this computer, so no characters are kept. */
export function redactSecrets(text: string): string {
	return maskSecrets(text, { mask: () => MASK });
}

/** A title may stop in the middle of a key, so its last word is judged more strictly. */
export function redactTitle(title: string): string {
	return maskSecrets(title, { clipped: true, mask: () => MASK });
}

// ---------------------------------------------------------------- file names

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/**
 * A file name (no extension) from the conversation title: characters that
 * macOS, Windows or Linux reject are dropped, whitespace collapses, and an
 * empty or reserved result falls back to `fallback`. Credentials are masked
 * first, before a character inside them is dropped.
 */
export function exportFileBase(title: string | null | undefined, fallback = 'Covey'): string {
	let base = redactTitle(String(title ?? ''))
		// eslint-disable-next-line no-control-regex
		.replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/^[.\s]+|[.\s]+$/g, '');
	if ([...base].length > MAX_FILE_BASE) base = [...base].slice(0, MAX_FILE_BASE).join('').trim();
	if (!base || WINDOWS_RESERVED.test(base)) return fallback;
	return base;
}

// ---------------------------------------------------------------- blocks

function blocksOf(message: ExportMessage): Block[] {
	const content = message.content;
	if (Array.isArray(content)) {
		const blocks = content.filter((block): block is Block => !!block && typeof block === 'object')
			// What the user added while the task ran reads as a quotation inside the reply.
			.map((block) => ((block as { type: string }).type === 'steer' && typeof block.text === 'string' ? { ...block, type: 'text', text: block.text.replace(/^/gm, '> ') } as Block : block));
		return message.role === 'user' ? orderedUserContent({ content: blocks, metadata: message.metadata }) : blocks;
	}
	if (typeof content === 'string') return [{ type: 'text', text: content }];
	return [];
}

type Image = { mime: string; base64: string };

function imageOf(block: Block): Image | null {
	if (block.type !== 'data' && block.type !== 'image') return null;
	const source = block.source as { type?: string; media_type?: string; data?: string; url?: string } | undefined;
	if (source?.type === 'base64' && typeof source.data === 'string' && /^image\/(png|jpeg|gif|webp)$/.test(source.media_type ?? '')) {
		return { mime: source.media_type!, base64: source.data };
	}
	const url = typeof block.data_url === 'string' ? block.data_url : source?.type === 'url' ? source.url : undefined;
	const match = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=]+)$/.exec(url ?? '');
	return match ? { mime: match[1], base64: match[2] } : null;
}

function toolOutputText(block: Block): string {
	const output = block.output;
	if (Array.isArray(output)) {
		return output.filter((part): part is Block => !!part && typeof part === 'object' && (part as Block).type === 'text')
			.map(part => String(part.text ?? '')).join('\n');
	}
	return typeof output === 'string' ? output : '';
}

function toolInputText(block: Block): string {
	const input = block.input;
	if (typeof input === 'string') {
		try { return JSON.stringify(JSON.parse(input), null, 2); } catch { return input; }
	}
	try { return JSON.stringify(input ?? {}, null, 2); } catch { return ''; }
}

function clip(text: string, limit: number, labels: ExportLabels): string {
	return text.length > limit ? `${text.slice(0, limit)}\n… ${labels.truncated}` : text;
}

/** A fence that the content itself cannot close. */
function fence(text: string, info = ''): string {
	const longest = Math.max(2, ...[...text.matchAll(/`{3,}/g)].map(match => match[0].length));
	const marks = '`'.repeat(longest + 1);
	return `${marks}${info}\n${text}\n${marks}`;
}

function roleLabel(message: ExportMessage, labels: ExportLabels): string | null {
	if (message.role === 'user') return labels.user;
	if (message.role === 'assistant') return labels.assistant;
	return null;
}

function formatTime(value: string | null | undefined, locale: string): string {
	const time = Date.parse(value ?? '');
	if (!Number.isFinite(time)) return '';
	return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(time);
}

const extensionOf = (mime: string) => (mime === 'image/jpeg' ? 'jpg' : mime.split('/')[1]);

// ---------------------------------------------------------------- markdown

export type MarkdownExportOptions = {
	title: string;
	labels: ExportLabels;
	locale: string;
	/** `relative`: images go to `<assetDir>/image-N.ext`; `inline`: data URLs. */
	images: 'relative' | 'inline';
	assetDir?: string;
	now?: Date;
};

export function buildConversationMarkdown(messages: readonly ExportMessage[], options: MarkdownExportOptions) {
	const { labels, locale } = options;
	const assets: ExportAsset[] = [];
	const assetDir = options.assetDir ?? 'assets';
	const lines: string[] = [`# ${redactTitle(options.title).replace(/\n/g, ' ')}`, ''];
	lines.push(`> ${labels.exportedAt} ${formatTime((options.now ?? new Date()).toISOString(), locale)}`, '');

	const imageMarkdown = (image: Image) => {
		if (options.images === 'inline') return `![${labels.image}](data:${image.mime};base64,${image.base64})`;
		const path = `${assetDir}/image-${assets.length + 1}.${extensionOf(image.mime)}`;
		assets.push({ path, mime: image.mime, base64: image.base64 });
		return `![${labels.image}](${encodeURI(path)})`;
	};

	for (const message of messages) {
		const role = roleLabel(message, labels);
		if (!role) continue;
		const parts: string[] = [];
		for (const block of blocksOf(message)) {
			if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
				parts.push(redactSecrets(block.text.trim()));
			} else if (block.type === 'tool_call') {
				const name = String(block.name ?? '');
				parts.push(`**${labels.toolCall}** \`${name}\``, fence(redactSecrets(clip(toolInputText(block), MAX_TOOL_INPUT, labels)), 'json'));
			} else if (block.type === 'tool_result') {
				const failed = block.state === 'error';
				const text = redactSecrets(clip(toolOutputText(block), MAX_TOOL_OUTPUT, labels)).trim();
				const head = `${failed ? labels.toolFailed : labels.toolResult} \`${String(block.name ?? '')}\``;
				const body = [text ? fence(text) : '', ...(Array.isArray(block.output) ? (block.output as Block[]).map(imageOf).filter((image): image is Image => !!image).map(imageMarkdown) : [])]
					.filter(Boolean).join('\n\n');
				parts.push(`<details><summary>${head}</summary>\n\n${body}\n\n</details>`);
			} else {
				const image = imageOf(block);
				if (image) parts.push(imageMarkdown(image));
			}
		}
		if (!parts.length) continue;
		const time = formatTime(message.created_at, locale);
		lines.push(`## ${role}${time ? ` · ${time}` : ''}`, '', parts.join('\n\n'), '');
	}
	return { markdown: `${lines.join('\n').trimEnd()}\n`, assets };
}

// ---------------------------------------------------------------- html (pdf)

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);

export type HtmlExportOptions = {
	title: string;
	labels: ExportLabels;
	locale: string;
	theme: 'light' | 'dark';
	/** Markdown → HTML for message text. Its output is sanitised again here. */
	renderMarkdown: (markdown: string) => string;
	now?: Date;
};

/**
 * Keeps only inert markup: no scripts, handlers, frames, forms or remote
 * resources. The PDF window also runs with JavaScript off; this is the
 * second line.
 */
export function sanitizeExportHtml(html: string): string {
	// Removing one tag can join the pieces of another, so go on until nothing changes.
	for (let round = 0; round < 10; round++) {
		const next = sanitizeOnce(html);
		if (next === html) return html;
		html = next;
	}
	return escapeHtml(html);
}

function sanitizeOnce(html: string): string {
	return html
		.replace(/<(script|style|iframe|object|embed|form|link|meta|base|svg|math)\b[\s\S]*?(<\/\1>|\/?>)/gi, '')
		.replace(/\s(on[a-z]+|srcset|formaction)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
		.replace(/\s(href)\s*=\s*("\s*javascript:[^"]*"|'\s*javascript:[^']*')/gi, '')
		// Remote images would be fetched while printing; keep only embedded ones.
		.replace(/<img\b[^>]*>/gi, tag => (/\ssrc\s*=\s*["']data:image\/(?:png|jpeg|gif|webp);base64,/i.test(tag) ? tag : ''));
}

const PALETTE = {
	light: { bg: '#ffffff', fg: '#1f2329', muted: '#646a73', border: '#e4e6ea', code: '#f5f6f7', user: '#f2f3f5', accent: '#3a6df0' },
	dark: { bg: '#17181a', fg: '#e8e9eb', muted: '#a2a7ae', border: '#33363b', code: '#222428', user: '#24262a', accent: '#8aa8ff' },
};

type Palette = (typeof PALETTE)['light'];

/** Print styles for an exported conversation. */
function exportStyles(color: Palette): string {
	return `@page { size: A4; margin: 18mm 16mm; }
* { box-sizing: border-box; }
html, body { background: ${color.bg}; color: ${color.fg}; }
body { margin: 0; font: 10.5pt/1.65 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", "Noto Sans SC", "Source Han Sans SC", sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; word-break: break-word; overflow-wrap: anywhere; }
h1.title { font-size: 18pt; line-height: 1.3; margin: 0 0 4pt; }
.meta { color: ${color.muted}; font-size: 9pt; margin-bottom: 14pt; padding-bottom: 10pt; border-bottom: 1px solid ${color.border}; }
.message { margin: 0 0 14pt; }
.message header { display: flex; gap: 8pt; align-items: baseline; margin-bottom: 4pt; }
.role { font-weight: 600; }
time { color: ${color.muted}; font-size: 8.5pt; }
.message.user .text { background: ${color.user}; border-radius: 8pt; padding: 6pt 10pt; }
.text > :first-child { margin-top: 0; } .text > :last-child { margin-bottom: 0; }
.text h1, .text h2, .text h3, .text h4 { line-height: 1.35; margin: 12pt 0 4pt; }
.text h1 { font-size: 14pt; } .text h2 { font-size: 12.5pt; } .text h3, .text h4 { font-size: 11pt; }
a { color: ${color.accent}; text-decoration: none; }
code { font-family: "SF Mono", Menlo, Consolas, "Liberation Mono", monospace; font-size: 9pt; background: ${color.code}; border-radius: 3pt; padding: 0 2pt; }
pre { background: ${color.code}; border: 1px solid ${color.border}; border-radius: 6pt; padding: 7pt 9pt; white-space: pre-wrap; word-break: break-all; margin: 6pt 0; }
pre, code { direction: ltr; text-align: left; unicode-bidi: isolate; }
.text :is(p, li, h1, h2, h3, h4, td, th) { unicode-bidi: plaintext; }
pre code { background: none; padding: 0; font-size: 8.5pt; line-height: 1.5; }
blockquote { margin: 6pt 0; padding-inline-start: 9pt; border-inline-start: 3px solid ${color.border}; color: ${color.muted}; }
table { border-collapse: collapse; margin: 6pt 0; font-size: 9.5pt; }
th, td { border: 1px solid ${color.border}; padding: 3pt 6pt; text-align: start; vertical-align: top; }
img { max-width: 100%; height: auto; border-radius: 4pt; border: 1px solid ${color.border}; margin: 4pt 0; }
.tool { border-inline-start: 2px solid ${color.border}; padding-block: 1pt; padding-inline-start: 9pt; margin: 6pt 0; color: ${color.muted}; font-size: 9pt; }
.tool.failed { border-inline-start-color: #d9534f; }
.tool-head { margin-bottom: 2pt; }
hr { border: none; border-top: 1px solid ${color.border}; }
`;
}

// The page is opened from disk: without this it could show other local files in the PDF.
const EXPORT_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

export function buildConversationHtml(messages: readonly ExportMessage[], options: HtmlExportOptions): string {
	const { labels, locale } = options;
	const color = PALETTE[options.theme];
	const sections: string[] = [];
	const markdownHtml = (text: string) => sanitizeExportHtml(options.renderMarkdown(redactSecrets(text)));
	const imageHtml = (image: Image) => `<img alt="${escapeHtml(labels.image)}" src="data:${image.mime};base64,${image.base64}">`;

	for (const message of messages) {
		const role = roleLabel(message, labels);
		if (!role) continue;
		const parts: string[] = [];
		for (const block of blocksOf(message)) {
			if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
				parts.push(`<div class="text">${markdownHtml(block.text.trim())}</div>`);
			} else if (block.type === 'tool_call') {
				parts.push(`<div class="tool"><div class="tool-head">${escapeHtml(labels.toolCall)} <code>${escapeHtml(String(block.name ?? ''))}</code></div><pre><code>${escapeHtml(redactSecrets(clip(toolInputText(block), MAX_TOOL_INPUT, labels)))}</code></pre></div>`);
			} else if (block.type === 'tool_result') {
				const failed = block.state === 'error';
				const text = redactSecrets(clip(toolOutputText(block), MAX_TOOL_OUTPUT, labels)).trim();
				const images = Array.isArray(block.output) ? (block.output as Block[]).map(imageOf).filter((image): image is Image => !!image).map(imageHtml).join('') : '';
				parts.push(`<div class="tool${failed ? ' failed' : ''}"><div class="tool-head">${escapeHtml(failed ? labels.toolFailed : labels.toolResult)} <code>${escapeHtml(String(block.name ?? ''))}</code></div>${text ? `<pre><code>${escapeHtml(text)}</code></pre>` : ''}${images}</div>`);
			} else {
				const image = imageOf(block);
				if (image) parts.push(`<div class="image">${imageHtml(image)}</div>`);
			}
		}
		if (!parts.length) continue;
		const time = formatTime(message.created_at, locale);
		sections.push(`<section class="message ${message.role === 'user' ? 'user' : 'assistant'}"><header><span class="role">${escapeHtml(role)}</span>${time ? `<time>${escapeHtml(time)}</time>` : ''}</header>${parts.join('')}</section>`);
	}

	const title = escapeHtml(redactTitle(options.title));
	return `<!DOCTYPE html>
<html lang="${escapeHtml(locale)}" dir="${/^ar\b/i.test(locale) ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${EXPORT_CSP}"><title>${title}</title>
<style>
${exportStyles(color)}</style></head>
<body><h1 class="title">${title}</h1><div class="meta">${escapeHtml(labels.exportedAt)} ${escapeHtml(formatTime((options.now ?? new Date()).toISOString(), locale))}</div>
${sections.join('\n')}
</body></html>`;
}
