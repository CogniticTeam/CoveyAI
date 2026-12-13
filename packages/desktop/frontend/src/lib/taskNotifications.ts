// 任务系统通知在界面一侧的纯函数（无依赖，便于测试）。
import type { SoundEvent } from '@/lib/sound';

export type TaskTarget = { sessionId?: unknown; agentId?: unknown } | null | undefined;

const ID = /^[\w-]+$/;
const SOUNDS: readonly string[] = ['reply_done', 'need_confirm', 'error'];

/** 通知点开的任务对应的路由；id 不合法时返回 null（不拼进 URL）。 */
export function taskRoute(target: TaskTarget): string | null {
	const sessionId = typeof target?.sessionId === 'string' ? target.sessionId : '';
	const agentId = typeof target?.agentId === 'string' ? target.agentId : '';
	if (!ID.test(sessionId) || !ID.test(agentId)) return null;
	return `/chat/${agentId}/${sessionId}`;
}

/** 主进程只能请求这三种提示音（完成 / 需要处理 / 出错）。 */
export function isTaskNotificationSound(value: unknown): value is SoundEvent {
	return typeof value === 'string' && SOUNDS.includes(value);
}
