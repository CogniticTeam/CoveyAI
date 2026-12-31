// Covey 设置窗口：左侧分组导航 + 右侧原生列表式内容（左名称、右控件、细分割线）。
// 12-21 精简：合理默认值、渐进式展示、最少决策。专业参数默认折叠，依赖项随开关隐藏；
// 所有修改即时生效并自动保存（各自写回原有存储键，旧偏好原样保留）。
// 不暴露后端连接配置——连接由 Electron 壳层/启动参数管理。

import { Brain, CreditCard, Gauge, Info, Loader2, Moon, Palette, Puzzle, Search, Settings2, Shield, SlidersHorizontal, Sun, LaptopMinimal, Trash2, UserRound, Cpu, X } from 'lucide-react';
import { Dialog as SettingsPrimitive } from 'radix-ui';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';

import { ImageWatermarkSection } from './ImageWatermarkSection';
import { AdvancedSection } from './settings/AdvancedSection';
import { ModelSection } from './settings/ModelSection';
import { apiUrl, Disclosure, Group, PageHeader, Row } from './settings/shared';
import { SoundDetails, SoundToggle, SystemNotificationSection } from './settings/SoundSection';
import { ShareLinksSection } from './ShareLinksSection';
import { extractError } from '@/api/client';
import { getDesktopPluginBridge } from '@/api/desktopPlugins';
import { AccountSection } from '@/components/dialog/AccountSection';
import { DesktopPluginSection } from '@/components/dialog/DesktopPluginSection';
import { LanguagePopover } from '@/components/dialog/LanguagePopover';
import { MemorySection } from '@/components/dialog/MemorySection';
import { QuotaSection } from '@/components/dialog/QuotaSection';
import { SubscriptionSection } from '@/components/dialog/SubscriptionSection';
import { UsageSection } from '@/components/dialog/UsageSection';
import { PermissionsSection } from '@/components/permissions/PermissionsSection';
import { NotificationPreferencesSection } from '@/components/settings/NotificationPreferencesSection';
import { PowerSection } from '@/components/settings/PowerSection';
import { PushToTalkSection } from '@/components/settings/PushToTalkSection';
import { QuickAccessSection } from '@/components/settings/QuickAccessSection';
import { ReadAloudSection } from '@/components/settings/ReadAloudSection';
import { Button } from '@/components/ui/button';
import { DropdownSelect } from '@/components/ui/dropdown-select';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { useRestartToUpdate } from '@/components/updates/RestartToUpdate';
import { CHAT_WIDTHS, type ChatWidth, useChatWidth } from '@/hooks/useChatWidth';
import { useImageWatermark } from '@/hooks/useImages';
import { useMotionSettings } from '@/hooks/useMotionSettings';
import { useTheme } from '@/hooks/useTheme';
import type { ThemePreference } from '@/hooks/useTheme';
import { useTranslation } from '@/i18n/useI18n';
import { downloadUpdate, useAppUpdate } from '@/lib/appUpdate';
import { resolveSettingsTarget, type SettingsSection, type SettingsTarget } from '@/lib/openSettings';
import { plainError } from '@/lib/plainError';
import { offers } from '@/lib/runtime';
import { useSmartCompletion } from '@/lib/smartCompletion';
import { loadSoundSettings } from '@/lib/sound';
import { NOTIFICATION_SETTINGS_EVENT, systemMessageNotificationsEnabled } from '@/lib/systemNotifications';


const LicensesDialog = lazy(() => import('./LicensesDialog').then(module => ({ default: module.LicensesDialog })));
const SponsorsDialog = lazy(async () => ({ default: (await import('@/components/dialog/SponsorsDialog')).SponsorsDialog }));

interface Props {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onImportSessions?: () => void;
	returnFocusRef?: React.RefObject<HTMLElement | null>;
	/** 打开时定位到的板块（默认通用），旧板块名会映射到合并后的页面。配合 key 重挂载可强制切换。 */
	initialTab?: SettingsTarget;
}

type Section = SettingsSection;

type RuntimeBehavior = {
	maxTokensBudget: number;
	toolOutputLimit: number;
	maxTurns: number;
};

