import { Plus } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { CommentItem } from './CommentThread';
import { useTranslation } from '@/i18n/useI18n';
import type { ReviewComment } from '@/lib/review/comments';
import { widestRow, type DiffRow } from '@/lib/review/diffRows';
import { useMaskedLines } from '@/lib/secretScope';
import { cn } from '@/lib/utils';

const LINE = 20;
const HUNK = 26;
/** Nothing was left out above this hunk and Git names no code for it: there is nothing to say. */
const silent = (row: DiffRow) => row.kind === 'hunk' && !row.skipped && !row.text;
/** Height of a comment block until it has been measured. */
const THREAD = 88;
/** Rows drawn above and below the visible part. */
const MARGIN = 30;
/** Characters of one line that are drawn; minified files put megabytes on a single line. */
const MAX_COLUMNS = 2000;

type Item = { row: number; comments?: undefined } | { row: number; comments: ReviewComment[] };

const TONE: Record<DiffRow['kind'], string> = {
	add: 'bg-emerald-50 dark:bg-emerald-950/70',
	del: 'bg-red-50 dark:bg-red-950/70',
	same: '',
	hunk: 'bg-muted text-muted-foreground',
};

interface DiffLinesProps {
	session: string;
	patch: string;
	rows: DiffRow[];
	/** Comments with the row each one belongs to. */
	placed: { comment: ReviewComment; row: number }[];
	/** Left out: the lines are for reading only. */
	onComment?: (row: number) => void;
	/** Row to bring into view; a new object scrolls again. */
	target?: { row: number } | null;
	label: string;
}

/**
 * The lines of one file. Only the part on screen is in the page, so a file with a hundred thousand changed
 * lines scrolls like a short one. Rows have a fixed height; comment blocks are measured.
 */
