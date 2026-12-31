import { marked } from 'marked';
import { toast } from 'sonner';

import { sessionApi } from '@/api/session';
import i18n, { formatLocale } from '@/i18n';
import {
	buildConversationHtml,
	buildConversationMarkdown,
	exportFileBase,
	type ExportAsset,
	type ExportLabels,
	type ExportMessage,
	redactSecrets,
} from '@/lib/conversationExport';
import { reportTitle } from '@/lib/research';

export type ConversationExportFormat = 'markdown' | 'pdf';

type ExportPayload =
	| { format: 'markdown'; fileBase: string; markdown: string; assets: ExportAsset[] }
	| { format: 'pdf'; fileBase: string; html: string; dark: boolean }
	| { format: 'word'; fileBase: string; markdown: string };

type ExportBridge = { exportConversation?: (payload: ExportPayload) => Promise<{ status: string; name?: string }> };

const bridge = () => (window as unknown as { toraWindow?: ExportBridge }).toraWindow;

/** Whether this build can save a PDF (desktop shell only). */
export const canExportPdf = () => typeof bridge()?.exportConversation === 'function';

function labels(): ExportLabels {
	const t = i18n.t.bind(i18n);
	return {
		user: t('conversationExport.user'),
		assistant: t('conversationExport.assistant'),
		toolCall: t('conversationExport.toolCall'),
		toolResult: t('conversationExport.toolResult'),
		toolFailed: t('conversationExport.toolFailed'),
		exportedAt: t('conversationExport.exportedAt'),
		image: t('conversationExport.image'),
		truncated: t('conversationExport.truncated'),
	};
}

function downloadInBrowser(fileName: string, text: string) {
	const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
	const link = Object.assign(document.createElement('a'), { href: url, download: fileName });
	link.click();
	window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Exports one conversation: fetches its messages, builds the file and hands
 * it to the desktop save dialog. Toasts the outcome; never throws.
 */
export async function exportConversation(options: { sessionId: string; agentId: string; title: string; format: ConversationExportFormat }) {
	const t = i18n.t.bind(i18n);
	const fileBase = exportFileBase(options.title, t('conversationExport.fallbackName'));
	const locale = formatLocale(i18n.language || 'en');
	try {
		const { messages } = await sessionApi.messages(options.sessionId, options.agentId);
		const list = messages as unknown as ExportMessage[];
		const desktop = bridge()?.exportConversation;
		let result: { status: string; name?: string };
		if (options.format === 'pdf') {
			if (!desktop) return;
			const dark = document.documentElement.classList.contains('dark');
			const html = buildConversationHtml(list, {
				title: options.title,
				labels: labels(),
				locale,
				theme: dark ? 'dark' : 'light',
				renderMarkdown: text => marked.parse(text, { async: false, gfm: true, breaks: false }) as string,
			});
			result = await desktop({ format: 'pdf', fileBase, html, dark });
		} else if (desktop) {
			const { markdown, assets } = buildConversationMarkdown(list, { title: options.title, labels: labels(), locale, images: 'relative', assetDir: 'assets' });
			result = await desktop({ format: 'markdown', fileBase, markdown, assets });
		} else {
			const { markdown } = buildConversationMarkdown(list, { title: options.title, labels: labels(), locale, images: 'inline' });
			downloadInBrowser(`${fileBase}.md`, markdown);
			result = { status: 'saved', name: `${fileBase}.md` };
		}
		if (result.status === 'saved') toast.success(t('conversationExport.saved', { name: result.name ?? fileBase }));
		else if (result.status !== 'canceled') toast.error(t('conversationExport.failed'));
	} catch {
		toast.error(t('conversationExport.failed'));
	}
}

/** Saves one research report as a Word document. Toasts the outcome; never throws. */
export async function saveReport(text: string) {
	const t = i18n.t.bind(i18n);
	try {
		const result = await bridge()?.exportConversation?.({
			format: 'word', fileBase: exportFileBase(reportTitle(text), t('research.fallbackName')), markdown: redactSecrets(text),
		});
		if (result?.status === 'saved') toast.success(t('research.saved', { name: result.name ?? '' }));
		else if (result?.status !== 'canceled') toast.error(t('research.saveFailed'));
	} catch {
		toast.error(t('research.saveFailed'));
	}
}