type UpdateResult = {
	status: 'available' | 'development' | 'downloading' | 'error' | 'ready' | 'unavailable' | 'up-to-date';
	version?: string;
	message?: string;
};

type UpdateBridge = { checkForUpdates: () => Promise<UpdateResult>; getAppVersion?: () => string };

function getUpdateBridge(): UpdateBridge | null {
	return (window as unknown as { toraWindow?: UpdateBridge }).toraWindow ?? null;
}

/**
 * 参考 Trae Agent 的 YAML 执行配置，把常用的上下文、工具输出和迭代上限
 * 收敛成三个可理解的一键档位；用户仍可在下面逐项微调。
 */
const RUNTIME_PRESETS: ReadonlyArray<{
	id: 'fast' | 'balanced' | 'deep';
	values: RuntimeBehavior;
}> = [
	{ id: 'fast', values: { maxTokensBudget: 12000, toolOutputLimit: 3000, maxTurns: 20 } },
	{ id: 'balanced', values: { maxTokensBudget: 24000, toolOutputLimit: 6000, maxTurns: 40 } },
	{ id: 'deep', values: { maxTokensBudget: 48000, toolOutputLimit: 12000, maxTurns: 80 } },
];

/**
 * Nav order and grouping; a hairline separates each group. `keywords` are the
 * row names on that page, so the search box also finds a single setting.
 */
const SECTIONS: { key: Section; label: string; icon: typeof Settings2; group: number; keywords: string[] }[] = [
	{ key: 'account', label: 'settings.sections.account', icon: UserRound, group: 0, keywords: ['settings.account.manager.changePassword', 'settings.account.manager.changeEmail', 'settings.account.logout'] },
	{ key: 'subscription', label: 'subscription.pageTitle', icon: CreditCard, group: 0, keywords: ['subscription.manage'] },
	{ key: 'quota', label: 'quotaSettings.title', icon: Gauge, group: 0, keywords: ['quotaSettings.viewQuota', 'settings.sections.usage'] },
	{ key: 'general', label: 'settings.sections.general', icon: Settings2, group: 1, keywords: ['settings.general.language.title', 'settings.general.smartCompletion.title', 'settings.general.systemNotifications.title', 'settings.general.sound.title', 'alertSettings.quiet.title', 'quickAccess.shortcutTitle', 'quickAsk.title', 'quickAccess.menuBarTitle', 'pushToTalk.title', 'power.preventSleepTitle'] },
	{ key: 'appearance', label: 'settings.sections.appearance', icon: Palette, group: 1, keywords: ['settings.theme.modeTitle', 'settings.general.chatWidth.title', 'settings.general.streamMotion.title'] },
	{ key: 'model', label: 'settings.sections.model', icon: Cpu, group: 1, keywords: ['modelSection.addModel'] },
	{ key: 'personalization', label: 'settings.sections.personalization', icon: Brain, group: 1, keywords: ['settings.memory.title', 'settings.memory.inject', 'settings.memory.distill'] },
	{ key: 'plugins', label: 'integrations.title', icon: Puzzle, group: 2, keywords: ['integrations.apps', 'integrations.addSkill'] },
	{ key: 'privacy', label: 'settings.sections.privacy', icon: Shield, group: 2, keywords: ['permissions.section.title', 'computerAccess.settings.title', 'computerOverlay.showTitle', 'shareLinks.listTitle'] },
	{ key: 'advanced', label: 'settings.advanced.title', icon: SlidersHorizontal, group: 3, keywords: ['settings.behavior.presets.title', 'settings.simplify.developerOptions', 'sessionImport.title', 'settings.data.wipe.title'] },
	{ key: 'about', label: 'settings.sections.about', icon: Info, group: 3, keywords: ['settings.about.update.title', 'sponsors.donate', 'settings.about.licenses.title'] },
];

/** Live state of the two alert master switches, so dependent options can hide. */
function useAlertMasters() {
	const read = () => ({ sound: loadSoundSettings().enabled, notifications: systemMessageNotificationsEnabled() });
	const [state, setState] = useState(read);
	useEffect(() => {
		const refresh = () => setState(read());
		window.addEventListener(NOTIFICATION_SETTINGS_EVENT, refresh);
		return () => window.removeEventListener(NOTIFICATION_SETTINGS_EVENT, refresh);
	}, []);
	return state;
}

