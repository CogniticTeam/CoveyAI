// 电脑控制的系统权限（授给「Covey Computer Use」）。状态只有主进程一份，见 packages/desktop/computer-access.js；
// 对话里的权限卡、设置和首次引导都用这里的 hook。没有助手（网页版、Windows）时为 null。
import { useEffect, useState } from 'react';

export type AccessStepId = 'accessibility' | 'screen';
export type AccessStepState = 'granted' | 'missing' | 'waiting' | 'revoked' | 'wrongApp' | 'restarting' | 'restart' | 'unavailable';

export interface ComputerAccess {
	available: boolean;
	app: string;
	ready: boolean;
	steps: Array<{ id: AccessStepId; state: AccessStepState }>;
	current: AccessStepId | null;
	/** 这台 Mac 的系统设置里对应页面的名字。 */
	panes: { mode: 'classic' | 'override'; accessibility?: string; screen?: string };
	/** 正停下来等权限的对话。 */
	waiting: Array<string | null>;
}

interface AccessBridge {
	getComputerAccess?: (check?: boolean) => Promise<ComputerAccess | null>;
	onComputerAccess?: (cb: (state: ComputerAccess) => void) => () => void;
	restartComputerAccess?: () => Promise<void>;
	postponeComputerAccess?: () => Promise<void>;
	openComputerPermissionGuide?: () => Promise<boolean>;
}

const bridge = () => (window as unknown as { toraWindow?: AccessBridge }).toraWindow;

/** check：这个界面在显示权限状态，打开时和切回 Covey 时都核对一次；否则只跟随主进程的推送。 */
export function useComputerAccess({ check = false }: { check?: boolean } = {}): ComputerAccess | null {
	const [state, setState] = useState<ComputerAccess | null>(null);
	useEffect(() => {
		const api = bridge();
		if (!api?.getComputerAccess) return;
		let active = true;
		const read = () => void api.getComputerAccess?.(check).then(next => { if (active) setState(next?.available ? next : null); }).catch(() => {});
		const stop = api.onComputerAccess?.(next => setState(next.available ? next : null));
		read();
		// 从系统设置切回来时立刻更新。
		if (check) window.addEventListener('focus', read);
		return () => { active = false; stop?.(); window.removeEventListener('focus', read); };
	}, [check]);
	return state;
}

/** 打开引导小窗：停在系统设置旁边，一次带用户开一项。 */
export async function openComputerPermissionGuide(): Promise<boolean> {
	try { return (await bridge()?.openComputerPermissionGuide?.()) ?? false; }
	catch { return false; }
}

/** 当前这一步要用户做什么：多数是去系统设置打开；已打开但没生效、或助手没有响应时是重启助手。 */
export function accessAction(access: ComputerAccess): 'open' | 'restart' {
	const state = access.steps.find(step => step.id === access.current)?.state;
	return state === 'restart' || state === 'unavailable' ? 'restart' : 'open';
}

export async function restartComputerAccess(): Promise<void> {
	try { await bridge()?.restartComputerAccess?.(); }
	catch { /* 状态由主进程推送 */ }
}

/** 稍后再说：放行等待中的任务。 */
export async function postponeComputerAccess(): Promise<void> {
	try { await bridge()?.postponeComputerAccess?.(); }
	catch { /* 主进程不在时没有任务在等 */ }
}
