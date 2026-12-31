import { Loader2, MessageSquare, Pin, Search, X } from 'lucide-react';
import { Dialog as DialogPrimitive } from 'radix-ui';
import { Fragment, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { findMatchRanges, searchTerms } from '../../../../../core/src/search-text.js';
import { sessionHistoryKind } from '../../../../../core/src/session-mode.js';
import type { SessionView } from '@/api';
import { sessionApi } from '@/api/session';
import { Kbd } from '@/components/ui/kbd';
import { formatLocale } from '@/i18n';
import { useTranslation } from '@/i18n/useI18n';
import { maskTitle } from '@/lib/secretScope';
import { pinnedAt } from '@/lib/sessionPins';
import { cn } from '@/lib/utils';

type Row = { id: string; name: string; updatedAt: string; pinnedAt?: string | null; snippet: string; messageId?: string | null; matchCount?: number };
type Group = { key: string; rows: Row[] };

const DAY = 86_400_000;

function groupKey(updatedAt: string, now: number): string {
	const start = new Date(now);
	start.setHours(0, 0, 0, 0);
	const time = Date.parse(updatedAt);
	if (!Number.isFinite(time) || time >= start.getTime()) return 'today';
	if (time >= start.getTime() - DAY) return 'yesterday';
	if (time >= start.getTime() - 6 * DAY) return 'week';
	if (time >= start.getTime() - 29 * DAY) return 'month';
	return 'older';
}

/**
 * Highlights every query term inside `text`. Matching follows the search
 * rules (case, full-width forms and whitespace are ignored), so what the
 * server matched is what gets marked.
 */
export function Highlight({ text, terms }: { text: string; terms: string[] }) {
	const ranges = useMemo(() => (terms.length && text ? findMatchRanges(text, terms) : []), [text, terms]);
	if (!ranges.length) return <>{text}</>;
	const parts: ReactNode[] = [];
	let at = 0;
	for (const [start, end] of ranges) {
		if (start > at) parts.push(<Fragment key={`t${at}`}>{text.slice(at, start)}</Fragment>);
		parts.push(<mark key={`m${start}`} data-search-hit className="rounded-[3px] bg-primary-soft px-px text-foreground">{text.slice(start, end)}</mark>);
		at = end;
	}
	if (at < text.length) parts.push(<Fragment key={`t${at}`}>{text.slice(at)}</Fragment>);
	return <>{parts}</>;
}

/** `pinnedAt` is set for conversations pinned to the top of the sidebar. */
export type SearchableConversation = { id: string; name: string; updatedAt: string; pinnedAt?: string | null };
export type MessageSearchHit = { id: string; snippet: string; messageId?: string | null; matchCount?: number };
/** Where a picked result should land: the matching message, with the query to find in it. */
export type SearchPickTarget = { query: string; messageId?: string | null };

/**
 * Sidebar "Search" palette (desktop): titles match instantly from the loaded
 * list, message text is searched by the local server. Only conversations that
 * the sidebar itself lists are shown, so a hit never opens a chat-mode or
 * foreign record.
 */
export function SearchConversationsDialog({ open, onOpenChange, agentId, sessions }: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	agentId: string | null;
	sessions: SessionView[];
}) {
	const { t } = useTranslation();
	const navigate = useNavigate();
	const conversations = useMemo(() => sessions
		.filter(view => sessionHistoryKind(view.session.config) === 'work')
		.map(view => ({
			id: view.session.id,
			name: view.session.config.name || t('chat.newConversation'),
			updatedAt: String(view.session.updated_at ?? view.session.created_at ?? ''),
			pinnedAt: pinnedAt(view),
		})), [sessions, t]);
	const searchMessages = useCallback(async (query: string, signal: AbortSignal) =>
		agentId ? (await sessionApi.search(query, agentId, signal)).results.map(hit => ({ id: hit.id, snippet: hit.snippet, messageId: hit.message_id ?? null, matchCount: hit.match_count })) : [], [agentId]);
	return <ConversationSearchPalette open={open} onOpenChange={onOpenChange} conversations={conversations}
		searchMessages={agentId ? searchMessages : undefined}
		onPick={(id, target) => { if (agentId) navigate(`/chat/${agentId}/${id}`, target ? { state: { find: target } } : undefined); }} />;
}

/**
 * The palette itself, shared with the web client, which searches the
 * conversations kept in the browser instead of the local server.
 */
