import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { searchTerms } from '../../../../../core/src/search-text.js';
import { useTranslation } from '@/i18n/useI18n';
import { clearMatches, findInMessages, type FindMatch, paintMatches, revealMatch } from '@/lib/findInPage';
import { cn } from '@/lib/utils';

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/** Where to start: set when the conversation was opened from a search result. */
export type FindTarget = { query: string; messageId?: string | null; key: string };

/**
 * Find in the open conversation (⌘F / Ctrl+F): count, previous / next
 * (Enter, Shift+Enter, ⌘G), Esc to close. Highlights with the CSS Custom
 * Highlight API, so message rendering and selection are never touched.
 */
export function FindInConversation({ rootRef, sessionId, target }: {
	rootRef: RefObject<HTMLElement | null>;
	sessionId: string | null;
	target?: FindTarget | null;
}) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState('');
	const [matches, setMatches] = useState<FindMatch[]>([]);
	const [current, setCurrent] = useState(0);
	const inputRef = useRef<HTMLInputElement>(null);
	const matchesRef = useRef<FindMatch[]>([]);
	const currentRef = useRef(0);
	useEffect(() => { matchesRef.current = matches; currentRef.current = current; }, [matches, current]);
	// A search result asks to land on one message; honoured once, on the first pass that finds it.
	const landing = useRef<{ messageId: string | null; tries: number } | null>(null);
	const terms = useMemo(() => searchTerms(query), [query]);

	const close = useCallback(() => {
		setOpen(false);
		setMatches([]);
		landing.current = null;
		clearMatches();
	}, []);

	// Opened from a search result.
	useEffect(() => {
		if (!target?.query) return;
		setQuery(target.query);
		setOpen(true);
		landing.current = { messageId: target.messageId ?? null, tries: 0 };
	}, [target?.key, target?.query, target?.messageId]);

	// Another conversation: start over unless a search result brought us here.
	const lastSession = useRef(sessionId);
	useEffect(() => {
		if (lastSession.current === sessionId) return;
		lastSession.current = sessionId;
		if (!landing.current) close();
	}, [sessionId, close]);

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			const mod = isMac ? event.metaKey : event.ctrlKey;
			if (mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
				// Leave ⌘F inside other dialogs alone.
				if (document.querySelector('[role="dialog"][data-state="open"]')) return;
				event.preventDefault();
				setOpen(true);
				window.requestAnimationFrame(() => { inputRef.current?.focus(); inputRef.current?.select(); });
			}
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	}, []);

	// Recompute when the query or the messages change (streaming, loading older ones).
	useEffect(() => {
		if (!open) return;
		const root = rootRef.current;
		if (!root) return;
		let timer = 0;
		const run = () => {
			const found = findInMessages(root, terms);
			const previous = matchesRef.current;
			let next = Math.min(currentRef.current, Math.max(0, found.length - 1));
			// Keep the same occurrence selected while text streams in.
			const kept = previous[currentRef.current];
			if (kept) {
				const same = found.findIndex(match => match.range.startContainer === kept.range.startContainer && match.range.startOffset === kept.range.startOffset);
				if (same >= 0) next = same;
			}
			const land = landing.current;
			if (land) {
				const at = found.length ? (land.messageId ? found.findIndex(match => match.messageId === land.messageId) : 0) : -1;
				if (at >= 0) {
					landing.current = null;
					next = at;
					window.requestAnimationFrame(() => revealMatch(found[at]));
				} else if (land.messageId) {
					// The message is there but its text did not match (a title-only hit): show it anyway.
					const message = root.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(land.messageId)}"]`);
					if (message || ++land.tries > 20) {
						landing.current = null;
						message?.scrollIntoView({ block: 'center' });
					}
				}
			}
			matchesRef.current = found;
			currentRef.current = next;
			setMatches(found);
			setCurrent(next);
		};
		timer = window.setTimeout(run, 60);
		const observer = new MutationObserver(() => { window.clearTimeout(timer); timer = window.setTimeout(run, 150); });
		observer.observe(root, { childList: true, subtree: true, characterData: true });
		return () => { window.clearTimeout(timer); observer.disconnect(); };
	}, [open, terms, rootRef, sessionId]);

	useEffect(() => {
		if (!open) return;
		paintMatches(matches, current);
	}, [open, matches, current]);

	useEffect(() => () => clearMatches(), []);

	const step = useCallback((delta: number) => {
		if (!matches.length) return;
		setCurrent(index => {
			const next = (index + delta + matches.length) % matches.length;
			revealMatch(matches[next]);
			return next;
		});
	}, [matches]);

	useEffect(() => {
		if (!open) return;
		const onKey = (event: KeyboardEvent) => {
			const mod = isMac ? event.metaKey : event.ctrlKey;
			if (mod && event.key.toLowerCase() === 'g') { event.preventDefault(); step(event.shiftKey ? -1 : 1); }
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	}, [open, step]);

	if (!open) return null;
	const status = !terms.length ? '' : matches.length ? `${current + 1}/${matches.length}` : t('findInConversation.noResults');
	return (
		<div
			role="search"
			data-testid="find-in-conversation"
			className="app-no-drag absolute top-14 right-4 z-30 flex h-10 items-center gap-1 rounded-xl border border-border bg-popover py-1 pr-1 pl-3 text-popover-foreground shadow-[0_8px_24px_-8px_rgba(0,0,0,0.25)] data-open:animate-in"
		>
			<Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
			<input
				ref={inputRef}
				autoFocus
				value={query}
				onChange={event => { setQuery(event.target.value); setCurrent(0); }}
				onKeyDown={event => {
					if (event.key === 'Escape') { event.preventDefault(); close(); return; }
					if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); step(event.shiftKey ? -1 : 1); }
				}}
				placeholder={t('findInConversation.placeholder')}
				aria-label={t('findInConversation.placeholder')}
				className="h-full w-52 min-w-0 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
			/>
			<span data-testid="find-count" aria-live="polite" className={cn('min-w-12 shrink-0 text-right text-xs tabular-nums text-muted-foreground', terms.length && !matches.length && 'text-destructive')}>{status}</span>
			<div className="mx-1 h-5 w-px bg-border" aria-hidden />
			<button type="button" onClick={() => step(-1)} disabled={!matches.length} aria-label={t('findInConversation.previous')} title={t('findInConversation.previous')}
				className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-row-hover hover:text-foreground disabled:opacity-40">
				<ChevronUp className="size-4" />
			</button>
			<button type="button" onClick={() => step(1)} disabled={!matches.length} aria-label={t('findInConversation.next')} title={t('findInConversation.next')}
				className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-row-hover hover:text-foreground disabled:opacity-40">
				<ChevronDown className="size-4" />
			</button>
			<button type="button" onClick={close} aria-label={t('findInConversation.close')} title={t('findInConversation.close')}
				className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-row-hover hover:text-foreground">
				<X className="size-4" />
			</button>
		</div>
	);
}
