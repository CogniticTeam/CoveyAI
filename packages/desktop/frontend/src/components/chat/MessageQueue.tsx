import type { ContentBlock } from '@agentscope-ai/agentscope/message';
import { motion, Reorder, useDragControls } from 'framer-motion';
import { ArrowUp, CornerDownRight, FileText, GripVertical, Pause, Pencil, Sparkles, Telescope, Trash2, XIcon } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';

import { ImageAttachmentTile } from './ImageAttachmentTile';
import { maskSecrets } from '../../../../../core/src/secret-text.js';
import type { ChatModelConfig } from '@/api';
import type { QueuedMessage } from '@/api/messageQueue';
import { Button } from '@/components/ui/button';
import type { MessageQueueState } from '@/hooks/useMessageQueue';
import { useSecretDraft } from '@/hooks/useSecretDraft';
import { useTranslation } from '@/i18n/useI18n';
import { plainError } from '@/lib/plainError';
import { cn } from '@/lib/utils';

type DataBlock = Extract<ContentBlock, { type: 'data' }>;

const textOf = (item: QueuedMessage) => item.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n');
const filesOf = (item: QueuedMessage) => item.content.filter((block): block is DataBlock => block.type === 'data');
const imageOf = ({ source }: DataBlock) => (source.media_type.startsWith('image/')
	? source.type === 'base64' ? `data:${source.media_type};base64,${source.data}` : source.url
	: undefined);
const sameModel = (a: ChatModelConfig | null, b: ChatModelConfig | null) =>
	!a || !b || (a.credential_id === b.credential_id && a.model === b.model);

interface MessageQueueProps {
	queue: MessageQueueState;
	running: boolean;
	/** The running task takes messages while it works. */
	canSteer?: boolean;
	/** False while the conversation cannot send at all (allowance used up, settings being saved). */
	canSend: boolean;
	/** The composer's model; a message that will use another one says so. */
	currentModel: ChatModelConfig | null;
	modelLabel: (config: ChatModelConfig) => string;
}

/** Messages submitted while a reply runs, right above the composer. */
export function MessageQueue({ queue, running, canSteer = false, canSend, currentModel, modelLabel }: MessageQueueProps) {
	const { t } = useTranslation();
	const { items, update } = queue;
	const [editingId, setEditingId] = useState<string | null>(null);

	// An edit left open by a reload would block the queue for good; only one present at first can be such a leftover.
	const checked = useRef(false);
	useEffect(() => {
		if (checked.current) return;
		checked.current = true;
		for (const item of items) if (item.editing) void update(item.id, { editing: false });
	}, [items, update]);

	const heldReason = items.find((item) => item.held)?.held;
	const ids = items.map((item) => item.id);
	const move = (id: string, step: number) => {
		const from = ids.indexOf(id), to = from + step;
		if (to < 0 || to >= ids.length) return;
		const next = ids.filter((other) => other !== id);
		next.splice(to, 0, id);
		void queue.reorder(next);
	};

	return (
		// The list grows upwards from the composer. As the layout root its rows animate against it, not the page.
		<motion.section layoutRoot data-testid="message-queue" aria-label={t('messageQueue.next', { count: items.length })}
			className="mb-2 overflow-hidden rounded-2xl border border-border bg-card text-sm">
			<header className="flex h-9 items-center gap-1.5 ps-3.5 pe-1.5 text-xs text-muted-foreground">
				{heldReason && <Pause className="size-3.5 shrink-0" aria-hidden />}
				<span role="status" className="min-w-0 flex-1 truncate">
					{heldReason ? t('messageQueue.paused', { reason: t(`messageQueue.reason.${heldReason}`) }) : t('messageQueue.next', { count: items.length })}
				</span>
				{heldReason && (
					<Button type="button" variant="ghost" size="xs" className="text-foreground" disabled={!canSend} onClick={() => void queue.release()}>
						{t('messageQueue.continueAll')}
					</Button>
				)}
			</header>
			<Reorder.Group as="ul" axis="y" layoutScroll values={ids} onReorder={(next) => void queue.reorder(next)}
				className="max-h-56 overflow-y-auto px-1.5 pb-1.5">
				{items.map((item) => (
					<QueueRow
						key={item.id}
						item={item}
						editing={editingId === item.id}
						running={running}
						canSteer={canSteer && !item.research && item.skills.length === 0}
						canSend={canSend}
						movable={items.length > 1}
						model={item.chat_model_config && !sameModel(item.chat_model_config, currentModel) ? modelLabel(item.chat_model_config) : ''}
						onMove={(step) => move(item.id, step)}
						onEdit={async () => { if (await update(item.id, { editing: true })) setEditingId(item.id); }}
						onEditEnd={() => setEditingId((current) => (current === item.id ? null : current))}
						queue={queue}
					/>
				))}
			</Reorder.Group>
		</motion.section>
	);
}

