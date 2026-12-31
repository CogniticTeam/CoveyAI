import { ExternalLink, LoaderCircle, TriangleAlert, WandSparkles } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { Guest } from './guest';
import { mermaidSvg } from './mermaidSvg';
import { sessionApi } from '@/api';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n/useI18n';
import { insertChatText } from '@/lib/insertChatText';
import { draftScript, previewBridge, previewDocument, type PreviewItem } from '@/lib/livePreview';

/** Width a page gets in "computer width", scaled down to the panel. */
const WIDE = 1280;
const DRAFT_EVERY = 350;

type Problem = { kind: 'script' | 'resource' | 'chart' | 'site' | 'failed' | 'gone' | 'slow' | 'large' | 'cut' | 'download'; text?: string };
/** Nothing can be shown for these, so they take the whole panel. */
const FATAL = new Set<Problem['kind']>(['chart', 'site', 'failed', 'gone', 'large']);
/** The model can do something about these. */
const FIXABLE = new Set<Problem['kind']>(['script', 'resource', 'chart', 'slow', 'cut']);

interface Shown { guest: Guest; id: string; title: string; run: number }

interface PreviewStageProps {
	item: PreviewItem;
	sessionId: string;
	agentId: string;
	dark: boolean;
	/** Computer width for a page, own size for a chart. */
	alternate: boolean;
	/** Changes when the user asks to run it again. */
	run: number;
}

const firstLines = (text: string) => text.trim().split('\n').slice(0, 3).join('\n').slice(0, 300);

/**
 * Runs the selected page. While it is being written, its unfinished HTML is shown without scripts and updated in
 * place; the finished page, and each later version, loads behind the current one and then takes its place.
 */
