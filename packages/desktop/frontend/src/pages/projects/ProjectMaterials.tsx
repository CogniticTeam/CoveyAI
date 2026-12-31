import { Download, Ellipsis, File as FileIcon, Loader2, Pencil, Plus, Trash2 } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';

import { FolderList } from './FolderList';
import { projectApi, type Project, type ProjectFile, type ProjectMemoryEntry } from '@/api/projects';
import { SecretText } from '@/components/chat/SecretReveal';
import { DeleteDialog } from '@/components/dialog/DeleteDialog';
import { WorkspacePicker } from '@/components/dialog/WorkspacePicker';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Textarea } from '@/components/ui/textarea';
import { formatLocale } from '@/i18n';
import { useTranslation } from '@/i18n/useI18n';
import { attempt, projectError } from '@/lib/projectError';
import { maskTitle } from '@/lib/secretScope';
import { cn } from '@/lib/utils';
import { formatMoment } from '@/pages/schedule/schedule-time';

const MEMORY_LENGTH = 1000;

function MemoryEditor({ initial = '', onSave, onCancel }: { initial?: string; onSave: (text: string) => Promise<boolean>; onCancel: () => void }) {
	const { t } = useTranslation();
	const [text, setText] = useState(initial), [saving, setSaving] = useState(false);
	const save = async () => {
		if (!text.trim() || saving) return;
		setSaving(true);
		if (!await onSave(text.trim())) setSaving(false);
	};
	return (
		<div className="flex flex-col gap-2 px-3 py-2">
			<Textarea autoFocus value={text} maxLength={MEMORY_LENGTH} aria-label={t('projects.memory')} placeholder={t('projects.memoryPlaceholder')} onChange={(event) => setText(event.target.value)} className="min-h-16"
				onKeyDown={(event) => { if (event.key === 'Escape') onCancel(); if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) void save(); }} />
			<div className="flex justify-end gap-2"><Button size="sm" variant="ghost" onClick={onCancel}>{t('common.cancel')}</Button><Button size="sm" disabled={!text.trim() || saving} onClick={() => void save()}>{t('common.save')}</Button></div>
		</div>
	);
}

/** Where an entry came from: the person, the coordinator, or a thread by its name. */
const useOrigin = (project: Project) => {
	const { t } = useTranslation();
	return (item: { source: ProjectMemoryEntry['source']; thread_id: string | null }) => {
		const thread = item.thread_id && project.threads.find(({ id }) => id === item.thread_id);
		return thread ? `\u2068${maskTitle(thread.title)}\u2069` : t(`projects.source.${item.source}`);
	};
};
/** Shows what a change returned; false when it failed. */
const changer = (show: (project: Project) => void) => async (work: () => Promise<Project>) => { const next = await attempt(work); if (next) show(next); return !!next; };

