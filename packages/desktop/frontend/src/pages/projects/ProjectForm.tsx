import { File as FileIcon, FilePlus, Loader2, X } from 'lucide-react';
import { useRef, useState } from 'react';

import { FolderList } from './FolderList';
import type { PermissionMode } from '@/api';
import { projectApi, type Project } from '@/api/projects';
import { WorkspacePicker } from '@/components/dialog/WorkspacePicker';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { useAgents } from '@/hooks/useAgents';
import { lastUsedModel } from '@/hooks/useRoleModel';
import { useTranslation } from '@/i18n/useI18n';
import { attempt, projectError } from '@/lib/projectError';
import { isBuiltinCredential } from '@/lib/tochatModels';
import { defaultPermissionFor, useWorkspaceMode } from '@/lib/workspaceMode';

interface Props { open: boolean; onOpenChange: (open: boolean) => void; onCreated: (project: Project) => void }

/** A name, what it is for, and what to work with; everything else has a default and is changed in the project's settings. */
function Form({ onOpenChange, onCreated }: Omit<Props, 'open'>) {
	const { t, i18n } = useTranslation();
	const { agents } = useAgents();
	const mode = useWorkspaceMode();
	const [name, setName] = useState(''), [goal, setGoal] = useState('');
	const [folders, setFolders] = useState<string[]>([]), [files, setFiles] = useState<File[]>([]);
	const [saving, setSaving] = useState(false), [error, setError] = useState('');
	const input = useRef<HTMLInputElement>(null);
	const agentId = agents[0]?.id, valid = !!name.trim() && !!agentId;
	const create = async () => {
		if (!valid || saving) return;
		setSaving(true); setError('');
		try {
			const model = lastUsedModel();
			const project = await projectApi.create({
				name, goal, folders, permission_mode: defaultPermissionFor(mode) as PermissionMode, agent_id: agentId, workspace_mode: mode, locale: i18n.language,
				chat_model_config: model, model_source: isBuiltinCredential(model?.credential_id) ? 'official' : 'custom',
			});
			// The project exists from here on: a file that cannot be added is reported and does not undo it.
			for (const file of files) await attempt(() => projectApi.addFile(project.id, file));
			onOpenChange(false);
			onCreated(project);
		} catch (failure) { setError(projectError(failure)); setSaving(false); }
	};
	return (
		<form className="contents" onSubmit={(event) => { event.preventDefault(); void create(); }}>
			<DialogHeader>
				<DialogTitle>{t('projects.create')}</DialogTitle>
				<DialogDescription className="sr-only">{t('projects.subtitle')}</DialogDescription>
			</DialogHeader>
			<div className="no-scrollbar -mx-4 max-h-[70vh] overflow-y-auto px-4 py-1">
				<FieldGroup className="gap-4">
					<Field>
						<FieldLabel htmlFor="project-name">{t('common.name')}</FieldLabel>
						<Input id="project-name" autoFocus value={name} maxLength={80} onChange={(event) => setName(event.target.value)} placeholder={t('projects.namePlaceholder')} />
					</Field>
					<Field>
						<FieldLabel htmlFor="project-goal">{t('projects.goalQuestion')}</FieldLabel>
						<Input id="project-goal" value={goal} maxLength={2000} onChange={(event) => setGoal(event.target.value)} placeholder={t('projects.goalPlaceholder')} />
					</Field>
					<Field>
						<FieldLabel>{t('projects.contextOptional')}</FieldLabel>
						<div className="flex flex-col rounded-xl border border-border p-1">
							{folders.length > 0 && <FolderList folders={folders} onRemove={(path) => setFolders(folders.filter((item) => item !== path))} />}
							{files.length > 0 && <ul>{files.map((file, index) => (
								<li key={`${file.name}:${index}`} className="flex min-h-9 items-center gap-2.5 rounded-lg ps-2.5 pe-1 text-sm">
									<FileIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden /><span className="min-w-0 flex-1 truncate">{file.name}</span>
									<Button type="button" variant="ghost" size="icon-xs" aria-label={t('common.delete')} onClick={() => setFiles(files.filter((item) => item !== file))}><X /></Button>
								</li>
							))}</ul>}
							<div className="flex flex-wrap items-center gap-1">
								<WorkspacePicker value={null} composer onChange={(path) => { if (path && !folders.includes(path)) setFolders([...folders, path]); }} className="px-2" />
								<input ref={input} type="file" multiple hidden data-testid="project-files" onChange={(event) => { setFiles([...files, ...event.target.files ?? []]); event.target.value = ''; }} />
								<Button type="button" variant="ghost" size="sm" className="text-muted-foreground" onClick={() => input.current?.click()}><FilePlus />{t('projects.addFiles')}</Button>
							</div>
						</div>
						<span className="text-xs leading-5 text-muted-foreground">{t('projects.foldersHint')}</span>
					</Field>
					{error && <p role="alert" className="text-xs text-destructive">{error}</p>}
				</FieldGroup>
			</div>
			<DialogFooter>
				<Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={saving}>{t('common.cancel')}</Button>
				<Button type="submit" data-testid="create-project" disabled={saving || !valid}>{saving && <Loader2 className="size-3.5 animate-spin" />}{t('projects.createButton')}</Button>
			</DialogFooter>
		</form>
	);
}

export function ProjectFormDialog({ open, ...props }: Props) {
	return <Dialog open={open} onOpenChange={props.onOpenChange}><DialogContent className="w-[500px]! max-w-[calc(100vw-2rem)]!"><Form {...props} /></DialogContent></Dialog>;
}
