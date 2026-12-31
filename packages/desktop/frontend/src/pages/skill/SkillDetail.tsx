import { ExternalLink, ShieldAlert, X } from 'lucide-react';
import type { ReactNode } from 'react';

import { SkillIcon } from './parts';
import type { ResourceDetail } from '@/components/drawer/ResourceDetailDrawer.tsx';
import { Markdown } from '@/components/markdown';
import { Button } from '@/components/ui/button.tsx';
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from '@/components/ui/drawer.tsx';
import { Skeleton, SkeletonGroup } from '@/components/ui/skeleton';
import { currentFormat } from '@/i18n';
import { useTranslation } from '@/i18n/useI18n';
import { skillDescription, skillText } from '@/lib/skillText';
import { cn } from '@/lib/utils';


interface Shown extends ResourceDetail {
	description_zh?: string | null;
	license?: string | null;
	other_files?: string[];
	metadata?: Record<string, unknown>;
}

interface Props {
	/** A listing or an installed skill; `null` keeps the drawer closed. */
	skill: Shown | null;
	/** The source's name; left out for a skill from the user's own folder. */
	hubName?: string;
	loading: boolean;
	/** Only the summary is known: the rest could not be fetched. */
	failed: boolean;
	action: ReactNode;
	/** Shown under the facts, for an installed skill: how to use it. */
	usage?: ReactNode;
	onClose: () => void;
}

/** One skill in full: who made it, what the source says about it, and the instructions Covey would follow. */
export function SkillDetail({ skill, hubName, loading, failed, action, usage, onClose }: Props) {
	const { t } = useTranslation();
	const safety = typeof skill?.metadata?.safety === 'string' ? skill.metadata.safety : null;
	const doubtful = safety === 'suspicious' || safety === 'blocked';
	const summary = skill?.metadata?.safety_summary;
	const site = skill?.url && /^https:\/\/github\.com\//.test(skill.url) ? 'GitHub' : hubName;
	const facts: [string, ReactNode][] = [
		[t('skill.hubLabel'), hubName],
		[t('skill.versionLabel'), skill?.version],
		[t('skill.licenseLabel'), skill?.license],
		[t('skill.safetyLabel'), safety && t(`skill.safety.${safety}`)],
		[t('skill.downloadsLabel'), skill?.downloads?.toLocaleString(currentFormat())],
		[t('skill.updatedLabel'), skill?.updated_at && new Date(skill.updated_at * 1000).toLocaleDateString(currentFormat())],
	];

	return (
		<Drawer direction="right" open={skill !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
			<DrawerContent className="data-[vaul-drawer-direction=right]:w-full data-[vaul-drawer-direction=right]:sm:max-w-[600px]">
				{skill && (
					<div className="min-h-0 flex-1 overflow-y-auto">
						<div className="sticky top-0 z-10 flex items-center gap-3 border-b border-border bg-popover px-6 py-4">
							<SkillIcon skill={skill} className="size-11" />
							<div className="min-w-0 flex-1">
								<DrawerTitle className="truncate text-[15px] font-semibold">{skill.display_name || skill.name}</DrawerTitle>
								{skill.author && <p className="truncate text-xs text-muted-foreground">{skill.author}</p>}
							</div>
							{action}
							<Button variant="ghost" size="icon-sm" className="-me-2 text-muted-foreground" aria-label={t('common.close')} onClick={onClose}><X /></Button>
						</div>

						<div className="space-y-5 px-6 pt-5 pb-10">
							<DrawerDescription className="leading-6 text-foreground">{skillDescription(skill)}</DrawerDescription>
							{usage}
							{doubtful && (
								<div className={cn('flex gap-2.5 rounded-xl px-3.5 py-3 text-[13px] leading-5', safety === 'blocked' ? 'bg-destructive-soft' : 'bg-surface-muted')}>
									<ShieldAlert className="mt-0.5 size-4 shrink-0 text-destructive" />
									<div className="min-w-0 space-y-1">
										<p className="font-medium">{t(`skill.safety.${safety}`)}</p>
										{typeof summary === 'string' && <p lang="en" className="text-muted-foreground">{summary}</p>}
									</div>
								</div>
							)}
							<dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3">
								{facts.filter(([, value]) => value).map(([label, value]) => (
									<div key={label} className="min-w-0">
										<dt className="text-xs text-text-tertiary">{label}</dt>
										<dd className="mt-0.5 text-[13px] break-words">{value}</dd>
									</div>
								))}
							</dl>
							{!!skill.other_files?.length && <p className="text-xs leading-5 text-text-tertiary">{t('skill.otherFiles', { count: skill.other_files.length })}</p>}
							{skill.url && (
								<a href={skill.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-[13px] text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
									{site ? t('skill.viewOn', { name: site }) : t('skill.viewOnHub')}<ExternalLink className="size-3.5" />
								</a>
							)}
							<section className="border-t border-border pt-5">
								{loading ? (
									<SkeletonGroup className="space-y-3">
										{['w-1/3', 'w-full', 'w-11/12', 'w-4/5', 'w-full', 'w-3/5'].map((width, index) => <Skeleton key={index} className={`h-3.5 bg-foreground/6 ${width}`} />)}
									</SkeletonGroup>
								) : skill.markdown ? (
									// The document sits below the skill's own name, so its headings step down.
									<div className="text-[13px] [&_h1]:mt-5! [&_h1]:mb-2! [&_h1]:text-base! [&_h1]:font-semibold! [&_h2]:mt-5! [&_h2]:mb-2! [&_h2]:text-[15px]! [&_h2]:font-semibold! [&_h3]:mt-4! [&_h3]:mb-1.5! [&_h3]:text-sm! [&_h3]:font-semibold! [&_h4]:text-[13px]! [&_h1:first-child]:mt-0!">
										<Markdown>{skillText(skill.markdown)}</Markdown>
									</div>
								) : <p className="text-[13px] text-muted-foreground">{t(failed ? 'skill.detailFailed' : 'skill.noReadme')}</p>}
							</section>
						</div>
					</div>
				)}
			</DrawerContent>
		</Drawer>
	);
}
