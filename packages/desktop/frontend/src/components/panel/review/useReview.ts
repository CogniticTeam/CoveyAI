import { useQueries, useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { workspaceApi, type ReviewFile, type ReviewPatch } from '@/api';
import { EMPTY_REVIEW, reviewComments, type ReviewComment } from '@/lib/review/comments';
import { anchorAt, locateAnchor, parsePatch, type DiffRow } from '@/lib/review/diffRows';

export interface LoadedPatch extends ReviewPatch {
	patch: string;
	rows: DiffRow[];
}

const loadPatch = async (session: string, file: ReviewFile): Promise<LoadedPatch> => {
	const data = await workspaceApi.tora.reviewFile(session, file.path, file.old_path);
	if (data.error_code) throw new Error(data.error_code);
	const patch = data.patch ?? '';
	return { ...data, patch, rows: parsePatch(patch) };
};

/** The file a comment is about; one that was renamed since is found by its former name. */
const fileOf = (files: ReviewFile[], comment: ReviewComment) =>
	files.find(file => file.path === comment.path) ?? files.find(file => file.old_path === comment.path);

/**
 * The changes of one conversation and the comments on them.
 *
 * Files with comments are read along with the open one, so a comment follows its line, or is marked outdated,
 * in every file and not only in the one on screen.
 */
export function useReview(session: string | null, cwd: string | null, running: boolean, selected: string | null) {
	const review = useSyncExternalStore(reviewComments.subscribe, () => (session ? reviewComments.read(session) : EMPTY_REVIEW));
	const list = useQuery({
		queryKey: ['tora', 'review', session, cwd, 'list'],
		queryFn: () => workspaceApi.tora.review(session!),
		enabled: Boolean(session && cwd),
		refetchOnMount: 'always',
		retry: false,
	});
	const { refetch } = list;
	// A finished reply is when the files may have changed.
	const wasRunning = useRef(running);
	useEffect(() => {
		if (wasRunning.current && !running) void refetch();
		wasRunning.current = running;
	}, [running, refetch]);

	const files = useMemo(() => list.data?.files ?? [], [list.data]);
	const wanted = useMemo(() => {
		const paths = new Set(review.comments.map(comment => fileOf(files, comment)?.path));
		return files.filter(file => file.path === selected || paths.has(file.path));
	}, [files, review.comments, selected]);
	const version = list.dataUpdatedAt;
	const patches = useQueries({
		queries: wanted.map(file => ({
			queryKey: ['tora', 'review', session, cwd, 'file', file.path, file.old_path ?? '', version],
			queryFn: () => loadPatch(session!, file),
			staleTime: Infinity,
			gcTime: 30_000,
			retry: false,
		})),
	});
	const loaded = new Map(wanted.map((file, i) => [file.path, patches[i]]));

	// Keeps showing the previous lines while a refreshed file is on its way.
	const [previous, setPrevious] = useState<{ key: string; patch: LoadedPatch } | null>(null);
	const current = selected ? loaded.get(selected) : undefined;
	const currentKey = `${session}\n${selected}`;
	if (current?.data && (previous?.key !== currentKey || previous.patch !== current.data)) setPrevious({ key: currentKey, patch: current.data });
	const patch = current?.data ?? (previous?.key === currentKey && !current?.isError ? previous.patch : undefined);

	const settled = patches.map(query => query.dataUpdatedAt).join();
	useEffect(() => {
		if (!session || !list.isSuccess || list.isFetching) return;
		const moved = new Map<string, Partial<ReviewComment>>();
		for (const comment of review.comments) {
			const file = fileOf(files, comment);
			const data = file && loaded.get(file.path)?.data;
			// Still loading, or cut off before the line: nothing can be said about it yet.
			if (file && !data) continue;
			const row = data ? locateAnchor(data.rows, comment) : -1;
			if (row < 0) {
				if (!data?.truncated && !comment.outdated) moved.set(comment.id, { outdated: true });
				continue;
			}
			const now = anchorAt(data!.rows, row, file!.path);
			if (comment.outdated || now.line !== comment.line || now.path !== comment.path || now.before.join('\n') !== comment.before.join('\n') || now.after.join('\n') !== comment.after.join('\n')) moved.set(comment.id, { ...now, outdated: undefined });
		}
		reviewComments.place(session, moved);
		// `loaded` is rebuilt on every render; `settled` changes when its contents do.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [session, files, review.comments, settled, list.isSuccess, list.isFetching]);

	return { review, list, files, patch, patchFailed: Boolean(current?.isError), retryPatch: () => void current?.refetch() };
}