export function ConversationSearchPalette({ open, onOpenChange, conversations, searchMessages, onPick }: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	conversations: SearchableConversation[];
	/** Message-text search; resolves to hits among `conversations`, newest first. */
	searchMessages?: (query: string, signal: AbortSignal) => Promise<MessageSearchHit[]>;
	/** `target` is set when a query was typed: open the conversation at that match. */
	onPick: (id: string, target?: SearchPickTarget) => void;
}) {
	const { t, i18n } = useTranslation();
	const [query, setQuery] = useState('');
	const [hits, setHits] = useState<MessageSearchHit[] | null>(null);
	const [searching, setSearching] = useState(false);
	const [active, setActive] = useState(0);
	// Captured when the palette opens so date groups stay stable while typing.
	const [now, setNow] = useState(0);
	const listRef = useRef<HTMLDivElement>(null);
	const trimmed = query.trim();
	const terms = useMemo(() => searchTerms(trimmed), [trimmed]);

	const visible = useMemo(() => [...conversations].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), [conversations]);

	useEffect(() => {
		if (open) setNow(Date.now());
		else { setQuery(''); setHits(null); setActive(0); }
	}, [open]);

	// Message text may need a server; wait for a short pause in typing.
	useEffect(() => {
		if (!open || !searchMessages || !terms.length) { setHits(null); setSearching(false); return; }
		const controller = new AbortController();
		setSearching(true);
		const timer = window.setTimeout(() => {
			searchMessages(trimmed, controller.signal)
				.then(result => { if (!controller.signal.aborted) setHits(result); })
				.catch(() => { if (!controller.signal.aborted) setHits([]); })
				.finally(() => { if (!controller.signal.aborted) setSearching(false); });
		}, 160);
		return () => { controller.abort(); window.clearTimeout(timer); };
	}, [open, searchMessages, trimmed, terms.length]);

	const rows = useMemo<Row[]>(() => {
		if (!terms.length) return [...visible.filter(row => row.pinnedAt), ...visible.filter(row => !row.pinnedAt).slice(0, 60)].map(row => ({ ...row, snippet: '' }));
		const known = new Map(visible.map(row => [row.id, row]));
		const byTitle = visible.filter(row => terms.every(term => findMatchRanges(row.name, [term]).length > 0));
		const out = new Map<string, Row>(byTitle.map(row => [row.id, { ...row, snippet: '' }]));
		for (const hit of hits ?? []) {
			const row = known.get(hit.id);
			if (!row) continue;
			const snippet = hit.snippet.trim();
			out.set(hit.id, { ...row, snippet: snippet || out.get(hit.id)?.snippet || '', messageId: hit.messageId ?? null, matchCount: hit.matchCount });
		}
		return [...out.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	}, [visible, hits, terms]);

	const groups = useMemo<Group[]>(() => {
		const order = ['pinned', 'today', 'yesterday', 'week', 'month', 'older'];
		const map = new Map<string, Row[]>();
		// Before typing, pinned conversations lead like in the sidebar; once a query
		// is typed they appear under their dates like any other match, marked with a pin.
		const browsing = !terms.length;
		const pinned = browsing ? rows.filter(row => row.pinnedAt).sort((a, b) => b.pinnedAt!.localeCompare(a.pinnedAt!)) : [];
		if (pinned.length) map.set('pinned', pinned);
		for (const row of rows) {
			if (browsing && row.pinnedAt) continue;
			const key = groupKey(row.updatedAt, now);
			map.set(key, [...(map.get(key) ?? []), row]);
		}
		return order.filter(key => map.has(key)).map(key => ({ key, rows: map.get(key)! }));
	}, [rows, now, terms.length]);

	useEffect(() => { setActive(0); }, [trimmed]);
	useEffect(() => {
		listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
	}, [active]);

	const openRow = (row: Row | undefined) => {
		if (!row) return;
		onOpenChange(false);
		onPick(row.id, trimmed ? { query: trimmed, messageId: row.messageId ?? null } : undefined);
	};

	const dateFormat = useMemo(() => new Intl.DateTimeFormat(formatLocale(i18n.language), { month: 'short', day: 'numeric' }), [i18n.language]);
	const timeFormat = useMemo(() => new Intl.DateTimeFormat(formatLocale(i18n.language), { hour: '2-digit', minute: '2-digit' }), [i18n.language]);
	const stamp = (value: string) => {
		const time = Date.parse(value);
		if (!Number.isFinite(time)) return '';
		return groupKey(value, now) === 'today' ? timeFormat.format(time) : dateFormat.format(time);
	};

	let index = -1;
	return (
		<DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
			<DialogPrimitive.Portal>
				<DialogPrimitive.Overlay className="app-no-drag fixed inset-0 z-50 bg-scrim duration-200 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0" />
				<DialogPrimitive.Content
					data-testid="conversation-search"
					aria-describedby={undefined}
					className="app-no-drag fixed top-[14vh] left-1/2 z-50 flex max-h-[68vh] w-[min(640px,calc(100%-2rem))] -translate-x-1/2 flex-col overflow-hidden rounded-2xl border border-border bg-popover text-popover-foreground shadow-[0_24px_60px_-12px_rgba(0,0,0,0.28)] outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-98 data-closed:animate-out data-closed:fade-out-0"
					onKeyDown={event => {
						if (event.key === 'ArrowDown') { event.preventDefault(); setActive(current => Math.min(rows.length - 1, current + 1)); }
						if (event.key === 'ArrowUp') { event.preventDefault(); setActive(current => Math.max(0, current - 1)); }
						if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); openRow(groups.flatMap(group => group.rows)[active]); }
					}}
				>
					<DialogPrimitive.Title className="sr-only">{t('conversationSearch.title')}</DialogPrimitive.Title>
					<div className="flex h-14 shrink-0 items-center gap-3 border-b border-border px-4">
						<Search className="size-[18px] shrink-0 text-muted-foreground" aria-hidden />
						<input
							autoFocus
							value={query}
							onChange={event => setQuery(event.target.value)}
							placeholder={t('conversationSearch.placeholder')}
							aria-label={t('conversationSearch.placeholder')}
							role="combobox"
							aria-expanded
							aria-controls="conversation-search-list"
							aria-activedescendant={rows.length ? `conversation-search-${active}` : undefined}
							className="h-full min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-muted-foreground"
						/>
						{searching && <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" aria-label={t('conversationSearch.searching')} />}
						{query && !searching && (
							<button type="button" onClick={() => setQuery('')} aria-label={t('conversationSearch.clear')}
								className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-row-hover hover:text-foreground">
								<X className="size-3.5" />
							</button>
						)}
					</div>
					<div ref={listRef} id="conversation-search-list" role="listbox" className="min-h-0 flex-1 overflow-y-auto p-2">
						{groups.length === 0 ? (
							<div className="flex flex-col items-center gap-1 px-6 py-14 text-center">
								<p className="text-sm font-medium">{terms.length ? (searching ? t('conversationSearch.searching') : t('conversationSearch.noResults')) : t('conversationSearch.empty')}</p>
								{terms.length > 0 && !searching && <p className="text-[13px] text-muted-foreground">{t('conversationSearch.noResultsHint')}</p>}
							</div>
						) : groups.map(group => (
							<div key={group.key} role="group" aria-label={t(`conversationSearch.groups.${group.key}`)} className="pb-1">
								<div className="px-3 pt-2.5 pb-1.5 text-xs font-medium text-muted-foreground">{t(`conversationSearch.groups.${group.key}`)}</div>
								{group.rows.map(row => {
									index += 1;
									const current = index;
									return (
										<div
											key={row.id}
											id={`conversation-search-${current}`}
											data-index={current}
											role="option"
											aria-selected={active === current}
											onMouseMove={() => setActive(current)}
											onClick={() => openRow(row)}
											className={cn('flex cursor-pointer items-start gap-3 rounded-lg px-3 py-2.5', active === current && 'bg-row-hover')}
										>
											<MessageSquare className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
											<div className="min-w-0 flex-1">
												<div className="flex items-center gap-1.5 text-sm text-foreground">
													<span className="truncate"><Highlight text={maskTitle(row.name)} terms={terms} /></span>
													{row.pinnedAt && <Pin data-testid="search-pin-mark" className="size-3 shrink-0 rotate-45 text-muted-foreground" aria-label={t('conversationList.pinned')} role="img" />}
												</div>
												{row.snippet && <div className="mt-0.5 line-clamp-2 text-[13px] leading-5 text-muted-foreground"><Highlight text={maskTitle(row.snippet)} terms={terms} /></div>}
												{!!row.matchCount && row.matchCount > 1 && <div className="mt-0.5 text-xs text-muted-foreground">{t('conversationSearch.matchCount', { count: row.matchCount })}</div>}
											</div>
											<span className="shrink-0 pt-0.5 text-xs text-muted-foreground tabular-nums">{stamp(row.updatedAt)}</span>
										</div>
									);
								})}
							</div>
						))}
					</div>
					<div className="flex h-9 shrink-0 items-center gap-4 border-t border-border px-4 text-xs text-muted-foreground">
						<span className="flex items-center gap-1.5"><Kbd>↑</Kbd><Kbd>↓</Kbd>{t('conversationSearch.navigate')}</span>
						<span className="flex items-center gap-1.5"><Kbd>↵</Kbd>{t('conversationSearch.open')}</span>
						<span className="flex items-center gap-1.5"><Kbd>esc</Kbd>{t('conversationSearch.close')}</span>
					</div>
				</DialogPrimitive.Content>
			</DialogPrimitive.Portal>
		</DialogPrimitive.Root>
	);
}
