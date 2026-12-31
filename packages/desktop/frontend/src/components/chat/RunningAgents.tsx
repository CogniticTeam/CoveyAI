import { Bot, Square } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import type { RunningAgent } from '@/api/commands';
import { clock, useNow } from '@/components/chat/RunningCommands';
import { ToolText } from '@/components/chat/tool-renderers/ToolText';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n/useI18n';
import { useSubagentStatus } from '@/lib/subagentStatus';
import { getToolDisplayName } from '@/lib/toolDisplayName';

/** Sub-agents that work while the main agent goes on, right above the composer. */
export function RunningAgents({ items, onStop }: { items: RunningAgent[]; onStop: (id: string) => Promise<void> }) {
	const { t } = useTranslation();
	const now = useNow();
	return (
		<section data-testid="running-agents" aria-label={t('runningAgents.title', { count: items.length })} className="mb-2 overflow-hidden rounded-2xl border border-border bg-card text-sm">
			<header className="flex h-9 items-center px-3.5 text-xs text-muted-foreground"><span role="status" className="truncate">{t('runningAgents.title', { count: items.length })}</span></header>
			<ul className="max-h-60 overflow-y-auto px-1.5 pb-1.5">
				{items.map((item) => <AgentRow key={item.id} item={item} elapsed={clock(now - Date.parse(item.started_at))} onStop={onStop} />)}
			</ul>
		</section>
	);
}

function AgentRow({ item, elapsed, onStop }: { item: RunningAgent; elapsed: string; onStop: (id: string) => Promise<void> }) {
	const { t } = useTranslation();
	const step = useSubagentStatus(item.call_id ?? '');
	const [stopping, setStopping] = useState(false);
	const stop = async () => {
		setStopping(true);
		try { await onStop(item.id); }
		catch { toast.error(t('runningAgents.stopFailed')); }
		finally { setStopping(false); }
	};
	return (
		<li data-testid="running-agent" className="flex min-h-9 items-center gap-2 rounded-lg ps-2 pe-1 hover:bg-accent/60">
			<Bot className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
			<span className="max-w-[45%] shrink-0 truncate"><ToolText text={item.name} /></span>
			<span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" data-agent-step>
				{item.queued ? t('runningAgents.queued') : step ? <>{getToolDisplayName(step.tool, t)}{step.target && <> <ToolText text={step.target} /></>}</> : null}
			</span>
			<span className="shrink-0 text-xs text-muted-foreground tabular-nums">{elapsed}</span>
			<Button type="button" variant="ghost" size="icon-xs" className="text-muted-foreground" disabled={stopping} tooltip={t('runningAgents.stop')} aria-label={t('runningAgents.stop')} onClick={() => void stop()}>
				<Square className="fill-current" />
			</Button>
		</li>
	);
}
