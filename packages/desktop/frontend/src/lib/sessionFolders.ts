import type { SessionView } from '@/api';

/** Sidebar filter: every conversation, those in no folder, or one folder's id. */
export type FolderFilter = 'all' | 'none' | string;

const FILTER_KEY = 'covey:sidebar-folder-filter:v1';

/** The folder a conversation is in, or null; a folder that no longer exists counts as none. */
export function folderOf(view: SessionView, folderIds: ReadonlySet<string>): string | null {
	const id = view.session.config.folder_id;
	return typeof id === 'string' && folderIds.has(id) ? id : null;
}

/** Conversations the filter shows, in the order given. */
export function filterByFolder(views: readonly SessionView[], filter: FolderFilter, folderIds: ReadonlySet<string>): SessionView[] {
	if (filter === 'all') return [...views];
	if (filter === 'none') return views.filter(view => !folderOf(view, folderIds));
	if (!folderIds.has(filter)) return [...views];
	return views.filter(view => folderOf(view, folderIds) === filter);
}

/** How many conversations each folder holds, plus 'none'. */
export function folderCounts(views: readonly SessionView[], folderIds: ReadonlySet<string>): Map<string, number> {
	const counts = new Map<string, number>([['none', 0]]);
	for (const id of folderIds) counts.set(id, 0);
	for (const view of views) {
		const id = folderOf(view, folderIds) ?? 'none';
		counts.set(id, (counts.get(id) ?? 0) + 1);
	}
	return counts;
}

export function loadFolderFilter(): FolderFilter {
	try { return localStorage.getItem(FILTER_KEY) || 'all'; } catch { return 'all'; }
}

export function saveFolderFilter(filter: FolderFilter): void {
	try { localStorage.setItem(FILTER_KEY, filter); } catch { /* 仅本次生效 */ }
}

/** Drag payload type for moving a conversation onto a folder. */
export const SESSION_DRAG_TYPE = 'application/x-covey-session';
