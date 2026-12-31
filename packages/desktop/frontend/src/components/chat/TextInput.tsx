import type { ContentBlock, TextBlock } from '@agentscope-ai/agentscope/message';
import {
	Plus,
	Loader2,
	XIcon,
	FileText,
	ArrowUp,
	Sparkles,
	MousePointer2,
	Telescope,
	Pause,
	Play,
} from 'lucide-react';
import mime from 'mime';
import React, {
	useCallback,
	useState,
	useId,
	useRef,
	useMemo,
	useLayoutEffect,
	useEffect,
	type KeyboardEvent,
	useImperativeHandle,
	forwardRef,
} from 'react';
import { toast } from 'sonner';

import { SecretRevealButton } from './SecretReveal';
import {
	SlashCommandMenu,
	matchSlashSkill,
	type SlashItem,
	type SlashCommandMenuHandle,
} from './SlashCommandMenu';
import { VoiceRecorder } from './VoiceRecorder';
import { findSecrets } from '../../../../../core/src/secret-text.js';
import { Avatar, AvatarFallback, AvatarImage } from '../ui/avatar';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { fetchSuggestion } from '@/api/suggest';
import { ImageAttachmentTile } from '@/components/chat/ImageAttachmentTile';
import {
	Attachment,
	AttachmentAction,
	AttachmentActions,
	AttachmentContent,
	AttachmentDescription,
	AttachmentGroup,
	AttachmentMedia,
	AttachmentTitle,
} from '@/components/ui/attachment.tsx';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { ReplyPhase } from '@/hooks/useMessages';
import { useSecretDraft } from '@/hooks/useSecretDraft';
import { useTranslation } from '@/i18n/useI18n.ts';
import { attachmentName, attachmentSummary, MAX_CHAT_ATTACHMENTS, type AttachmentBlock } from '@/lib/chatFileAttachments';
import { isForComposer, useIsBeside } from '@/lib/conversationScope';
import {
	INSERT_CHAT_TEXT_EVENT,
	INSERT_ELEMENT_REF_EVENT,
	type ElementRef,
} from '@/lib/insertChatText';
import { useSmartCompletion } from '@/lib/smartCompletion';
import { SuggestionEngine, type SuggestRequest, type Suggestion } from '@/lib/smartInput';
import {restoreUIState,UNSAVABLE_DRAFT,useUICheckpoint} from '@/lib/uiCheckpoint';
import { cn } from '@/lib/utils';

/**
 * Represents a file that has been selected and processed (or is being processed).
 */
interface ProcessedFile {
	/** Original file name for display */
	name: string;
	/** Processing status */
	status: 'processing' | 'done';
	/** The resulting ContentBlock after processing (available when status === 'done') */
	block: ContentBlock | null;
	/** Local preview of an image file, shown as its thumbnail (the name is never shown for images). */
	preview?: string;
}

interface TextInputProps {
	/** Single-row chat composer; the default work composer remains unchanged. */
	variant?: 'default' | 'capsule';
	onSend: (blocks: ContentBlock[], commands: SlashItem[], research: boolean) => void;
	/**
	 * Set while a message has to wait its turn (a reply is running): Enter and the send button
	 * queue the draft instead. Resolves false when it was not queued, and the draft comes back.
	 */
	onQueue?: (blocks: ContentBlock[], commands: SlashItem[], research: boolean) => Promise<boolean>;
	/** Offers deep research for the next message; `note` says what it costs while it is switched on. */
	research?: { note: string };
	placeholder?: string;
	/** Status displayed inside the composer without replacing a draft. */
	notice?: string;
	/** One thing to do about the notice, beside it. */
	noticeAction?: { label: string; run: () => void };
	/**
	 * Smart input (ghost text). `scope` names the conversation, `contextKey` changes with
	 * every new message, `predict` allows a suggestion in an empty box (right after a reply),
	 * `build` turns the draft into the request. Absent = no smart input.
	 */
	smartInput?: { scope: string; contextKey: string; predict: boolean; build: (draft: string) => SuggestRequest };
	disabled?: boolean;
	/** Block submission while keeping the draft editable. */
	sendDisabled?: boolean;
	className?: string;
	/**
	 * Controls which file types the file picker accepts.
	 * Uses standard MIME types and file extensions, e.g.:
	 *   - Images:    "image/*" or "image/jpeg", "image/png"
	 *   - Audio:     "audio/*" or "audio/mpeg", "audio/wav"
	 *   - Video:     "video/*"
	 *   - Plain text:"text/plain"
	 *   - PDF:       "application/pdf"
	 *   - Word:      ".doc,.docx,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
	 *   - Excel:     ".xls,.xlsx,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
	 *
	 * When undefined → no restriction (all files allowed).
	 * When empty array [] → attachment button is disabled (model accepts no files).
	 */
	allowedInputTypes?: string[];
	/**
	 * Called immediately when a file is selected (at attach time, NOT at send time).
	 * Should resolve to a ContentBlock to include in the message, or null to skip the file.
	 * Runs concurrently for all selected files; the UI shows a loading state per file while processing.
	 */
	fileProcessor: (file: File, name?: string) => Promise<ContentBlock | null>;
	/**
	 * The current reply lifecycle phase from ``useMessages``. Drives the
	 * send / stop button in one shot:
	 *   - ``idle`` — Send (enabled when there is content to send)
	 *   - ``streaming`` — Stop (click to interrupt)
	 *   - ``interrupting`` — Stop (disabled while the interrupt is in flight)
	 */
	phase?: ReplyPhase;
	autoFocus?: boolean;
	onInterrupt?: () => void;
	/** The task under way can be paused between two steps. */
	pause?: { on: boolean; set: (on: boolean) => void };
	/**
	 * Optional project picker strip shown only on a new chat, above the card.
	 */
	headerSlot?: React.ReactNode;
	/** Composer card's bottom-left and bottom-right live controls. */
	footerLeft?: React.ReactNode;
	footerRight?: React.ReactNode;
	/** Claude-style row under the card, left side (project / folder). */
	metaLeft?: React.ReactNode;
	/**
	 * Items that power the slash ("/") command menu — typically the
	 * user's installed skills. When `undefined`, the menu stays closed
	 * even if the user types "/" so the input behaves as before.
	 */
	commandItems?: SlashItem[];
	skillCatalogReady?: boolean;
}

export interface TextInputRef {
	focus: () => void;
}

