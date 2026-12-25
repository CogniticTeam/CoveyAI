// 首次打开时的权限引导：每项一行、各自开启，一次只处理一项。
// 只出现一次；之后在 设置 → 权限与隐私 查看和修改。
import { Bell, Check, Loader2, Mic, MousePointer2, type LucideIcon } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';

import { PermissionOutcomeNote } from '@/components/permissions/PermissionOutcomeNote';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useTranslation } from '@/i18n/useI18n';
import { openComputerPermissionGuide, useComputerAccess } from '@/lib/computerAccess';
import {
	clearOnboardingRecord,
	hasPermissionBridge,
	listPermissions,
	onboardingItems,
	readOnboardingRecord,
	requestPermission,
	toResult,
	shouldShowOnboarding,
	writeOnboardingRecord,
	type PermissionId,
	type PermissionItem,
	type PermissionSnapshot,
	type RequestResult,
} from '@/lib/permissions';

const ICONS: Partial<Record<PermissionId, LucideIcon>> = { notifications: Bell, microphone: Mic };

/** 别的对话框（例如更新说明）开着时先等它关掉，不叠两个弹窗。 */
function otherDialogOpen(): boolean {
	return !!document.querySelector('[role="dialog"]:not([data-permission-onboarding])');
}

export function PermissionOnboarding({ startDelayMs = 1200 }: { startDelayMs?: number }) {
	const [snapshot, setSnapshot] = useState<PermissionSnapshot | null>(null);
	const [open, setOpen] = useState(false);
	useEffect(() => {
		if (!hasPermissionBridge()) return;
		let active = true;
		let timer: ReturnType<typeof setTimeout>;
		const tryOpen = async (attempt: number) => {
			if (!active) return;
			if (otherDialogOpen() && attempt < 120) { timer = setTimeout(() => void tryOpen(attempt + 1), 1000); return; }
			const value = await listPermissions();
			if (value?.resetOnboarding) clearOnboardingRecord();
			if (!active || !shouldShowOnboarding(value, readOnboardingRecord())) return;
			setSnapshot(value);
			setOpen(true);
		};
		timer = setTimeout(() => void tryOpen(0), startDelayMs);
		return () => { active = false; clearTimeout(timer); };
	}, [startDelayMs]);
	if (!open || !snapshot) return null;
	return <PermissionOnboardingDialog snapshot={snapshot} onClose={() => setOpen(false)} />;
}

function PermissionRow({ id, icon: Icon, title, detail, children }: { id: string; icon: LucideIcon; title: string; detail: ReactNode; children: ReactNode }) {
	return (
		<li data-onboarding-item={id} className="flex min-h-[60px] items-center gap-3.5 py-2.5">
			<Icon className="size-[18px] shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden />
			<div className="min-w-0 flex-1">
				<div className="text-sm font-medium text-foreground">{title}</div>
				<div className="text-[13px] leading-5 text-muted-foreground">{detail}</div>
			</div>
			<div className="shrink-0">{children}</div>
		</li>
	);
}

export function PermissionOnboardingDialog({
	snapshot,
	onClose,
	request = requestPermission,
}: {
	snapshot: PermissionSnapshot;
	onClose: () => void;
	request?: (id: PermissionId) => Promise<PermissionItem | null>;
}) {
	const { t } = useTranslation();
	const items = useMemo(() => onboardingItems(snapshot), [snapshot]);
	const access = useComputerAccess({ check: true });
	const [busy, setBusy] = useState<PermissionId | null>(null);
	const [results, setResults] = useState<Partial<Record<PermissionId, RequestResult>>>({});
	const devNote = snapshot.platform === 'darwin' && !snapshot.packaged;
	const touched = Object.keys(results).length > 0 || !!access?.ready;
	// 一次只突出一项：第一个还没处理的。
	const next = items.find(item => !results[item.id])?.id ?? 'computer';
	const finished = items.every(item => results[item.id]) && (!access || access.ready);

	const close = () => { writeOnboardingRecord(touched ? 'done' : 'skipped'); onClose(); };
	const act = async (id: PermissionId) => {
		setBusy(id);
		try { const result = toResult(await request(id)); setResults(prev => ({ ...prev, [id]: result })); }
		finally { setBusy(null); }
	};
	const on = <span data-onboarding-on className="flex items-center gap-1.5 text-[13px] text-muted-foreground"><Check className="size-4 text-emerald-600 dark:text-emerald-400" aria-hidden />{t('computerAccess.state.granted')}</span>;

	return (
		<Dialog open onOpenChange={value => { if (!value && !busy) close(); }}>
			<DialogContent data-permission-onboarding className="sm:max-w-[440px]" showCloseButton={false}
				onOpenAutoFocus={event => { event.preventDefault(); (event.currentTarget as HTMLElement | null)?.focus(); }}>
				<DialogHeader>
					<DialogTitle>{t('permissions.onboarding.title')}</DialogTitle>
					<DialogDescription>{t('permissions.onboarding.desc')}</DialogDescription>
				</DialogHeader>
				<ul className="divide-y divide-border border-y border-border">
					{items.map(item => {
						const result = results[item.id];
						const settled = result?.outcome === 'granted';
						const blocked = result?.outcome === 'devBuild';
						return (
							<PermissionRow key={item.id} id={item.id} icon={ICONS[item.id] ?? Bell} title={t(`permissions.items.${item.id}.title`)}
								detail={result && !settled ? <PermissionOutcomeNote outcome={result.outcome} /> : t(`permissions.items.${item.id}.reason`)}>
								{settled ? on : !blocked && (
									<Button size="sm" variant={next === item.id ? 'default' : 'outline'} disabled={busy !== null} aria-busy={busy === item.id} onClick={() => void act(item.id)}>
										{busy === item.id && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
										{busy === item.id ? t('permissions.requesting') : result ? t('permissions.openSettings') : t('permissions.allow')}
									</Button>
								)}
							</PermissionRow>
						);
					})}
					{access && (
						<PermissionRow id="computer" icon={MousePointer2} title={t('computerAccess.settings.title')} detail={t('computerAccess.reason')}>
							{access.ready ? on : (
								<Button size="sm" variant={next === 'computer' ? 'default' : 'outline'} disabled={busy !== null} onClick={() => void openComputerPermissionGuide()}>{t('computerAccess.setUp')}</Button>
							)}
						</PermissionRow>
					)}
				</ul>
				{devNote && <p data-permission-dev-note className="text-[12px] leading-5 text-muted-foreground">{t('permissions.devNote')}</p>}
				<DialogFooter>
					<Button variant={finished ? 'default' : 'ghost'} disabled={busy !== null} onClick={close}>{t(touched ? 'permissions.onboarding.done' : 'permissions.onboarding.later')}</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
