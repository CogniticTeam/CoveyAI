import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';

import { sessionFolderApi, type SessionFolder } from '@/api/sessionFolders';

const FOLDERS_KEY = ['session-folders'];
const NO_FOLDERS: SessionFolder[] = [];

/** Sidebar folders, plus create / rename / delete that refresh folders and conversations. */
export function useSessionFolders() {
	const queryClient = useQueryClient();
	const { data } = useQuery({
		queryKey: FOLDERS_KEY,
		queryFn: () => sessionFolderApi.list().then(res => res.folders),
		staleTime: 30_000,
	});
	const refresh = useCallback(async () => {
		await queryClient.invalidateQueries({ queryKey: FOLDERS_KEY });
	}, [queryClient]);
	const create = useCallback(async (name: string) => {
		const folder = await sessionFolderApi.create(name);
		await refresh();
		return folder;
	}, [refresh]);
	const rename = useCallback(async (id: string, name: string) => {
		await sessionFolderApi.rename(id, name);
		await refresh();
	}, [refresh]);
	const remove = useCallback(async (id: string) => {
		await sessionFolderApi.remove(id);
		await Promise.all([refresh(), queryClient.invalidateQueries({ queryKey: ['sessions'] })]);
	}, [refresh, queryClient]);
	return { folders: data ?? NO_FOLDERS, create, rename, remove };
}
