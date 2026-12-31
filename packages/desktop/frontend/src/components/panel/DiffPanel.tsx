import { ArrowLeft, ChevronDown, ChevronUp, FileDiff, GitCompare, RotateCw } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

import type { ReviewFile } from '@/api';
import { SecretArea } from '@/components/chat/SecretReveal';
import { PanelEmpty } from '@/components/panel/PanelEmpty';
import { CommentItem } from '@/components/panel/review/CommentThread';
import { DiffLines } from '@/components/panel/review/DiffLines';
import { FileCounts, FileStatus, ReviewFiles } from '@/components/panel/review/ReviewFiles';
import { ReviewSummary } from '@/components/panel/review/ReviewSummary';
import { useReview, type LoadedPatch } from '@/components/panel/review/useReview';
import { Button } from '@/components/ui/button';
import { Skeleton, SkeletonGroup } from '@/components/ui/skeleton';
import { formatLocale } from '@/i18n';
import { useTranslation } from '@/i18n/useI18n';
import { canOpenOfficeFiles, officeAction } from '@/lib/officeFiles';
import { reviewComments, type ReviewComment } from '@/lib/review/comments';
import { anchorAt, locateAnchor, parsePatch, splitPath, splitRecorded } from '@/lib/review/diffRows';
import { reviewMessage } from '@/lib/review/message';
import { cn } from '@/lib/utils';

/** The files one reply changed, with the differences it recorded at the time. */
export interface ReviewFocus {
	files: string[];
	diff: string;
}

interface DiffPanelProps {
	sessionId: string | null;
	/** The conversation's folder as the session stores it. */
	cwd: string | null;
	/** A reply is being written. */
	running: boolean;
	/** Opened from one reply: start with its files only. */
	focus?: ReviewFocus | null;
	onClearFocus?: () => void;
	/** Why nothing can be sent right now, in the composer's words; empty when it can. */
	blocked?: string;
	/** Resolves whether the message joined the queue when a reply is running; nothing when it went out at once. */
	onSend: (text: string) => Promise<boolean> | undefined;
	/** The conversation's latest error; a new one right after sending means the review did not go out. */
	sendError?: Error | null;
}

const OFFICE = /\.(docx|xlsx|pptx)$/i;

/** Word, Excel and PowerPoint have no lines to compare; the file itself is one click away. */
function OfficeNotice({ path }: { path: string }) {
	const { t } = useTranslation();
	const open = async () => {
		const { status } = await officeAction('open', path);
		if (status !== 'ok') toast.error(t(status === 'missing' ? 'officeFile.missing' : 'officeFile.openFailed'));
	};
	return (
		<div data-testid="review-office" className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground">
			{t('review.nothing.office', { app: t(`officeFile.kind.${path.split('.').at(-1)!.toLowerCase()}`) })}
			{canOpenOfficeFiles() && <Button variant="outline" size="sm" onClick={() => void open()}>{t('officeFile.open')}</Button>}
		</div>
	);
}

/** From this width on the list stays beside the lines instead of giving way to them. */
const WIDE = 560;

/**
 * Review of what changed in the conversation's folder: files, lines, comments on lines, and one message that
 * carries all comments to the AI. It never stages, commits or restores anything.
 */
export function DiffPanel(props: DiffPanelProps) {
	// Selection and open views belong to one conversation.
	return <Review key={props.sessionId ?? ''} {...props} />;
}

