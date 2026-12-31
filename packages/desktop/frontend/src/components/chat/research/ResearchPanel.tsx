import type { ContentBlock } from '@agentscope-ai/agentscope/message';
import { Check, ChevronRight, Circle, CircleSlash, LoaderCircle, Telescope } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { useTranslation } from '@/i18n/useI18n';
import { linkSources, researchView, type ResearchQuestion } from '@/lib/research';
import { cn } from '@/lib/utils';

const SEARCH_ERRORS = new Set(['signed-out', 'rate-limited', 'blocked', 'timeout', 'network', 'unavailable']);
const rowButton = 'group/row flex min-h-8 w-full min-w-0 items-center gap-2 rounded-md text-start transition-colors hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring';
const chevron = 'size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/row:rotate-90 group-data-[state=open]/row:rtl:-rotate-90';

interface ResearchPanelProps {
	/** This reply, preceded by earlier replies to the same question when a research was continued. */
	content: readonly ContentBlock[];
	running: boolean;
	/** The report has begun to appear below. */
	writing: boolean;
	hasReport: boolean;
	/** "1 m 20 s so far" / "took 4 m". */
	duration: ReactNode;
	/** Every step in full: thinking, searches with their results, pages. */
	steps?: ReactNode;
	renderText: (text: string) => ReactNode;
}

/** Plan, what is being looked at, conclusions so far and the pages read. */
export function ResearchPanel({ content, running, writing, hasReport, duration, steps, renderText }: ResearchPanelProps) {
	const { t } = useTranslation();
	const view = useMemo(() => researchView(content, running), [content, running]);
	const { questions, sources, active } = view;
	// A report written although no search worked: the reason stays in view.
	const settledWithReport = !running && hasReport && !(view.searchError && !sources.length);
	const [open, setOpen] = useState(!settledWithReport);
	// Folds once when the report is complete; a research without one keeps showing what it found.
	const wasSettled = useRef(settledWithReport);
	useEffect(() => {
		if (!wasSettled.current && settledWithReport) setOpen(false);
		wasSettled.current = settledWithReport;
	}, [settledWithReport]);

	const facts = [
		view.searches ? t('research.searches', { count: view.searches }) : '',
		sources.length ? t('research.pages', { count: sources.length }) : '',
	].filter(Boolean).join(' · ');
	const current = questions.findIndex(question => question.status === 'open');

	return (
		<Collapsible open={open} onOpenChange={setOpen} data-research-panel={running ? 'running' : 'done'} className="mb-3 w-full overflow-hidden rounded-rect border border-border text-sm">
			<CollapsibleTrigger asChild>
				<button type="button" className="group/row flex min-h-11 w-full min-w-0 items-center gap-2.5 px-3.5 text-start transition-colors hover:bg-accent/40 focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring">
					<Telescope className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
					<span className="shrink-0 font-medium">{t('research.title')}</span>
					<span className="flex min-w-0 flex-1 gap-1.5 truncate text-xs text-muted-foreground tabular-nums">
						<span className="shrink-0">{duration}</span>
						{facts && <><span aria-hidden="true">·</span><span className="min-w-0 truncate">{facts}</span></>}
					</span>
					<ChevronRight className={chevron} aria-hidden="true" />
				</button>
			</CollapsibleTrigger>
			<CollapsibleContent className="border-t border-border px-3.5 py-2">
				{questions.length > 0 && (
					<ol className="flex flex-col" aria-label={t('research.plan')}>
						{questions.map((question, index) => (
							<QuestionRow key={question.text} question={question} working={running && !writing && index === current}
								defaultOpen={!running && !hasReport}
								findings={question.findings ? renderText(linkSources(question.findings, sources)) : null} />
						))}
					</ol>
				)}
				{running && (
					<div role="status" className="flex flex-col py-1 text-muted-foreground" data-research-activity>
						{active.length > 0 ? active.slice(0, 4).map(item => (
							<p key={item.id} className="flex min-h-7 min-w-0 items-center gap-2">
								<LoaderCircle className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
								<span className="min-w-0 truncate" title={item.text}>{t(item.kind === 'search' ? 'research.searching' : 'research.reading', { text: item.text })}</span>
							</p>
						)) : (
							<p className="flex min-h-7 items-center gap-2">
								<LoaderCircle className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
								{t(writing ? 'research.writing' : questions.length ? 'research.thinking' : 'research.planning')}
							</p>
						)}
					</div>
				)}
				{!running && !hasReport && (
					<p className="py-1.5 text-muted-foreground" data-research-unfinished>{t(sources.length ? 'research.unfinished' : 'research.nothingRead')}</p>
				)}
				{view.searchError && (
					<p className="py-1.5 text-destructive" role="alert">{t(`tool.webSearch.errors.${SEARCH_ERRORS.has(view.searchError) ? view.searchError : 'unavailable'}`)}</p>
				)}
				{(sources.length > 0 || steps) && <div className="mt-1 border-t border-border pt-1 text-muted-foreground">
					{sources.length > 0 && (
						<Collapsible>
							<CollapsibleTrigger asChild>
								<button type="button" className={rowButton} data-research-sources-toggle>
									<ChevronRight className={chevron} aria-hidden="true" />
									<span className="min-w-0 truncate">{t('research.sources', { count: sources.length })}{view.unreadable > 0 && ` · ${t('research.unreadable', { count: view.unreadable })}`}</span>
								</button>
							</CollapsibleTrigger>
							<CollapsibleContent>
								<ul className="flex flex-col pb-1 ps-5.5" data-research-sources>
									{sources.map(source => (
										<li key={source.n}>
											<a href={source.url} target="_blank" rel="noreferrer noopener" title={`${source.title}\n${source.url}`}
												className="flex min-h-7 min-w-0 items-center gap-2 rounded-md transition-colors hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">
												<span className="w-6 shrink-0 text-xs tabular-nums">[{source.n}]</span>
												<span className="min-w-0 flex-1 truncate text-foreground/85">{source.title}</span>
												<span className="max-w-[35%] shrink-0 truncate text-xs">{source.site}</span>
											</a>
										</li>
									))}
								</ul>
							</CollapsibleContent>
						</Collapsible>
					)}
					{steps && (
						<Collapsible>
							<CollapsibleTrigger asChild>
								<button type="button" className={rowButton} data-research-steps-toggle>
									<ChevronRight className={chevron} aria-hidden="true" />{t('research.steps')}
								</button>
							</CollapsibleTrigger>
							<CollapsibleContent className="flex flex-col gap-1.5 pb-1 ps-5.5">{steps}</CollapsibleContent>
						</Collapsible>
					)}
				</div>}
			</CollapsibleContent>
		</Collapsible>
	);
}