interface QueueRowProps {
	item: QueuedMessage;
	editing: boolean;
	running: boolean;
	canSteer: boolean;
	canSend: boolean;
	movable: boolean;
	model: string;
	onMove: (step: number) => void;
	onEdit: () => void;
	onEditEnd: () => void;
	queue: MessageQueueState;
}

function QueueRow({ item, editing, running, canSteer, canSend, movable, model, onMove, onEdit, onEditEnd, queue }: QueueRowProps) {
	const { t } = useTranslation();
	const controls = useDragControls();
	const text = maskSecrets(textOf(item)).replace(/\s+/g, ' ').trim();
	const files = filesOf(item);

	const moveKey = (event: KeyboardEvent) => {
		if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
		event.preventDefault();
		onMove(event.key === 'ArrowUp' ? -1 : 1);
	};

	return (
		<Reorder.Item as="li" layout="position" value={item.id} dragListener={false} dragControls={controls} data-testid="queued-message" data-held={item.held ?? undefined}
			className="group/queued relative rounded-lg bg-card hover:bg-accent/60">
			{editing ? <QueueEditor item={item} queue={queue} onDone={onEditEnd} /> : (
				<div className={cn('flex min-h-9 items-center gap-2 pe-1', movable ? 'ps-1' : 'ps-2')}>
					{movable && <button type="button" aria-label={t('messageQueue.move')} title={t('messageQueue.moveHint')}
						onPointerDown={(event) => controls.start(event)} onKeyDown={moveKey}
						className="flex size-6 shrink-0 cursor-grab touch-none items-center justify-center rounded-md text-muted-foreground/60 hover:text-foreground active:cursor-grabbing">
						<GripVertical className="size-3.5" />
					</button>}
					{files.map((file) => (imageOf(file) !== undefined && !('extracted' in file)
						? <ImageAttachmentTile key={file.id} src={imageOf(file)} className="size-6 rounded-md" />
						: <span key={file.id} className="flex max-w-32 shrink-0 items-center gap-1 text-xs text-muted-foreground"><FileText className="size-3.5 shrink-0" /><span className="truncate">{file.name}</span></span>
					))}
					<span className="min-w-0 flex-1">
						<span className={cn('block truncate', (item.held || !text) && 'text-muted-foreground')}>{text || t('messageQueue.attachmentsOnly')}</span>
						{item.error && <span className="block truncate pb-1 text-xs text-destructive" title={plainError(item.error, 'model')}>{plainError(item.error, 'model')}</span>}
					</span>
					{item.research && (
						<span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground"><Telescope className="size-3 shrink-0" />{t('research.title')}</span>
					)}
					{item.skills.length > 0 && (
						<span className="flex max-w-32 shrink-0 items-center gap-1 text-xs text-muted-foreground">
							<Sparkles className="size-3 shrink-0" /><span className="truncate">{item.skills.map((skill) => skill.display_name || skill.name).join(', ')}</span>
						</span>
					)}
					{model && <span className="max-w-36 shrink-0 truncate text-xs text-muted-foreground">{model}</span>}
					<span className="flex shrink-0 items-center text-muted-foreground">
						{canSteer && (
							<Button type="button" variant="ghost" size="icon-xs" data-testid="queue-steer" tooltip={t('messageQueue.steer')}
								aria-label={t('messageQueue.steer')} onClick={() => void queue.steer(item.id)}><CornerDownRight /></Button>
						)}
						{item.held && (
							<Button type="button" variant="ghost" size="icon-xs" disabled={!canSend} tooltip={t(running ? 'messageQueue.sendNext' : 'messageQueue.sendNow')}
								aria-label={t(running ? 'messageQueue.sendNext' : 'messageQueue.sendNow')} onClick={() => void queue.release(item.id)}><ArrowUp /></Button>
						)}
						<Button type="button" variant="ghost" size="icon-xs" tooltip={t('messageQueue.edit')} aria-label={t('messageQueue.edit')} onClick={onEdit}><Pencil /></Button>
						<Button type="button" variant="ghost" size="icon-xs" tooltip={t('common.delete')} aria-label={t('common.delete')} onClick={() => void queue.remove(item.id)}><Trash2 /></Button>
					</span>
				</div>
			)}
		</Reorder.Item>
	);
}

