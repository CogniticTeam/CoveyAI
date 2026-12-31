// 桌面端任务系统通知的界面一侧：
// - 启动时把设置里的总开关同步给主进程；
// - 主进程为后台任务弹了（静音的）系统通知时，这里用 Covey 提示音代响，
//   走 lib/sound.ts 的同一个引擎：同一时刻只响一个，同事件防抖，不叠响；
// - 点击通知后打开对应任务。
import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';

import { playNotificationSound } from '@/lib/sound';
import { syncSystemNotificationPreference } from '@/lib/systemNotifications';
import { isTaskNotificationSound, taskRoute, type TaskTarget } from '@/lib/taskNotifications';

interface TaskNotificationBridge {
	takePendingTaskOpen?: () => TaskTarget;
	onOpenTaskFromNotification?: (cb: (target: TaskTarget) => void) => () => void;
	onNotificationSound?: (cb: (sound: unknown) => void) => () => void;
	reportVisibleSession?: (sessionId: string | null) => void;
}

function getBridge(): TaskNotificationBridge | undefined {
	return (window as unknown as { toraWindow?: TaskNotificationBridge }).toraWindow;
}

export function useTaskNotifications(): void {
	const navigate = useNavigate();
	useEffect(() => {
		const bridge = getBridge();
		if (!bridge) return;
		syncSystemNotificationPreference();
		const open = (target: TaskTarget) => {
			const route = taskRoute(target);
			if (route) navigate(route);
		};
		const pending = bridge.takePendingTaskOpen?.();
		if (pending) open(pending);
		const offOpen = bridge.onOpenTaskFromNotification?.(open);
		const offSound = bridge.onNotificationSound?.((sound) => {
			if (isTaskNotificationSound(sound)) playNotificationSound(sound);
		});
		return () => {
			offOpen?.();
			offSound?.();
		};
	}, [navigate]);
}

/** 告诉主进程界面正显示哪个任务：用户正看着的任务不再弹系统通知。 */
export function useReportVisibleSession(sessionId: string | null | undefined): void {
	useEffect(() => {
		if (sessionId === undefined) return; // someone else on the page says it
		const bridge = getBridge();
		bridge?.reportVisibleSession?.(sessionId || null);
		return () => bridge?.reportVisibleSession?.(null);
	}, [sessionId]);
}
