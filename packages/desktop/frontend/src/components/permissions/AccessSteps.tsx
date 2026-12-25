// 电脑控制的两项系统权限：编号 / 勾、名称、状态。对话里的权限卡和设置共用。
import { Check } from 'lucide-react';

import { useTranslation } from '@/i18n/useI18n';
import type { AccessStepState, ComputerAccess } from '@/lib/computerAccess';
import { cn } from '@/lib/utils';

export function AccessStateLabel({ state }: { state: AccessStepState }) {
	const { t } = useTranslation();
	const attention = state === 'revoked' || state === 'wrongApp' || state === 'restart' || state === 'unavailable';
	return (
		<span data-access-state={state} className={cn('shrink-0 text-[13px]', attention ? 'text-amber-700 dark:text-amber-400' : 'text-muted-foreground')}>
			{t(`computerAccess.state.${state}`)}
		</span>
	);
}

export function AccessSteps({ access, className }: { access: ComputerAccess; className?: string }) {
	const { t } = useTranslation();
	return (
		<ol className={cn('divide-y divide-border', className)}>
			{access.steps.map((step, index) => {
				const on = step.state === 'granted';
				return (
					<li key={step.id} data-access-step={step.id} className="flex min-h-10 items-center gap-2.5">
						<span className={cn('grid size-[18px] shrink-0 place-items-center rounded-full text-[11px] font-medium tabular-nums',
							on ? 'bg-emerald-600 text-white dark:bg-emerald-400 dark:text-background' : 'text-muted-foreground ring-1 ring-border ring-inset')}>
							{on ? <Check className="size-3" strokeWidth={2.5} aria-hidden /> : index + 1}
						</span>
						<span className="min-w-0 flex-1 truncate text-sm">{t(`computerAccess.steps.${step.id}`)}</span>
						<AccessStateLabel state={step.state} />
					</li>
				);
			})}
		</ol>
	);
}
