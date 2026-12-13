// 设置 → 通用 → 权限：每项权限的状态（已允许 / 未允许）和一键操作。
// 用户从系统设置切回来时（窗口重新获得焦点）自动刷新状态。
import { Loader2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import { PermissionOutcomeNote } from '@/components/permissions/PermissionOutcomeNote';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n/useI18n';
import {
	hasPermissionBridge,
	listPermissions,
	permissionAction,
	requestPermission,
	toResult,
	type PermissionId,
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

export function PermissionsSection({ initial = null }: { initial?: PermissionSnapshot | null }) {
	const { t } = useTranslation();
	const [snapshot, setSnapshot] = useState<PermissionSnapshot | null>(initial);
	const [pending, setPending] = useState<PermissionId | null>(null);
	// 每项最近一次操作的结果：点了按钮一定看得到发生了什么。
	const [outcomes, setOutcomes] = useState<Partial<Record<PermissionId, PermissionOutcome>>>({});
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

	return (
		<section data-permissions-section aria-labelledby="settings-permissions-title" className="pt-6">
			<h3 id="settings-permissions-title" className="text-sm font-medium text-foreground">{t('permissions.section.title')}</h3>
			<p className="mt-1 text-[13px] leading-5 text-muted-foreground">{t('permissions.section.desc')}</p>
			{snapshot.platform === 'darwin' && !snapshot.packaged && (
				<p data-permission-dev-note className="mt-1 text-[12px] leading-5 text-muted-foreground">{t('permissions.devNote')}</p>
			)}
			<div className="mt-2">
				{snapshot.items.map(item => {
					const action = permissionAction(item);
					const granted = item.status === 'granted';
					return (
						<div key={item.id} data-settings-row data-permission={item.id} className="flex min-h-14 items-center justify-between gap-6 border-b border-border py-3 last:border-b-0">
							<div className="min-w-0">
								<div className="text-sm text-foreground">{t(`permissions.items.${item.id}.title`)}</div>
								<div className="mt-1 text-[13px] leading-5 text-muted-foreground">
									{t(`permissions.items.${item.id}.reason`)}
									{item.kind === 'settings' && !granted && <> {t('permissions.section.settingsOnly')}</>}
								</div>
								{outcomes[item.id] && <PermissionOutcomeNote outcome={outcomes[item.id]!} className="mt-1" />}
							</div>
							<div className="flex shrink-0 items-center gap-3">
								<span data-permission-status={item.status} className={`text-[13px] ${granted ? 'text-emerald-600 dark:text-emerald-400' : 'text-muted-foreground'}`}>
									{t(STATUS_KEY[item.status])}
								</span>
								{action !== 'none' && (
									<Button size="sm" variant="outline" disabled={pending !== null} aria-busy={pending === item.id} onClick={() => void act(item.id)}>
										{pending === item.id && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
										{pending === item.id ? t('permissions.requesting') : action === 'allow' ? t('permissions.allow') : t('permissions.openSettings')}
									</Button>
								)}
							</div>
						</div>
					);
				})}
			</div>
		</section>
	);
}
