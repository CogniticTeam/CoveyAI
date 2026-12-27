import { useSyncExternalStore } from 'react';

import { isBuiltinCredential } from './tochatModels';
import { officialModelAllowedIn } from '../../../../core/src/workspace-model-rule.js';

/**
 * Desktop 的两种模式：
 * - Covey：聊天与工作合一，默认「自动授权」，官方模型按 Covey 月额度计量（Pro 及以上用订阅窗口）。
 * - Corvo：构建与写代码，即原有的工作模式，行为不变。
 *
 * 模式是会话的属性：新会话在 Covey 模式下创建时带 `workspace_mode: 'covey'`；
 * 没有该字段的会话（包括所有旧会话）属于 Corvo。侧栏只列出当前模式的会话。
 */
export type WorkspaceMode = 'covey' | 'corvo';

export const WORKSPACE_MODE_KEY = 'covey:workspace-mode:v1';
const CHANGED = 'covey:workspace-mode-changed';

export const sessionWorkspaceMode = (config?: { workspace_mode?: string } | null): WorkspaceMode =>
	config?.workspace_mode === 'covey' ? 'covey' : 'corvo';

/** The saved mode, or null before the user (or the first-run default) picked one. */
export function readStoredWorkspaceMode(): WorkspaceMode | null {
	try {
		const value = localStorage.getItem(WORKSPACE_MODE_KEY);
		return value === 'covey' || value === 'corvo' ? value : null;
	} catch {
		return null;
	}
}

export function readWorkspaceMode(): WorkspaceMode {
	return readStoredWorkspaceMode() ?? 'corvo';
}

export function setWorkspaceMode(mode: WorkspaceMode) {
	if (readStoredWorkspaceMode() === mode) return;
	try { localStorage.setItem(WORKSPACE_MODE_KEY, mode); } catch { /* 不可写时只在本次运行生效 */ }
	memory = mode;
	window.dispatchEvent(new CustomEvent(CHANGED, { detail: mode }));
}

/**
 * First launch: people who already have conversations keep the mode they know (Corvo);
 * a fresh install starts in Covey.
 */
export function chooseInitialWorkspaceMode(hasConversations: boolean) {
	if (readStoredWorkspaceMode()) return;
	setWorkspaceMode(hasConversations ? 'corvo' : 'covey');
}

let memory: WorkspaceMode | null = null;
const subscribe = (callback: () => void) => {
	const onChange = () => { memory = null; callback(); };
	const onStorage = (event: StorageEvent) => { if (event.key === WORKSPACE_MODE_KEY) onChange(); };
	window.addEventListener(CHANGED, onChange);
	window.addEventListener('storage', onStorage);
	return () => {
		window.removeEventListener(CHANGED, onChange);
		window.removeEventListener('storage', onStorage);
	};
};
const read = () => memory ?? (memory = readWorkspaceMode());

export function useWorkspaceMode(): WorkspaceMode {
	return useSyncExternalStore(subscribe, read, () => 'corvo' as WorkspaceMode);
}

/** The permission mode a new conversation starts with in each mode. */
export const defaultPermissionFor = (mode: WorkspaceMode) => (mode === 'covey' ? 'auto' : 'default');

/**
 * 只属于 Corvo（构建与写代码）的功能：知识库、内置浏览器。
 * Covey 模式不显示它们的入口，也不向模型提供对应工具；数据原样保留，切回 Corvo 即可继续使用。
 */
export const CORVO_ONLY_ROUTES = ['/knowledge', '/browser'] as const;

export const isCorvoOnlyRoute = (pathname: string) =>
	CORVO_ONLY_ROUTES.some(route => pathname === route || pathname.startsWith(`${route}/`));

/** Official Claude models are for Covey only; models with the user's own key work in both modes. */
export const modelAllowedIn = (mode: WorkspaceMode, config?: { credential_id?: string; model: string } | null) =>
	!config || !isBuiltinCredential(config.credential_id) || officialModelAllowedIn(mode, config.model);

/** Dock panels that exist only in Corvo. */
export const CORVO_ONLY_PANELS = ['browser', 'knowledge'] as const;

export const panelAllowedIn = (mode: WorkspaceMode, key: string) =>
	mode === 'corvo' || !(CORVO_ONLY_PANELS as readonly string[]).includes(key);
