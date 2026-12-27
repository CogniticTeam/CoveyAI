import { useQueryClient } from '@tanstack/react-query';
import { Blocks, Search, SearchX, Trash2, TriangleAlert } from 'lucide-react';
import { useCallback, useState } from 'react';

import { COLUMN, Meta, Notice, SkillIcon, SkillTilesLoading } from './parts';
import { SkillDetail } from './SkillDetail';
import type { SkillView } from '@/api';
import { skillApi } from '@/api';
import { ApiError } from '@/api/client';
import { Button } from '@/components/ui/button.tsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Switch } from '@/components/ui/switch.tsx';
import { useResourceDrawer } from '@/hooks/useResourceDrawer.ts';
import type { useSkills } from '@/hooks/useSkills.ts';
import { useTranslation } from '@/i18n/useI18n';
import { hubName, skillDescription } from '@/lib/skillText';
import { cn } from '@/lib/utils';


const sourceOf = (skill: SkillView) => (skill.hub_id && skill.hub_id !== 'local' ? hubName(skill.hub_id) : undefined);
/** What one types after "/" to use it; the owner in front is optional there. */
const handleOf = (skill: SkillView) => skill.name.split(/[/:]/).filter(Boolean).at(-1) ?? skill.name;

export function Installed({ library, onBrowse }: { library: ReturnType<typeof useSkills>; onBrowse: () => void }) {
	const { t } = useTranslation();
	const client = useQueryClient();
	const [query, setQuery] = useState('');
	const [removing, setRemoving] = useState<SkillView | null>(null);
	const [busy, setBusy] = useState(false);
	const detail = useResourceDrawer(useCallback((skill) => skillApi.get((skill as SkillView).id), []));
	// The open skill as the library has it now, so its switch follows a change made in the list.
	const opened = detail.opened as SkillView | null;
	const current = opened && { ...opened, enabled: library.skills.find((skill) => skill.id === opened.id)?.enabled ?? opened.enabled };

	const setEnabled = async (skill: SkillView, enabled: boolean) => {
		const show = (value: boolean) => client.setQueryData<SkillView[]>(['skills'], (rows) => rows?.map((row) => (row.id === skill.id ? { ...row, enabled: value } : row)));
		show(enabled);
		try { await skillApi.setEnabled(skill.id, enabled); }
		catch (error) { show(!enabled); if (!(error instanceof ApiError)) throw error; }
	};
	const remove = async () => {
		if (!removing) return;
		setBusy(true);
		try { await library.remove(removing.id); setRemoving(null); detail.close(); }
		catch (error) { if (!(error instanceof ApiError)) throw error; }
		finally { setBusy(false); }
	};
	const toggle = (skill: SkillView) => <Switch className="relative" checked={skill.enabled !== false} onCheckedChange={(value) => void setEnabled(skill, value)} aria-label={t('skill.useThis', { name: skill.display_name || skill.name })} />;

	const words = query.trim().toLowerCase();
	const shown = words ? library.skills.filter((skill) => [skill.name, skill.display_name, skill.description, skill.description_zh, skill.author, ...skill.tags].some((field) => field?.toLowerCase().includes(words))) : library.skills;

	return (
		<div className="min-h-0 flex-1 overflow-y-auto border-t border-border [scrollbar-gutter:stable]">
			<div className={cn(COLUMN, '@container pt-4 pb-10')}>
				{library.loading ? <SkillTilesLoading /> : library.error ? (
					<Notice icon={<TriangleAlert />} title={t('skill.loadFailedTitle')} description={t('skill.loadFailedDescription')} action={<Button variant="outline" size="sm" onClick={() => void library.refetch()}>{t('skill.retry')}</Button>} />
				) : library.skills.length === 0 ? (
					<Notice icon={<Blocks />} title={t('skill.mineEmptyTitle')} description={t('skill.mineEmptyDescription')} action={<Button size="sm" onClick={onBrowse}>{t('skill.browse')}</Button>} />
				) : (
					<>
						<div className="relative mb-3">
							<Search className="pointer-events-none absolute start-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
							<Input value={query} onChange={(event) => setQuery(event.target.value)} aria-label={t('skill.mineSearchPlaceholder')} placeholder={t('skill.mineSearchPlaceholder')} className="h-10 rounded-xl border-0 bg-secondary ps-10 text-sm shadow-none dark:bg-secondary" />
						</div>
						{shown.length === 0 ? <Notice icon={<SearchX />} title={t('skill.noCardsTitle')} description={t('skill.noCardsDescription')} /> : (
							<ul className="-mx-3 space-y-1">
								{shown.map((skill) => (
									<li key={skill.id} className="group relative flex min-w-0 items-center gap-3 rounded-xl p-3 hover:bg-row-hover">
										<SkillIcon skill={skill} className={cn(skill.enabled === false && 'opacity-50')} />
										<div className="min-w-0 flex-1">
											<div className="flex min-w-0 items-baseline gap-2">
												<button type="button" onClick={() => void detail.open(skill)} className="min-w-0 truncate text-start text-sm font-medium outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-ring">{skill.display_name || skill.name}</button>
												<Meta className="shrink-0" items={[sourceOf(skill) ?? t('integrations.local'), skill.version]} />
											</div>
											<p className="mt-0.5 truncate text-[13px] leading-5 text-muted-foreground">{skillDescription(skill)}</p>
										</div>
										<Button variant="ghost" size="icon-sm" className="relative text-muted-foreground opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100" aria-label={`${t('skill.remove.action')} ${skill.display_name || skill.name}`} onClick={() => setRemoving(skill)}><Trash2 /></Button>
										{toggle(skill)}
									</li>
								))}
							</ul>
						)}
					</>
				)}
			</div>

			<SkillDetail skill={current} hubName={current ? sourceOf(current) : undefined} loading={detail.loading} failed={detail.failed} onClose={detail.close}
				action={current && <div className="flex items-center gap-2"><Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label={t('skill.remove.action')} onClick={() => setRemoving(current)}><Trash2 /></Button>{toggle(current)}</div>}
				usage={current && (
					<div className="space-y-1 rounded-xl bg-surface-muted px-3.5 py-3 text-[13px] leading-5">
						<p>{t('skill.invokeLabel')} <code className="font-code text-xs">/{handleOf(current)}</code></p>
						<p className="text-muted-foreground">{t(current.enabled === false ? 'skill.autoUseOff' : 'skill.autoUseOn')}</p>
					</div>
				)} />

			<Dialog open={removing !== null} onOpenChange={(open) => { if (!open) setRemoving(null); }}>
				<DialogContent>
					<DialogHeader>
						<DialogTitle className="pe-6 leading-snug">{t('skill.remove.title', { name: removing?.display_name || removing?.name })}</DialogTitle>
						<DialogDescription>{t('skill.remove.description')}</DialogDescription>
					</DialogHeader>
					<DialogFooter>
						<Button variant="outline" onClick={() => setRemoving(null)}>{t('common.cancel')}</Button>
						<Button variant="destructive" disabled={busy} onClick={() => void remove()}>{t('skill.remove.action')}</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</div>
	);
}
