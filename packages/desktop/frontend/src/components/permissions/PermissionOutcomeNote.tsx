// 一次权限请求的结果提示：每个结果都有明确说明和下一步，不静默。
import { useTranslation } from '@/i18n/useI18n';
import { outcomeTone, type PermissionOutcome } from '@/lib/permissions';

const TONE_CLASS = {
	success: 'text-emerald-600 dark:text-emerald-400',
	info: 'text-muted-foreground',
	warning: 'text-amber-700 dark:text-amber-400',
} as const;

export function PermissionOutcomeNote({ outcome, className = '' }: { outcome: PermissionOutcome; className?: string }) {
	const { t } = useTranslation();
	return (
		<span role="status" data-permission-outcome={outcome} className={`block text-[12px] leading-5 ${TONE_CLASS[outcomeTone(outcome)]} ${className}`}>
			{t(`permissions.outcome.${outcome}`)}
		</span>
	);
}
