import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';

import { workspaceApi } from '@/api';

interface CoveyDataOptions {
	checkpoints?: boolean;
	hooks?: boolean;
}

/**
 * Covey 扩展数据。斜杠命令始终供输入框使用；其余数据仅在对应面板打开时读取，
 * 避免每次进入聊天都扫描检查点与读取钩子；改动审阅自己读取。
 */
export function useCoveyData(
	sessionId: string | null,
	options: CoveyDataOptions = {},
) {
	const queryClient = useQueryClient();
	const { checkpoints = true, hooks = true } = options;
	const hasSession = Boolean(sessionId);
	const checkpointsKey = ['tora', 'checkpoints', sessionId] as const;
	const hooksKey = ['tora', 'hooks', sessionId] as const;
	const commandsKey = ['tora', 'commands', sessionId] as const;

	const checkpointsQuery = useQuery({
		queryKey: checkpointsKey,
		queryFn: () => workspaceApi.tora.checkpoints(sessionId!),
		enabled: hasSession && checkpoints,
		retry: false,
	});
	const hooksQuery = useQuery({
		queryKey: hooksKey,
		queryFn: () => workspaceApi.tora.hooks(sessionId!),
		enabled: hasSession && hooks,
		retry: false,
	});
	const commandsQuery = useQuery({
		queryKey: commandsKey,
		queryFn: () => workspaceApi.tora.commands(sessionId!),
		enabled: hasSession,
		retry: false,
	});

	const refresh = useCallback(async () => {
		const pending: Promise<unknown>[] = [];
		if (hasSession) pending.push(commandsQuery.refetch());
		if (hasSession && checkpoints) pending.push(checkpointsQuery.refetch());
		if (hasSession && hooks) pending.push(hooksQuery.refetch());
		await Promise.all(pending);
	}, [
		hasSession,
		sessionId,
		checkpoints,
		hooks,
		commandsQuery.refetch,
		checkpointsQuery.refetch,
		hooksQuery.refetch,
	]);

	const restoreCheckpoint = useCallback(
		async (turn: number) => {
			if (!sessionId) return null;
			const result = await workspaceApi.tora.restoreCheckpoint(sessionId, turn);
			await Promise.all([
				queryClient.invalidateQueries({ queryKey: checkpointsKey }),
				queryClient.invalidateQueries({ queryKey: ['tora', 'review', sessionId] }),
			]);
			return result;
		},
		[queryClient, sessionId],
	);

	const setProjectHooksTrusted = useCallback(
		async (targetCwd: string, trust: boolean) => {
			const result = await workspaceApi.tora.trustProjectHooks(targetCwd, trust);
			await queryClient.invalidateQueries({ queryKey: hooksKey });
			return result;
		},
		[queryClient, sessionId],
	);

	return {
		checkpoints: checkpointsQuery.data?.checkpoints ?? [],
		hooks: hooksQuery.data ?? null,
		commands: commandsQuery.data ?? [],
		loading:
			(checkpoints && checkpointsQuery.isPending) ||
			(hooks && hooksQuery.isPending) ||
			(hasSession && commandsQuery.isPending),
		refresh,
		restoreCheckpoint,
		setProjectHooksTrusted,
	};
}
