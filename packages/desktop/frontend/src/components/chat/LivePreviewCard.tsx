import { AppWindow, Globe, LoaderCircle, Shapes, Workflow } from 'lucide-react';

import { useBuiltinBrowserPreview } from '@/components/chat/WebPreviewCard';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n/useI18n';
import { useConversationIds } from '@/lib/conversationScope';
import type { PreviewItem, PreviewKind } from '@/lib/livePreview';
import { requestPanel } from '@/lib/openPanel';
import { useWorkspaceMode } from '@/lib/workspaceMode';

const PREVIEW_ICON: Record<PreviewKind, typeof Globe> = { html: AppWindow, svg: Shapes, mermaid: Workflow, site: Globe };

function PreviewRow({ item }: { item: PreviewItem }) {
	const { t } = useTranslation();
	const Icon = PREVIEW_ICON[item.kind];
	const mode = useWorkspaceMode();
	const browser = useBuiltinBrowserPreview(item.messageId);
	const kind = t(`livePreview.kind.${item.kind}`);
	return (
		<div data-live-preview={item.kind} className="flex items-center gap-3 p-3">
			<Icon className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
			<div className="min-w-0 flex-1">
				<p className="truncate font-medium" title={item.entry}>{item.title || kind}</p>
				{item.live ? <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><LoaderCircle className="size-3 animate-spin" aria-hidden="true" />{t('livePreview.writing')}</p>
					: browser.error ? <p role="alert" className="text-xs text-destructive">{browser.error}</p>
						: item.title ? <p className="truncate text-xs text-muted-foreground">{kind}</p> : null}
			</div>
			{/* The built-in browser can point at parts of the page; it exists only in Corvo. */}
			{item.kind === 'site' && mode === 'corvo' && browser.available && (
				<Button variant="ghost" size="sm" disabled={browser.pending} onClick={() => void browser.open()}>{t(browser.pending ? 'webPreview.loading' : 'livePreview.browser')}</Button>
			)}
			<Button variant="secondary" size="sm" onClick={() => requestPanel('preview', { preview: item.id })}>{t('livePreview.open')}</Button>
		</div>
	);
}

/** Pages and charts from this reply, each with a way to run it beside the conversation. */
export function LivePreviewCard({ items }: { items: PreviewItem[] }) {
	const { sessionId } = useConversationIds();
	if (!sessionId) return null;
	return (
		<div data-live-previews className="mt-2 w-full divide-y divide-border overflow-hidden rounded-rect border border-border bg-muted/40 text-sm">
			{items.map(item => <PreviewRow key={item.id} item={item} />)}
		</div>
	);
}