const hasNotificationBridge = () => !!(window as { toraWindow?: { setTaskNotificationsEnabled?: unknown } }).toraWindow?.setTaskNotificationsEnabled;

/**
 * 行为设置面板专用的数字输入：
 * - 失焦或回车时回调 onCommit（值被合法化后），输入中不打扰父级
 * - 范围限定 + 四舍五入，避免误输入小数或负数
 * - 右侧 `suffix` 是单位提示（不参与数值）
 */
function NumberField({
	value,
	min,
	max,
	step = 1,
	suffix,
	disabled,
	onCommit
}: {
	value: number;
	min: number;
	max: number;
	step?: number;
	suffix?: string;
	disabled?: boolean;
	onCommit: (next: number) => void;
}) {
	const [draft, setDraft] = useState<string>(String(value));
	// 父级 value 变化时（如后端 PATCH 成功回填）同步刷新输入框
	useEffect(() => { setDraft(String(value)); }, [value]);
	const commit = () => {
		const n = Number(draft);
		if (!Number.isFinite(n)) { setDraft(String(value)); return; }
		const clamped = Math.max(min, Math.min(max, Math.round(n / step) * step));
		if (clamped !== value) onCommit(clamped);
		else setDraft(String(clamped));
	};
	return (
		<div className="inline-flex items-center gap-2">
			<Input
				type="number"
				inputMode="numeric"
				className="w-32"
				min={min}
				max={max}
				step={step}
				disabled={disabled}
				value={draft}
				onChange={(e) => setDraft(e.target.value)}
				onBlur={commit}
				onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
			/>
			{suffix && <span className="text-xs text-muted-foreground">{suffix}</span>}
		</div>
	);
}

