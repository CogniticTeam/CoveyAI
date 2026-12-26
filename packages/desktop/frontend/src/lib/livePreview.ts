import type { Msg, TextBlock, ToolCallBlock, ToolResultBlock } from '@agentscope-ai/agentscope/message';

/**
 * Pages and charts written in a conversation, ready to run beside it.
 *
 * `html`, `svg` and `mermaid` come from code blocks in the replies; `site` is an HTML file a reply saved
 * in the project. What runs them is isolated in the main process (packages/desktop/live-preview.js).
 */
export type PreviewKind = 'html' | 'svg' | 'mermaid' | 'site';

export interface PreviewItem {
	id: string;
	messageId: string;
	kind: PreviewKind;
	/** The page's own title; empty when it has none. */
	title: string;
	/** Source from the reply; empty for a site, whose files are on disk. */
	code: string;
	/** Still being written. */
	live: boolean;
	/** The reply ended before the code did. */
	cut: boolean;
	/** A site's HTML file. */
	entry?: string;
	/** A site's file changes so far; a new number means the page on disk is newer. */
	revision?: number;
}

interface Notice { type: 'link' | 'download'; id: number; url?: string }
interface PreviewBridge {
	prepare: (input: { html: string; scripts: boolean } | { url: string }) => Promise<string | null>;
	onNotice: (cb: (notice: Notice) => void) => () => void;
}
/** Only the desktop app can isolate a page; a browser and older app versions have no bridge. */
export const previewBridge = () => (window as unknown as { toraLivePreview?: PreviewBridge }).toraLivePreview;
export const canPreview = () => typeof previewBridge()?.prepare === 'function';
/** Same as PREVIEW_PARTITION in the main process. */
export const PREVIEW_PARTITION = 'covey-live-preview';

interface Fence { language: string; code: string; closed: boolean }

