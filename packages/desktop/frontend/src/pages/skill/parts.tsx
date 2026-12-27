import type { ReactNode } from 'react';

import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar.tsx';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty.tsx';
import { Skeleton, SkeletonGroup } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { avatarTint } from '@/utils/common';

/** Everything on the page shares this width, so the search box, the filters and the list line up. */
export const COLUMN = 'mx-auto w-full max-w-[1080px] px-6';
/** One column in a narrow window, two when each still has room for a sentence. */
export const TILES = '-mx-3 grid grid-cols-1 gap-x-3 gap-y-1 @3xl:grid-cols-2';

interface IconProps {
	skill: { name: string; display_name?: string | null; icon_url?: string | null };
	className?: string;
}

export function SkillIcon({ skill, className }: IconProps) {
	const label = skill.display_name || skill.name;
	return (
		<Avatar className={cn('size-10 rounded-xl', className)}>
			<AvatarImage src={skill.icon_url ?? undefined} alt="" loading="lazy" className="object-cover" />
			<AvatarFallback className="rounded-xl text-[15px] font-medium" style={avatarTint(skill.name)}>
				{[...label][0]?.toUpperCase()}
			</AvatarFallback>
		</Avatar>
	);
}

/** Short facts on one line, separated by dots. Empty ones are left out. */
export function Meta({ items, className }: { items: ReactNode[]; className?: string }) {
	const shown = items.filter(Boolean);
	if (shown.length === 0) return null;
	return (
		<p className={cn('flex min-w-0 items-center text-xs text-text-tertiary', className)}>
			{shown.map((item, index) => (
				<span key={index} className={cn('truncate', index > 0 && "shrink-0 before:mx-1.5 before:content-['·']")}>{item}</span>
			))}
		</p>
	);
}

export function SkillTilesLoading() {
	return (
		<SkeletonGroup className={TILES}>
			{Array.from({ length: 10 }, (_, index) => (
				<div key={index} className="flex gap-3 p-3">
					<Skeleton className="size-10 shrink-0 rounded-xl bg-foreground/6" />
					<div className="flex-1 space-y-2 pt-1">
						<Skeleton className={cn('h-3.5 bg-foreground/6', index % 3 ? 'w-2/5' : 'w-1/3')} />
						<Skeleton className="h-3 w-11/12 bg-foreground/6" />
						<Skeleton className="h-3 w-1/2 bg-foreground/6" />
					</div>
				</div>
			))}
		</SkeletonGroup>
	);
}

export function Notice({ icon, title, description, action }: { icon: ReactNode; title: string; description?: string; action?: ReactNode }) {
	return (
		<Empty className="border-none py-20">
			<EmptyHeader>
				<EmptyMedia variant="icon">{icon}</EmptyMedia>
				<EmptyTitle>{title}</EmptyTitle>
				{description && <EmptyDescription>{description}</EmptyDescription>}
			</EmptyHeader>
			{action && <EmptyContent>{action}</EmptyContent>}
		</Empty>
	);
}
