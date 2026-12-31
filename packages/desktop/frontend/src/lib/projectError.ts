import { toast } from 'sonner';

import { ApiError } from '@/api/client';
import i18n from '@/i18n';

const KNOWN = ['project_missing', 'thread_missing', 'thread_running', 'folder_busy', 'folder_missing', 'file_changed'];

/** What went wrong with a project, in the interface language. */
export function projectError(error: unknown): string {
	if (error instanceof ApiError && error.code && KNOWN.includes(error.code)) return i18n.t(`projects.errors.${error.code}`);
	return error instanceof Error && error.message ? error.message : i18n.t('common.error');
}

/** Runs an action started by a click; a failure is said once, and the page stays as it is. */
export async function attempt<T>(work: () => Promise<T>): Promise<T | undefined> {
	try { return await work(); } catch (error) { toast.error(projectError(error)); return undefined; }
}
