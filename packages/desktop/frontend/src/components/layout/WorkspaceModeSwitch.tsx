import { CodeXml, MessageCircle } from 'lucide-react';
import { useRef, type KeyboardEvent } from 'react';

import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useTranslation } from '@/i18n/useI18n';
import { backwardKey } from '@/lib/direction';
import { cn } from '@/lib/utils';
import { type WorkspaceMode } from '@/lib/workspaceMode';

const MODES = [
	{ value: 'covey', icon: MessageCircle, labelKey: 'workspaceMode.covey', descKey: 'workspaceMode.coveyDesc' },
	{ value: 'corvo', icon: CodeXml, labelKey: 'workspaceMode.corvo', descKey: 'workspaceMode.corvoDesc' },
] as const;

/**
 * 侧栏顶部的模式切换：Covey（聊天与工作）/ Corvo（构建与写代码）。
 * 两个图标按钮组成的分段控件；键盘用左右方向键切换（单选组语义）。
 */
export function WorkspaceModeSwitch({ value, onChange, className }: { value: WorkspaceMode; onChange: (mode: WorkspaceMode) => void; className?: string }) {
	const { t } = useTranslation();
	const refs = useRef<(HTMLButtonElement | null)[]>([]);
	const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
		event.preventDefault();
		const index = MODES.findIndex(mode => mode.value === value);
		const next = MODES[(index + (event.key === backwardKey() || event.key === 'ArrowUp' ? -1 : 1) + MODES.length) % MODES.length];
		onChange(next.value);
		refs.current[MODES.indexOf(next)]?.focus();
	};
	return (
		<div
			role="radiogroup"
			aria-label={t('workspaceMode.label')}
			data-testid="workspace-mode-switch"
			onKeyDown={onKeyDown}
			className={cn('app-no-drag flex h-8 shrink-0 items-center gap-0.5 rounded-[10px] bg-(--sidebar-accent) p-0.5', className)}
		>
			{MODES.map((mode, index) => {
				const active = mode.value === value;
				const Icon = mode.icon;
				return (
					<Tooltip key={mode.value}>
						<TooltipTrigger asChild>
							<button
								ref={element => { refs.current[index] = element; }}
								type="button"
								role="radio"
								aria-checked={active}
								aria-label={`${t(mode.labelKey)}: ${t(mode.descKey)}`}
								tabIndex={active ? 0 : -1}
								data-testid={`workspace-mode-${mode.value}`}
								onClick={() => onChange(mode.value)}
								className={cn(
									'flex h-7 w-9 items-center justify-center rounded-lg text-muted-foreground outline-none transition-[background-color,color,box-shadow] duration-150',
									'hover:text-foreground focus-visible:ring-2 focus-visible:ring-(--ring)',
									active && 'bg-background text-foreground shadow-[0_1px_2px_rgba(0,0,0,0.08)] dark:bg-[#3a3c41] dark:shadow-none',
								)}
							>
								<Icon aria-hidden className="size-[17px]" strokeWidth={1.8} />
							</button>
						</TooltipTrigger>
						<TooltipContent side="bottom" sideOffset={6}>
							<span className="font-medium">{t(mode.labelKey)}</span>
							<span className="ms-1.5 opacity-70">{t(mode.descKey)}</span>
						</TooltipContent>
					</Tooltip>
				);
			})}
		</div>
	);
}