/** Settings → Memory: what every thread of the project knows. */
export function ProjectMemory({ project, show }: { project: Project; show: (project: Project) => void }) {
	const { t } = useTranslation();
	const who = useOrigin(project), change = changer(show);
	const [editing, setEditing] = useState<string | null>(null); // a memory's id, or 'new'
	const [clearing, setClearing] = useState(false);
	return (
		<section data-testid="project-memory" className="mt-7">
			<div className="flex items-start justify-between gap-3">
				<div className="min-w-0"><h3 className="text-sm">{t('projects.memory')}</h3><p className="mt-0.5 text-[12px] leading-[18px] text-muted-foreground">{t('projects.memoryHint')}</p></div>
				<div className="flex shrink-0 items-center gap-1">
					{project.memory.length > 0 && <Button size="sm" variant="ghost" onClick={() => setClearing(true)}>{t('projects.clearMemory')}</Button>}
					<Button size="sm" variant="outline" onClick={() => setEditing('new')}><Plus />{t('common.add')}</Button>
				</div>
			</div>
			<div className="-mx-3 mt-2">
				{editing === 'new' && <MemoryEditor onCancel={() => setEditing(null)} onSave={async (text) => { const ok = await change(() => projectApi.addMemory(project.id, text)); if (ok) setEditing(null); return ok; }} />}
				{project.memory.length ? <ul>{[...project.memory].reverse().map((entry) => editing === entry.id
					? <li key={entry.id}><MemoryEditor initial={entry.content} onCancel={() => setEditing(null)} onSave={async (text) => { const ok = await change(() => projectApi.updateMemory(project.id, entry.id, text)); if (ok) setEditing(null); return ok; }} /></li>
					: <li key={entry.id} className="group/row flex items-start gap-2 rounded-xl px-3 py-2 transition-colors hover:bg-accent/60">
						<div className="min-w-0 flex-1"><p dir="auto" className="text-sm leading-6 break-words whitespace-pre-wrap"><SecretText text={entry.content} /></p><p className="text-xs text-muted-foreground">{who(entry)} · {formatMoment(entry.updated_at)}</p></div>
						<span className="flex shrink-0 opacity-0 transition-opacity group-focus-within/row:opacity-100 group-hover/row:opacity-100">
							<Button size="icon-xs" variant="ghost" aria-label={t('common.edit')} tooltip={t('common.edit')} onClick={() => setEditing(entry.id)}><Pencil /></Button>
							<Button size="icon-xs" variant="ghost" aria-label={t('common.delete')} tooltip={t('common.delete')} onClick={() => void change(() => projectApi.removeMemory(project.id, entry.id))}><Trash2 /></Button>
						</span>
					</li>)}</ul> : editing !== 'new' && <p className="px-3 py-3 text-sm text-muted-foreground">{t('projects.memoryEmpty')}</p>}
			</div>
			<DeleteDialog open={clearing} onOpenChange={setClearing} title={t('projects.clearMemoryTitle')} description={t('projects.clearMemoryBody', { count: project.memory.length })} confirmLabel={t('projects.clearMemory')}
				onConfirm={async () => { try { show(await projectApi.clearMemory(project.id)); } catch (error) { toast.error(projectError(error)); throw error; } }} />
		</section>
	);
}

const Heading = ({ title, action }: { title: string; action: ReactNode }) => <div className="flex min-h-8 items-center justify-between gap-2 ps-2.5"><h3 className="text-xs font-medium text-muted-foreground">{title}</h3>{action}</div>;

