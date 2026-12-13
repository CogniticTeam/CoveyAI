import type { SessionView } from '@/api';

/** When the conversation was pinned, or null when it is not pinned. */
export function pinnedAt(view: SessionView): string | null {
	const value = view.session.config.pinned_at;
	return typeof value === 'string' && value ? value : null;
}

const activity = (view: SessionView) => String(view.session.updated_at ?? view.session.created_at ?? '');

/**
 * Sidebar order: pinned conversations first (the one pinned last on top),
 * then everything else by latest activity. Returns a new array.
 */
export function orderSessionsForSidebar(views: readonly SessionView[]): SessionView[] {
	return [...views].sort((a, b) => {
		const pa = pinnedAt(a), pb = pinnedAt(b);
		if (pa && pb) return pb.localeCompare(pa) || activity(b).localeCompare(activity(a));
		if (pa) return -1;
		if (pb) return 1;
		return activity(b).localeCompare(activity(a));
	});
}
