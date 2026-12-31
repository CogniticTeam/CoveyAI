import { getContentBlocks, type ContentBlock, type TextBlock } from '@agentscope-ai/agentscope/message';
import { ArrowUp, ArrowUpRight, Camera, FileText, Loader2, SquarePen, TextSelect, X } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';

import { quickAskBridge, type QuickAskPermission, type QuickAskStatus } from './bridge';
import { useQuickAskModel } from './useQuickAskModel';
import { ASMessageBubble, AssistantThinkingMessage, runStage } from '@/components/chat/ASMessageBubble';
import { ImageAttachmentTile } from '@/components/chat/ImageAttachmentTile';
import { useChatAutoScroll } from '@/components/chat/useChatAutoScroll';
import { Button } from '@/components/ui/button';
import { useAgents } from '@/hooks/useAgents';
import { useMessages } from '@/hooks/useMessages';
import { useTranslation } from '@/i18n/useI18n';
import { attachmentName, processChatAttachment } from '@/lib/chatFileAttachments';
import { lastUserIndex } from '@/lib/messageTurns';
import { OPEN_PANEL_EVENT } from '@/lib/openPanel';
import { plainError } from '@/lib/plainError';
import { useAgeHeld, useRegionClosed } from '@/lib/regionAccess';
import { ReplyFeedbackScope } from '@/lib/replyFeedbackScope';
import { cn } from '@/lib/utils';
import { defaultPermissionFor } from '@/lib/workspaceMode';
import { getToken } from '@/utils/authStore';
import { syncBuiltinModelAuth } from '@/utils/modelSync';

// Only a task that stops to ask needs these.
const ConfirmCard = lazy(async () => ({ default: (await import('@/components/chat/ConfirmCard')).ConfirmCard }));
const QuestionPanel = lazy(async () => ({ default: (await import('@/components/chat/QuestionPanel')).QuestionPanel }));

const MAX_ATTACHMENTS = 4;
/** The window has no room for the rating form; replies are rated in the main window. */
const NO_FEEDBACK = { conversationId: '', model: '' };

interface Attachment { id: string; name: string; image?: string; block?: ContentBlock }
interface Hint { text: string; permission?: QuickAskPermission }

const readDataUrl = (file: File) => new Promise<string>((resolve, reject) => {
	const reader = new FileReader();
	reader.onload = () => resolve(String(reader.result));
	reader.onerror = () => reject(reader.error);
	reader.readAsDataURL(file);
});

/**
 * The quick ask window: the question on top, the answer below it. It shows the latest question and its answer; the whole
 * conversation is an ordinary one of Covey mode, and the main window goes on with it.
 */