export function PreviewStage({ item, sessionId, agentId, dark, alternate, run }: PreviewStageProps) {
	const { t } = useTranslation();
	const host = useRef<HTMLDivElement>(null);
	const shown = useRef<Shown | null>(null);
	const latest = useRef(item.code);
	const zoom = useRef(1);
	const [visible, setVisible] = useState(false);
	const [waiting, setWaiting] = useState(true);
	const [problem, setProblem] = useState<Problem | null>(null);
	const [link, setLink] = useState('');
	const { id, kind, live, code, messageId, revision, cut } = item;
	const chart = kind === 'svg' || kind === 'mermaid';
	const wide = !chart && alternate;
	const actual = chart && alternate;
	const themed = kind === 'mermaid' && dark;
	const title = live ? '' : item.title;

	// What to run. Held back while the tab is hidden: a page there gets no size and would never finish loading.
	const source = live ? '' : code;
	const wanted = useMemo(() => ({ id, kind, live, title, code: source, messageId, revision, cut, actual, themed, run }), [id, kind, live, title, source, messageId, revision, cut, actual, themed, run]);
	const [job, setJob] = useState<typeof wanted | null>(null);
	if (visible && job !== wanted) setJob(wanted);

	useEffect(() => { latest.current = code; }, [code]);

	useEffect(() => {
		const el = host.current;
		if (!el) return;
		const measure = () => {
			setVisible(el.clientWidth > 0);
			zoom.current = wide && el.clientWidth ? Math.min(1, el.clientWidth / WIDE) : 1;
			shown.current?.guest.setZoom(zoom.current);
		};
		const observer = new ResizeObserver(measure);
		observer.observe(el);
		measure();
		return () => observer.disconnect();
	}, [wide]);

	const replace = useCallback((next: Shown | null) => {
		if (shown.current && shown.current.guest !== next?.guest) shown.current.guest.remove();
		shown.current = next;
		next?.guest.show();
	}, []);
	useEffect(() => () => replace(null), [replace]);

	useEffect(() => previewBridge()?.onNotice(notice => {
		if (!notice.id || notice.id !== shown.current?.guest.id) return;
		if (notice.type === 'link' && notice.url) setLink(notice.url);
		else if (notice.type === 'download') setProblem({ kind: 'download' });
	}), []);

	useEffect(() => {
		const bridge = previewBridge(), el = host.current;
		if (!job || !bridge || !el) return;
		let stopped = false, guest: Guest | null = null;
		const timers: number[] = [];
		const later = (action: () => void, ms: number) => { timers.push(window.setTimeout(() => { if (!stopped) action(); }, ms)); };
		const fail = (next: Problem) => {
			if (stopped) return;
			replace(null);
			setProblem(next);
			setWaiting(false);
		};
		const self = (made: Guest): Shown => ({ guest: made, id: job.id, title: job.title, run: job.run });

		const start = async (src: string | null, events: { ready: (guest: Guest) => void }) => {
			if (stopped) return;
			if (!src) { fail({ kind: job.kind === 'site' ? 'site' : 'large' }); return; }
			const made = new Guest(el, src, {
				onReady: () => { if (!stopped) events.ready(made); },
				onProblem: (type, text) => { if (!stopped) setProblem(now => (now && (now.kind === 'script' || now.kind === 'cut' || type === 'resource') ? now : { kind: type, text: firstLines(text) })); },
				onGone: () => fail({ kind: 'gone' }),
				onFailed: () => fail({ kind: 'failed' }),
			});
			guest = made;
			made.setZoom(zoom.current);
		};

		const build = async (source: string) => previewDocument(job.kind === 'site' ? 'html' : job.kind, job.kind === 'mermaid' ? await mermaidSvg(source, job.themed) : source, { dark: job.themed, actual: job.actual });

		const draft = async () => {
			await start(await bridge.prepare({ html: '<!doctype html><title></title>', scripts: false }), { ready: made => {
				let drawn = '', busy = false;
				const update = async () => {
					const source = latest.current;
					if (busy || source === drawn) return;
					busy = true;
					try {
						const html = await build(source);
						if (stopped) return;
						drawn = source;
						const something = await made.run(draftScript(html));
						if (stopped || !something) return;
						replace(self(made));
						setWaiting(false);
					} catch { drawn = source; /* A diagram that does not parse yet; the next words may complete it. */ }
					finally { busy = false; }
				};
				void update();
				timers.push(window.setInterval(() => void update(), DRAFT_EVERY));
			} });
		};

		const final = async () => {
			let src: string | null;
			if (job.kind === 'site') {
				try { src = await bridge.prepare({ url: (await sessionApi.preview(sessionId, agentId, job.messageId)).url }); }
				catch (error) { fail({ kind: 'site', text: error instanceof Error ? firstLines(error.message) : undefined }); return; }
			} else {
				let html: string;
				try { html = await build(job.code); }
				catch (error) { fail({ kind: job.cut ? 'cut' : 'chart', text: firstLines(error instanceof Error ? error.message : String(error)) }); return; }
				src = await bridge.prepare({ html, scripts: job.kind === 'html' });
			}
			if (stopped) return;
			if (job.cut) setProblem({ kind: 'cut' });
			let settled = false;
			const present = async (made: Guest) => {
				const before = shown.current;
				if (before?.guest === made) return;
				// The next version of the same page keeps the reader's place.
				const same = before && before.run === job.run && (before.id === job.id || (!!job.title && before.title === job.title));
				const top = same ? Number(await before.guest.run('document.documentElement.scrollTop')) || 0 : 0;
				if (stopped) return;
				if (top) await made.run(`document.documentElement.scrollTop=${top}`);
				if (stopped) return;
				replace(self(made));
				setWaiting(false);
			};
			await start(src, { ready: made => {
				settled = true;
				setProblem(now => (now?.kind === 'slow' ? null : now));
				// One moment for styles and the first drawing, so the change is not seen as a flash.
				later(() => void present(made), 120);
			} });
			// A slow library can hold a page back; show what is there, then say so.
			later(() => { if (!settled && guest) void present(guest); }, 4000);
			later(() => { if (!settled) setProblem(now => now ?? { kind: 'slow' }); }, 10000);
		};

		// A new version starts without the last one's messages.
		setProblem(null); setLink(''); setWaiting(!shown.current);
		void (job.live ? draft() : final());
		return () => {
			stopped = true;
			for (const timer of timers) { window.clearTimeout(timer); window.clearInterval(timer); }
			if (guest && shown.current?.guest !== guest) guest.remove();
		};
	}, [job, sessionId, agentId, replace]);

	const name = item.title || t(`livePreview.kind.${kind}`);
	const askForFix = (found: Problem) => insertChatText(t(`livePreview.fix.${found.kind === 'cut' ? 'cut' : found.kind === 'resource' ? 'resource' : found.kind === 'slow' ? 'slow' : 'error'}`, { name, error: found.text ?? '', interpolation: { escapeValue: false } }));
	const fatal = problem && (FATAL.has(problem.kind) || (problem.kind === 'cut' && problem.text)) ? problem : null;
	const fixButton = (found: Problem) => FIXABLE.has(found.kind) && <Button variant="secondary" size="sm" onClick={() => askForFix(found)}><WandSparkles />{t('livePreview.askFix')}</Button>;

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<div className="relative min-h-0 flex-1 overflow-hidden" data-preview-stage={fatal ? 'failed' : waiting ? 'waiting' : 'shown'}>
				<div ref={host} className="absolute inset-0" />
				{waiting && !fatal && (
					<div role="status" className="absolute inset-0 flex items-center justify-center gap-2 bg-background text-sm text-muted-foreground">
						<LoaderCircle className="size-4 animate-spin" aria-hidden="true" />{t(live ? 'livePreview.writing' : 'livePreview.loading')}
					</div>
				)}
				{fatal && (
					<div role="alert" className="absolute inset-0 flex flex-col items-center justify-center gap-3 overflow-auto bg-background p-6 text-center">
						<TriangleAlert className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
						<p className="text-sm">{t(`livePreview.problem.${fatal.kind}`)}</p>
						{fatal.text && <pre className="max-w-full overflow-hidden rounded-lg bg-muted px-3 py-2 text-start font-mono text-xs break-words whitespace-pre-wrap text-muted-foreground">{fatal.text}</pre>}
						{fixButton(fatal)}
					</div>
				)}
			</div>
			{link ? (
				<Bar icon={<ExternalLink />} text={t('livePreview.link', { host: hostOf(link), interpolation: { escapeValue: false } })} title={link}>
					<Button variant="ghost" size="sm" onClick={() => setLink('')}>{t('common.cancel')}</Button>
					<Button variant="secondary" size="sm" onClick={() => { window.open(link, '_blank', 'noopener,noreferrer'); setLink(''); }}>{t('livePreview.openLink')}</Button>
				</Bar>
			) : problem && !fatal && (
				<Bar icon={<TriangleAlert />} text={t(`livePreview.problem.${problem.kind}`)} detail={problem.kind === 'script' ? problem.text : undefined} title={problem.text}>{fixButton(problem)}</Bar>
			)}
		</div>
	);
}

const hostOf = (url: string) => { try { return new URL(url).host; } catch { return url; } };

function Bar({ icon, text, detail, title, children }: { icon: ReactNode; text: string; detail?: string; title?: string; children?: ReactNode }) {
	return (
		<div role="status" className="flex shrink-0 items-center gap-2 border-t border-border px-3 py-2 text-xs [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground" title={title}>
			{icon}
			<div className="min-w-0 flex-1"><p className="line-clamp-2">{text}</p>{detail && <p className="truncate font-mono text-muted-foreground">{detail}</p>}</div>
			{children}
		</div>
	);
}