function QuestionRow({ question, working, defaultOpen, findings }: { question: ResearchQuestion; working: boolean; defaultOpen: boolean; findings: ReactNode }) {
	const { t } = useTranslation();
	const [touched, setTouched] = useState<boolean | null>(null);
	const { status } = question;
	const icon = working ? <LoaderCircle className="mt-[3px] size-3.5 shrink-0 animate-spin text-muted-foreground" aria-hidden="true" />
		: status === 'done' ? <Check className="mt-[3px] size-3.5 shrink-0 text-foreground" aria-hidden="true" />
			: status === 'unresolved' ? <CircleSlash className="mt-[3px] size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
				: <Circle className="mt-[3px] size-3.5 shrink-0 text-muted-foreground/60" aria-hidden="true" />;
	const label = (
		<span className={cn('min-w-0 flex-1 leading-5 [overflow-wrap:anywhere]', status === 'open' && !working && 'text-muted-foreground')}>
			{question.text}
			{status === 'unresolved' && <span className="ms-1.5 text-xs text-muted-foreground">{t('research.unresolved')}</span>}
			{status !== 'unresolved' && <span className="sr-only">{t(working ? 'research.status.working' : `research.status.${status}`)}</span>}
		</span>
	);
	if (!findings) return <li className="flex items-start gap-2 py-1.5" data-research-question={status}>{icon}{label}</li>;
	return (
		<Collapsible asChild open={touched ?? defaultOpen} onOpenChange={setTouched}>
			<li data-research-question={status}>
				<CollapsibleTrigger asChild>
					<button type="button" className="group/row flex w-full items-start gap-2 rounded-md py-1.5 text-start focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">
						{icon}{label}<ChevronRight className={cn(chevron, 'mt-[3px]')} aria-hidden="true" />
					</button>
				</CollapsibleTrigger>
				<CollapsibleContent className="pb-2 ps-5.5 text-muted-foreground" data-research-findings>{findings}</CollapsibleContent>
			</li>
		</Collapsible>
	);
}
