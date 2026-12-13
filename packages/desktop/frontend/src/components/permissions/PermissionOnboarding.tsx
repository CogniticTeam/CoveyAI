// 首次打开时的权限引导：说明每项权限的用处，用户点「继续」后依次弹出系统请求。
// 只出现一次（继续或以后再说都会记下）；之后在 设置 → 通用 → 权限 查看和修改。
import { Bell, Check, Loader2, Mic } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import { PermissionOutcomeNote } from '@/components/permissions/PermissionOutcomeNote';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useTranslation } from '@/i18n/useI18n';
import {
	clearOnboardingRecord,
	hasPermissionBridge,
	listPermissions,
	onboardingItems,
	readOnboardingRecord,
	requestInOrder,
	requestPermission,
	toResult,
	shouldShowOnboarding,
	writeOnboardingRecord,
	type PermissionId,
	type PermissionItem,
	type PermissionSnapshot,
	type RequestResult,
} from '@/lib/permissions';

const ICONS: Partial<Record<PermissionId, typeof Bell>> = { notifications: Bell, microphone: Mic };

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

export function PermissionOnboardingDialog({
	snapshot,
	onClose,
	request,
}: {
	snapshot: PermissionSnapshot;
	onClose: () => void;
	request?: (id: PermissionId) => Promise<PermissionItem | null>;
}) {
	const { t } = useTranslation();
	const items = useMemo(() => onboardingItems(snapshot), [snapshot]);
	const [selected, setSelected] = useState<Set<PermissionId>>(() => new Set(items.map(item => item.id)));
	const [step, setStep] = useState<PermissionId | null>(null);
	const [results, setResults] = useState<Partial<Record<PermissionId, RequestResult>> | null>(null);
	const [opening, setOpening] = useState<PermissionId | null>(null);
	const [opened, setOpened] = useState<Partial<Record<PermissionId, RequestResult>>>({});
	const busy = step !== null && !results;
	const devNote = snapshot.platform === 'darwin' && !snapshot.packaged;

	const skip = () => { writeOnboardingRecord('skipped'); onClose(); };
	const start = async () => {
		writeOnboardingRecord('done');
		const outcome = await requestInOrder(items, selected, request, setStep);
		if (items.every(item => outcome[item.id]?.outcome === 'granted')) { onClose(); return; }
		setResults(outcome);
	};
	// 结果页里没允许的项：一键去系统设置（主进程对已拒绝 / 不能弹窗的项会打开设置页）。
	const followUp = async (id: PermissionId) => {
		setOpening(id);
		try { const next = toResult(await (request ?? requestPermission)(id)); setOpened(prev => ({ ...prev, [id]: next })); }
		finally { setOpening(null); }
	};
	const toggle = (id: PermissionId) => setSelected(prev => {
		const next = new Set(prev);
		if (next.has(id)) next.delete(id); else next.add(id);
		return next;
	});

	return (
		<Dialog open onOpenChange={value => { if (!value && !busy) (results ? onClose() : skip()); }}>
			<DialogContent data-permission-onboarding className="sm:max-w-md" showCloseButton={false}>
				<DialogHeader>
					<DialogTitle>{t('permissions.onboarding.title')}</DialogTitle>
					<DialogDescription>{t('permissions.onboarding.desc')}</DialogDescription>
				</DialogHeader>
				<ul className="grid gap-2">
					{items.map(item => {
						const Icon = ICONS[item.id] ?? Bell;
						const result = opened[item.id] ?? results?.[item.id];
						const checked = selected.has(item.id);
						const Card = results ? 'div' : 'label';
						const needsSettings = !!result && result.outcome !== 'granted' && result.outcome !== 'devBuild' && result.outcome !== 'openedSettings';
						return (
							<li key={item.id}>
								{/* 结果页不用 label：label 里的按钮会被整张卡片的文字标注，点卡片任意处都会触发它。 */}
								<Card className={`flex items-start gap-3 rounded-xl border border-border px-3 py-2.5 ${results ? '' : 'cursor-pointer has-[:disabled]:cursor-default'}`}>
									<span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-lg bg-muted text-foreground"><Icon className="size-4" /></span>
									<span className="min-w-0 flex-1">
										<span className="block text-sm font-medium text-foreground">{t(`permissions.items.${item.id}.title`)}</span>
										<span className="mt-0.5 block text-[13px] leading-5 text-muted-foreground">{t(`permissions.items.${item.id}.reason`)}</span>
										{result && <PermissionOutcomeNote outcome={result.outcome} className="mt-1" />}
										{needsSettings && item.canOpenSettings && (
											<Button
												size="sm"
												variant="outline"
												className="mt-2"
												disabled={opening !== null}
												onClick={() => void followUp(item.id)}
											>
												{opening === item.id ? t('permissions.requesting') : t('permissions.openSettings')}
											</Button>
										)}
										{step === item.id && busy && <span className="mt-1 block text-[12px] text-muted-foreground">{t('permissions.onboarding.waiting')}</span>}
									</span>
									{results ? (
										result?.outcome === 'granted' ? <Check className="mt-1 size-4 text-emerald-600 dark:text-emerald-400" aria-hidden /> : null
									) : (
										<input
											type="checkbox"
											className="mt-1.5 size-4 accent-foreground"
											checked={checked}
											disabled={busy}
											aria-label={t(`permissions.items.${item.id}.title`)}
											onChange={() => toggle(item.id)}
										/>
									)}
								</Card>
							</li>
						);
					})}
				</ul>
				{results && <p className="text-[13px] leading-5 text-muted-foreground">{t('permissions.onboarding.laterHint')}</p>}
				{devNote && <p data-permission-dev-note className="text-[12px] leading-5 text-muted-foreground">{t('permissions.devNote')}</p>}
				<DialogFooter>
					{results ? (
						<Button onClick={onClose}>{t('permissions.onboarding.done')}</Button>
					) : (
						<>
							<Button variant="ghost" disabled={busy} onClick={skip}>{t('permissions.onboarding.later')}</Button>
							<Button disabled={busy || selected.size === 0} onClick={() => void start()}>
								{busy && <Loader2 className="size-4 animate-spin" aria-hidden />}
								{busy ? t('permissions.requesting') : t('permissions.onboarding.continue')}
							</Button>
						</>
					)}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
