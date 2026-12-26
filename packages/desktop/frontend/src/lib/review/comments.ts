/**
 * Review comments waiting to be sent, one list per conversation. They live in localStorage, so closing the
 * panel, switching conversations or restarting the app does not lose what was written.
 */
import type { LineAnchor } from './diffRows';

export interface ReviewComment extends LineAnchor {
	id: string;
	/** What was written; empty until the first save. */
	body: string;
	/** Text in the open editor, if one is open. */
	draft?: string;
	/** The line is no longer in the changes; `line` and `text` are what it was. */
	outdated?: boolean;
}

export interface Review {
	comments: ReviewComment[];
	/** Free text sent along with the comments. */
	note: string;
	time: number;
}

const PREFIX = 'covey:review:v1:';
const KEEP = 30;
export const EMPTY_REVIEW: Review = { comments: [], note: '', time: 0 };
const loaded = new Map<string, Review>();
const listeners = new Set<() => void>();

function read(session: string): Review {
	const known = loaded.get(session);
	if (known) return known;
	let review = EMPTY_REVIEW;
	try {
		const saved = JSON.parse(localStorage.getItem(PREFIX + session) || 'null') as Review | null;
		if (saved && Array.isArray(saved.comments)) review = saved;
	} catch { /* a damaged entry counts as empty */ }
	loaded.set(session, review);
	return review;
}

/** Keeps the most recent reviews only; conversations deleted long ago would otherwise stay behind. */
function prune() {
	const saved = Object.keys(localStorage).filter(key => key.startsWith(PREFIX));
	if (saved.length <= KEEP) return;
	const time = (key: string) => { try { return (JSON.parse(localStorage.getItem(key) || '{}') as Review).time ?? 0; } catch { return 0; } };
	saved.sort((a, b) => time(b) - time(a)).slice(KEEP).forEach(key => localStorage.removeItem(key));
}

function write(session: string, change: Partial<Review>) {
	const next = { ...read(session), ...change, time: Date.now() };
	loaded.set(session, next);
	try {
		// Temporary chats leave nothing on disk; their ids say so.
		if (session.startsWith('temp-')) { /* kept in memory only */ }
		else if (!next.comments.length && !next.note) localStorage.removeItem(PREFIX + session);
		else {
			const fresh = !localStorage.getItem(PREFIX + session);
			localStorage.setItem(PREFIX + session, JSON.stringify(next));
			if (fresh) prune();
		}
	} catch { /* storage full: the comments still work until the app closes */ }
	listeners.forEach(listener => listener());
}

const update = (session: string, id: string, change: (comment: ReviewComment) => ReviewComment | null) =>
	write(session, { comments: read(session).comments.flatMap(comment => (comment.id === id ? change(comment) ?? [] : comment)) });

/** An open editor becomes the comment, or disappears when nothing was written. */
function settle(comment: ReviewComment): ReviewComment | null {
	const { draft, ...rest } = comment;
	const body = draft?.trim() || comment.body;
	return body ? { ...rest, body } : null;
}

export const reviewComments = {
	/** Opens an editor at a line, or returns to the one already open there. */
	open(session: string, anchor: LineAnchor) {
		const { comments } = read(session);
		if (comments.some(c => c.draft !== undefined && !c.body && c.path === anchor.path && c.side === anchor.side && c.line === anchor.line)) return;
		write(session, { comments: [...comments, { ...anchor, id: crypto.randomUUID(), body: '', draft: '' }] });
	},
	edit: (session: string, id: string) => update(session, id, comment => ({ ...comment, draft: comment.body })),
	type: (session: string, id: string, draft: string) => update(session, id, comment => ({ ...comment, draft })),
	save: (session: string, id: string) => update(session, id, settle),
	cancel: (session: string, id: string) => update(session, id, comment => settle({ ...comment, draft: undefined })),
	remove: (session: string, id: string) => update(session, id, () => null),
	saveAll: (session: string) => write(session, { comments: read(session).comments.flatMap(comment => settle(comment) ?? []) }),
	note: (session: string, note: string) => write(session, { note }),
	/** Moves comments to where their lines are now. */
	place(session: string, moved: Map<string, Partial<ReviewComment>>) {
		if (moved.size) write(session, { comments: read(session).comments.map(comment => ({ ...comment, ...moved.get(comment.id) })) });
	},
	clear: (session: string) => write(session, { comments: [], note: '' }),
	/** Puts back a review that could not be sent, ahead of anything written since. */
	restore(session: string, sent: Pick<Review, 'comments' | 'note'>) {
		const { comments, note } = read(session);
		write(session, { comments: [...sent.comments, ...comments], note: note || sent.note });
	},
	read,
	subscribe(listener: () => void) {
		listeners.add(listener);
		return () => { listeners.delete(listener); };
	},
};
