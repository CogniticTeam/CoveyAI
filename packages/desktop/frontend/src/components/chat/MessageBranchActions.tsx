/** Edit, ask again, branch, and moving between the answers to one question. */
import { ChevronLeft, ChevronRight, GitBranch, Pencil, RotateCcw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Marker, MarkerContent } from '@/components/ui/marker';
import type { MessageBranches } from '@/hooks/useMessageBranches';
import { useTranslation } from '@/i18n/useI18n';
import { maskTitle } from '@/lib/secretScope';

export interface MessageAction {
	key: 'edit' | 'regenerate' | 'branch';
	label: string;
	disabled: boolean;
	run: () => void;
}

const ICONS = { edit: Pencil, regenerate: RotateCcw, branch: GitBranch };

export function ActionIcon({ action, className }: { action: MessageAction['key']; className?: string }) {
	const Icon = ICONS[action];
	return <Icon className={className} />;
}

/** The same small buttons as copy and delete, so they show on hover and on keyboard focus. */
export function MessageActionButtons({ actions }: { actions: MessageAction[] }) {
	return actions.map(action => (
		<Button key={action.key} variant="ghost" size="icon-xs" className="text-muted-foreground" data-message-action={action.key}
			tooltip={action.label} aria-label={action.label} disabled={action.disabled} onClick={action.run}>
			<ActionIcon action={action.key} />
		</Button>
	));
}

/** "‹ 2/3 ›". Always visible, so an earlier answer is never hidden behind a hover. */
export function AnswerSwitcher({ index, total, continuedFrom, disabled, onShow }: {
	index: number; total: number;
	/** Set while looking at an answer the conversation did not go on from. */
	continuedFrom?: number;
	disabled: boolean; onShow: (index: number) => void;
}) {
	const { t } = useTranslation();
	const step = (to: number, label: string, icon: React.ReactNode) => (
		<Button variant="ghost" size="icon-xs" className="text-muted-foreground" tooltip={label} aria-label={label}
			disabled={disabled || to < 0 || to >= total} onClick={() => onShow(to)}>{icon}</Button>
	);
	return (
		<span className="inline-flex items-center font-sans" dir="ltr" data-answer-switcher role="group" onPointerDown={event => event.stopPropagation()}>
			{step(index - 1, t('messageBubble.branch.previous'), <ChevronLeft />)}
			<span className="text-xs tabular-nums text-muted-foreground" aria-live="polite" aria-label={t('messageBubble.branch.position', { index: index + 1, total })}>{index + 1}/{total}</span>
			{step(index + 1, t('messageBubble.branch.next'), <ChevronRight />)}
			{continuedFrom !== undefined && (
				<span className="ms-1 text-xs text-muted-foreground">{t('messageBubble.branch.continuedFrom', { index: continuedFrom + 1 })}</span>
			)}
		</span>
	);
}

/** Replaces the user's bubble while they rewrite it. Attachments stay above and are sent again. */
export function MessageEditor({ initial, hasAttachments, changed, disabled, onCancel, onSend }: {
	initial: string; hasAttachments: boolean; changed: boolean; disabled: boolean;
	onCancel: () => void; onSend: (text: string) => Promise<boolean>;
}) {
	const { t } = useTranslation();
	const [text, setText] = useState(initial);
	const [sending, setSending] = useState(false);
	const field = useRef<HTMLTextAreaElement>(null);
	const composedAt = useRef(-Infinity);
	useEffect(() => {
		// After the context menu has given focus back.
		const timer = setTimeout(() => {
			const input = field.current;
			input?.focus();
			input?.setSelectionRange(input.value.length, input.value.length);
			input?.closest('[data-message-editor]')?.scrollIntoView({ block: 'nearest' });
		}, 0);
		return () => clearTimeout(timer);
	}, []);
	const ready = !disabled && !sending && (!!text.trim() || hasAttachments);
	const send = async () => {
		if (!ready) return;
		setSending(true);
		if (!await onSend(text.trim())) setSending(false);
	};
	return (
		<div data-message-editor className="flex w-full flex-col gap-2 rounded-[18px] bg-[var(--bubble-user)] p-2.5">
			<textarea ref={field} value={text} readOnly={sending} aria-label={t('messageBubble.branch.editLabel')}
				className="max-h-[40vh] min-h-12 w-full resize-none bg-transparent px-1.5 pt-1 text-[length:inherit] leading-relaxed outline-none [field-sizing:content]"
				onChange={event => setText(event.target.value)}
				onCompositionEnd={() => { composedAt.current = performance.now(); }}
				onKeyDown={event => {
					// Enter and Escape belong to the input method while it is composing.
					if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || performance.now() - composedAt.current < 80) return;
					if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (!sending) onCancel(); }
					if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send(); }
				}} />
			<div className="flex flex-wrap items-center justify-end gap-2">
				<p className="min-w-40 flex-1 px-1.5 text-xs text-muted-foreground">
					{t('messageBubble.branch.editNote')}{changed && t('messageBubble.branch.changesKept')}
				</p>
				<Button size="sm" variant="ghost" disabled={sending} onClick={onCancel}>{t('common.cancel')}</Button>
				<Button size="sm" disabled={!ready} onClick={() => void send()}>{t('messageBubble.branch.send')}</Button>
			</div>
		</div>
	);
}

/** Asked only when the answer being replaced has already worked on files or other apps. */
export function RegenerateDialog({ open, elsewhere, onClose, onConfirm }: { open: boolean; elsewhere: boolean; onClose: () => void; onConfirm: () => void }) {
	const { t } = useTranslation();
	return (
		<Dialog open={open} onOpenChange={next => { if (!next) onClose(); }}>
			<DialogContent className="sm:max-w-md" data-testid="regenerate-dialog">
				<DialogHeader>
					<DialogTitle>{t('messageBubble.branch.confirmTitle')}</DialogTitle>
					<DialogDescription>{t(elsewhere ? 'messageBubble.branch.confirmElsewhere' : 'messageBubble.branch.confirmHere')}</DialogDescription>
				</DialogHeader>
				<DialogFooter>
					<Button variant="outline" onClick={onClose}>{t('common.cancel')}</Button>
					<Button onClick={onConfirm}>{t('messageBubble.branch.regenerate')}</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

/** Where this conversation left the one it came from. */
export function BranchMarker({ origin }: { origin: NonNullable<MessageBranches['origin']> }) {
	const { t } = useTranslation();
	return (
		<Marker variant="separator" className="text-xs" data-branch-marker>
			<MarkerContent className="max-w-[80%]">
				{origin.open ? (
					<button type="button" onClick={origin.open} className="max-w-full truncate rounded-sm align-bottom underline-offset-3 hover:text-foreground hover:underline focus-visible:text-foreground focus-visible:underline">
						{t('messageBubble.branch.from', { name: maskTitle(origin.name || t('chat.newConversation')) })}
					</button>
				) : t('messageBubble.branch.fromDeleted')}
				{origin.kept_changes && <span className="block">{t('messageBubble.branch.changesKept')}</span>}
			</MarkerContent>
		</Marker>
	);
}
