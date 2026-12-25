/** 导航栏「更多」分组的展开状态，记在本机。 */
export const NAV_MORE_OPEN_KEY = 'covey.nav.moreOpen';

export function readFlag(key: string): boolean {
	try { return localStorage.getItem(key) === '1'; } catch { return false; }
}

export function writeFlag(key: string, value: boolean) {
	try { localStorage.setItem(key, value ? '1' : '0'); } catch { /* 隐私模式等不可写时只在本次会话生效 */ }
}
