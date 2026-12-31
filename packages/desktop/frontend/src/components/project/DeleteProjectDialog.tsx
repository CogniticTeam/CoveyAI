import { toast } from 'sonner';

import { projectApi, type ProjectSummary } from '@/api/projects';
import { DeleteDialog } from '@/components/dialog/DeleteDialog';
import { useTranslation } from '@/i18n/useI18n';
import { projectError } from '@/lib/projectError';
import { maskTitle } from '@/lib/secretScope';

export function DeleteProjectDialog({ project, open, onOpenChange, onDeleted }: { project: ProjectSummary; open: boolean; onOpenChange: (open: boolean) => void; onDeleted: () => void }) {
	const { t } = useTranslation();
	return <DeleteDialog open={open} onOpenChange={onOpenChange} title={t('common.deleteTitle', { entity: t('projects.project'), name: maskTitle(project.name) })}
		description={t(project.counts.review ? 'projects.deleteProjectChanges' : 'projects.deleteProject')} confirmLabel={t('common.delete')}
		onConfirm={async () => { try { await projectApi.remove(project.id); } catch (error) { toast.error(projectError(error)); throw error; } onDeleted(); }} />;
}