export function SettingsDialog({ open, onOpenChange, initialTab = 'general', onImportSessions, returnFocusRef }: Props) {
	const { t } = useTranslation();
	const restoreFocus = useRef(document.activeElement as HTMLElement | null);
	const [section, setSection] = useState<Section>(() => resolveSettingsTarget(initialTab).section);
	const [anchor, setAnchor] = useState<string | undefined>(() => resolveSettingsTarget(initialTab).anchor);
	const [navQuery, setNavQuery] = useState('');

	const { width: chatWidth, setWidth: setChatWidth } = useChatWidth();
	const motion = useMotionSettings();
	const watermarkOffered = !!useImageWatermark().data;
	const [smartCompletion, setSmartCompletion] = useSmartCompletion();
	const masters = useAlertMasters();
	const [confirmWipe, setConfirmWipe] = useState(false);
	const [wiping, setWiping] = useState(false);
	const [wipeError, setWipeError] = useState<string | null>(null);
	// Agent 运行行为（上下文压缩预算 + 工具输出限制 + 最大迭代轮数）。
	// 保存时 POST /admin/runtime，磁盘持久化到本地 config.json；用户原值不被改写。
	const [runtime, setRuntime] = useState<RuntimeBehavior | null>(null);
	const [runtimeBusy, setRuntimeBusy] = useState(false);
	const [runtimeErr, setRuntimeErr] = useState<string | null>(null);
	const [sponsors, setSponsors] = useState<'list' | 'donate' | null>(null);
	const [showLicenses, setShowLicenses] = useState(false);
	const [checkingUpdate, setCheckingUpdate] = useState(false);
	const [updateMessage, setUpdateMessage] = useState<string | null>(null);
	const appUpdate = useAppUpdate();
	const restartToUpdate = useRestartToUpdate();
	const { preference: themePref, setPreference: setThemePref } = useTheme();
	const pluginBridge = !!getDesktopPluginBridge();

	// 打开时重置到初始板块（外部可用 key 重挂载强制指定）
	useEffect(() => {
		if (!open) return;
		const target = resolveSettingsTarget(initialTab);
		setSection(target.section);
		setAnchor(target.anchor);
		setConfirmWipe(false);
		setWipeError(null);
		setUpdateMessage(null);
	}, [open, initialTab]);

	// Old links to merged pages (quota, usage) land on the part of the page that holds them.
	useEffect(() => {
		if (!open || !anchor) return;
		const timer = window.setTimeout(() => {
			document.querySelector(`[data-settings-anchor="${anchor}"]`)?.scrollIntoView({ block: 'start' });
		}, 120);
		return () => window.clearTimeout(timer);
	}, [open, anchor, section]);


	async function handleCheckForUpdates() {
		const bridge = getUpdateBridge();
		if (!bridge) {
			setUpdateMessage(t('settings.about.update.desktopOnly'));
			return;
		}
		setCheckingUpdate(true);
		setUpdateMessage(null);
		try {
			const result = await bridge.checkForUpdates();
			// A newer version speaks for itself: the row shows it and what to do next.
			if (result.status === 'available' || result.status === 'downloading' || result.status === 'ready') {
				setUpdateMessage(null);
			} else if (result.status === 'up-to-date') {
				setUpdateMessage(t('settings.about.update.upToDate'));
			} else if (result.status === 'development') {
				setUpdateMessage(t('settings.about.update.development'));
			} else if (result.status === 'unavailable') {
				setUpdateMessage(t('settings.about.update.unavailable'));
			} else {
				setUpdateMessage(t('settings.about.update.failed', { error: result.message ? plainError(result.message) : t('common.error') }));
			}
		} catch (error) {
			setUpdateMessage(t('settings.about.update.failed', { error: plainError(error instanceof Error ? error.message : String(error)) }));
		} finally {
			setCheckingUpdate(false);
		}
	}

	// 关闭动画时机接管：open→false 不立即卸载，保持 DOM 200ms 播完
	// 退出过渡；open→true 立即恢复渲染。
	const [mounted, setMounted] = useState(open);
	useEffect(() => {
		if (open) {
			setMounted(true);
			return;
		}
		const timer = setTimeout(() => setMounted(false), 200);
		return () => clearTimeout(timer);
	}, [open]);

	// 切到高级板块时拉一次运行时配置（关闭时不再请求，避免空闲轮询）
	const runtimeKey = open && section === 'advanced' ? 'ready' : 'idle';
	useEffect(() => {
		if (runtimeKey !== 'ready') return;
		let cancelled = false;
		(async () => {
			try {
				const r = await fetch(apiUrl('/admin/runtime'));
				if (!r.ok) throw new Error(t('settings.errors.backend', { status: r.status }));
				const data = await r.json();
				if (cancelled) return;
				setRuntime(data);
				setRuntimeErr(null);
			} catch (e) {
				if (cancelled) return;
				setRuntimeErr(e instanceof Error ? e.message : String(e));
			}
		})();
		return () => { cancelled = true; };
	}, [runtimeKey]);

	async function handleRuntimeSave(patch: Partial<RuntimeBehavior>) {
		setRuntimeBusy(true);
		setRuntimeErr(null);
		try {
			const r = await fetch(apiUrl('/admin/runtime'), {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(patch)
			});
			if (!r.ok) {
				const { detail } = await extractError(r);
				throw new Error(t('settings.errors.runtimeSave', { status: r.status, text: plainError(detail) }));
			}
			const next = await r.json();
			setRuntime(next);
		} catch (e) {
			setRuntimeErr(e instanceof Error ? e.message : String(e));
		} finally {
			setRuntimeBusy(false);
		}
	}

	function isRuntimePreset(preset: RuntimeBehavior) {
		return runtime !== null &&
			runtime.maxTokensBudget === preset.maxTokensBudget &&
			runtime.toolOutputLimit === preset.toolOutputLimit &&
			runtime.maxTurns === preset.maxTurns;
	}

	async function handleWipe() {
		setWiping(true);
		setWipeError(null);
		try {
			const res = await fetch(apiUrl('/admin/reset'), { method: 'POST' });
			if (!res.ok) {
				const { code } = await res.json().catch(() => ({})) as { code?: string };
				throw new Error(code === 'RESET_INCOMPLETE' ? t('settings.data.wipe.partial') : t('settings.errors.backend', { status: res.status }));
			}
			setTimeout(() => window.location.reload(), 400);
		} catch (e) {
			setWipeError(e instanceof Error ? e.message : String(e));
			setConfirmWipe(false);
		} finally {
			setWiping(false);
		}
	}

	if (!mounted) return null;

	// closing：DOM 仍在（mounted）但 open 已切 false —— 播退出动画的窗口期。
	const closing = mounted && !open;
	const showAlertDetails = masters.sound || (hasNotificationBridge() && masters.notifications);

	return (
		<SettingsPrimitive.Root open={open} onOpenChange={onOpenChange}>
		<SettingsPrimitive.Portal forceMount>
		<SettingsPrimitive.Content forceMount asChild aria-describedby={undefined} onOpenAutoFocus={event=>{
			// Land on the panel itself, not the close button, so no focus frame shows on open.
			event.preventDefault();
			(event.currentTarget as HTMLElement | null)?.querySelector<HTMLElement>('[data-settings-panel]')?.focus({preventScroll:true});
		}} onCloseAutoFocus={event=>{
			event.preventDefault();
			if(document.querySelector('[role="dialog"][data-state="open"]'))return;
			(returnFocusRef?.current??restoreFocus.current)?.focus({preventScroll:true});
		}}>
		<div
			aria-hidden={closing}
			onMouseDown={event => { if (event.target === event.currentTarget) onOpenChange(false); }}
			className={
				'app-no-drag fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-6 text-card-foreground dark:bg-black/55 ' +
				(closing
					? 'animate-out fade-out-0 duration-200'
					: 'animate-in fade-in-0 duration-200')
			}
		>
			<SettingsPrimitive.Title className="sr-only">{t('settings.title')}</SettingsPrimitive.Title>
			<div
				data-settings-panel
				tabIndex={-1}
				className={
					'relative flex h-[min(820px,100%)] outline-none w-[min(1040px,100%)] flex-col overflow-hidden rounded-2xl border border-border bg-background text-card-foreground shadow-[0_30px_80px_-20px_rgba(0,0,0,0.35)] ease-out ' +
					(closing
						? 'animate-out fade-out-0 zoom-out-[0.98] duration-200'
						: 'animate-in fade-in-0 zoom-in-[0.98] duration-200')
				}
			>
				<SettingsPrimitive.Close asChild>
					<button type="button" aria-label={t('settings.close')} className="absolute end-2.5 top-2.5 z-10 flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
						<X className="size-[18px]" />
					</button>
				</SettingsPrimitive.Close>
				<div className="flex min-h-0 flex-1">
				{/* 左侧导航：搜索 + 分组 */}
				<nav aria-label={t('settings.title')} className="flex w-44 md:w-52 lg:w-56 shrink-0 flex-col border-e border-border bg-sidebar/40 px-3 pb-3 pt-3">
					<label className="mb-2 flex h-8 items-center gap-2 rounded-lg bg-muted px-2.5 text-muted-foreground focus-within:ring-2 focus-within:ring-ring/25">
						<Search className="size-4 shrink-0" />
						<input
							value={navQuery}
							onChange={event => setNavQuery(event.target.value)}
							placeholder={t('settings.searchPlaceholder')}
							aria-label={t('settings.searchPlaceholder')}
							className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
						/>
					</label>
					<div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
					{(() => {
						const query = navQuery.trim().toLowerCase();
						const items = SECTIONS
							.filter(item => item.key !== 'plugins' || pluginBridge)
							.filter(item => !query || [item.label, ...item.keywords, ...(item.key === 'privacy' && watermarkOffered ? ['images.watermark.title', 'images.watermark.switch'] : [])].some(key => t(key).toLowerCase().includes(query)) || item.key.includes(query));
						if (!items.length) return <p className="px-2.5 py-2 text-[13px] text-muted-foreground">{t('settings.noMatches')}</p>;
						return items.map(({ key, label, icon: Icon, group }, index) => (
							<div key={key}>
								{index > 0 && items[index - 1].group !== group && <div role="separator" className="mx-2.5 my-2 h-px bg-border" />}
								<button
									type="button"
									data-settings-nav={key}
									title={t(label)}
									className={
										'flex min-h-8 w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm transition-colors duration-150 ' +
										(section === key
											? 'bg-accent text-foreground'
											: 'text-foreground/90 hover:bg-accent/70')
									}
									aria-current={section === key ? 'page' : undefined}
									onClick={() => { setSection(key); setAnchor(undefined); }}
								>
									<Icon className="size-4 shrink-0 text-foreground/75" strokeWidth={1.75} />
									<span className="line-clamp-2 min-w-0 text-start">{t(label)}</span>
								</button>
							</div>
						));
					})()}
					</div>
				</nav>

				{/* 右侧内容 */}
				<div className="relative flex min-w-0 flex-1 flex-col">
					{/* key={section} 让板块切换时重挂载触发入场动画 */}
					<div key={section} className="min-h-0 flex-1 overflow-y-auto animate-in fade-in slide-in-from-bottom-1 duration-250">
						<div className="settings-content mx-auto w-full max-w-[760px] pb-10 ps-8 pe-14 pt-6 xl:pe-8" data-settings-page={section}>
						{section === 'general' && (
							<>
								<PageHeader title={t('settings.sections.general')} />
								<Group>
									<Row title={t('settings.general.language.title')}>
										<LanguagePopover />
									</Row>
									<Row title={t('settings.general.smartCompletion.title')} description={t('settings.general.smartCompletion.desc')}>
										<Switch size="sm" data-testid="smart-completion" aria-label={t('settings.general.smartCompletion.title')} checked={smartCompletion} onCheckedChange={setSmartCompletion} />
									</Row>
								</Group>
								<Group title={t('settings.simplify.notifications')}>
									<SystemNotificationSection />
									<SoundToggle />
									{showAlertDetails && (
										<Disclosure title={t('settings.simplify.alertDetails')} testId="alert-details">
											{masters.sound && <SoundDetails />}
											<NotificationPreferencesSection />
										</Disclosure>
									)}
								</Group>
								<Group title={t('settings.simplify.shortcuts')}>
									<QuickAccessSection />
									<PushToTalkSection />
								</Group>
								<ReadAloudSection />
								{offers('thisComputer') && <Group title={t('power.title')}>
									<PowerSection />
								</Group>}
							</>
						)}

						{section === 'appearance' && (
							<>
								<PageHeader title={t('settings.sections.appearance')} />
								<Group>
									<Row title={t('settings.theme.modeTitle')}>
										<div className="ink-seg items-stretch">
											{([
												{ value: 'light', icon: Sun, label: 'settings.theme.light' },
												{ value: 'dark', icon: Moon, label: 'settings.theme.dark' },
												{ value: 'system', icon: LaptopMinimal, label: 'settings.theme.system' },
											] as Array<{ value: ThemePreference; icon: typeof Sun; label: string }>).map(
												({ value, icon: Icon, label }) => {
													const active = themePref === value;
													return (
														<button
															key={value}
															type="button"
															aria-pressed={active}
															onClick={() => setThemePref(value)}
															className={
																'flex items-center gap-1 rounded-md px-2.5 py-1 text-xs transition-colors ' +
																(active
																	? 'bg-background text-foreground shadow-sm'
																	: 'text-muted-foreground hover:text-foreground')
															}
														>
															<Icon className="size-3.5" />
															{t(label)}
														</button>
													);
												},
											)}
										</div>
									</Row>
									<Row title={t('settings.general.chatWidth.title')}>
										<DropdownSelect
											className="w-32"
											aria-label={t('settings.general.chatWidth.title')}
											value={chatWidth}
											onChange={value => setChatWidth(value as ChatWidth)}
											options={CHAT_WIDTHS.map(value => ({ value, label: t(`settings.general.chatWidth.${value}`) }))}
										/>
									</Row>
									<Row title={t('settings.general.streamMotion.title')} description={motion.effective === 'off' ? t('settings.general.streamMotion.desc') : undefined}>
										<Switch
											size="sm"
											aria-label={t('settings.general.streamMotion.title')}
											checked={motion.streamEnabled && motion.effective !== 'off'}
											disabled={motion.effective === 'off'}
											onCheckedChange={motion.setStreamEnabled}
										/>
									</Row>
								</Group>
							</>
						)}

						{section === 'subscription' && <SubscriptionSection onViewQuota={() => { setSection('quota'); setAnchor(undefined); }} />}

						{section === 'quota' && (
							<>
								<QuotaSection onViewPlans={() => { setSection('subscription'); setAnchor(undefined); }} />
								<div data-settings-anchor="usage" className="mt-7">
									<Group>
										<Disclosure title={t('settings.sections.usage')} defaultOpen={anchor === 'usage'} testId="usage-details">
											<div className="pt-1"><UsageSection /></div>
										</Disclosure>
									</Group>
								</div>
							</>
						)}

						{section === 'account' && (
							<>
								<PageHeader title={t('settings.sections.account')} />
								<AccountSection onNavigate={target => { const next = resolveSettingsTarget(target); setSection(next.section); setAnchor(next.anchor); }} />
							</>
						)}

						{section === 'model' && <ModelSection />}
						{open && section === 'plugins' && <DesktopPluginSection onClose={() => onOpenChange(false)} />}

						{section === 'personalization' && (
							<>
								<PageHeader title={t('settings.sections.personalization')} />
								<MemorySection />
							</>
						)}

						{section === 'privacy' && (
							<>
								<PageHeader title={t('settings.sections.privacy')} />
								<PermissionsSection />
								<Group title={t('settings.simplify.sharing')}>
									<ShareLinksSection />
								</Group>
								<ImageWatermarkSection />
							</>
						)}

						{section === 'about' && (
							<>
								<PageHeader title={t('settings.sections.about')} />
								<Group>
									<Row title="Covey" description={offers('updates') ? t('settings.about.version', { version: getUpdateBridge()?.getAppVersion?.() || '—' }) : t('settings.about.web')} />
									{offers('updates') && <Row title={t('settings.about.update.title')} description={appUpdate ? t(`settings.about.update.${appUpdate.status}`, { version: appUpdate.version }) : updateMessage ?? undefined}>
										{!appUpdate ? <Button variant="outline" size="sm" onClick={handleCheckForUpdates} disabled={checkingUpdate}>
											{checkingUpdate && <Loader2 className="animate-spin" />}
											{checkingUpdate ? t('settings.about.update.checking') : t('settings.about.update.check')}
										</Button>
										: appUpdate.status === 'ready' ? <Button size="sm" onClick={restartToUpdate.restart}>{t('appUpdate.restart')}</Button>
										: <Button variant="outline" size="sm" disabled={appUpdate.status === 'downloading' || appUpdate.status === 'installing'} onClick={downloadUpdate}>
											{appUpdate.status === 'downloading' ? `${appUpdate.percent}%` : t(appUpdate.status === 'installing' ? 'appUpdate.installing' : appUpdate.status === 'error' ? 'appUpdate.retry' : 'appUpdate.download')}
										</Button>}
									</Row>}
									{restartToUpdate.dialog}
									<Row title={t('settings.about.support')}>
										<Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => setSponsors('list')}>{t('sponsors.title')}</Button>
										<Button variant="outline" size="sm" onClick={() => setSponsors('donate')}>{t('sponsors.donate')}</Button>
									</Row>
									<Row title={t('settings.about.licenses.title')}>
										<Button variant="outline" size="sm" data-testid="open-licenses" onClick={() => setShowLicenses(true)}>{t('settings.about.licenses.view')}</Button>
									</Row>
								</Group>
								{showLicenses && <Suspense fallback={null}><LicensesDialog onClose={() => setShowLicenses(false)} /></Suspense>}
								{sponsors && <Suspense fallback={null}><SponsorsDialog mode={sponsors} onClose={() => setSponsors(null)} /></Suspense>}
							</>
						)}

						{section === 'advanced' && (
							<>
								<PageHeader title={t('settings.advanced.title')} />
								<Group>
									{runtimeErr && <div role="alert" className="py-2 text-xs text-destructive">{runtimeErr}</div>}
									{runtime === null ? (
										!runtimeErr && <div className="py-3 text-xs text-muted-foreground">{t('settings.loadingRuntime')}</div>
									) : (
										<>
											<Row title={t('settings.behavior.presets.title')} description={(() => {
												const preset = RUNTIME_PRESETS.find(item => isRuntimePreset(item.values));
												return preset ? t(`settings.behavior.presets.${preset.id}.desc`) : t('settings.simplify.customRuntime');
											})()}>
												<div className="ink-seg items-stretch" role="group" aria-label={t('settings.behavior.presets.title')}>
													{RUNTIME_PRESETS.map((preset) => {
														const active = isRuntimePreset(preset.values);
														return (
															<button
																key={preset.id}
																type="button"
																aria-pressed={active}
																disabled={runtimeBusy}
																onClick={() => void handleRuntimeSave(preset.values)}
																className={'rounded-md px-2.5 py-1 text-xs transition-colors ' + (active ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}
															>
																{t(`settings.behavior.presets.${preset.id}.title`)}
															</button>
														);
													})}
												</div>
											</Row>
											{/* The profile covers these three numbers. They only show when someone saved their own. */}
											{!RUNTIME_PRESETS.some(item => isRuntimePreset(item.values)) && <Disclosure title={t('settings.simplify.runtimeParams')} testId="runtime-params">
												<Row title={t('settings.behavior.context.title')}>
													<NumberField value={runtime.maxTokensBudget} min={2000} max={200000} step={1000} suffix={t('settings.behavior.context.suffix')}
														disabled={runtimeBusy} onCommit={(n) => handleRuntimeSave({ maxTokensBudget: n })} />
												</Row>
												<Row title={t('settings.behavior.toolOutput.title')}>
													<NumberField value={runtime.toolOutputLimit} min={200} max={50000} step={500} suffix={t('settings.behavior.toolOutput.suffix')}
														disabled={runtimeBusy} onCommit={(n) => handleRuntimeSave({ toolOutputLimit: n })} />
												</Row>
												<Row title={t('settings.behavior.maxTurns.title')}>
													<NumberField value={runtime.maxTurns} min={1} max={200} step={1} suffix={t('settings.behavior.maxTurns.suffix')}
														disabled={runtimeBusy} onCommit={(n) => handleRuntimeSave({ maxTurns: n })} />
												</Row>
											</Disclosure>}
										</>
									)}
									{offers('programs') && <Disclosure title={t('settings.simplify.developerOptions')} testId="developer-options">
										<AdvancedSection showMcp={!pluginBridge} />
									</Disclosure>}
								</Group>

								<Group title={t('settings.data.title')}>
									{onImportSessions && <Row title={t('sessionImport.title')}>
										<Button type="button" variant="outline" size="sm" data-testid="open-session-import" onClick={onImportSessions}>{t('settings.simplify.importButton')}</Button>
									</Row>}
									<Row title={t('settings.data.wipe.title')} description={t('settings.data.wipe.desc')}>
										{!confirmWipe ? (
											<Button type="button" variant="outline" size="sm" className="text-destructive hover:bg-destructive-soft" onClick={() => setConfirmWipe(true)}>
												<Trash2 className="size-3.5" />
												{t('settings.data.wipe.button')}
											</Button>
										) : (
											<>
												<Button type="button" variant="destructive" size="sm" disabled={wiping} onClick={handleWipe}>
													{wiping && <Loader2 className="size-3 animate-spin" />}
													{wiping ? t('settings.data.wipe.processing') : t('settings.data.wipe.confirm')}
												</Button>
												<Button type="button" variant="ghost" size="sm" onClick={() => setConfirmWipe(false)}>
													{t('settings.data.wipe.cancel')}
												</Button>
											</>
										)}
									</Row>
									{wipeError && <div role="alert" className="py-2 text-xs text-destructive">{t('settings.data.wipe.error', { error: wipeError })}</div>}
								</Group>
							</>
						)}
						</div>
					</div>
				</div>
				</div>
			</div>
		</div>
		</SettingsPrimitive.Content>
		</SettingsPrimitive.Portal>
		</SettingsPrimitive.Root>
	);
}

export { ModelSection };