/** Composer text stays top-aligned above its separate action row. */
const LINE_HEIGHT_PX = 24;
const TEXTAREA_MIN_HEIGHT_PX = 42;
const TEXTAREA_PADDING_Y_PX = 8;
/** Growth stops after six lines of text; the textarea scrolls beyond that. */
const MAX_HEIGHT_PX = LINE_HEIGHT_PX * 6 + TEXTAREA_PADDING_Y_PX * 2;
/** The capsule composer is one compact line, like Claude's. */
const CAPSULE_PADDING_Y_PX = 4;
/** Horizontal padding mirrored by the autocomplete overlay. */
const TEXTAREA_PADDING_X_PX = 16;
/** 录音时横跨整个输入区的音量柱数。 */
const VOICE_WAVE_BAR_COUNT = 56;

/**
 * A text input component with file attachment support and autocomplete functionality.
 *
 * @param root0 - The component props.
 * @param root0.onSend - Callback function to handle sending content blocks (incl. any slash commands).
 * @param root0.placeholder - Placeholder text for the input field.
 * @param root0.disabled - Whether the input is disabled.
 * @param root0.className - Additional CSS classes for styling.
 * @returns A TextInput component.
 */
export const TextInput = forwardRef<TextInputRef, TextInputProps>(
	(
		{
			onSend,
			onQueue,
			research,
			placeholder,
			notice,
			noticeAction,
			variant = 'default',
			smartInput,
			disabled = false,
			sendDisabled = false,
			className,
			allowedInputTypes,
			fileProcessor,
			phase = 'idle',
			autoFocus = true,
			onInterrupt,
			pause,
			headerSlot,
			footerLeft,
			footerRight,
			metaLeft,
			commandItems,
			skillCatalogReady = false,
		},
		ref,
	) => {
		const { t } = useTranslation();
		const composing = useRef(false);
		const compositionEndedAt = useRef(-Infinity);
		const [capsuleExpanded, setCapsuleExpanded] = useState(false);
		const noticeId = useId();
		const secretId = useId();
		// Applies to one message: the next one is an ordinary question again.
		// Beside another conversation the draft is kept apart, and the ids belong to the first one.
		const isBeside = useIsBeside(), beside = isBeside ? ':beside' : '';
		const [researchChosen, setResearchChosen] = useState(()=>restoreUIState(`draft-research${beside}`,false));
		const researching = researchChosen && !!research;
		const researchNoteId = useId();
		const defaultPlaceholder = researching ? t('research.placeholder') : placeholder || t('chat.inputPlaceholder');
		const [value, setValue] = useState(()=>restoreUIState(`draft-text${beside}`,''));
		const [files, setFiles] = useState<ProcessedFile[]>([]);
		const [isFocused, setIsFocused] = useState(false);
		const textareaRef = useRef<HTMLTextAreaElement>(null);
		// `value` is the real text: sending, drafts and the slash menu use it. The textarea shows `display`.
		const secret = useSecretDraft({ value, setValue, ref: textareaRef });
		const display = secret.display;
		// 语音录音/转写期间禁止文字输入（VAD 自动停止前输入框锁定）
		const [voiceBusy, setVoiceBusy] = useState(false);
		const [voiceRecording, setVoiceRecording] = useState(false);
		const voiceWaveformRef = useRef<HTMLDivElement>(null);
		const voiceWaveBarsRef = useRef<(HTMLSpanElement | null)[]>([]);
		const fileInputRef = useRef<HTMLInputElement>(null);

		// 录音组件逐帧回传 RMS 音量；仅改柱条 DOM，避免声音采样触发整块输入框重渲染。
		const updateVoiceWave = useCallback((level: number) => {
			const now = performance.now();
			voiceWaveformRef.current?.style.setProperty('--voice-energy', String(level));
			voiceWaveBarsRef.current.forEach((bar, index) => {
				if (!bar) return;
				// 用两层错相正弦形成不规则的呼吸感，音量越高，中心的扩散越明显。
				const center = 1 - Math.abs(index / (VOICE_WAVE_BAR_COUNT - 1) * 2 - 1);
				const wave = 0.5
					+ 0.3 * Math.sin(now / 118 + index * 0.57)
					+ 0.2 * Math.sin(now / 71 - index * 0.23);
				const scale = level <= 0
					? 0.06
					: Math.max(0.1, Math.min(1, 0.1 + level * wave * (0.48 + center * 1.02)));
				bar.style.transform = `scaleY(${scale})`;
				bar.style.opacity = String(level <= 0 ? 0 : 0.16 + level * (0.34 + center * 0.22));
			});
		}, []);

		// Derive the accept attribute for the hidden file input
		const acceptAttr =
			allowedInputTypes && allowedInputTypes.length > 0
				? allowedInputTypes.join(',')
				: undefined;

		// Attachment button is disabled when the model explicitly accepts no file types
		const attachDisabled =
			disabled || (allowedInputTypes !== undefined && allowedInputTypes.length === 0);

		// Whether any file is still being processed (block send until all done)
		const hasProcessing = files.some((f) => f.status === 'processing');

		// ─────── slash command menu state ───────
		// Selected items (skills / commands) attached to the message. Multi-select —
		// persisted across "/" toggles so the user can build up a list, see it as
		// a chip row above the textarea, then send with all of them at once.
		// `slashOpen` is derived rather than stored, so closing the menu is just a
		// matter of emptying the trigger character.
		const [selectedCommands, setSelectedCommands] = useState<SlashItem[]>(()=>restoreUIState(`draft-commands${beside}`,[]));
		useEffect(() => {
			if (!skillCatalogReady) return;
			const available = new Set(commandItems?.map(item => item.id));
			setSelectedCommands(current => {
				const remaining = current.filter(item => available.has(item.id));
				return remaining.length === current.length ? current : remaining;
			});
		}, [commandItems, skillCatalogReady]);
		// Slash items are addressed by id; we keep a Set for O(1) membership tests
		// when rendering the row's checkbox state.
		const selectedIds = useMemo(
			() => new Set(selectedCommands.map((c) => c.id)),
			[selectedCommands],
		);
		// `slashOpen` is true exactly when the input starts with "/" and the user
		// hasn't dismissed the menu via Esc. The trigger sticks around as long as
		// value is "/..." so we get a transient filter UI for free.
		const slashOpen = commandItems !== undefined && value.startsWith('/');
		// Substring after the "/" — feeds the menu filter. Empty for "/" alone.
		// `/name task…` typed in one go: once the first word names a skill, the
		// rest is the task, so the menu filters on that word alone.
		const directSkill = slashOpen ? matchSlashSkill(value, commandItems ?? []) : null;
		const slashQuery = slashOpen ? (directSkill && /\s/.test(value.trim()) ? directSkill.token : value.slice(1)) : '';
		const slashMenuRef = useRef<SlashCommandMenuHandle>(null);
		// A template may itself begin with a slash. Keep that insertion from
		// reopening the picker until the user edits the input again.
		const [slashDismissed, setSlashDismissed] = useState(false);
		// Effective open = trigger fires AND the user hasn't dismissed it.
		const slashMenuOpen = slashOpen && !slashDismissed;

		// 从浏览器面板「选择元素」投递来的元素引用：以 chip 附加，不占 textarea。
		// 发送时拼回内联文本（见 handleSend），对模型与历史消息保持纯文本可读。
		const [elementRefs, setElementRefs] = useState<ElementRef[]>(()=>restoreUIState(`draft-elements${beside}`,[]));
		useUICheckpoint(`draft-text${beside}`,value,()=>files.length>0||voiceBusy||voiceRecording||composing.current||phase!=='idle');
		useUICheckpoint(`draft-commands${beside}`,selectedCommands);
		useUICheckpoint(`draft-elements${beside}`,elementRefs);
		useUICheckpoint(`draft-research${beside}`,researchChosen);
		useUICheckpoint(UNSAVABLE_DRAFT,files.length>0||voiceRecording);

		useImperativeHandle(ref, () => ({
			focus: () => textareaRef.current?.focus(),
		}));

		// 外部来源投递内容（浏览器面板等）：文本追加进输入框，页面元素转成
		// chip 附加。事件桥见 lib/insertChatText.ts —— 与 openPanel 同套路，
		// 跨组件不走 props。
		useEffect(() => {
			const onInsert = (e: Event) => {
				const { text, conversation } = (e as CustomEvent<{ text?: string; conversation?: string }>).detail ?? {};
				if (!text || (conversation ? textareaRef.current?.closest<HTMLElement>('[data-conversation]')?.dataset.conversation !== conversation : !isForComposer(textareaRef.current))) return;
				setValue((prev) => (prev.trim() ? `${prev}\n${text}` : text));
				textareaRef.current?.focus();
			};
			const onElementRef = (e: Event) => {
				const ref = (e as CustomEvent<ElementRef>).detail;
				if (!ref?.selector || !isForComposer(textareaRef.current)) return;
				setElementRefs((prev) => [...prev, ref]);
				textareaRef.current?.focus();
			};
			window.addEventListener(INSERT_CHAT_TEXT_EVENT, onInsert);
			window.addEventListener(INSERT_ELEMENT_REF_EVENT, onElementRef);
			return () => {
				window.removeEventListener(INSERT_CHAT_TEXT_EVENT, onInsert);
				window.removeEventListener(INSERT_ELEMENT_REF_EVENT, onElementRef);
			};
		}, []);

		// ─────── smart input (ghost text) ───────
		// The suggestion is drawn by a mirror layer over the textarea, never put into
		// `value`: Enter sends only what the user typed or accepted.
		const [smartEnabled] = useSmartCompletion();
		const [imeComposing, setImeComposing] = useState(false);
		const [caretAtEnd, setCaretAtEnd] = useState(true);
		const [ghost, setGhost] = useState<Suggestion | null>(null);
		const ghostMirrorRef = useRef<HTMLDivElement>(null);
		const ghostContentRef = useRef<HTMLDivElement>(null);
		const engineRef = useRef<SuggestionEngine | null>(null);
		if (!engineRef.current) engineRef.current = new SuggestionEngine({ fetcher: fetchSuggestion, onChange: setGhost });
		useEffect(() => () => engineRef.current?.dispose(), []);
		// Typing the next message while a reply still runs is common, so completion stays on then;
		// the empty-box prediction waits for the reply to finish and does not need the focus.
		// A draft that holds a credential, or the start of one, is never sent for completion.
		const holdsSecret = useMemo(() => findSecrets(value, { clipped: true }).length > 0, [value]);
		const smartEligible = !holdsSecret && !!smartInput && smartEnabled && !imeComposing && !disabled && !voiceBusy && !voiceRecording && !slashMenuOpen
			&& !value.startsWith('/') && !(notice && !value)
			&& (value.trim() ? isFocused && caretAtEnd : value === '' && phase === 'idle' && smartInput.predict);
		useEffect(() => {
			const engine = engineRef.current;
			if (!engine) return;
			if (!smartInput) { engine.clear(); return; }
			engine.update({ scope: smartInput.scope, contextKey: smartInput.contextKey, draft: value, eligible: smartEligible, build: () => smartInput.build(value) });
		}, [smartInput, value, smartEligible]);
		// Only ever show a suggestion that was made for exactly this text.
		// A suggestion that would spell out a credential is not shown.
		const ghostText = smartEligible && ghost && ghost.draft === value && findSecrets(ghost.text).length === 0 && !ghost.text.includes('•') ? ghost.text : '';
		// Single-line capsule: the suggestion never wraps (it would reflow the capsule); it is cut with an ellipsis.
		const singleLineGhost = variant === 'capsule' && !capsuleExpanded;
		// Typing through a suggestion keeps the same full text, so it does not fade in again.
		const ghostAnimationKey = ghost ? `${ghost.draft.length + ghost.text.length}:${(ghost.draft + ghost.text).slice(-12)}` : '';
		const syncCaret = useCallback(() => {
			const textarea = textareaRef.current;
			if (!textarea) return;
			setCaretAtEnd(textarea.selectionStart === textarea.selectionEnd && textarea.selectionEnd === textarea.value.length);
		}, []);
		// After accepting, the caret goes to the end in the same commit, before any next keystroke.
		// After dictation it waits until the box takes input again: a disabled one cannot have the focus.
		const caretToEnd = useRef(false);
		useLayoutEffect(() => {
			const textarea = textareaRef.current;
			if (!caretToEnd.current || !textarea || voiceBusy) return;
			caretToEnd.current = false;
			textarea.focus();
			textarea.setSelectionRange(textarea.value.length, textarea.value.length);
			textarea.scrollTop = textarea.scrollHeight;
			setCaretAtEnd(true);
		}, [value, voiceBusy]);
		const acceptGhost = () => {
			if (!ghostText) return;
			const next = value + ghostText;
			engineRef.current?.clear();
			setValue(next);
			setSlashDismissed(false);
			caretToEnd.current = true;
		};
		const dismissGhost = () => {
			if (smartInput) engineRef.current?.dismiss({ scope: smartInput.scope, contextKey: smartInput.contextKey, draft: value });
		};
		// The mirror follows the textarea's scroll position and its scrollbar width.
		const syncGhostScroll = useCallback(() => {
			const textarea = textareaRef.current, mirror = ghostMirrorRef.current, content = ghostContentRef.current;
			if (!textarea || !mirror || !content) return;
			mirror.style.width = `${textarea.offsetWidth}px`;
			mirror.style.height = `${textarea.clientHeight}px`;
			mirror.style.borderRightWidth = `${textarea.offsetWidth - textarea.clientWidth}px`;
			content.style.transform = `translateY(${-textarea.scrollTop}px)`;
		}, []);

		// Measure at the compact width even after expansion: measuring the wider
		// two-row editor would collapse it again and make wrapping flicker.
		useLayoutEffect(() => {
			const textarea = textareaRef.current;
			const shell = textarea?.closest<HTMLElement>('.composer-shell');
			if (!textarea || !shell) return;
			const resize = () => {
				if (variant === 'capsule') {
					const previous = shell.dataset.multiline;
					shell.dataset.multiline = 'false';
					textarea.style.height = 'auto';
					const multiline = display.includes('\n') || textarea.scrollHeight > LINE_HEIGHT_PX + CAPSULE_PADDING_Y_PX * 2;
					shell.dataset.multiline = previous;
					setCapsuleExpanded(multiline);
				}
				textarea.style.height = 'auto';
				// A wrapping ghost text may need more lines than the typed text alone.
				const ghostHeight = ghostContentRef.current && ghostMirrorRef.current?.dataset.wrap === 'true' ? ghostContentRef.current.offsetHeight : 0;
				textarea.style.height = `${Math.max(textarea.scrollHeight, ghostHeight)}px`;
				syncGhostScroll();
			};
			resize();
			let width = shell.clientWidth;
			const observer = new ResizeObserver(() => {
				if (shell.clientWidth === width) return;
				width = shell.clientWidth;
				resize();
			});
			observer.observe(shell);
			return () => observer.disconnect();
		}, [display, notice, variant, capsuleExpanded, ghostText, syncGhostScroll]);

		// ─────── slash command handlers ───────
		/**
		 * Toggle a command in/out of the selection.
		 * Click hits here from the menu row, but the menu owns its own visual
		 * state — we only carry the canonical list so both ends agree.
		 */
		const handleToggleCommand = useCallback((id: string) => {
			// A slash command is a prompt *template*, so picking one splices its
			// body into the composer for the user to edit — unlike a skill, which
			// is attached as a chip and whose body the agent loads itself. Two
			// kinds of row, two kinds of outcome; hence the early return.
			const picked = (commandItems ?? []).find((c) => c.id === id);
			if (picked?.kind === 'command') {
				setValue(picked.body ?? '');
				setSlashDismissed(true);
				textareaRef.current?.focus();
				return;
			}
			setSelectedCommands((prev) => {
				const idx = prev.findIndex((c) => c.id === id);
				if (idx >= 0) {
					const next = prev.slice();
					next.splice(idx, 1);
					return next;
				}
				const item = (commandItems ?? []).find((c) => c.id === id);
				return item ? [...prev, item] : prev;
			});
		}, [commandItems]);

		/** Click-X on a chip; identical semantics to a row toggle. */
		const handleRemoveCommand = useCallback(
			(id: string) => handleToggleCommand(id),
			[handleToggleCommand],
		);

		/** Click-X on an element chip; chips are identified by position. */
		const handleRemoveElement = useCallback((index: number) => {
			setElementRefs((prev) => prev.filter((_, i) => i !== index));
		}, []);

		/**
		 * Close the menu explicitly (click X / footer enter / outside-click).
		 * We wipe "/..." so the trigger character doesn't leak into the user
		 * message text. Selecting chips is unaffected — those live on a separate
		 * state axis.
		 */
		const handleCloseSlashMenu = useCallback(() => {
			setValue('');
			setSlashDismissed(false);
		}, []);

		const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
			// Safari can finish composition before the candidate-confirming Enter,
			// with isComposing already false. 229 covers legacy IME key events.
			if (composing.current || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
			// A Tab that confirms a candidate must not take the suggestion either.
			if ((e.key === 'Enter' || (e.key === 'Tab' && ghostText)) && performance.now() - compositionEndedAt.current < 80) {
				e.preventDefault();
				return;
			}
			if (secret.handleUndo(e)) return;
			// Ghost text: plain Tab is the only way to take it, Esc hides it. The slash menu keeps its own keys.
			if (ghostText && !slashMenuOpen && !e.altKey && !e.ctrlKey && !e.metaKey) {
				if (e.key === 'Tab' && !e.shiftKey) {
					e.preventDefault();
					acceptGhost();
					return;
				}
				if (e.key === 'Escape') {
					e.preventDefault();
					e.stopPropagation();
					dismissGhost();
					return;
				}
			}

			// Slash menu: Esc closes (but keeps selections).
			if (e.key === 'Escape' && slashMenuOpen) {
				e.preventDefault();
				handleCloseSlashMenu();
				return;
			}

			// Slash menu is open: ArrowUp/Down navigate, Enter picks highlighted,
			// Space toggles without closing. None of these bubble to send.
			if (slashMenuOpen) {
				if (e.key === 'ArrowDown') {
					e.preventDefault();
					slashMenuRef.current?.step(1);
					return;
				}
				if (e.key === 'ArrowUp') {
					e.preventDefault();
					slashMenuRef.current?.step(-1);
					return;
				}
				if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
					// Enter with text typed (a filter in progress) toggles the
					// highlighted row — Esc/click outside still commits by clearing.
					// Without text, a totally empty / (no filter) on Enter does a
					// no-op, since the menu only contains unknown-target rows.
					// `/pdf summarize this` — the skill is named and the task follows: send.
					if (directSkill?.rest) {
						e.preventDefault();
						handleSend();
						return;
					}
					const hid = slashMenuRef.current?.highlightedId();
					if (hid) {
						e.preventDefault();
						const picked = (commandItems ?? []).find((c) => c.id === hid);
						handleToggleCommand(hid);
						// Enter picks one skill and returns to the task, like Claude's
						// slash menu; clicking rows still builds up several.
						if (picked && picked.kind !== 'command') setValue('');
						return;
					}
				}
			}

			// Enter to send message, Shift+Enter for new line. We do NOT send
			// while the slash menu is open and no row is highlighted (let the user
			// keep typing the filter).
			if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
				e.preventDefault();
				handleSend();
			}

			// Backspace at an empty input pops the last chip — like an inbox chip
			// row. Without this, removing a chip requires precise mouse movement.
			// Element chips are popped first: they're the more transient kind.
			if (e.key === 'Backspace' && value === '') {
				if (elementRefs.length > 0) {
					e.preventDefault();
					setElementRefs((prev) => prev.slice(0, -1));
				} else if (selectedCommands.length > 0) {
					e.preventDefault();
					setSelectedCommands((prev) => prev.slice(0, -1));
				}
			}
		};

		const handleSend = () => {
			if (composing.current) return;
			// While the slash menu is showing, the leading "/" is a command trigger,
			// not message content. Sending with the menu still open (clicking the
			// button instead of pressing Esc) used to leak a bare "/" into the
			// user's message. Strip the trigger and keep whatever filter text
			// followed it.
			// `/name task` attaches the named skill and sends the task text.
			const direct = matchSlashSkill(value, commandItems ?? []);
			const sendSkills = direct && !selectedCommands.some((c) => c.id === direct.item.id)
				? [...selectedCommands, direct.item]
				: selectedCommands;
			const inputText = direct ? direct.rest : slashMenuOpen ? value.slice(1).trim() : value.trim();
			const hasText = inputText.length > 0;
			const hasSkills = sendSkills.length > 0;
			const hasElements = elementRefs.length > 0;
			const hasFiles = files.some((f) => f.status === 'done' && f.block);

			// ``phase`` is guarded here rather than only on the button, since Enter
			// calls this directly and would otherwise send during a running reply.
			// The skills-only case must be allowed too: the button already enables
			// itself when chips are attached, so bailing on `!value.trim()` here
			// made Enter (and the button) silently do nothing.
			if ((phase !== 'idle' && !onQueue) || (!hasText && !hasSkills && !hasElements && !hasFiles) || disabled || sendDisabled || hasProcessing) return;

			const blocks: ContentBlock[] = [];

			// Add processed file blocks (skip errored ones). They sit above the text
			// in the composer, so they come first in the message too.
			files.forEach((f) => {
				if (f.status === 'done' && f.block) {
					blocks.push(f.block);
				}
			});

			// Add text block: element chips flatten back into inline lines ahead of
			// the typed text, so the model and the history both see plain text.
			const elementLines = elementRefs.map((ref) =>
				t('textInput.elementRefLine', { selector: ref.selector }),
			);
			const composed = [...elementLines, inputText].filter(Boolean).join('\n');
			if (composed) {
				const textBlock: TextBlock = {
					id: crypto.randomUUID(),
					type: 'text',
					text: composed,
					created_at: new Date().toISOString(),
					finished_at: new Date().toISOString(),
				};
				blocks.push(textBlock);
			}

			// Skills with no typed text: hand the model one sentence to anchor on.
			// An entirely empty user turn trips some providers, and an empty
			// bubble reads like a bug. Only reached when there is no text and no
			// attachment either.
			if (blocks.length === 0 && hasSkills) {
				blocks.push({
					id: crypto.randomUUID(),
					type: 'text',
					text: t('textInput.skillOnlyPrompt'),
					created_at: new Date().toISOString(),
					finished_at: new Date().toISOString(),
				});
			}

			// Pass selection alongside blocks: the parent merges commands into
			// the LLM-side context and renders the visible chip row above the
			// user bubble. Empty ``[]`` is fine — the parent treats absence and
			// zero-length the same.
			const releasePreviews = () => files.forEach((f) => f.preview && URL.revokeObjectURL(f.preview));
			if (onQueue) {
				void onQueue(blocks, sendSkills, researching).then((queued) => {
					if (queued) { releasePreviews(); return; }
					// Not queued: give the draft back, after anything typed since.
					setValue((current) => [value, current].filter(Boolean).join('\n'));
					setFiles((current) => [...files, ...current]);
					setSelectedCommands((current) => [...selectedCommands, ...current.filter((c) => !selectedCommands.some((s) => s.id === c.id))]);
					setElementRefs((current) => [...elementRefs, ...current]);
					if (researching) setResearchChosen(true);
				});
			} else {
				onSend?.(blocks, sendSkills, researching);
				releasePreviews();
			}
			setValue('');
			setFiles([]);
			setSelectedCommands([]);
			setElementRefs([]);
			setResearchChosen(false);
		};

		/**
		 * Send / stop button configuration derived from the current reply
		 * phase. One struct = one branch of rendering, so the JSX stays flat.
		 * Stop gets its own neutral identity (vs. the brand-purple send
		 * button) with a filled square glyph — a thin stroked icon reads too
		 * weak for such a high-stakes action.
		 */
		const hasContent = !!value.trim() || selectedCommands.length > 0 || elementRefs.length > 0 || files.some((f) => f.status === 'done');
		const sendButton: {
			mode: 'send' | 'stop' | 'stopping';
			tooltip: string;
			disabled: boolean;
			onClick: (() => void) | undefined;
		} = (() => {
			if (phase === 'streaming') {
				return {
					mode: 'stop',
					tooltip: t('textInput.stop'),
					disabled: false,
					onClick: onInterrupt,
				};
			}
			if (phase === 'interrupting') {
				return {
					mode: 'stopping',
					tooltip: t('textInput.stopping'),
					disabled: true,
					onClick: onInterrupt,
				};
			}
			return {
				mode: 'send',
				tooltip: selectedCommands.length > 0 && !value.trim()
					? t('textInput.sendWithSkills', { count: selectedCommands.length })
					: t('textInput.send'),
				// Allow send when only commands or element chips are attached —
				// chips with no text is a real use case (e.g. pick a button in the
				// browser, then just say "make it rounder").
				disabled:
					disabled || sendDisabled || hasProcessing || !hasContent,
				onClick: handleSend,
			};
		})();

		// 选择、拖入或粘贴的文件都走这里：数量上限、逐个处理、失败当场提示原因。
		const addFiles = useCallback((selected: File[]) => {
			if (attachDisabled || !selected.length) return;
			const room = MAX_CHAT_ATTACHMENTS - files.length;
			if (room <= 0 || selected.length > room) toast.error(t('attachments.tooMany', { count: MAX_CHAT_ATTACHMENTS }));
			selected.slice(0, Math.max(0, room)).forEach((file, index) => {
				const name = attachmentName(file, index);
				const isImageFile = file.type.startsWith('image/') || (mime.getType(name) || '').startsWith('image/');
				const placeholder: ProcessedFile = { name, status: 'processing', block: null, preview: isImageFile ? URL.createObjectURL(file) : undefined };
				setFiles((prev) => [...prev, placeholder]);
				fileProcessor(file, name)
					.then((block) => {
						setFiles((prev) => prev
							.map((f) => (f === placeholder ? (block ? { ...f, status: 'done' as const, block } : null) : f))
							.filter(Boolean) as ProcessedFile[]);
					})
					.catch((error: unknown) => {
						toast.error(t('attachments.failed', { name, reason: error instanceof Error ? error.message : String(error) }));
						if (placeholder.preview) URL.revokeObjectURL(placeholder.preview);
						setFiles((prev) => prev.filter((f) => f !== placeholder));
					});
			});
		}, [attachDisabled, fileProcessor, files.length, t]);

		const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
			if (!e.target.files) return;
			const selected = Array.from(e.target.files);
			// Reset input value so the same file can be re-selected
			e.target.value = '';
			addFiles(selected);
		};

		// ⌘V 粘贴截图或复制的文件；纯文字粘贴保持默认行为。
		const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
			const pasted = Array.from(e.clipboardData?.files ?? []);
			if (!pasted.length || attachDisabled) return;
			e.preventDefault();
			addFiles(pasted);
		};

		// 把文件拖到窗口任意位置即可添加；拖动时整个窗口显示提示层。
		const [dragging, setDragging] = useState(false);
		useEffect(() => {
			if (attachDisabled) return;
			let depth = 0;
			const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files');
			const enter = (event: DragEvent) => { if (!hasFiles(event)) return; event.preventDefault(); depth += 1; setDragging(true); };
			const over = (event: DragEvent) => { if (!hasFiles(event)) return; event.preventDefault(); if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'; };
			const leave = (event: DragEvent) => { if (!hasFiles(event)) return; depth = Math.max(0, depth - 1); if (!depth) setDragging(false); };
			const drop = (event: DragEvent) => {
				if (!hasFiles(event)) return;
				event.preventDefault();
				depth = 0;
				setDragging(false);
				if (!isForComposer(textareaRef.current, event.target)) return;
				addFiles(Array.from(event.dataTransfer?.files ?? []));
				textareaRef.current?.focus();
			};
			window.addEventListener('dragenter', enter);
			window.addEventListener('dragover', over);
			window.addEventListener('dragleave', leave);
			window.addEventListener('drop', drop);
			return () => {
				window.removeEventListener('dragenter', enter);
				window.removeEventListener('dragover', over);
				window.removeEventListener('dragleave', leave);
				window.removeEventListener('drop', drop);
			};
		}, [addFiles, attachDisabled]);

		const inlineNotice = variant === 'capsule' && !value;
		const noticeContent = notice && (
			<p id={noticeId} role="status" className={cn(
				'text-sm leading-6 text-muted-foreground',
				inlineNotice ? 'px-2 py-1 [overflow-wrap:anywhere]' : 'px-6 pb-2 pt-3',
			)}>
				{notice}
				{noticeAction && <button type="button" className="ms-2 font-medium text-foreground underline-offset-4 hover:underline" onClick={noticeAction.run}>{noticeAction.label}</button>}
			</p>
		);

		return (
			<div className={cn('flex flex-col', className)}>
				{dragging && (
					<div className="pointer-events-none fixed inset-0 z-[60] flex items-center justify-center bg-background/70 backdrop-blur-[2px]" data-testid="attachment-drop-overlay">
						<div className="rounded-2xl border-2 border-dashed border-primary/60 bg-card px-8 py-6 text-center shadow-lg">
							<FileText className="mx-auto mb-2 size-6 text-primary" aria-hidden />
							<p className="text-sm font-medium">{t('attachments.dropTitle')}</p>
							<p className="mt-1 text-xs text-muted-foreground">{t('attachments.dropHint', { count: MAX_CHAT_ATTACHMENTS })}</p>
						</div>
					</div>
				)}
				{headerSlot}
				{/* Selected-skill chip row — between headerSlot and the input pill.
				    Empty → null. */}
				{selectedCommands.length > 0 && (
					<div
						className="mb-1.5 flex flex-wrap gap-1.5 px-2 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-1 motion-safe:duration-fast"
						aria-label={t('textInput.selectedSkills')}
					>
						{selectedCommands.map((c) => (
							<Badge
								key={c.id}
								variant="glass"
								className="h-7 gap-1 rounded-rect ps-1 pe-1.5 text-[12px]"
							>
								<Avatar className="size-5 rounded">
									<AvatarImage src={c.icon_url ?? undefined} alt={c.display_name || c.name} loading="lazy" />
									<AvatarFallback className="rounded text-[10px]">
										{(c.display_name || c.name).slice(0, 1).toUpperCase()}
									</AvatarFallback>
								</Avatar>
								<Sparkles className="size-3 text-primary" />
								<span className="font-medium">{c.display_name || c.name}</span>
								<button
									type="button"
									onClick={() => handleRemoveCommand(c.id)}
									aria-label={t('textInput.removeSkill', { name: c.display_name || c.name })}
									className="-me-1 ms-0.5 flex size-5 items-center justify-center rounded-rect-sm text-muted-foreground hover:bg-surface-muted hover:text-foreground motion-safe:transition-colors"
								>
									<XIcon className="size-3" />
								</button>
							</Badge>
						))}
					</div>
				)}
				{/* Referenced-element chip row (picked in the browser panel).
				    Empty → null. Hovering shows the full selector + text summary. */}
				{elementRefs.length > 0 && (
					<div
						className="mb-1.5 flex flex-wrap gap-1.5 px-2 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-1 motion-safe:duration-fast"
						aria-label={t('textInput.selectedElements')}
					>
						{elementRefs.map((ref, index) => (
							<Tooltip key={`${ref.selector}:${index}`}>
								<TooltipTrigger asChild>
									<Badge variant="glass" className="h-7 gap-1 rounded-rect ps-1.5 pe-1 text-[12px]">
										<MousePointer2 className="size-3 text-primary" />
										<span className="font-medium">{ref.tag}</span>
										<button
											type="button"
											onClick={() => handleRemoveElement(index)}
											aria-label={t('textInput.removeElement', { tag: ref.tag })}
											className="-me-1 ms-0.5 flex size-5 items-center justify-center rounded-rect-sm text-muted-foreground hover:bg-surface-muted hover:text-foreground motion-safe:transition-colors"
										>
											<XIcon className="size-3" />
										</button>
									</Badge>
								</TooltipTrigger>
								<TooltipContent className="max-w-72">
									<p className="break-all font-code text-xs">{ref.selector}</p>
									{ref.text ? (
										<p className="mt-0.5 truncate text-xs text-muted-foreground">{ref.text}</p>
									) : null}
								</TooltipContent>
							</Tooltip>
						))}
					</div>
				)}
				{researching && (
					<p id={researchNoteId} role="status" data-testid="research-note" className="mb-1.5 px-2 text-xs leading-5 text-muted-foreground text-pretty">{research.note}</p>
				)}
				<div
					{...secret.scopeProps}
					id="tour-chat-input"
					className={cn(
						'composer-shell relative z-10 flex w-full flex-col rounded-[20px] border border-border bg-card px-2.5 pb-2 pt-2.5',
						selectedCommands.length > 0 || elementRefs.length > 0 ? 'mt-2' : headerSlot ? '-mt-5' : '',
					)}
					data-tour="chat-input"
					data-composer-variant={variant}
					data-multiline={capsuleExpanded ? 'true' : 'false'}
					data-has-attachments={files.length > 0 ? 'true' : undefined}
					data-notice-layout={notice ? (inlineNotice ? 'inline' : 'stacked') : undefined}
				>
					{/* 声波只占上方文字区；底部操作按钮始终清晰可点。 */}
					{voiceRecording && (
						<div
							ref={voiceWaveformRef}
							className="voice-waveform pointer-events-none absolute start-5 end-5 top-2 z-0 flex h-7 items-center justify-between gap-[3px] overflow-hidden px-2"
							aria-hidden
						>
							{Array.from({ length: VOICE_WAVE_BAR_COUNT }, (_, index) => (
								<span
									key={index}
									ref={(element) => {
										voiceWaveBarsRef.current[index] = element;
									}}
									className="voice-wave-bar h-6 w-px shrink-0 origin-center rounded-[1px] bg-foreground text-foreground will-change-transform"
									style={{ transform: 'scaleY(0.08)', opacity: 0 }}
								/>
							))}
						</div>
					)}
					{files.length > 0 && (
						<AttachmentGroup className={'w-full max-w-full px-1 mt-1'}>
							{files.map((file, index) => {
								const isImage =
									file.block &&
									file.block.type === 'data' &&
									file.block.source.media_type.startsWith('image/');
								let data: undefined | string;
								if (file.block && file.block.type === 'data') {
									const block = file.block;
									data =
										block.source.type === 'url'
											? block.source.url
											: `data:${block.source.media_type};base64,${block.source.data}`;
								}

								const removeFile = () => {
									if (file.preview) URL.revokeObjectURL(file.preview);
									setFiles(files.filter((_, i) => i !== index));
								};
								if (file.preview || isImage) {
									return (
										<ImageAttachmentTile
											key={index}
											src={file.preview ?? data}
											loading={file.status === 'processing'}
											onRemove={removeFile}
										/>
									);
								}

								return (
									<Attachment>
										<AttachmentMedia variant={isImage ? 'image' : 'icon'}>
											{file.status === 'processing' ? (
												<Loader2 className="size-3 shrink-0 animate-spin" />
											) : isImage ? (
												<img src={data} alt={file.name} />
											) : (
												<FileText className="size-3" />
											)}
										</AttachmentMedia>
										<AttachmentContent>
											<AttachmentTitle>{file.name}</AttachmentTitle>
											<AttachmentDescription>
												{file.status === 'processing'
													? t('attachments.reading')
													: attachmentSummary(file.block as AttachmentBlock, t, (
															mime.getExtension(
																mime.getType(file.name) || 'bin',
															) || 'bin'
														).toUpperCase())}
											</AttachmentDescription>
										</AttachmentContent>
										<AttachmentActions>
											<AttachmentAction onClick={removeFile}>
												<XIcon />
											</AttachmentAction>
										</AttachmentActions>
									</Attachment>
								);
							})}
						</AttachmentGroup>
					)}

					{!inlineNotice && noticeContent}
					<div className="composer-body relative z-10 flex min-w-0 flex-col">
						<div className="composer-editor relative min-w-0">
							{inlineNotice && noticeContent}
							{/* ``block`` — inline-block would sit on the text baseline and
							    leave a descender gap that makes the wrapper taller. */}
							<textarea
								id={isBeside ? undefined : 'tour-chat-textarea'}
								data-composer-input
								ref={textareaRef}
								value={display}
								{...secret.fieldProps}
								onChange={(e) => {
									secret.fieldProps.onChange(e);
									setSlashDismissed(false);
									syncCaret();
								}}
								onCompositionStart={() => { composing.current = true; compositionEndedAt.current = -Infinity; setImeComposing(true); secret.fieldProps.onCompositionStart(); }}
								onCompositionEnd={() => { composing.current = false; compositionEndedAt.current = performance.now(); setImeComposing(false); secret.fieldProps.onCompositionEnd(); }}
								onKeyDown={handleKeyDown}
								onPaste={handlePaste}
								onKeyUp={e => { if (e.key === 'Enter') compositionEndedAt.current = -Infinity; }}
								onSelect={(e) => { secret.fieldProps.onSelect(e); syncCaret(); }}
								onScroll={syncGhostScroll}
								onFocus={() => { setIsFocused(true); syncCaret(); }}
								onBlur={() => setIsFocused(false)}
								placeholder={voiceBusy || notice || ghostText ? '' : defaultPlaceholder}
								aria-label={t('chat.inputPlaceholder')}
								aria-describedby={[notice && noticeId, secret.count > 0 && secretId, researching && researchNoteId].filter(Boolean).join(' ') || undefined}
								disabled={disabled || voiceBusy}
								rows={1}
								className={cn(notice && !value ? 'hidden' : 'block', 'w-full resize-none border-0 bg-transparent text-[15px] leading-7 outline-none placeholder:text-muted-foreground focus:outline-none disabled:cursor-not-allowed disabled:opacity-70')}
								style={{
									minHeight: `${variant === 'capsule' ? LINE_HEIGHT_PX + CAPSULE_PADDING_Y_PX * 2 : TEXTAREA_MIN_HEIGHT_PX}px`,
									maxHeight: `${MAX_HEIGHT_PX}px`,
									lineHeight: `${LINE_HEIGHT_PX}px`,
									paddingInlineStart: `${variant === 'capsule' ? 8 : TEXTAREA_PADDING_X_PX}px`,
									paddingInlineEnd: `${variant === 'capsule' ? 8 : TEXTAREA_PADDING_X_PX}px`,
									paddingTop: `${variant === 'capsule' ? CAPSULE_PADDING_Y_PX : TEXTAREA_PADDING_Y_PX}px`,
									paddingBottom: `${variant === 'capsule' ? CAPSULE_PADDING_Y_PX : TEXTAREA_PADDING_Y_PX}px`,
									overflowY: 'auto',
								}}
								autoFocus={autoFocus}
							/>

							{/* Ghost text: a mirror with the textarea's font, padding, wrapping and scroll,
							    so the suggestion starts exactly at the caret. It takes no clicks: a click
							    lands in the textarea, and only Tab accepts. */}
							{ghostText && (
								<div
									ref={ghostMirrorRef}
									aria-hidden
									data-testid="composer-ghost"
									data-wrap={singleLineGhost ? 'false' : 'true'}
									className="composer-ghost pointer-events-none absolute start-0 top-0 overflow-hidden border-0 border-solid border-transparent text-[15px]"
									style={{
										lineHeight: `${LINE_HEIGHT_PX}px`,
										paddingInlineStart: `${variant === 'capsule' ? 8 : TEXTAREA_PADDING_X_PX}px`,
										paddingInlineEnd: `${variant === 'capsule' ? 8 : TEXTAREA_PADDING_X_PX}px`,
									}}
								>
									<div
										ref={ghostContentRef}
										className={singleLineGhost ? 'flex min-w-0 items-baseline whitespace-pre' : 'whitespace-pre-wrap [overflow-wrap:break-word]'}
										style={{
											paddingTop: `${variant === 'capsule' ? CAPSULE_PADDING_Y_PX : TEXTAREA_PADDING_Y_PX}px`,
											paddingBottom: `${variant === 'capsule' ? CAPSULE_PADDING_Y_PX : TEXTAREA_PADDING_Y_PX}px`,
										}}
									>
										<span className="invisible shrink-0">{display}</span>
										<span
											key={ghostAnimationKey}
											data-testid="composer-ghost-text"
											className={cn('composer-ghost-text text-muted-foreground/55', singleLineGhost && 'min-w-0 overflow-hidden text-ellipsis')}
										>{ghostText}</span>
										<kbd className="composer-ghost-tab ms-1.5 inline-flex h-[17px] shrink-0 items-center self-center rounded-[4px] border border-border px-1 align-[1px] font-sans text-[10.5px] font-medium leading-none text-muted-foreground/70">Tab</kbd>
									</div>
								</div>
							)}
						</div>

						<div className="composer-controls relative z-10 flex min-w-0 items-center justify-between gap-2 px-1 pb-1">
							<div className="composer-leading-controls flex min-w-0 items-center gap-1">
								<Tooltip>
									<TooltipTrigger asChild>
										<Button type="button" variant="ghost" size="icon-lg" aria-label={t('textInput.attach')}
											onClick={() => fileInputRef.current?.click()} disabled={attachDisabled} className="shrink-0 rounded-rect">
											<Plus className="size-5" />
										</Button>
									</TooltipTrigger>
									<TooltipContent>{attachDisabled && allowedInputTypes?.length === 0 ? t('textInput.attachNotSupported') : t('textInput.attach')}</TooltipContent>
								</Tooltip>
								{research && (
									<Tooltip>
										<TooltipTrigger asChild>
											<Button type="button" variant="ghost" size="icon-lg" data-testid="research-toggle" aria-pressed={researching}
												aria-label={t(researching ? 'research.off' : 'research.on')} disabled={disabled}
												onClick={() => { setResearchChosen(!researching); textareaRef.current?.focus(); }}
												className={cn('shrink-0 rounded-rect', researching && 'bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary')}>
												<Telescope className="size-[18px]" />
											</Button>
										</TooltipTrigger>
										<TooltipContent>{t(researching ? 'research.off' : 'research.on')}</TooltipContent>
									</Tooltip>
								)}
							</div>
							<div className="composer-trailing-controls flex min-w-0 items-center justify-end gap-1.5">
								{secret.count > 0 && (
									<>
										<span id={secretId} role="status" className="sr-only">{t(secret.revealed ? 'secretMask.shownStatus' : 'secretMask.hiddenStatus', { count: secret.count })}</span>
										{/* 不抢走输入框的焦点：显示后光标还在原处，离开输入区才重新遮盖。 */}
										<span onMouseDown={(event) => { event.preventDefault(); textareaRef.current?.focus(); }}>
											<SecretRevealButton revealed={secret.revealed} onToggle={secret.toggle} className="h-8" />
										</span>
									</>
								)}
								<VoiceRecorder
									className="rounded-full"
									disabled={disabled}
									onBusyChange={setVoiceBusy}
									onRecordingChange={setVoiceRecording}
									onAudioLevelChange={updateVoiceWave}
									onTranscript={(text) => {
										setValue((prev) => (prev.trim() ? `${prev} ${text}` : text));
										caretToEnd.current = true;
									}}
								/>
								{sendButton.mode === 'stop' && pause && (
									<Tooltip>
										<TooltipTrigger asChild>
											<Button type="button" variant="ghost" size="icon-lg" data-testid="pause-run" aria-pressed={pause.on}
												aria-label={t(pause.on ? 'textInput.continueRun' : 'textInput.pauseRun')} onClick={() => pause.set(!pause.on)}
												className="size-[30px] shrink-0 rounded-full text-muted-foreground hover:text-foreground">
												{pause.on ? <Play className="size-4" /> : <Pause className="size-4" />}
											</Button>
										</TooltipTrigger>
										<TooltipContent>{t(pause.on ? 'textInput.continueRun' : 'textInput.pauseRun')}</TooltipContent>
									</Tooltip>
								)}
								<Tooltip>
									<TooltipTrigger asChild>
										{sendButton.mode === 'send' ? (
											<Button id={isBeside ? undefined : 'tour-send-button'} data-composer-send type="button" onClick={sendButton.onClick}
												disabled={sendButton.disabled} size="icon-lg" aria-label={sendButton.tooltip}
												className="btn-brand size-[30px] shrink-0 rounded-full border-0">
												<ArrowUp className="size-4" />
											</Button>
										) : (
											<Button type="button" onClick={sendButton.onClick} disabled={sendButton.disabled}
												size="icon-lg" aria-label={sendButton.tooltip}
												className={cn('size-[30px] shrink-0 rounded-full border-0 bg-foreground text-background',
													'hover:bg-foreground/90', sendButton.mode === 'stopping' && 'animate-pulse opacity-80')}>
												<span className="block size-3 rounded-[3px] bg-current" aria-hidden />
											</Button>
										)}
									</TooltipTrigger>
									<TooltipContent>{sendButton.tooltip}</TooltipContent>
								</Tooltip>
								{/* Stop stays where it is; what was typed meanwhile gets its own button. */}
								{sendButton.mode !== 'send' && onQueue && hasContent && (
									<Tooltip>
										<TooltipTrigger asChild>
											<Button type="button" data-testid="queue-send" onClick={handleSend} disabled={disabled || sendDisabled || hasProcessing}
												size="icon-lg" aria-label={t('messageQueue.add')} className="btn-brand size-[30px] shrink-0 rounded-full border-0">
												<ArrowUp className="size-4" />
											</Button>
										</TooltipTrigger>
										<TooltipContent>{t('messageQueue.add')}</TooltipContent>
									</Tooltip>
								)}
							</div>
							<input ref={fileInputRef} type="file" multiple accept={acceptAttr} onChange={handleFileSelect} className="hidden" />
						</div>
					</div>

				</div>
				{(metaLeft || footerLeft || footerRight) && (
					<div className="composer-meta flex min-w-0 items-center justify-between gap-2 px-2 pt-1">
						<div className="composer-meta-leading flex min-w-0 items-center gap-1">{metaLeft}</div>
						<div className="composer-meta-trailing flex min-w-0 shrink-0 items-center justify-end gap-1">{footerRight}{footerLeft}</div>
					</div>
				)}

					{/* Slash command menu — anchored ``absolute bottom-full`` so it floats *above*
					    the pill. Only mounts when there's something to show. */}
					{commandItems && commandItems.length > 0 && (
						<SlashCommandMenu
						ref={slashMenuRef}
						open={slashMenuOpen}
						items={commandItems}
						query={slashQuery}
						selectedIds={selectedIds}
						onToggle={handleToggleCommand}
						onConfirm={handleCloseSlashMenu}
						onClose={handleCloseSlashMenu}
						/>
					)}
				</div>
		);
	},
);

TextInput.displayName = 'TextInput';
