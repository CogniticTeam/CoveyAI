import { ChevronDown, Square, SquareTerminal } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import { maskSecrets } from '../../../../../core/src/secret-text.js';
import { commandsApi, type RunningCommand } from '@/api/commands';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n/useI18n';
import { cn } from '@/lib/utils';

/** 1:05, 1:02:05. */
// eslint-disable-next-line react-refresh/only-export-components
export function clock(ms: number) {
	const seconds = Math.max(0, Math.floor(ms / 1000)), two = (n: number) => String(n).padStart(2, '0');
	const h = Math.floor(seconds / 3600), m = Math.floor(seconds / 60) % 60;
	return h ? `${h}:${two(m)}:${two(seconds % 60)}` : `${m}:${two(seconds % 60)}`;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useNow() {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const timer = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(timer);
	}, []);
	return now;
}

/** Servers, builds and tests that keep running while the agent works on, right above the composer. */
export function RunningCommands({ sessionId, items, onStop }: { sessionId: string; items: RunningCommand[]; onStop: (id: string) => Promise<void> }) {
	const { t } = useTranslation();
	const now = useNow();
	return (
		<section data-testid="running-commands" aria-label={t('runningCommands.title', { count: items.length })} className="mb-2 overflow-hidden rounded-2xl border border-border bg-card text-sm">
			<header className="flex h-9 items-center px-3.5 text-xs text-muted-foreground"><span role="status" className="truncate">{t('runningCommands.title', { count: items.length })}</span></header>
			<ul className="max-h-72 overflow-y-auto px-1.5 pb-1.5">
				{items.map((item) => <CommandRow key={item.id} sessionId={sessionId} item={item} elapsed={clock(now - Date.parse(item.started_at))} onStop={onStop} />)}
			</ul>
		</section>
	);
}

function CommandRow({ sessionId, item, elapsed, onStop }: { sessionId: string; item: RunningCommand; elapsed: string; onStop: (id: string) => Promise<void> }) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const [stopping, setStopping] = useState(false);
	const command = maskSecrets(item.command).replace(/\s+/g, ' ').trim();
	const stop = async () => {
		setStopping(true);
		try { await onStop(item.id); }
		catch { toast.error(t('runningCommands.stopFailed')); }
		finally { setStopping(false); }
	};
	const toggle = t(open ? 'runningCommands.hideOutput' : 'runningCommands.showOutput');
	return (
		<li data-testid="running-command" className="rounded-lg hover:bg-accent/60">
			<div className="flex min-h-9 items-center gap-2 ps-2 pe-1">
				<button type="button" aria-expanded={open} title={toggle} onClick={() => setOpen(!open)} className="flex min-h-9 min-w-0 flex-1 items-center gap-2 text-start">
					<SquareTerminal className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
					<span dir="ltr" className="min-w-0 truncate font-code text-[0.92em]" title={command}>{command}</span>
					<ChevronDown className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')} aria-hidden />
					<span className="flex-1" />
					{item.network && <span className="shrink-0 text-xs text-muted-foreground">{t(`runningCommands.${item.network}`)}</span>}
					<span className="shrink-0 text-xs text-muted-foreground tabular-nums">{elapsed}</span>
				</button>
				<Button type="button" variant="ghost" size="icon-xs" className="text-muted-foreground" disabled={stopping} tooltip={t('runningCommands.stop')} aria-label={t('runningCommands.stop')} onClick={() => void stop()}>
					<Square className="fill-current" />
				</Button>
			</div>
			{open && <div className="px-2 pb-2"><LatestOutput sessionId={sessionId} id={item.id} /></div>}
		</li>
	);
}

/** Follows the end of the output unless the reader has scrolled up. */
function LatestOutput({ sessionId, id }: { sessionId: string; id: string }) {
	const { t } = useTranslation();
	const [output, setOutput] = useState<string | null>(null);
	const box = useRef<HTMLPreElement>(null), follow = useRef(true);
	useEffect(() => {
		let timer = 0, over = false;
		const read = async () => {
			try { const next = await commandsApi.output(sessionId, id); if (!over) setOutput(maskSecrets(next.output).replace(/^\s*\n/, '').trimEnd()); }
			catch { /* it has just ended: the row goes with it */ }
			if (!over) timer = window.setTimeout(() => void read(), 1000);
		};
		void read();
		return () => { over = true; window.clearTimeout(timer); };
	}, [sessionId, id]);
	useLayoutEffect(() => { if (follow.current && box.current) box.current.scrollTop = box.current.scrollHeight; }, [output]);
	if (output === null) return null;
	return (
		<pre ref={box} dir="ltr" tabIndex={0} onScroll={({ currentTarget: el }) => { follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24; }}
			className="max-h-44 overflow-auto overscroll-contain rounded-lg bg-muted px-3 py-2 font-code text-xs leading-5 break-words whitespace-pre-wrap text-foreground/90 outline-none dark:bg-background">
			{output || <span className="text-muted-foreground">{t('runningCommands.noOutput')}</span>}
		</pre>
	);
}