export function QuickAsk() {
	const { t } = useTranslation();
	const bridge = quickAskBridge();
	const regionClosed = useRegionClosed(), ageHeld = useAgeHeld();
	const [status, setStatus] = useState<QuickAskStatus | null>(null);
	const [online, setOnline] = useState(() => navigator.onLine);
	const { agents, refetch: refetchAgents } = useAgents();
	const agent = agents.find(item => item.id === localStorage.getItem('chat_last_agent')) ?? agents[0];
	const agentId = agent?.id ?? null;
	const picked = useQuickAskModel(agent, online);

	const [sessionId, setSessionId] = useState<string | null>(null);
	const [draft, setDraft] = useState('');
	const [attachments, setAttachments] = useState<Attachment[]>([]);
	const [hint, setHint] = useState<Hint | null>(null);
	const [soon, setSoon] = useState(false);
	const [reading, setReading] = useState<'selection' | 'screenshot' | null>(null);

	const { msgs, phase, run, error, send, interrupt, onUserConfirm, userQuestion, answerQuestion } = useMessages(agentId, sessionId, {
		viewMode: 'tocode',
		onSessionCreated: setSessionId,
		beforeSend: async () => {
			if (!picked.official) return;
			if (!getToken()) throw new Error(t('modelSection.errors.loginRequired'));
			await syncBuiltinModelAuth();
		},
		newSessionExtras: () => ({
			...(picked.model ? { chat_model_config: picked.model } : {}),
			permission_mode: defaultPermissionFor('covey') as 'auto',
			workspace_mode: 'covey' as const,
		}),
	});
	const running = phase !== 'idle';

	// ---------- the window ----------
	const field = useRef<HTMLTextAreaElement>(null);
	const head = useRef<HTMLDivElement>(null);
	const { viewportRef, contentRef, onScroll, onWheel, onKeyDown, onPointerDown, resume } = useChatAutoScroll(msgs.length > 0);
	const body = useRef<HTMLDivElement>(null);
	const refetchModels = useRef(picked.refetch);
	useEffect(() => { refetchModels.current = picked.refetch; });

	const check = useCallback(async () => {
		const next = await bridge.check();
		if (next) setStatus(next);
	}, [bridge]);
	const newQuestion = useCallback(() => {
		setSessionId(null);
		setDraft('');
		setAttachments([]);
		setHint(null);
		field.current?.focus();
	}, []);
	useEffect(() => {
		void check();
		const offShown = bridge.onShown(() => {
			field.current?.focus();
			setHint(null);
			setOnline(navigator.onLine);
			void check();
			void refetchAgents();
			refetchModels.current();
		});
		const offNew = bridge.onNew(newQuestion);
		return () => { offShown(); offNew(); };
	}, [bridge, check, newQuestion, refetchAgents]);
	useEffect(() => {
		const changed = () => { setOnline(navigator.onLine); if (navigator.onLine) { void check(); refetchModels.current(); } };
		window.addEventListener('online', changed);
		window.addEventListener('offline', changed);
		return () => { window.removeEventListener('online', changed); window.removeEventListener('offline', changed); };
	}, [check]);
	useEffect(() => { bridge.report({ sessionId, busy: running }); }, [bridge, sessionId, running]);

	// The window is as tall as what it holds; the main process keeps it on the screen.
	useLayoutEffect(() => {
		const measure = () => bridge.resize((head.current?.offsetHeight ?? 0) + (body.current?.offsetHeight ?? 0));
		const observer = new ResizeObserver(measure);
		if (head.current) observer.observe(head.current);
		if (body.current) observer.observe(body.current);
		measure();
		return () => observer.disconnect();
	}, [bridge]);
	useEffect(() => {
		field.current?.focus();
		bridge.ready();
	}, [bridge]);

	const openCovey = useCallback(() => bridge.openCovey(sessionId && agentId ? { sessionId, agentId } : undefined), [bridge, sessionId, agentId]);
	// Side panels belong to the main window.
	useEffect(() => {
		window.addEventListener(OPEN_PANEL_EVENT, openCovey);
		return () => window.removeEventListener(OPEN_PANEL_EVENT, openCovey);
	}, [openCovey]);

	// ---------- the question ----------
	// The Enter that picks a candidate in an input method is not the Enter that sends, whatever order its events come in.
	const composing = useRef(false);
	const composedAt = useRef(-Infinity);
	const inputMethodKey = (event: { isComposing: boolean; keyCode: number; key: string }) =>
		composing.current || event.isComposing || event.keyCode === 229 || (['Enter', 'Escape'].includes(event.key) && performance.now() - composedAt.current < 80);
	useEffect(() => {
		const onKey = (event: globalThis.KeyboardEvent) => {
			if (event.key !== 'Escape' || event.defaultPrevented || inputMethodKey(event)) return;
			event.preventDefault();
			bridge.hide();
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	}, [bridge]);

	const notReady = regionClosed ? t('regionNotice.title') : ageHeld ? t('reminder.onHold')
		: status?.status === 'signed-out' ? t('quickAsk.signedOut')
			: status?.status === 'offline' ? t('quickAsk.offline')
				: status?.status === 'blocked' ? plainError(status.reason)
					: null;
	const blocked = notReady ?? picked.blocked;
	const loadingAttachment = attachments.some(item => !item.block);
	const canAsk = !running && !blocked && (!!draft.trim() || attachments.length > 0);
	const prepared = status?.status === 'ready' && !!agentId && !picked.loading && !!picked.model && !loadingAttachment;

	const ask = () => {
		setSoon(false);
		const now = new Date().toISOString(), text = draft.trim();
		const blocks = attachments.flatMap(item => item.block ? [item.block] : []);
		if (text) blocks.push({ id: crypto.randomUUID(), type: 'text', text, created_at: now, finished_at: now } as TextBlock);
		setDraft('');
		setAttachments([]);
		setHint(null);
		resume();
		void send(blocks);
	};
	// Typed and sent before the model is known or an attachment is read: it goes as soon as that is done.
	const submit = () => {
		if (!canAsk) return;
		if (prepared) ask(); else setSoon(true);
	};
	const askNow = useRef(ask);
	useEffect(() => { askNow.current = ask; });
	useEffect(() => {
		if (!soon) return;
		if (!canAsk) setSoon(false);
		else if (prepared) askNow.current();
	}, [soon, canAsk, prepared]);
	const onFieldKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
		if (event.key !== 'Enter' || event.shiftKey) return;
		if (inputMethodKey(event.nativeEvent)) { if (!composing.current && !event.nativeEvent.isComposing) event.preventDefault(); return; }
		event.preventDefault();
		submit();
	};

	const { acceptsImages } = picked;
	const attach = useCallback(async (file: File, name: string) => {
		const id = crypto.randomUUID();
		const image = file.type.startsWith('image/') ? await readDataUrl(file).catch(() => undefined) : undefined;
		setAttachments(current => [...current, { id, name, image }]);
		try {
			const block = await processChatAttachment(file, { acceptsImages, name });
			setAttachments(current => current.map(item => item.id === id ? { ...item, block } : item));
		} catch (reason) {
			setAttachments(current => current.filter(item => item.id !== id));
			setHint({ text: t('attachments.failed', { name, reason: reason instanceof Error ? reason.message : String(reason) }) });
		}
	}, [acceptsImages, t]);

	const askPermission = (id: QuickAskPermission) => setHint({
		text: t('quickAsk.permission', { permission: t(`permissions.items.${id}.title`), app: 'Covey Computer Use' }), permission: id,
	});
	const addSelection = async () => {
		setHint(null);
		setReading('selection');
		const result = await bridge.selection().catch(() => null);
		setReading(null);
		field.current?.focus();
		if (result?.status === 'ok') {
			const name = result.app ? `${t('quickAsk.selection')} · ${result.app}` : t('quickAsk.selection');
			void attach(new File([result.text], `${name}.txt`, { type: 'text/plain' }), name);
		} else if (result?.status === 'permission') askPermission('accessibility');
		else setHint({ text: t(result?.status === 'none' ? 'quickAsk.selectionNone' : 'quickAsk.failed') });
	};
	const addScreenshot = async () => {
		setHint(null);
		setReading('screenshot');
		const result = await bridge.screenshot().catch(() => null);
		setReading(null);
		field.current?.focus();
		if (result?.status === 'ok') {
			const bytes = Uint8Array.from(atob(result.data), char => char.charCodeAt(0));
			const file = new File([bytes], 'image.png', { type: result.mediaType });
			void attach(file, attachmentName(file));
		} else if (result?.status === 'permission') askPermission('screen');
		else setHint({ text: t('quickAsk.failed') });
	};
	const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
		const files = [...event.clipboardData.files].slice(0, MAX_ATTACHMENTS - attachments.length);
		if (!event.clipboardData.files.length) return;
		event.preventDefault();
		files.forEach((file, index) => void attach(file, attachmentName(file, index)));
	};
	const full = attachments.length >= MAX_ATTACHMENTS;

	// ---------- the answer ----------
	const shown = useMemo(() => {
		const from = lastUserIndex(msgs, msgs.length - 1);
		return msgs.slice(Math.max(0, from)).filter(message => message.role !== 'system');
	}, [msgs]);
	const reply = shown.at(-1)?.role === 'assistant' ? shown.at(-1) : undefined;
	const waiting = running && !reply?.content.length;
	const toConfirm = reply ? getContentBlocks(reply, 'tool_call').find(call => call.state === 'asking') : undefined;
	const needed = useRef(false);
	useEffect(() => {
		// Asking uses the allowance, so what can be asked next may have changed.
		if (needed.current && !running) refetchModels.current();
		needed.current = running;
	}, [running]);

	const line: { text: string; tone: 'plain' | 'error'; action?: { label: string; run: () => void } } | null =
		hint ? { text: hint.text, tone: 'plain', ...(hint.permission ? { action: { label: t('computerAccess.open'), run: () => bridge.openPermission(hint.permission!) } } : {}) }
			: !running && blocked ? { text: blocked, tone: 'plain', action: { label: t('quickAsk.open'), run: () => bridge.openCovey() } }
				: !running && error ? { text: plainError(error.message, 'model'), tone: 'error' }
					: !running && picked.note ? { text: picked.note, tone: 'plain' } : null;

	return (
		<div className="flex h-screen flex-col bg-card text-foreground">
			<div ref={head} className="app-drag shrink-0">
				{attachments.length > 0 && (
					<div className="flex flex-wrap items-center gap-2 px-4 pt-3.5">
						{attachments.map(item => {
							const remove = () => setAttachments(current => current.filter(other => other.id !== item.id));
							return item.image ? <ImageAttachmentTile key={item.id} src={item.image} loading={!item.block} onRemove={remove} /> : (
								<span key={item.id} data-quick-ask-file className="flex h-8 max-w-72 items-center gap-1.5 rounded-lg bg-muted ps-2.5 pe-1 text-[13px]">
									{item.block ? <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden /> : <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" aria-hidden />}
									<span className="truncate">{item.name}</span>
									<Button type="button" variant="ghost" size="icon-xs" aria-label={t('textInput.removeSkill', { name: item.name })} onClick={remove}><X /></Button>
								</span>
							);
						})}
					</div>
				)}
				<div className="flex items-end gap-3 px-4 pt-3.5">
					<textarea
						ref={field}
						rows={1}
						autoFocus
						value={draft}
						data-quick-ask-input
						spellCheck={false}
						aria-label={t('quickAsk.placeholder')}
						placeholder={t('quickAsk.placeholder')}
						onChange={event => { setDraft(event.target.value); setSoon(false); }}
						onKeyDown={onFieldKey}
						onPaste={onPaste}
						onCompositionStart={() => { composing.current = true; }}
						onCompositionEnd={() => { composing.current = false; composedAt.current = performance.now(); }}
						onKeyUp={event => { if (event.key === 'Enter') composedAt.current = -Infinity; }}
						className="block max-h-40 min-h-[30px] w-full flex-1 resize-none overflow-y-auto border-0 bg-transparent text-[17px] leading-[30px] outline-none [field-sizing:content] placeholder:text-muted-foreground"
					/>
					{running ? (
						<Button type="button" size="icon-lg" disabled={phase === 'interrupting'} onClick={() => void interrupt()}
							aria-label={t(phase === 'interrupting' ? 'textInput.stopping' : 'textInput.stop')} title={t('textInput.stop')}
							className="size-[30px] shrink-0 rounded-full border-0 bg-foreground text-background hover:bg-foreground/90">
							<span className="block size-3 rounded-[3px] bg-current" aria-hidden />
						</Button>
					) : (
						<Button type="button" size="icon-lg" disabled={!canAsk || soon} onClick={submit} aria-label={t('textInput.send')} title={t('textInput.send')}
							className="btn-brand size-[30px] shrink-0 rounded-full border-0">
							{soon ? <Loader2 className="size-4 animate-spin" /> : <ArrowUp className="size-4" />}
						</Button>
					)}
				</div>
				<div data-quick-ask-actions className="flex h-11 items-center gap-1 ps-2.5 pe-4 text-[13px] text-muted-foreground">
					{bridge.offers.selection && (
						<Button type="button" variant="ghost" size="sm" disabled={full || !!reading} className="font-normal text-muted-foreground" onClick={() => void addSelection()}>
							{reading === 'selection' ? <Loader2 className="animate-spin" /> : <TextSelect />}{t('quickAsk.selection')}
						</Button>
					)}
					{bridge.offers.screenshot && (
						<Button type="button" variant="ghost" size="sm" disabled={full || !!reading} className="font-normal text-muted-foreground" onClick={() => void addScreenshot()}>
							{reading === 'screenshot' ? <Loader2 className="animate-spin" /> : <Camera />}{t('quickAsk.screenshot')}
						</Button>
					)}
					<span className="min-w-2 flex-1 self-stretch" />
					{sessionId ? <>
						<Button type="button" variant="ghost" size="sm" className="font-normal text-muted-foreground" onClick={newQuestion}><SquarePen />{t('quickAsk.new')}</Button>
						<Button type="button" variant="ghost" size="sm" className="-me-2 font-normal text-foreground" onClick={openCovey}>{t('quickAsk.continue')}<ArrowUpRight /></Button>
					</> : picked.model && <span className="max-w-56 truncate" data-quick-ask-model>{picked.label}</span>}
				</div>
				{line && (
					<div role={line.tone === 'error' ? 'alert' : 'status'} data-quick-ask-line className="flex items-start gap-3 border-t border-border px-4 py-2.5 text-[13px] leading-5">
						<span className={cn('min-w-0 flex-1 py-1 [overflow-wrap:anywhere]', line.tone === 'error' ? 'text-destructive' : 'text-muted-foreground')}>{line.text}</span>
						{line.action && <Button type="button" variant="secondary" size="sm" onClick={line.action.run}>{line.action.label}</Button>}
					</div>
				)}
			</div>
			<div ref={viewportRef} onScroll={onScroll} onWheel={onWheel} onKeyDown={onKeyDown} onPointerDown={onPointerDown}
				className={cn('min-h-0 flex-1 overflow-y-auto overscroll-contain', shown.length > 0 && 'border-t border-border')}>
				<div ref={node => { body.current = node; contentRef.current = node; }}>
					{shown.length > 0 && (
						<div className="quick-ask-answer px-4 pt-4 pb-3">
							<ReplyFeedbackScope.Provider value={NO_FEEDBACK}>
								{shown.map((message, index) => (
									<ASMessageBubble key={message.id} message={message} skillLibrary={[]} onUserConfirm={onUserConfirm}
										isGenerating={running && message === reply} showThinking={waiting && message === reply}
										stage={running && index === shown.length - 1 && message === reply ? runStage(run) : undefined} />
								))}
								{waiting && !reply && <AssistantThinkingMessage />}
							</ReplyFeedbackScope.Provider>
							<Suspense fallback={null}>
								{toConfirm && reply ? (
									<ConfirmCard key={toConfirm.id} toolCall={toConfirm} onUserConfirm={(confirm, rules, feedback) => onUserConfirm(toConfirm, confirm, reply.id, rules, feedback)} />
								) : userQuestion && (
									<QuestionPanel key={userQuestion.ask_id} entry={userQuestion}
										onSubmit={(answers, note) => answerQuestion(userQuestion, { answers, note })}
										onCancel={() => answerQuestion(userQuestion, { answers: [], cancelled: true })} />
								)}
							</Suspense>
						</div>
					)}
				</div>
			</div>
		</div>
	);
}
