/** The circled "!" beside an official DeepSeek model: what it is good at, and when it uses more of the allowance. */
import { CircleAlert } from 'lucide-react';
import { useRef, useState } from 'react';

import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { formatLocale } from '@/i18n';
import { useTranslation } from '@/i18n/useI18n.ts';
import { localWindows, schedulePeriod, type PriceSchedule } from '@/lib/priceSchedule';
import { cn } from '@/lib/utils';

/** The tooltip (w-64) with its gap and the window margin. */
const WIDTH = 280;

export function ModelInfo({ name, schedule, className }: { name: string; schedule?: PriceSchedule; className?: string }) {
	const { t, i18n } = useTranslation();
	const [open, setOpen] = useState(false);
	const button = useRef<HTMLButtonElement>(null);
	// Beside the button where it fits. Otherwise above, because on the left it would cover the model names.
	const [side, setSide] = useState<'right' | 'top'>('right');
	const show = (next: boolean) => {
		if (next && button.current) setSide(window.innerWidth - button.current.getBoundingClientRect().right >= WIDTH ? 'right' : 'top');
		setOpen(next);
	};
	const now = open ? schedulePeriod(schedule) : null, hours = now && schedule ? localWindows(schedule, formatLocale(i18n.language)) : null;
	return (
		<Tooltip delayDuration={120} open={open} onOpenChange={show}>
			<TooltipTrigger asChild>
				<button
					ref={button}
					type="button"
					data-testid="model-info"
					aria-label={t('llm-select.info.label', { name })}
					// A touch has no hover: a tap opens it. The tooltip's own handlers would close it on press.
					onPointerDown={event => event.preventDefault()}
					onClick={event => { event.preventDefault(); event.stopPropagation(); show(true); }}
					className={cn('flex size-6 items-center justify-center rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:bg-foreground/10 focus-visible:text-foreground', className)}
				>
					<CircleAlert aria-hidden="true" className="size-3.5" />
				</button>
			</TooltipTrigger>
			<TooltipContent side={side} sideOffset={10} collisionPadding={8} data-testid="model-info-content" className="w-64 flex-col items-start gap-2 rounded-lg px-3 py-2.5 font-normal leading-[1.55]">
				<span>{t('llm-select.info.deepseek')}</span>
				{now && hours && (
					<span className="flex flex-col gap-0.5 border-t border-(--tooltip-foreground)/20 pt-2">
						<span className="font-medium" data-testid="model-info-period">{t(now.peak ? 'llm-select.info.peakNow' : 'llm-select.info.offPeakNow')}</span>
						<span>{t('llm-select.info.multiple', { multiple: now.multiple })}</span>
						<span>{t(hours.sameClock ? 'llm-select.info.hours' : 'llm-select.info.hoursLocal', { hours: hours.windows.join(t('llm-select.info.separator')) })}</span>
						{now.nextChangeAt && <span>{t(now.peak ? 'llm-select.info.untilOffPeak' : 'llm-select.info.untilPeak', { time: now.nextChangeAt.toLocaleString(formatLocale(i18n.language), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) })}</span>}
					</span>
				)}
			</TooltipContent>
		</Tooltip>
	);
}
