/**
 * The row under a finished assistant reply: copy, rate, read aloud, share, and a menu with the rest.
 *
 * Read aloud uses the account's speech service (the same one as iOS) and falls
 * back to the system voice when it is unavailable. Feedback is sent to the
 * account service's `/tochat/feedback`, which expects UUIDs: desktop ids are
 * mapped to stable name-based UUIDs so a later change updates the same record.
 */
import { Loader2, ThumbsDown, ThumbsUp, Trash2 } from 'lucide-react';
import { useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useParams } from 'react-router-dom';
import { toast } from 'sonner';

import { ActionIcon, type MessageAction } from './MessageBranchActions';
import { CopiedIcon, CopyIcon, MoreIcon, RatingIcon, ReadAloudIcon, ShareIcon, StopReadingIcon } from './ReplyIcons';
import { MASK, maskSecrets } from '../../../../../core/src/secret-text.js';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useTranslation } from '@/i18n/useI18n';
import { ReplyFeedbackScope } from '@/lib/replyFeedbackScope';
import { useMaskedText } from '@/lib/secretScope';
import { cn } from '@/lib/utils';
import { copyToClipboard } from '@/utils/common';
import { cloudFetch } from '@/utils/modelSync';

// ---------- Read aloud ----------

type Playback = { id: string; state: 'loading' | 'playing' } | null;
let playback: Playback = null;
let stopCurrent: (() => void) | null = null;
const listeners = new Set<() => void>();
const setPlayback = (next: Playback) => { playback = next; listeners.forEach(listener => listener()); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

function stopReadAloud() {
	stopCurrent?.();
	stopCurrent = null;
	setPlayback(null);
}

/** Markdown read literally sounds wrong ("asterisk asterisk"); keep the words only. */
function speakable(markdown: string): string {
	return markdown
		.replace(/```[\s\S]*?```/g, ' ')
		.replace(/`([^`]*)`/g, '$1')
		.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
		.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
		.replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
		.replace(/[*_~|]+/g, '')
		.replace(/\n{2,}/g, '\n')
		.trim();
}

function speakWithSystemVoice(id: string, text: string) {
	if (!('speechSynthesis' in window)) throw new Error('speech unavailable');
	const utterance = new SpeechSynthesisUtterance(text);
	utterance.lang = /[一-鿿]/.test(text) ? 'zh-CN' : document.documentElement.lang || 'en-US';
	utterance.onend = utterance.onerror = () => { if (playback?.id === id) { stopCurrent = null; setPlayback(null); } };
	stopCurrent = () => window.speechSynthesis.cancel();
	window.speechSynthesis.cancel();
	window.speechSynthesis.speak(utterance);
	setPlayback({ id, state: 'playing' });
}

async function startReadAloud(id: string, markdown: string) {
	stopReadAloud();
	// Never said aloud, whatever the message currently shows.
	const plain = speakable(maskSecrets(markdown, { mask: () => MASK }).replaceAll(MASK, ' '));
	const text = [...plain].slice(0, 10_000).join('');
	if (!text) return;
	const controller = new AbortController();
	stopCurrent = () => controller.abort();
	setPlayback({ id, state: 'loading' });
	try {
		const response = await cloudFetch('/tochat/audio/speech', { method: 'POST', body: JSON.stringify({ text }), signal: controller.signal });
		if (!response.ok) throw new Error(`speech ${response.status}`);
		const url = URL.createObjectURL(await response.blob());
		if (controller.signal.aborted) { URL.revokeObjectURL(url); return; }
		const audio = new Audio(url);
		const finish = () => { URL.revokeObjectURL(url); if (playback?.id === id) { stopCurrent = null; setPlayback(null); } };
		audio.onended = finish;
		audio.onerror = finish;
		stopCurrent = () => { audio.pause(); URL.revokeObjectURL(url); };
		await audio.play();
		setPlayback({ id, state: 'playing' });
	} catch (error) {
		if (controller.signal.aborted) return;
		// The account voice is optional; the system voice keeps the button useful offline.
		try { speakWithSystemVoice(id, text); }
		catch { setPlayback(null); throw error; }
	}
}

/** One place in the row. Its size is the step from icon to icon. */
function ReplyButton({ label, className, ...props }: { label: string } & React.ComponentProps<typeof Button>) {
	return <Button variant="ghost" size="icon-sm" className={cn('text-reply-action', className)} tooltip={label} aria-label={label} {...props} />;
}

/** A menu of the row. After a click the button is not focused again: that would show its focus ring and tooltip. */
function ReplyMenu({ className, children }: { className: string; children: React.ReactNode }) {
	const pointer = useRef(false);
	return (
		<DropdownMenuContent className={cn('w-auto', className)} onPointerDownCapture={() => { pointer.current = true; }} onPointerDownOutside={() => { pointer.current = true; }}
			onCloseAutoFocus={event => { if (pointer.current) event.preventDefault(); pointer.current = false; }}>
			{children}
		</DropdownMenuContent>
	);
}

function CopyReplyButton({ text }: { text: string }) {
	const { t } = useTranslation();
	const [copied, setCopied] = useState(0);
	useEffect(() => {
		if (!copied) return;
		const timer = window.setTimeout(() => setCopied(0), 1600);
		return () => window.clearTimeout(timer);
	}, [copied]);
	return (
		<ReplyButton label={t('messageBubble.copy')} onClick={async () => { if (await copyToClipboard(text)) setCopied(value => value + 1); }}>
			{copied ? <CopiedIcon key={copied} className="motion-safe:animate-[tora-copy-confirm_180ms_ease-out_both]" /> : <CopyIcon />}
		</ReplyButton>
	);
}

function ReadAloudButton({ id, text }: { id: string; text: string }) {
	const { t } = useTranslation();
	const current = useSyncExternalStore(subscribe, () => playback);
	const mine = current?.id === id ? current.state : null;
	useEffect(() => () => { if (playback?.id === id) stopReadAloud(); }, [id]);
	const label = mine ? t('messageBubble.readAloud.stop') : t('messageBubble.readAloud.start');
	return (
		<ReplyButton label={label} className={cn(mine && 'text-foreground')} aria-pressed={!!mine} data-reading={mine ?? undefined}
			onClick={() => {
				if (mine) { stopReadAloud(); return; }
				startReadAloud(id, text).catch(() => toast.error(t('messageBubble.readAloud.failed')));
			}}>
			{mine === 'loading' ? <Loader2 className="animate-spin" /> : mine === 'playing' ? <StopReadingIcon /> : <ReadAloudIcon />}
		</ReplyButton>
	);
}

// ---------- Feedback ----------

const REASONS = ['unsafe', 'inaccurate', 'unhelpful', 'other'] as const;
type Reason = (typeof REASONS)[number];
type Stored = { rating: 1 | -1; version: string };
const STORE_KEY = 'covey_reply_feedback';

function readStore(): Record<string, Stored> {
	try { return JSON.parse(localStorage.getItem(STORE_KEY) || '{}') as Record<string, Stored>; } catch { return {}; }
}
function writeStore(key: string, value: Stored | null) {
	const all = readStore();
	if (value) all[key] = value; else delete all[key];
	const keys = Object.keys(all);
	// Keep the record bounded; old ratings only matter for their own reply.
	for (const extra of keys.slice(0, Math.max(0, keys.length - 2000))) delete all[extra];
	localStorage.setItem(STORE_KEY, JSON.stringify(all));
}

/** Name-based UUID (SHA-256, version 8 layout) so the same input always maps to the same id. */
async function stableUuid(input: string): Promise<string> {
	const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`covey-desktop:${input}`))).slice(0, 16);
	bytes[6] = (bytes[6] & 0x0f) | 0x80;
	bytes[8] = (bytes[8] & 0x3f) | 0x80;
	const hex = [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function sendFeedback(input: { sessionId: string; messageId: string; answer: string; question: string; model: string; rating: -1 | 0 | 1; reasons: Reason[]; comment: string }) {
	// Credentials never leave with a rating. The version is a hash of the answer as written, so changing a rating still updates the same record.
	const clean = (text: string) => maskSecrets(text, { mask: () => MASK });
	const [conversation, message, version] = await Promise.all([
		/^[0-9a-f-]{36}$/i.test(input.sessionId) ? Promise.resolve(input.sessionId.toLowerCase()) : stableUuid(`session:${input.sessionId}`),
		stableUuid(`message:${input.sessionId}:${input.messageId}`),
		stableUuid(`version:${input.answer}`),
	]);
	const response = await cloudFetch('/tochat/feedback', {
		method: 'POST',
		body: JSON.stringify({
			conversation_id: conversation, message_id: message, version_id: version, model_id: input.model.slice(0, 256),
			rating: input.rating, reasons: input.rating === -1 ? input.reasons : [], comment: input.rating === -1 ? clean(input.comment) : '',
			question: [...clean(input.question)].slice(0, 4000).join(''), answer: [...clean(input.answer)].slice(0, 20_000).join(''),
		}),
	});
	if (!response.ok) throw new Error(`feedback ${response.status}`);
	return version;
}

function RatingButton({ messageId, answer, question, model: defaultModel }: { messageId: string; answer: string; question: string; model: string }) {
	const { t } = useTranslation();
	const scope = useContext(ReplyFeedbackScope);
	const { sessionId: routeSession = '' } = useParams();
	const sessionId = scope?.conversationId ?? routeSession;
	const model = scope?.model ?? defaultModel;
	const key = `${sessionId}:${messageId}`;
	const [rating, setRating] = useState<1 | -1 | 0>(() => readStore()[key]?.rating ?? 0);
	const [busy, setBusy] = useState(false);
	const [dialog, setDialog] = useState(false);
	const [reasons, setReasons] = useState<Reason[]>([]);
	const [comment, setComment] = useState('');

	const submit = async (next: 1 | -1 | 0, chosen: Reason[] = [], text = '') => {
		if (!sessionId || busy) return false;
		setBusy(true);
		try {
			const version = await sendFeedback({ sessionId, messageId, answer, question, model, rating: next, reasons: chosen, comment: text.trim() });
			writeStore(key, next ? { rating: next, version } : null);
			setRating(next);
			return true;
		} catch {
			toast.error(t('messageBubble.feedback.failed'));
			return false;
		} finally { setBusy(false); }
	};

	// A scope without a conversation (a web guest) has nowhere to file a rating.
	if (scope && !scope.conversationId) return null;
	const upLabel = t('messageBubble.feedback.good');
	const downLabel = t('messageBubble.feedback.bad');
	return (
		<>
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<ReplyButton label={rating ? `${t('messageBubble.rate')} · ${rating === 1 ? upLabel : downLabel}` : t('messageBubble.rate')} disabled={busy} data-rating={rating || undefined}>
						<RatingIcon rating={rating} />
					</ReplyButton>
				</DropdownMenuTrigger>
				<ReplyMenu className="min-w-36">
					<DropdownMenuCheckboxItem checked={rating === 1} onSelect={() => void submit(rating === 1 ? 0 : 1)}>
						<ThumbsUp strokeWidth={1.5} />{upLabel}
					</DropdownMenuCheckboxItem>
					<DropdownMenuCheckboxItem checked={rating === -1}
						onSelect={() => { if (rating === -1) void submit(0); else { setReasons([]); setComment(''); setDialog(true); } }}>
						<ThumbsDown strokeWidth={1.5} />{downLabel}
					</DropdownMenuCheckboxItem>
				</ReplyMenu>
			</DropdownMenu>
			<Dialog open={dialog} onOpenChange={open => { if (!busy) setDialog(open); }}>
				<DialogContent className="sm:max-w-md" data-testid="reply-feedback-dialog">
					<DialogHeader>
						<DialogTitle>{t('messageBubble.feedback.title')}</DialogTitle>
						<DialogDescription>{t('messageBubble.feedback.description')}</DialogDescription>
					</DialogHeader>
					<form id="reply-feedback" className="space-y-3" onSubmit={async event => {
						event.preventDefault();
						if (await submit(-1, reasons, comment)) { setDialog(false); toast.success(t('messageBubble.feedback.thanks')); }
					}}>
						<div className="flex flex-wrap gap-2" role="group" aria-label={t('messageBubble.feedback.reasons')}>
							{REASONS.map(reason => {
								const on = reasons.includes(reason);
								return (
									<button key={reason} type="button" aria-pressed={on} disabled={busy}
										onClick={() => setReasons(current => on ? current.filter(item => item !== reason) : [...current, reason])}
										className={cn('h-8 rounded-lg border px-3 text-[13px] transition-colors', on ? 'border-foreground/30 bg-accent text-foreground' : 'border-border text-muted-foreground hover:bg-row-hover hover:text-foreground')}>
										{t(`messageBubble.feedback.reason.${reason}`)}
									</button>
								);
							})}
						</div>
						<textarea value={comment} maxLength={2000} disabled={busy} onChange={event => setComment(event.target.value)}
							placeholder={t('messageBubble.feedback.placeholder')} aria-label={t('messageBubble.feedback.placeholder')}
							className="min-h-28 w-full resize-none rounded-xl border border-input bg-background px-3 py-2.5 text-[13px] leading-5 outline-none placeholder:text-muted-foreground focus:border-ring focus:ring-2 focus:ring-ring/20" />
						<p className="text-xs text-muted-foreground">{t('messageBubble.feedback.privacy')}</p>
					</form>
					<DialogFooter>
						<Button type="button" variant="outline" disabled={busy} onClick={() => setDialog(false)}>{t('common.cancel')}</Button>
						<Button type="submit" form="reply-feedback" disabled={busy || (!reasons.length && !comment.trim())}>
							{busy && <Loader2 className="size-4 animate-spin" />}{t('messageBubble.feedback.submit')}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
}

// ---------- Row ----------

export interface ReplyDelete { run: () => void; disabled: boolean }

function MoreMenu({ time, actions, remove }: { time?: string; actions: MessageAction[]; remove?: ReplyDelete }) {
	const { t, i18n } = useTranslation();
	const date = time ? new Date(time) : null;
	const shown = date && !Number.isNaN(date.getTime()) ? date : null;
	if (!actions.length && !remove && !shown) return null;
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<ReplyButton label={t('messageBubble.more')}><MoreIcon /></ReplyButton>
			</DropdownMenuTrigger>
			<ReplyMenu className="min-w-40">
				{shown && <DropdownMenuLabel className="font-normal"><time dateTime={time}>{new Intl.DateTimeFormat(i18n.language, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(shown)}</time></DropdownMenuLabel>}
				{actions.map(action => (
					<DropdownMenuItem key={action.key} data-message-action={action.key} disabled={action.disabled} onSelect={action.run}>
						<ActionIcon action={action.key} />{action.label}
					</DropdownMenuItem>
				))}
				{remove && <>
					{actions.length > 0 && <DropdownMenuSeparator />}
					<DropdownMenuItem variant="destructive" disabled={remove.disabled} onSelect={remove.run}><Trash2 />{t('common.delete')}</DropdownMenuItem>
				</>}
			</ReplyMenu>
		</DropdownMenu>
	);
}

export function ReplyActionBar({ messageId, text, question, rateable, time, actions = [], remove, onShare }: {
	messageId: string; text: string; question: string; rateable: boolean; time?: string; actions?: MessageAction[]; remove?: ReplyDelete;
	/** Shares the whole conversation. Left out where there is nothing to share, such as a temporary chat. */
	onShare?: () => void;
}) {
	const { t } = useTranslation();
	// Copied as shown: masked, unless the person chose to see the secrets.
	const visible = useMaskedText(text);
	return (
		<span className="message-actions reply-actions" data-visibility="hover" dir="ltr" onPointerDown={event => event.stopPropagation()}>
			{text && <CopyReplyButton text={visible} />}
			{rateable && <RatingButton messageId={messageId} answer={text} question={question} model="covey-desktop" />}
			{text && <ReadAloudButton id={messageId} text={text} />}
			{onShare && (
				<ReplyButton label={t('messageBubble.share')} onClick={onShare}>
					<ShareIcon />
				</ReplyButton>
			)}
			<MoreMenu time={time} actions={actions} remove={remove} />
		</span>
	);
}