export function DiffLines({ session, patch, rows, placed, onComment, target, label }: DiffLinesProps) {
	const { t } = useTranslation();
	const view = useRef<HTMLDivElement>(null);
	const [box, setBox] = useState({ top: 0, height: 600, width: 0 });
	const [measured, setMeasured] = useState<ReadonlyMap<number, number>>(new Map());
	const [cursor, setCursor] = useState(-1);
	const masked = useMaskedLines(patch);
	const shown = useMemo(() => (masked === patch ? null : masked.split('\n')), [masked, patch]);
	const raw = useMemo(() => (shown ? patch.split('\n') : null), [shown, patch]);
	const textOf = (row: DiffRow) => {
		if (!shown || !raw || row.kind === 'hunk' || shown[row.at] === raw[row.at]) return row.text;
		// A hidden block can swallow the diff marker along with the line.
		return shown[row.at]?.[0] === raw[row.at][0] ? shown[row.at].slice(1) : shown[row.at] ?? '';
	};

	const items = useMemo(() => {
		const threads = new Map<number, ReviewComment[]>();
		for (const { comment, row } of placed) threads.set(row, [...(threads.get(row) ?? []), comment]);
		const list: Item[] = [];
		rows.forEach((_row, row) => {
			list.push({ row });
			const comments = threads.get(row);
			if (comments) list.push({ row, comments });
		});
		return list;
	}, [rows, placed]);
	const offsets = useMemo(() => {
		const tops = new Float64Array(items.length + 1);
		items.forEach((item, i) => { tops[i + 1] = tops[i] + (item.comments ? measured.get(item.row) ?? THREAD : silent(rows[item.row]) ? 0 : rows[item.row].kind === 'hunk' ? HUNK : LINE); });
		return tops;
	}, [items, rows, measured]);
	const columns = useMemo(() => widestRow(rows, MAX_COLUMNS) + 2, [rows]);
	const digits = useMemo(() => Math.max(3, String(rows.reduce((most, row) => Math.max(most, row.new ?? 0, row.old ?? 0), 0)).length), [rows]);

	useLayoutEffect(() => {
		const element = view.current;
		if (!element) return;
		const read = () => setBox(old => (old.top === element.scrollTop && old.height === element.clientHeight && old.width === element.clientWidth ? old : { top: element.scrollTop, height: element.clientHeight, width: element.clientWidth }));
		read();
		const observer = new ResizeObserver(read);
		observer.observe(element);
		element.addEventListener('scroll', read, { passive: true });
		return () => { observer.disconnect(); element.removeEventListener('scroll', read); };
	}, []);

	const measure = useCallback((row: number, height: number) => setMeasured(old => (Math.abs((old.get(row) ?? 0) - height) < 1 ? old : new Map(old).set(row, height))), []);

	const itemAt = (y: number) => {
		let low = 0, high = items.length - 1;
		while (low < high) {
			const middle = (low + high + 1) >> 1;
			if (offsets[middle] <= y) low = middle; else high = middle - 1;
		}
		return low;
	};
	const reveal = (row: number, block: 'nearest' | 'center') => {
		const element = view.current;
		const index = items.findIndex(item => item.row === row && !item.comments);
		if (!element || index < 0) return;
		const top = offsets[index];
		if (block === 'center') element.scrollTop = top - element.clientHeight / 3;
		else if (top < element.scrollTop) element.scrollTop = top;
		else if (top + LINE > element.scrollTop + element.clientHeight) element.scrollTop = top + LINE - element.clientHeight;
	};
	useEffect(() => {
		if (!target) return;
		setCursor(target.row);
		reveal(target.row, 'center');
		// Only a new target scrolls; the rows changing underneath must not.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [target]);

	const onKeyDown = (event: React.KeyboardEvent) => {
		if (event.target !== event.currentTarget) return;
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			event.preventDefault();
			const step = event.key === 'ArrowDown' ? 1 : -1;
			let next = cursor < 0 ? items[itemAt(box.top)]?.row ?? 0 : cursor + step;
			while (rows[next]?.kind === 'hunk') next += step;
			if (rows[next]) { setCursor(next); reveal(next, 'nearest'); }
		} else if (event.key === 'Enter' && onComment && rows[cursor] && rows[cursor].kind !== 'hunk') {
			event.preventDefault();
			onComment(cursor);
		}
	};

	const first = Math.max(0, itemAt(box.top) - MARGIN);
	const last = Math.min(items.length, itemAt(box.top + box.height) + MARGIN);
	// An open editor stays in the page while it is out of sight, so typing goes on where it was.
	const drawn: number[] = [];
	items.forEach((item, i) => { if ((i >= first && i < last) || item.comments?.some(comment => comment.draft !== undefined)) drawn.push(i); });
	return (
		<div ref={view} dir="ltr" tabIndex={0} role="group" aria-label={label} onKeyDown={onKeyDown} data-testid="review-lines"
			className="group/lines min-h-0 flex-1 overflow-auto overscroll-contain font-code text-xs outline-none">
			<div className="relative" style={{ height: offsets[items.length], minWidth: `max(100%, calc(${columns + digits + 2}ch + 2.5rem))` }}>
				{drawn.map(i => {
					const item = items[i], top = offsets[i];
					if (item.comments) {
						return <Thread key={`t${item.row}`} session={session} row={item.row} comments={item.comments} top={top} width={box.width} onHeight={measure}
							onClose={() => view.current?.focus({ preventScroll: true })} />;
					}
					const row = rows[item.row];
					if (silent(row)) return null;
					if (row.kind === 'hunk') {
						return (
							<div key={item.row} className={cn('absolute inset-x-0 flex items-center', TONE.hunk)} style={{ top, height: HUNK }}>
								<span className="sticky left-0 truncate px-3 font-sans text-[11px]" style={{ maxWidth: box.width || undefined }}>
									{row.skipped ? t('review.unchanged', { count: row.skipped }) : null}
									{row.skipped && row.text ? ' · ' : null}
									{row.text ? <span className="font-code">{row.text}</span> : null}
								</span>
							</div>
						);
					}
					const text = textOf(row);
					const line = row.new ?? row.old;
					return (
						<div key={item.row} data-line={row.kind} className={cn('group/line absolute inset-x-0 flex leading-5', TONE[row.kind], cursor === item.row && 'group-focus-visible/lines:shadow-[inset_2px_0_0_var(--foreground)]')} style={{ top, height: LINE }}>
							<span className={cn('relative flex shrink-0 justify-end gap-1 pr-1.5 tabular-nums text-muted-foreground', onComment && 'cursor-pointer')}
								style={{ width: `calc(${digits + 2}ch + 1.75rem)` }} onClick={onComment && (() => onComment(item.row))}>
								{onComment && (
									<button type="button" tabIndex={-1} aria-label={t('review.comment.addAt', { line })} title={t('review.comment.add')}
										className="absolute top-0.5 left-1 hidden size-4 items-center justify-center rounded-sm bg-primary text-primary-foreground group-hover/line:flex">
										<Plus className="size-3" />
									</button>
								)}
								<span>{line}</span>
								<span aria-hidden className={cn('w-[1ch]', row.kind === 'add' ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400')}>{row.kind === 'add' ? '+' : row.kind === 'del' ? '−' : ''}</span>
							</span>
							<span className="whitespace-pre select-text [tab-size:4]">{text.length > MAX_COLUMNS ? `${text.slice(0, MAX_COLUMNS)}…` : text}</span>
						</div>
					);
				})}
			</div>
		</div>
	);
}

/** Comments under a line. They keep to the visible width while the code scrolls sideways. */
function Thread({ session, row, comments, top, width, onHeight, onClose }: { session: string; row: number; comments: ReviewComment[]; top: number; width: number; onHeight: (row: number, height: number) => void; onClose: () => void }) {
	const block = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		const element = block.current;
		if (!element) return;
		const read = () => onHeight(row, element.offsetHeight);
		read();
		const observer = new ResizeObserver(read);
		observer.observe(element);
		return () => observer.disconnect();
	}, [row, onHeight]);
	return (
		<div dir={document.documentElement.dir} className="absolute inset-x-0" style={{ top }}>
			<div ref={block} className="sticky start-0 border-y border-border bg-background px-3 py-2 font-sans" style={{ width: width || undefined }}>
				<div className="flex flex-col gap-1.5">
					{comments.map(comment => <CommentItem key={comment.id} session={session} comment={comment} onClose={onClose} />)}
				</div>
			</div>
		</div>
	);
}