/** While this is open the service keeps the message, and those behind it, from being sent. */
function QueueEditor({ item, queue, onDone }: { item: QueuedMessage; queue: MessageQueueState; onDone: () => void }) {
	const { t } = useTranslation();
	const [value, setValue] = useState(() => textOf(item));
	const [removed, setRemoved] = useState<string[]>([]);
	const ref = useRef<HTMLTextAreaElement>(null);
	const composing = useRef(false);
	const secret = useSecretDraft({ value, setValue, ref });
	const files = filesOf(item).filter((file) => !removed.includes(file.id));
	const empty = !value.trim() && files.length === 0;

	const closed = useRef(false);
	const finish = (save: boolean) => {
		if (save && empty) return;
		closed.current = true;
		void queue.update(item.id, save ? { text: value, remove_blocks: removed, editing: false } : { editing: false });
		onDone();
	};
	// Leaving the conversation mid-edit keeps what was typed and frees the queue.
	const leave = useRef(finish);
	useEffect(() => { leave.current = (save) => finish(save && !empty); });
	useEffect(() => {
		const field = ref.current;
		field?.focus();
		field?.setSelectionRange(field.value.length, field.value.length);
		closed.current = false;
		return () => { if (!closed.current && !field?.isConnected) leave.current(true); };
	}, []);

	return (
		<div {...secret.scopeProps} className="rounded-lg bg-accent/60 p-2">
			{files.length > 0 && (
				<div className="mb-1.5 flex flex-wrap gap-1.5">
					{files.map((file) => {
						const drop = () => setRemoved((current) => [...current, file.id]);
						return imageOf(file) !== undefined && !('extracted' in file)
							? <ImageAttachmentTile key={file.id} src={imageOf(file)} onRemove={drop} className="size-12" />
							: (
								<span key={file.id} className="flex h-7 max-w-48 items-center gap-1 rounded-md border border-border bg-card ps-2 pe-1 text-xs">
									<FileText className="size-3.5 shrink-0 text-muted-foreground" /><span className="truncate">{file.name}</span>
									<button type="button" aria-label={t('common.delete')} onClick={drop} className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground"><XIcon className="size-3" /></button>
								</span>
							);
					})}
				</div>
			)}
			<textarea
				ref={ref}
				data-testid="queued-message-editor"
				aria-label={t('messageQueue.edit')}
				value={secret.display}
				{...secret.fieldProps}
				onCompositionStart={() => { composing.current = true; secret.fieldProps.onCompositionStart(); }}
				onCompositionEnd={() => { composing.current = false; secret.fieldProps.onCompositionEnd(); }}
				onKeyDown={(event) => {
					if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || secret.handleUndo(event)) return;
					if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(false); }
					else if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); finish(true); }
				}}
				rows={1}
				className="block max-h-32 w-full resize-none bg-transparent px-1 leading-6 outline-none [field-sizing:content]"
			/>
			<div className="mt-1.5 flex justify-end gap-1.5">
				<Button type="button" variant="ghost" size="xs" onClick={() => finish(false)}>{t('common.cancel')}</Button>
				<Button type="button" size="xs" disabled={empty} onClick={() => finish(true)}>{t('messageQueue.save')}</Button>
			</div>
		</div>
	);
}
