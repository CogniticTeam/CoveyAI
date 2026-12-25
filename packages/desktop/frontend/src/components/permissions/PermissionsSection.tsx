// 设置 → 权限与隐私：系统权限。上面一组是 Covey 自己的（通知、麦克风），下面一组是操作电脑，
// 开给「Covey Computer Use」。从系统设置切回来时自动刷新。
import { Loader2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import { Group, Row } from '@/components/dialog/settings/shared';
import { AccessStateLabel } from '@/components/permissions/AccessSteps';
import { PermissionOutcomeNote } from '@/components/permissions/PermissionOutcomeNote';
import { ComputerOverlaySection } from '@/components/settings/ComputerOverlaySection';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n/useI18n';
import { accessAction, openComputerPermissionGuide, restartComputerAccess, useComputerAccess } from '@/lib/computerAccess';
import {
	hasPermissionBridge,
	listPermissions,
	permissionAction,
	requestPermission,
	toResult,
	type PermissionId,
	type PermissionItem,
	type PermissionOutcome,
	type PermissionSnapshot,
	type PermissionStatus,
} from '@/lib/permissions';

const STATUS_KEY: Record<PermissionStatus, string> = {
	granted: 'permissions.status.granted',
	denied: 'permissions.status.denied',
	'not-determined': 'permissions.status.notDetermined',
	restricted: 'permissions.status.restricted',
	unknown: 'permissions.status.unknown',
};

const COMPUTER_IDS: ReadonlySet<PermissionId> = new Set(['accessibility', 'screen', 'automation']);

export function PermissionsSection({ initial = null }: { initial?: PermissionSnapshot | null }) {
	const { t } = useTranslation();
	const [snapshot, setSnapshot] = useState<PermissionSnapshot | null>(initial);
	const [pending, setPending] = useState<PermissionId | null>(null);
	// 每项最近一次操作的结果：点了按钮一定看得到发生了什么。
	const [outcomes, setOutcomes] = useState<Partial<Record<PermissionId, PermissionOutcome>>>({});
	const access = useComputerAccess({ check: true });
	const restarting = !!access?.steps.some(step => step.state === 'restarting');
	const refresh = useCallback(async () => {
		const value = await listPermissions();
		if (value) setSnapshot(value);
	}, []);
	useEffect(() => {
		if (!hasPermissionBridge()) return;
		void refresh();
		const onFocus = () => void refresh();
		window.addEventListener('focus', onFocus);
		return () => window.removeEventListener('focus', onFocus);
	}, [refresh]);

	if (!snapshot || snapshot.items.length === 0) return null;
	const act = async (id: PermissionId) => {
		setPending(id);
		setOutcomes(prev => ({ ...prev, [id]: undefined }));
		try {
			const result = toResult(await requestPermission(id));
			setOutcomes(prev => ({ ...prev, [id]: result.outcome }));
			await refresh();
		} finally { setPending(null); }
	};
	const itemRow = (item: PermissionItem) => {
		const action = permissionAction(item);
		const outcome = outcomes[item.id];
		return (
			<Row
				key={item.id}
				data-permission={item.id}
				title={t(`permissions.items.${item.id}.title`)}
				description={<>
					{t(`permissions.items.${item.id}.reason`)}
					{outcome && outcome !== 'granted' && <PermissionOutcomeNote outcome={outcome} />}
				</>}
			>
				{action !== 'allow' && (
					<span data-permission-status={item.status} className="text-[13px] text-muted-foreground">{t(STATUS_KEY[item.status])}</span>
				)}
				{action !== 'none' && (
					<Button size="sm" variant="outline" disabled={pending !== null} aria-busy={pending === item.id} onClick={() => void act(item.id)}>
						{pending === item.id && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
						{pending === item.id ? t('permissions.requesting') : action === 'allow' ? t('permissions.allow') : t('permissions.openSettings')}
					</Button>
				)}
			</Row>
		);
	};
	const own = snapshot.items.filter(item => !COMPUTER_IDS.has(item.id));
	// 有助手时那两项由助手持有，用引导逐项开启；没有助手（开发运行没构建）时退回逐行显示。
	const computer = snapshot.items.filter(item => COMPUTER_IDS.has(item.id) && !(access && item.id !== 'automation'));

	return (
		<>
			<Group title={t('permissions.section.title')} data-permissions-section>
				{own.map(itemRow)}
				{snapshot.platform === 'darwin' && !snapshot.packaged && (
					<p data-permission-dev-note className="py-2 text-[12px] leading-5 text-muted-foreground">{t('permissions.devNote')}</p>
				)}
			</Group>
			<Group title={t('computerAccess.settings.title')} data-computer-access-section>
				{access && (
					<Row
						data-computer-access={access.ready ? 'ready' : 'missing'}
						title={<span className="flex items-center gap-2.5"><img src="/icon.png" alt="" className="size-5 rounded-[5px]" />{access.app}</span>}
						description={access.ready || accessAction(access) === 'restart' ? undefined : t('computerAccess.settings.needs')}
					>
						{access.ready
							? <span className="text-[13px] text-muted-foreground">{t('computerAccess.settings.ready')}</span>
							: <Button size="sm" disabled={restarting} onClick={() => void (accessAction(access) === 'restart' ? restartComputerAccess() : openComputerPermissionGuide())}>{t(`computerAccess.${accessAction(access)}`)}</Button>}
					</Row>
				)}
				{access?.steps.map(step => (
					<Row key={step.id} data-access-step={step.id} title={t(`computerAccess.steps.${step.id}`)} description={access.panes[step.id]}>
						<AccessStateLabel state={step.state} />
					</Row>
				))}
				{computer.map(itemRow)}
				<ComputerOverlaySection />
			</Group>
		</>
	);
}
