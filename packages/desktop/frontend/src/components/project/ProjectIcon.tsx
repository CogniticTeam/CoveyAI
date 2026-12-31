import { Atom, BookOpen, Briefcase, Bug, Camera, ChartLine, Code, Compass, FlaskConical, Gamepad2, Globe, GraduationCap, Heart, House, Lightbulb, type LucideIcon, Megaphone, Music, Palette, PenLine, Plane, Rocket, ShoppingBag, Smartphone, Star, Waypoints } from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useTranslation } from '@/i18n/useI18n';
import { cn } from '@/lib/utils';

const ICONS: Record<string, LucideIcon> = {
	'': Waypoints, rocket: Rocket, code: Code, globe: Globe, phone: Smartphone, atom: Atom, flask: FlaskConical, chart: ChartLine, briefcase: Briefcase, megaphone: Megaphone, bag: ShoppingBag, pen: PenLine, book: BookOpen,
	school: GraduationCap, palette: Palette, camera: Camera, music: Music, game: Gamepad2, bulb: Lightbulb, compass: Compass, plane: Plane, house: House, heart: Heart, star: Star, bug: Bug,
};

export function ProjectIcon({ icon, className }: { icon?: string; className?: string }) {
	const Icon = ICONS[icon ?? ''] ?? Waypoints;
	return <Icon aria-hidden className={cn('size-4 shrink-0', className)} />;
}

export function ProjectIconPicker({ icon, onPick }: { icon: string; onPick: (icon: string) => void }) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild><Button type="button" variant="outline" size="icon" data-testid="project-icon" aria-label={t('projects.settings.icon')} tooltip={t('projects.settings.icon')}><ProjectIcon icon={icon} /></Button></PopoverTrigger>
			<PopoverContent align="end" className="w-auto p-2">
				<div role="group" aria-label={t('projects.settings.icon')} className="grid grid-cols-5 gap-1">
					{Object.keys(ICONS).map((key) => <Button key={key} type="button" variant="ghost" size="icon-sm" aria-label={key || 'project'} aria-pressed={key === icon} className={cn(key === icon && 'bg-accent')} onClick={() => { onPick(key); setOpen(false); }}><ProjectIcon icon={key} /></Button>)}
				</div>
			</PopoverContent>
		</Popover>
	);
}
