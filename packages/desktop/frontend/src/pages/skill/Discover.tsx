import { Check, Plus, Search, SearchX, TriangleAlert, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { InstallAnyway } from './InstallAnyway';
import { COLUMN, Meta, Notice, SkillIcon, SkillTilesLoading, TILES } from './parts';
import { SkillDetail } from './SkillDetail';
import { useSkillInstall } from './useSkillInstall';
import type { HubInfo, SkillCard } from '@/api';
import { hubApi } from '@/api';
import { ApiError } from '@/api/client';
import { LoadMore } from '@/components/hub/LoadMore.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select.tsx';
import { Spinner } from '@/components/ui/spinner.tsx';
import { useHubCategories } from '@/hooks/useHubCategories.ts';
import { useResourceDrawer } from '@/hooks/useResourceDrawer.ts';
import { useSkillHubCards } from '@/hooks/useSkillHubCards.ts';
import type { useSkillHubs } from '@/hooks/useSkillHubs.ts';
import type { useSkills } from '@/hooks/useSkills.ts';
import { useTranslation } from '@/i18n/useI18n';
import { categoryLabel, hubDescription, hubErrorKey, shortCount, skillDescription, timeAgo } from '@/lib/skillText';
import { cn } from '@/lib/utils';


/** Radix gives an empty value a meaning of its own, so "all" needs a word. */
const ALL = 'all';

interface DiscoverProps {
	/** The chosen source; missing while the list of sources loads. */
	hubId?: string;
	hubs: ReturnType<typeof useSkillHubs>;
	library: ReturnType<typeof useSkills>;
}

export function Discover({ hubId, hubs, library }: DiscoverProps) {
	const { t } = useTranslation();
	const navigate = useNavigate();
	// Kept when the source changes: looking for the same thing elsewhere is the usual reason to switch.
	const [query, setQuery] = useState('');
	// What is typed goes to the source, so only a finished word is sent, not every keystroke.
	const [search, setSearch] = useState('');
	useEffect(() => {
		const timer = setTimeout(() => setSearch(query.trim()), 350);
		return () => clearTimeout(timer);
	}, [query]);
	const [chosen, setChosen] = useState<{ hubId: string; category: string } | null>(null);
	const category = chosen && chosen.hubId === hubId ? chosen.category : null;
	const { categories } = useHubCategories(hubId ?? null);
	const hub = hubs.hubs.find((row) => row.hub_id === hubId);

	if (hubs.error) {
		return (
			<Notice icon={<TriangleAlert />} title={t('skill.loadFailedTitle')} description={t('skill.loadFailedDescription')}
				action={<Button variant="outline" size="sm" onClick={hubs.refetch}>{t('skill.retry')}</Button>} />
		);
	}

	if (!hubs.loading && hubs.hubs.length === 0) return <Notice icon={<TriangleAlert />} title={t('skill.noHubsTitle')} />;

	return (
		<>
			<div className="shrink-0 border-b border-border">
				<div className={COLUMN}>
					<div className="relative">
						<Search className="pointer-events-none absolute start-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
						<Input value={query} onChange={(event) => setQuery(event.target.value)} aria-label={t('skill.searchIn', { name: hub?.display_name ?? '' })}
							placeholder={hub ? t('skill.searchIn', { name: hub.display_name }) : ''}
							className="h-10 rounded-xl border-0 bg-secondary px-10 text-sm shadow-none dark:bg-secondary" />
						{query && (
							<Button variant="ghost" size="icon-xs" className="absolute end-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" aria-label={t('skill.clearSearch')} onClick={() => { setQuery(''); setSearch(''); }}>
								<X />
							</Button>
						)}
					</div>
					<nav aria-label={t('skill.hubLabel')} className="-mx-2.5 mt-2 flex gap-1 overflow-x-auto [scrollbar-width:none]">
						{hubs.hubs.map((row) => (
							<button key={row.hub_id} type="button" aria-current={row.hub_id === hubId ? 'page' : undefined} onClick={() => navigate(`/skill/${row.hub_id}`)}
								className={cn(
									'relative h-10 shrink-0 rounded-md px-2.5 text-[13px] whitespace-nowrap outline-none focus-visible:bg-row-hover',
									'after:absolute after:inset-x-2.5 after:bottom-0 after:h-0.5 after:rounded-full after:bg-foreground',
									row.hub_id === hubId ? 'font-medium text-foreground' : 'text-muted-foreground after:opacity-0 hover:text-foreground',
								)}>
								{row.display_name}
							</button>
						))}
					</nav>
				</div>
			</div>

			<div className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
				<div className={cn(COLUMN, '@container pb-10')}>
					{hub && (
						<div className="flex min-h-14 items-center justify-between gap-4 pt-3 pb-1">
							<p className="min-w-0 text-[13px] text-muted-foreground">{hubDescription(hub)}</p>
							{categories.length > 0 && (
								<Select value={category ?? ALL} onValueChange={(value) => setChosen(value === ALL ? null : { hubId: hub.hub_id, category: value })}>
									<SelectTrigger size="sm" className="shrink-0 text-[13px]" aria-label={t('skill.categoryLabel')}><SelectValue /></SelectTrigger>
									<SelectContent position="popper" align="end">
										<SelectItem value={ALL}>{t('skill.everyCategory')}</SelectItem>
										{categories.map((row) => <SelectItem key={row.id} value={row.id}>{categoryLabel(row.id)}</SelectItem>)}
									</SelectContent>
								</Select>
							)}
						</div>
					)}
					{hub ? <Results key={hub.hub_id} hub={hub} search={search} category={category} library={library} /> : <div className="pt-4"><SkillTilesLoading /></div>}
				</div>
			</div>
		</>
	);
}

function Results({ hub, search, category, library }: { hub: HubInfo; search: string; category: string | null; library: DiscoverProps['library'] }) {
	const { t } = useTranslation();
	// Read once: every row of a list agrees, and ages do not shift while one reads.
	const [now] = useState(() => Date.now() / 1000);
	const { cards, loading, loadingMore, error, hasMore, loadMore, refetch } = useSkillHubCards(hub.hub_id, search, category);
	const install = useSkillInstall(hub.display_name, library.refetch);
	const detail = useResourceDrawer(useCallback((skill) => hubApi.skill.getCard((skill as SkillCard).hub_id, (skill as SkillCard).id), []));
	const opened = detail.opened as SkillCard | null;

	// By address, not by name: a listing's name is often only for show.
	const owned = new Set(library.skills.flatMap((skill) => [`${skill.hub_id}:${skill.card_id}`, ...(skill.origin ? [skill.origin] : [])]));
	const installed = (card: SkillCard) => owned.has(`${card.hub_id}:${card.id}`) || (!!card.origin && owned.has(card.origin));

	const button = (card: SkillCard, size: 'sm' | 'default') => {
		if (installed(card)) {
			return <span className={cn('inline-flex shrink-0 items-center gap-1 px-2 text-xs text-muted-foreground', size === 'sm' ? 'h-7' : 'h-8')}><Check className="size-3.5" />{t('skill.installed')}</span>;
		}
		const busy = install.busy === card.id;
		return (
			<Button size={size} variant={size === 'sm' ? 'secondary' : 'default'} className={cn('relative shrink-0', size === 'sm' && 'h-7 px-2.5 text-xs')}
				disabled={install.busy !== null || card.metadata?.safety === 'blocked'} aria-label={`${t('skill.install')} ${card.display_name || card.name}`} onClick={() => void install.run(card)}>
				{busy ? <Spinner /> : <Plus />}
				{t('skill.install')}
			</Button>
		);
	};

	const failure = hubErrorKey(error instanceof ApiError ? error.code : undefined);
	return (
		<>
			{loading ? <SkillTilesLoading /> : error ? (
				<Notice icon={<TriangleAlert />} title={t(`skill.error.${failure}.title`, { name: hub.display_name })} description={t(`skill.error.${failure}.description`, { name: hub.display_name })}
					action={<Button variant="outline" size="sm" onClick={refetch}>{t('skill.retry')}</Button>} />
			) : cards.length === 0 ? (
				<Notice icon={<SearchX />} title={t('skill.noCardsTitle')} description={t('skill.noCardsDescription')} />
			) : (
				<ul className={TILES}>
					{cards.map((card) => (
						<li key={card.id} className="group relative flex min-w-0 gap-3 rounded-xl p-3 hover:bg-row-hover">
							<SkillIcon skill={card} />
							<div className="min-w-0 flex-1">
								<div className="flex h-7 items-center gap-2">
									{/* The name opens the details, and its area is the whole tile. */}
									<button type="button" onClick={() => void detail.open(card)} className="min-w-0 flex-1 truncate text-start text-sm font-medium outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-ring">
										{card.display_name || card.name}
									</button>
									{button(card, 'sm')}
								</div>
								<p className="mt-0.5 line-clamp-2 text-[13px] leading-5 text-muted-foreground">{skillDescription(card)}</p>
								<Meta className="mt-1.5" items={[
									card.author,
									// A source that reports 0 says something; one that does not count does not.
									card.downloads != null && t('skill.downloads', { value: shortCount(card.downloads) }),
									card.updated_at && t('skill.updatedAgo', { ago: timeAgo(card.updated_at, now) }),
								]} />
							</div>
						</li>
					))}
				</ul>
			)}
			{hasMore && !loading && !error && <LoadMore shown={cards.length} loading={loadingMore} onLoad={loadMore} />}

			<SkillDetail skill={opened} hubName={hub.display_name} loading={detail.loading} failed={detail.failed} onClose={detail.close} action={opened && button(opened, 'default')} />
			<InstallAnyway hubName={hub.display_name} card={install.asking} busy={install.busy !== null} onCancel={install.cancel} onInstall={() => install.asking && void install.run(install.asking, true)} />
		</>
	);
}