function Review({ sessionId, cwd, running, focus, onClearFocus, blocked = '', onSend, sendError = null }: DiffPanelProps) {
	const { t, i18n } = useTranslation();
	const [selected, setSelected] = useState<string | null>(null);
	const [summary, setSummary] = useState(false);
	const [target, setTarget] = useState<{ row: number } | null>(null);
	const [jump, setJump] = useState<ReviewComment | null>(null);
	const root = useRef<HTMLDivElement>(null);
	const sent = useRef<{ comments: ReviewComment[]; note: string; error: Error | null; started: boolean } | null>(null);
	const [wide, setWide] = useState(false);
	useLayoutEffect(() => {
		const element = root.current;
		if (!element) return;
		const read = () => setWide(element.clientWidth >= WIDE);
		read();
		const observer = new ResizeObserver(read);
		observer.observe(element);
		return () => observer.disconnect();
	}, []);

	const { review, list, files: changed, patch: livePatch, patchFailed, retryPatch } = useReview(sessionId, cwd, running, selected);
	const data = list.data;

	// The reply names files the way the AI did: relative to its folder, or absolute with or without links resolved.
	const focused = useMemo(() => {
		if (!focus || !data?.root) return null;
		const base = data.cwd ?? data.root;
		const absolute = (path: string) => {
			const clean = path.replace(/\\/g, '/').replace(/^\.\//, '');
			if (cwd && clean.startsWith(`${cwd}/`)) return `${base}/${clean.slice(cwd.length + 1)}`;
			return /^(?:\/|[A-Za-z]:\/)/.test(clean) ? clean : `${base}/${clean}`;
		};
		const wanted = new Set(focus.files.map(absolute));
		return changed.filter(file => wanted.has(file.path) || wanted.has(`${data.root}/${file.path}`));
	}, [focus, data, changed, cwd]);
	// Committed or undone since: the lines are gone from the folder's changes, so what was recorded is shown.
	const recorded = useMemo(() => (focus && !focused?.length && !list.isLoading ? splitRecorded(focus.diff) : []), [focus, focused, list.isLoading]);
	const history = recorded.length > 0;
	const files = useMemo<ReviewFile[]>(() => (history
		? recorded.map(file => ({ path: file.path, status: file.created ? 'added' : 'modified', added: file.added, removed: file.removed }))
		: focused?.length ? focused : changed), [history, recorded, focused, changed]);
	const pastPatch = useMemo<LoadedPatch | undefined>(() => {
		const file = history ? recorded.find(entry => entry.path === selected) : undefined;
		return file && { patch: file.patch, rows: parsePatch(file.patch) };
	}, [history, recorded, selected]);
	const patch = history ? pastPatch : livePatch;

	const index = files.findIndex(file => file.path === selected);
	const file = files[index] as ReviewFile | undefined;
	const only = files.length === 1 ? files[0].path : null;
	const firstPath = files[0]?.path ?? null;
	useEffect(() => { if (focus) { setSummary(false); setSelected(null); } }, [focus]);
	useEffect(() => {
		// One file, or room for both: there is no reason to make someone pick first.
		if (!file && (wide ? firstPath : only)) setSelected(wide ? firstPath : only);
	}, [file, wide, only, firstPath]);

	const comments = review.comments;
	const written = comments.filter(comment => comment.body || comment.draft?.trim());
	const counts = useMemo(() => {
		const map = new Map<string, number>();
		for (const comment of comments) if (comment.body) map.set(comment.path, (map.get(comment.path) ?? 0) + 1);
		return map;
	}, [comments]);
	const inFile = useMemo(() => (history ? [] : comments.filter(comment => comment.path === selected)), [history, comments, selected]);
	const placed = useMemo(() => (patch ? inFile.flatMap(comment => {
		const row = locateAnchor(patch.rows, comment);
		return row < 0 ? [] : [{ comment, row }];
	}) : []), [inFile, patch]);
	const unplaced = patch ? inFile.filter(comment => !placed.some(entry => entry.comment.id === comment.id)) : [];

	useEffect(() => {
		if (!jump || !patch || jump.path !== selected) return;
		const row = locateAnchor(patch.rows, jump);
		if (row >= 0) setTarget({ row });
		setJump(null);
	}, [jump, patch, selected]);

	const select = (path: string | null) => { setTarget(null); setSelected(path); };
	const openSummary = () => { if (sessionId) reviewComments.saveAll(sessionId); setSummary(true); };
	const send = () => {
		if (!sessionId || !data?.root) return;
		const base = `${data.cwd ?? data.root}/`;
		const pathFor = (path: string) => {
			const full = /^(?:\/|[A-Za-z]:\/)/.test(path) ? path : `${data.root}/${path}`;
			return full.startsWith(base) ? full.slice(base.length) : full;
		};
		reviewComments.saveAll(sessionId);
		const { comments: ready, note } = reviewComments.read(sessionId);
		if (!ready.length) return;
		const order = new Map(changed.map((entry, position) => [entry.path, position]));
		const sorted = [...ready].sort((a, b) => (order.get(a.path) ?? Infinity) - (order.get(b.path) ?? Infinity) || a.path.localeCompare(b.path) || a.line - b.line);
		const queued = onSend(reviewMessage(sorted, note, pathFor, t));
		if (queued) void queued.then(accepted => { if (!accepted) reviewComments.restore(sessionId, { comments: ready, note }); });
		else sent.current = { comments: ready, note, error: sendError, started: false };
		reviewComments.clear(sessionId);
		setSummary(false);
		// What the AI changes next may be other files than the reply the panel was opened from.
		onClearFocus?.();
	};
	useEffect(() => {
		const last = sent.current;
		if (!last || !sessionId) return;
		if (running) { last.started = true; return; }
		if (!last.started) return;
		sent.current = null;
		if (sendError && sendError !== last.error) reviewComments.restore(sessionId, last);
	}, [running, sendError, sessionId]);

	let body;
	if (summary && sessionId) {
		body = <ReviewSummary session={sessionId} comments={written} note={review.note} blocked={blocked} hint={running ? t('review.queued') : ''} onBack={() => setSummary(false)} onSend={send}
			onOpen={comment => { setSummary(false); onClearFocus?.(); select(comment.path); setJump(comment); }} />;
	} else if (!history && (!sessionId || !cwd)) {
		body = <PanelEmpty icon={GitCompare} title={t('review.empty.noFolder')} description={t('review.empty.noFolderHint')} />;
	} else if (!history && list.isPending) {
		body = <SkeletonGroup className="flex flex-col gap-3 p-4">{[70, 52, 61, 45].map(width => <Skeleton key={width} className="h-4" style={{ width: `${width}%` }} />)}</SkeletonGroup>;
	} else if (!files.length) {
		const code = data?.error_code;
		const failed = list.isError || code === 'git_diff_failed';
		const reason = failed ? 'failed' : code === 'folder_missing' ? 'missing' : code === 'no_workspace' ? 'noFolder' : code ? 'noHistory' : 'clean';
		body = (
			<div className="flex min-h-0 flex-1 flex-col items-center justify-center">
				<PanelEmpty className="flex-none" icon={reason === 'clean' ? FileDiff : GitCompare} title={t(`review.empty.${reason}`)} description={t(`review.empty.${reason}Hint`)} />
				<Button variant="outline" size="sm" disabled={list.isFetching} onClick={() => void list.refetch()}>{t('review.refresh')}</Button>
			</div>
		);
	} else {
		const showList = wide || !file;
		body = (
			<div className="flex min-h-0 flex-1">
				{showList && (
					<div className={cn('flex min-h-0 flex-col', wide ? 'w-56 shrink-0 border-e border-border' : 'flex-1')}>
						<ListHeader files={files} total={history || focused?.length ? files.length : data?.total ?? files.length} counts={history || focused?.length ? undefined : data} fetching={list.isFetching} onRefresh={history ? undefined : () => void list.refetch()} />
						{focus && (history || focused?.length) ? (
							<div className="flex items-center gap-2 px-3 pb-1.5 text-xs text-muted-foreground">
								<span className="min-w-0 flex-1">{t(history ? 'review.focus.past' : 'review.focus.reply')}</span>
								<button type="button" className="shrink-0 cursor-pointer rounded-sm text-foreground underline-offset-4 outline-none hover:underline focus-visible:underline" onClick={() => { select(null); onClearFocus?.(); }}>{t('review.focus.all')}</button>
							</div>
						) : <p className="px-3 pb-1.5 text-xs text-muted-foreground">{t(`review.source.${data?.source ?? 'git'}`, { time: data?.base_at ? new Date(data.base_at).toLocaleString(formatLocale(i18n.language), { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '' })}</p>}
						<div className="min-h-0 flex-1 overflow-y-auto">
							<ReviewFiles files={files} selected={wide ? selected : null} counts={counts} onSelect={select} />
							{!history && data && data.total > data.files.length && !focused?.length && <p className="px-3 pb-3 text-xs text-muted-foreground">{t('review.listCut', { count: data.files.length })}</p>}
							{!history && data?.incomplete && <p className="px-3 pb-3 text-xs text-muted-foreground">{t('review.incomplete')}</p>}
						</div>
					</div>
				)}
				{file && (
					<div className="flex min-h-0 min-w-0 flex-1 flex-col">
						<div className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-1.5">
							{!wide && files.length > 1 && <Button variant="ghost" size="icon-sm" aria-label={t('review.backToFiles')} title={t('review.backToFiles')} onClick={() => select(null)}><ArrowLeft /></Button>}
							<span className="flex min-w-0 flex-1 items-baseline gap-1.5 ps-1.5" title={file.path}>
								<span className="min-w-0 shrink truncate text-[13px] font-medium">{splitPath(file.path).name}</span>
								<span className="min-w-0 flex-[0_1000_auto] truncate text-[11px] text-muted-foreground">{file.old_path ? t('review.renamedFrom', { path: file.old_path }) : splitPath(file.path).dir}</span>
							</span>
							<FileStatus file={file} />
							<FileCounts file={file} />
							{files.length > 1 ? (
								<span className="flex shrink-0">
									<Button variant="ghost" size="icon-xs" disabled={index <= 0} aria-label={t('review.previous')} title={t('review.previous')} onClick={() => select(files[index - 1].path)}><ChevronUp /></Button>
									<Button variant="ghost" size="icon-xs" disabled={index >= files.length - 1} aria-label={t('review.next')} title={t('review.next')} onClick={() => select(files[index + 1].path)}><ChevronDown /></Button>
								</span>
							) : !wide && !history && <Button variant="ghost" size="icon-xs" disabled={list.isFetching} aria-label={t('review.refresh')} title={t('review.refresh')} onClick={() => void list.refetch()}><RotateCw className={cn(list.isFetching && 'animate-spin')} /></Button>}
						</div>
						{only && !wide && focus && <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-1.5 text-xs text-muted-foreground">
							<span className="min-w-0 flex-1">{t(history ? 'review.focus.past' : 'review.focus.reply')}</span>
							<button type="button" className="shrink-0 cursor-pointer rounded-sm text-foreground underline-offset-4 outline-none hover:underline focus-visible:underline" onClick={() => { select(null); onClearFocus?.(); }}>{t('review.focus.all')}</button>
						</div>}
						{unplaced.length > 0 && sessionId && (
							<div className="max-h-[40%] shrink-0 overflow-y-auto border-b border-border px-3 py-2">
								<p className="mb-1.5 text-xs text-muted-foreground">{t('review.outdatedHint')}</p>
								<ul className="flex flex-col gap-2">
									{unplaced.map(comment => (
										<li key={comment.id}>
											<p className="truncate font-code text-xs text-muted-foreground line-through">{comment.line} {comment.text.trim()}</p>
											<CommentItem session={sessionId} comment={comment} />
										</li>
									))}
								</ul>
							</div>
						)}
						{!patch ? (patchFailed
							? <div className="flex flex-1 flex-col items-center justify-center gap-3 text-sm text-muted-foreground">{t('review.fileFailed')}<Button variant="outline" size="sm" onClick={retryPatch}>{t('review.retry')}</Button></div>
							: <SkeletonGroup className="flex flex-col gap-2.5 p-4">{[64, 82, 48, 73, 56].map(width => <Skeleton key={width} className="h-3" style={{ width: `${width}%` }} />)}</SkeletonGroup>)
							: patch.rows.length ? (
								<>
									<DiffLines key={file.path} session={sessionId ?? ''} patch={patch.patch} rows={patch.rows} placed={placed} target={target} label={file.path}
										onComment={history || !sessionId ? undefined : row => reviewComments.open(sessionId, anchorAt(patch.rows, row, file.path))} />
									{patch.truncated && <p className="shrink-0 border-t border-border px-3 py-1.5 text-xs text-muted-foreground">{t('review.fileCut')}</p>}
								</>
							) : OFFICE.test(file.path) && file.status !== 'deleted' ? <OfficeNotice path={/^(?:\/|[A-Za-z]:\/)/.test(file.path) ? file.path : `${data?.root}/${file.path}`} />
								: <p className="flex flex-1 items-center justify-center p-6 text-center text-sm text-muted-foreground">{t(`review.nothing.${file.repository ? 'repository' : patch.binary || file.binary ? 'binary' : patch.too_large || file.too_large ? 'large' : patch.missing ? 'missing' : file.status === 'renamed' ? 'renamed' : file.mode_changed ? 'mode' : 'empty'}`)}</p>}
					</div>
				)}
			</div>
		);
	}

	const outdated = written.filter(comment => comment.outdated).length;
	// The dock pads its tools by 1rem; here lines and dividers run to the edge.
	return (
		<div ref={root} data-review className="-m-4 flex min-h-0 flex-1 flex-col">
			<SecretArea className="flex min-h-0 flex-1 flex-col">{body}</SecretArea>
			{!summary && written.length > 0 && (
				<div className="flex shrink-0 items-center gap-3 border-t border-border px-3 py-2">
					<p className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
						{t('review.pending', { count: written.length })}{outdated > 0 && <> · {t('review.pendingOutdated', { count: outdated })}</>}
					</p>
					<Button size="sm" onClick={openSummary}>{t('review.check')}</Button>
				</div>
			)}
		</div>
	);
}

function ListHeader({ files, total, counts, fetching, onRefresh }: { files: ReviewFile[]; total: number; counts?: { added: number; removed: number }; fetching: boolean; onRefresh?: () => void }) {
	const { t } = useTranslation();
	const sum = counts ?? { added: files.reduce((n, file) => n + (file.added ?? 0), 0), removed: files.reduce((n, file) => n + (file.removed ?? 0), 0) };
	return (
		<div className="flex h-10 shrink-0 items-center gap-2 pe-1.5 ps-3">
			<h2 className="truncate text-sm font-medium">{t('review.fileCount', { count: total })}</h2>
			<FileCounts file={sum} />
			{onRefresh && <Button variant="ghost" size="icon-sm" className="ms-auto text-muted-foreground" disabled={fetching} aria-label={t('review.refresh')} title={t('review.refresh')} onClick={onRefresh}><RotateCw className={cn(fetching && 'animate-spin')} /></Button>}
		</div>
	);
}
