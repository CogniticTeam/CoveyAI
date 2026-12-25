// 对话里的系统权限卡：任务要操作电脑但「Covey Computer Use」缺权限时出现在输入框上方。
// 任务停在原处等着，开好后卡片消失、任务自己继续；选「稍后」则放行任务，由它换别的办法。
// 和 AI 权限确认卡一样没有任何动画。
import { MousePointer2, X } from 'lucide-react';

import { AccessSteps } from '@/components/permissions/AccessSteps';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n/useI18n';
import { accessAction, openComputerPermissionGuide, postponeComputerAccess, restartComputerAccess, type ComputerAccess } from '@/lib/computerAccess';

export function ComputerAccessCard({ access }: { access: ComputerAccess }) {
	const { t } = useTranslation();
	const action = accessAction(access);
	const pending = access.steps.some(step => step.state === 'waiting');
	const restarting = access.steps.some(step => step.state === 'restarting');
	const revoked = access.steps.some(step => step.state === 'revoked');
	return (
		<section
			data-computer-access-card
			aria-label={t('computerAccess.card.title')}
			className="w-full rounded-[22px] bg-card px-5 pt-4 pb-3.5 text-sm text-foreground shadow-[0_1px_2px_rgb(0_0_0/0.04)] ring ring-border [&_*]:animate-none! [&_*]:transition-none!"
		>
			<div className="flex items-center gap-2.5">
				<MousePointer2 className="size-[18px] shrink-0 text-muted-foreground" aria-hidden />
				<div className="min-w-0 flex-1 truncate text-[14px] text-muted-foreground">{t('computerAccess.card.label')}</div>
				<Button type="button" variant="ghost" size="icon-sm" className="-mr-1.5 text-muted-foreground" aria-label={t('computerAccess.later')} title={t('computerAccess.later')} onClick={() => void postponeComputerAccess()}>
					<X />
				</Button>
			</div>
			<div className="mt-2.5 text-[15px] leading-6">{t(revoked ? 'computerAccess.card.revoked' : 'computerAccess.card.title')}</div>
			<div className="text-[13px] leading-5 text-muted-foreground">{t('computerAccess.holder', { app: access.app })}</div>
			<AccessSteps access={access} className="mt-1.5" />
			<div className="mt-2 flex items-center justify-end gap-2">
				<span className="min-w-0 flex-1 text-[13px] leading-5 text-muted-foreground" role="status">{pending ? t('computerAccess.card.waiting') : ''}</span>
				<Button type="button" variant="outline" className="h-8 rounded-full px-3.5" data-access-later onClick={() => void postponeComputerAccess()}>{t('computerAccess.later')}</Button>
				<Button
					type="button"
					className="h-8 rounded-full bg-foreground px-3.5 text-background hover:bg-foreground/85"
					data-access-open
					disabled={restarting}
					onClick={() => void (action === 'restart' ? restartComputerAccess() : openComputerPermissionGuide())}
				>
					{t(`computerAccess.${action}`)}
				</Button>
			</div>
		</section>
	);
}