/** Code blocks of a Markdown text, including one that is still open at the end. */
export function codeFences(text: string): Fence[] {
	const fences: Fence[] = [];
	let open: { mark: string; indent: number; language: string; lines: string[] } | null = null;
	for (const line of text.split('\n')) {
		if (open) {
			const end = /^\s*(`{3,}|~{3,})\s*$/.exec(line);
			if (end && end[1][0] === open.mark[0] && end[1].length >= open.mark.length) {
				fences.push({ language: open.language, code: open.lines.join('\n'), closed: true });
				open = null;
			} else open.lines.push(line.slice(Math.min(open.indent, line.length - line.trimStart().length)));
			continue;
		}
		const start = /^(\s*)(`{3,}|~{3,})\s*([\w+#.-]*)([^`]*)$/.exec(line);
		if (start) open = { mark: start[2], indent: start[1].length, language: start[3].toLowerCase(), lines: [] };
	}
	if (open) fences.push({ language: open.language, code: open.lines.join('\n'), closed: false });
	return fences;
}

/** A page, not a one-line example of some tag. */
const PAGE = /<(?:!doctype\s+html|html|head|body|style|script|svg|canvas|main|section|form|table)[\s>]/i;

function kindOf({ language, code }: Fence): Exclude<PreviewKind, 'site'> | null {
	if (language === 'mermaid') return code.trim() ? 'mermaid' : null;
	if (language === 'svg' || ((language === 'xml' || language === 'html') && /^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)?<svg[\s>]/i.test(code))) return /<svg[\s>]/i.test(code) ? 'svg' : null;
	return (language === 'html' || language === 'htm' || language === 'xhtml') && PAGE.test(code) ? 'html' : null;
}

const LOCAL_CSS = /<link\b(?=[^>]*\bstylesheet\b)(?=[^>]*\bhref\s*=\s*["']?(?!(?:https?:)?\/\/|data:))[^>]*>/i;
const LOCAL_JS = /<script\b(?=[^>]*\bsrc\s*=\s*["']?(?!(?:https?:)?\/\/|data:))[^>]*>\s*<\/script>/i;

/** Replies often split a page into html, css and js blocks. Puts a part where the page asks for it, or where it has none. */
function withPart(html: string, part: Fence): string {
	const css = part.language === 'css';
	if (!css && !/^(?:js|javascript|mjs)$/.test(part.language)) return html;
	const link = css ? LOCAL_CSS : LOCAL_JS;
	const tag = css ? `<style>\n${part.code}\n</style>` : `<script>\n${part.code}\n</script>`;
	if (link.test(html)) return html.replace(link, () => tag);
	if (css ? /<style[\s>]/i.test(html) : /<script[\s>]/i.test(html)) return html;
	const end = css ? /<\/head>/i : /<\/body>/i;
	return end.test(html) ? html.replace(end, found => tag + found) : css ? tag + html : html + tag;
}

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' };
function titleOf(kind: PreviewKind, code: string): string {
	const found = kind === 'mermaid' ? /^\s*---\s*\n[\s\S]*?^title:\s*(.+)$/m.exec(code)?.[1] ?? /^\s*(?:title|pie\s+title)\s+(.+)$/m.exec(code)?.[1]
		: /<title[^>]*>([^<]*)<\/title>/i.exec(code)?.[1];
	return (found ?? '').replace(/&(\w+|#39);/g, (all, name: string) => entities[name] ?? all).replace(/\s+/g, ' ').trim().replace(/^["']|["']$/g, '').slice(0, 80);
}

/** Paths of files the message's successful Write and Edit calls changed. */
function changedPaths(message: Msg): string[] {
	const done = new Set(message.content.filter((b): b is ToolResultBlock => b.type === 'tool_result' && b.state === 'success').map(b => b.id));
	return message.content.filter((b): b is ToolCallBlock => b.type === 'tool_call' && done.has(b.id) && (b.name === 'Write' || b.name === 'Edit')).flatMap(b => {
		try {
			const input = (typeof b.input === 'string' ? JSON.parse(b.input) : b.input) as { path?: unknown; file_path?: unknown };
			const path = input.path ?? input.file_path;
			return typeof path === 'string' ? [path] : [];
		} catch { return []; }
	});
}

interface Found { live: boolean; items: PreviewItem[]; changed: string[] }
const known = new WeakMap<Msg, Found>();

function read(message: Msg, live: boolean): Found {
	const before = known.get(message);
	if (before?.live === live) return before;
	const items: PreviewItem[] = [];
	const text = message.content.filter((b): b is TextBlock => b.type === 'text');
	text.forEach((block, at) => {
		const writing = live && at === text.length - 1;
		for (const fence of codeFences(block.text)) {
			const kind = kindOf(fence), last = items.at(-1);
			if (kind) items.push({ id: `${message.id}:${items.length}`, messageId: message.id, kind, title: '', code: fence.code, live: !fence.closed && writing, cut: !fence.closed && !writing });
			else if (last?.kind === 'html') last.code = withPart(last.code, fence);
		}
	});
	for (const item of items) item.title = titleOf(item.kind, item.code);
	const changed = changedPaths(message);
	const site = message.metadata?.web_preview as { kind?: string; entry?: unknown } | undefined;
	// A framework's own development server refreshes itself in the built-in browser. A reply that was stopped has no
	// record of its page yet, only the files it wrote.
	const pages = site ? [] : changed.filter(path => /\.html?$/i.test(path));
	const entry = site?.kind === 'html' && typeof site.entry === 'string' ? site.entry : pages.findLast(path => /(?:^|[/\\])index\.html?$/i.test(path)) ?? pages.at(-1);
	if (entry && !live) items.push({ id: `site:${entry}`, messageId: message.id, kind: 'site', title: entry.split(/[\\/]/).pop() ?? '', code: '', live: false, cut: false, entry });
	const found = { live, items, changed };
	known.set(message, found);
	return found;
}

/** What one reply has to show, in the order it was written. */
export const messagePreviews = (message: Msg, live: boolean) => (message.role === 'assistant' ? read(message, live).items : NONE);
export const NONE: PreviewItem[] = [];

const inFolder = (path: string, entry: string) => {
	const slash = (value: string) => value.replace(/\\/g, '/');
	const file = slash(path), folder = slash(entry).replace(/[^/]*$/, '');
	return !/^(?:\/|[a-z]:)/i.test(file) || file.startsWith(folder);
};

/** Everything the conversation can show, oldest first. A site appears once, where it was last delivered. */
export function conversationPreviews(messages: Msg[], running: boolean): PreviewItem[] {
	const items: PreviewItem[] = [], changed: string[] = [];
	messages.forEach((message, index) => {
		if (message.role !== 'assistant') return;
		const found = read(message, running && index === messages.length - 1);
		changed.push(...found.changed);
		for (const item of found.items) {
			const again = item.kind === 'site' ? items.findIndex(other => other.id === item.id) : -1;
			if (again >= 0) items.splice(again, 1);
			items.push(item);
		}
	});
	if (!items.length) return NONE;
	return items.map(item => (item.entry ? { ...item, revision: changed.filter(path => inFolder(path, item.entry!)).length } : item));
}

const CENTERED = 'html,body{height:100%;margin:0}body{display:flex;box-sizing:border-box;padding:20px}body>svg{display:block;margin:auto;flex-shrink:0}';

/** The document to run for a piece of code. Charts are centred; `actual` keeps their own size instead of fitting the panel. */
export function previewDocument(kind: Exclude<PreviewKind, 'site'>, code: string, { dark = false, actual = false } = {}): string {
	if (kind === 'html') {
		if (/<(?:!doctype|html|head|body)[\s>]/i.test(code)) return /^\s*<!doctype/i.test(code) ? code : `<!doctype html>\n${code}`;
		return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>body{margin:16px;font-family:system-ui,sans-serif}</style>\n${code}`;
	}
	const box = /<svg[^>]*\bviewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)/i.exec(code)?.[1];
	const size = actual ? `body>svg{max-width:none!important;${box ? `width:${box}px!important;height:auto!important` : ''}}` : 'body>svg{max-width:100%!important;max-height:100%;height:auto}';
	// A drawing by hand usually assumes white paper; Mermaid is drawn for the current theme.
	const paper = kind === 'mermaid' && dark ? '#1f1f1f' : '#fff';
	return `<!doctype html><meta charset="utf-8"><style>${CENTERED}${size}html{background:${paper}}</style>${code}`;
}

/**
 * Shows unfinished HTML in an already open, script-free page without reloading it. Runs inside that page.
 * Animations jump to their end: they would restart with every update. Resolves to whether anything can be seen.
 */
export const draftScript = (html: string) => `(html => {
	const next = new DOMParser().parseFromString(html, 'text/html'), root = document.documentElement, top = root.scrollTop;
	const still = next.createElement('style');
	still.textContent = '*,*::before,*::after{animation-duration:1ms!important;animation-delay:0s!important;animation-iteration-count:1!important;animation-fill-mode:forwards!important;transition:none!important}';
	next.head.append(still);
	for (const name of root.getAttributeNames()) root.removeAttribute(name);
	for (const { name, value } of next.documentElement.attributes) root.setAttribute(name, value);
	document.head.replaceWith(document.adoptNode(next.head)); document.body.replaceWith(document.adoptNode(next.body));
	root.scrollTop = top;
	return !!document.body.innerText.trim() || !!document.body.querySelector('img,svg *,video,input,button,hr');
})(${JSON.stringify(html)})`;