/** Overview → Context: the folders threads work with, the files the person added and the ones threads made. */
export function ProjectContextList({ project, show }: { project: Project; show: (project: Project) => void }) {
	const { t, i18n } = useTranslation();
	const who = useOrigin(project), change = changer(show);
	const [deleting, setDeleting] = useState<ProjectFile | null>(null);
	const [reading, setReading] = useState<{ file: ProjectFile; text?: string; error?: string; truncated?: boolean } | null>(null);
	const [uploading, setUploading] = useState(0), [over, setOver] = useState(false);
	const input = useRef<HTMLInputElement>(null);
	const upload = async (files: File[]) => {
		setUploading((count) => count + files.length);
		for (const file of files) { await change(() => projectApi.addFile(project.id, file)); setUploading((count) => count - 1); }
	};
	const open = async (file: ProjectFile) => {
		setReading({ file });
		try { setReading({ file, ...await projectApi.fileText(project.id, file.id) }); }
		catch (error) { setReading({ file, error: projectError(error) }); }
	};
	const download = (file: ProjectFile) => attempt(async () => {
		const url = URL.createObjectURL(await projectApi.fileBlob(project.id, file.id)), link = document.createElement('a');
		link.href = url; link.download = file.name; link.click();
		setTimeout(() => URL.revokeObjectURL(url), 10_000);
	});
	const size = (bytes: number) => new Intl.NumberFormat(formatLocale(i18n.language), { style: 'unit', unit: bytes >= 1e6 ? 'megabyte' : 'kilobyte', maximumFractionDigits: 1 }).format(bytes >= 1e6 ? bytes / 1e6 : Math.max(0.1, bytes / 1e3));
	return (
		<div className={cn('flex min-h-full flex-col gap-4 px-2 py-3 transition-colors', over && 'bg-accent/40')} data-testid="project-context"
			onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); setOver(true); } }}
			onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false); }}
			onDrop={(event) => { event.preventDefault(); setOver(false); void upload([...event.dataTransfer.files]); }}>
			<section aria-label={t('projects.folders')}>
				<Heading title={t('projects.folders')} action={<WorkspacePicker value={null} composer className="px-1.5" onChange={(path) => { if (path && !project.folders.includes(path)) void change(() => projectApi.update(project.id, { folders: [...project.folders, path] })); }} />} />
				{project.folders.length ? <FolderList folders={project.folders} missing={project.missing_folders} onRemove={(path) => void change(() => projectApi.update(project.id, { folders: project.folders.filter((item) => item !== path) }))} /> : <p className="px-2.5 py-1 text-[13px] leading-5 text-muted-foreground">{t('projects.foldersEmpty')}</p>}
			</section>
			<section aria-label={t('projects.files')}>
				<input ref={input} type="file" multiple hidden onChange={(event) => { void upload([...event.target.files ?? []]); event.target.value = ''; }} />
				<Heading title={t('projects.files')} action={<Button size="xs" variant="ghost" disabled={uploading > 0} onClick={() => input.current?.click()}>{uploading > 0 ? <Loader2 className="animate-spin" /> : <Plus />}{t('common.add')}</Button>} />
				{project.files.length ? <ul>{[...project.files].sort((a, b) => b.updated_at.localeCompare(a.updated_at)).map((file) => (
					<li key={file.id} className="group/row relative flex items-center gap-2.5 rounded-lg px-2.5 py-2 transition-colors hover:bg-accent/60">
						<FileIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
						<button type="button" onClick={() => void open(file)} className="min-w-0 flex-1 text-start outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:outline-2 focus-visible:after:outline-ring">
							<span className="block truncate text-sm">{file.name}</span>
							<span className="block truncate text-xs text-muted-foreground">{size(file.size)} · {who(file)} · {formatMoment(file.updated_at)}</span>
						</button>
						<DropdownMenu>
							<DropdownMenuTrigger asChild><Button size="icon-xs" variant="ghost" aria-label={t('nav.more')} className="relative z-10 opacity-0 transition-opacity group-hover/row:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100"><Ellipsis /></Button></DropdownMenuTrigger>
							<DropdownMenuContent align="end" className="w-auto">
								<DropdownMenuItem onSelect={() => void download(file)}><Download />{t('projects.actions.saveFile')}</DropdownMenuItem>
								<DropdownMenuItem variant="destructive" onSelect={() => setDeleting(file)}><Trash2 />{t('common.delete')}</DropdownMenuItem>
							</DropdownMenuContent>
						</DropdownMenu>
					</li>
				))}</ul> : <p className="px-2.5 py-1 text-[13px] leading-5 text-muted-foreground">{t('projects.filesEmpty')}</p>}
			</section>
			<DeleteDialog open={!!deleting} onOpenChange={(shown) => !shown && setDeleting(null)} title={t('common.deleteTitle', { entity: t('projects.file'), name: deleting?.name })} description={t('common.deleteDescription')} confirmLabel={t('common.delete')}
				onConfirm={async () => { try { if (deleting) show(await projectApi.removeFile(project.id, deleting.id)); } catch (error) { toast.error(projectError(error)); throw error; } }} />
			<Dialog open={!!reading} onOpenChange={(shown) => !shown && setReading(null)}>
				<DialogContent className="flex max-h-[84vh] w-[720px]! max-w-[calc(100vw-2rem)]! flex-col">
					<DialogHeader><DialogTitle className="truncate pe-6">{reading?.file.name}</DialogTitle></DialogHeader>
					<div className="min-h-32 flex-1 overflow-y-auto rounded-xl border border-border p-3 text-[13px] leading-6 break-words whitespace-pre-wrap" dir="auto">
						{reading?.error ? <span className="text-muted-foreground">{reading.error}</span> : reading?.text !== undefined ? <><SecretText text={reading.text} />{reading.truncated && <p className="mt-2 text-xs text-muted-foreground">{t('projects.fileTruncated')}</p>}</> : <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label={t('common.loading')} />}
					</div>
				</DialogContent>
			</Dialog>
		</div>
	);
}
