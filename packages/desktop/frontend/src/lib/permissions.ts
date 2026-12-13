// 系统权限（桌面端）：状态类型、桥接口、首启引导的判定和记录。
// 主进程一侧见 packages/desktop/permissions.js。网页版没有桥，全部为空操作。

export type PermissionId = 'notifications' | 'microphone' | 'accessibility' | 'screen';
export type PermissionStatus = 'granted' | 'denied' | 'not-determined' | 'restricted' | 'unknown';

/** 一次请求的结果（主进程给出），界面据此给出明确反馈。 */
export type PermissionOutcome =
	| 'granted' | 'denied' | 'openedSettings' | 'settingsFailed' | 'noPrompt'
	| 'devBuild' | 'notAllowed' | 'timeout' | 'failed';

export const PERMISSION_OUTCOMES: readonly PermissionOutcome[] = [
	'granted', 'denied', 'openedSettings', 'settingsFailed', 'noPrompt', 'devBuild', 'notAllowed', 'timeout', 'failed',
];

export interface PermissionItem {
	id: PermissionId;
	/** prompt：系统允许应用弹窗请求；settings：只能由用户去系统设置打开。 */
	kind: 'prompt' | 'settings';
	/** 是否出现在首启引导里（辅助功能、屏幕录制只在设置里）。 */
	onboarding: boolean;
	status: PermissionStatus;
	canRequest: boolean;
	canOpenSettings: boolean;
	/** 只在 requestPermission 的返回里有。 */
	outcome?: PermissionOutcome;
}

export interface PermissionSnapshot {
	platform: string;
	/** false = npm start 开发运行，系统把应用识别为 Electron。 */
	packaged: boolean;
	/** 以 --covey-reset-permission-onboarding 启动：清掉引导记录（手动验收用）。 */
	resetOnboarding?: boolean;
	items: PermissionItem[];
}

interface PermissionBridge {
	listPermissions?: () => Promise<PermissionSnapshot | null>;
	requestPermission?: (id: PermissionId) => Promise<PermissionItem | null>;
	openPermissionSettings?: (id: PermissionId) => Promise<boolean>;
}

function bridge(): PermissionBridge | undefined {
	return (window as unknown as { toraWindow?: PermissionBridge }).toraWindow;
}

export function hasPermissionBridge(): boolean {
	return typeof bridge()?.listPermissions === 'function';
}

export async function listPermissions(): Promise<PermissionSnapshot | null> {
	try { return (await bridge()?.listPermissions?.()) ?? null; }
	catch { return null; }
}

export async function requestPermission(id: PermissionId): Promise<PermissionItem | null> {
	try { return (await bridge()?.requestPermission?.(id)) ?? null; }
	catch { return null; }
}

export async function openPermissionSettings(id: PermissionId): Promise<boolean> {
	try { return (await bridge()?.openPermissionSettings?.(id)) ?? false; }
	catch { return false; }
}

// ---------- 首启引导 ----------

export const ONBOARDING_KEY = 'covey:permission-onboarding:v1';
export type OnboardingRecord = 'done' | 'skipped';

export function readOnboardingRecord(): OnboardingRecord | null {
	try {
		const value = localStorage.getItem(ONBOARDING_KEY);
		return value === 'done' || value === 'skipped' ? value : null;
	} catch { return null; }
}

/** 引导只出现一次：继续或跳过都记下来，以后不再弹，状态去设置「权限」里看。 */
export function clearOnboardingRecord(): void {
	try { localStorage.removeItem(ONBOARDING_KEY); }
	catch { /* ignore */ }
}

export function writeOnboardingRecord(value: OnboardingRecord): void {
	try { localStorage.setItem(ONBOARDING_KEY, value); }
	catch { /* 无存储时只本次生效。 */ }
}

/** 引导里要请求的项：首启引导项里系统还没问过的（已允许、已拒绝的都不再问）。 */
export function onboardingItems(snapshot: PermissionSnapshot | null): PermissionItem[] {
	return (snapshot?.items ?? []).filter(item => item.onboarding && item.canRequest && item.status === 'not-determined');
}

export function shouldShowOnboarding(snapshot: PermissionSnapshot | null, record: OnboardingRecord | null): boolean {
	return record === null && onboardingItems(snapshot).length > 0;
}

/**
 * 依次请求用户勾选的项：一项的系统弹窗关掉后才请求下一项，不会叠在一起。
 * 只请求仍可请求的项；返回每项请求后的状态。
 */
export interface RequestResult {
	status: PermissionStatus;
	outcome: PermissionOutcome;
}

export async function requestInOrder(
	items: PermissionItem[],
	selected: ReadonlySet<PermissionId>,
	request: (id: PermissionId) => Promise<PermissionItem | null> = requestPermission,
	onStep?: (id: PermissionId) => void,
): Promise<Partial<Record<PermissionId, RequestResult>>> {
	const result: Partial<Record<PermissionId, RequestResult>> = {};
	for (const item of items) {
		if (!selected.has(item.id) || !item.canRequest) continue;
		onStep?.(item.id);
		result[item.id] = toResult(await request(item.id));
	}
	return result;
}

/** 桥不可用或主进程没给结果时记为 failed：界面一定有反馈，不静默。 */
export function toResult(item: PermissionItem | null): RequestResult {
	if (!item) return { status: 'unknown', outcome: 'failed' };
	const outcome = item.outcome && PERMISSION_OUTCOMES.includes(item.outcome)
		? item.outcome
		: item.status === 'granted' ? 'granted' : 'failed';
	return { status: item.status, outcome };
}

/** 结果提示的语气：成功、需要用户再做一步、失败。 */
export function outcomeTone(outcome: PermissionOutcome): 'success' | 'info' | 'warning' {
	if (outcome === 'granted') return 'success';
	if (outcome === 'openedSettings') return 'info';
	return 'warning';
}

/**
 * 设置里每项显示哪个按钮。点按钮都走 requestPermission：主进程对还没问过的弹系统窗，
 * 其余（已拒绝、只能在设置里开的）打开对应的系统设置页，不会重复弹窗。
 */
export function permissionAction(item: PermissionItem): 'none' | 'allow' | 'settings' {
	if (item.status === 'granted') return 'none';
	if (item.canRequest) return 'allow';
	return item.canOpenSettings ? 'settings' : 'none';
}
