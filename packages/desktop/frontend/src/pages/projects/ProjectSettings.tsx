import { Archive, ArchiveRestore, Bell, Brain, ChartLine, CirclePause, Ellipsis, Folder, Laptop, MessageSquarePlus, Play, RotateCw, Settings, Wrench } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { toast } from 'sonner';

import { ProjectMemory } from './ProjectMaterials';
import { SETTINGS_SECTIONS, type SettingsSection } from './settings-sections';
import { sessionApi } from '@/api';
import type { ChatModelConfig, PermissionMode } from '@/api';
import { projectApi, type Project, type ProjectInput, type TokenUse } from '@/api/projects';
import { Group, PageHeader, Row } from '@/components/dialog/settings/shared';
import { WorkspacePicker } from '@/components/dialog/WorkspacePicker';
import { ProjectIconPicker } from '@/components/project/ProjectIcon';
import { LlmSelect } from '@/components/select/LlmSelect';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { DropdownSelect } from '@/components/ui/dropdown-select';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useAccountQuota } from '@/hooks/useAccountQuota';
import { useSessions } from '@/hooks/useSessions';
import { formatLocale } from '@/i18n';
import { useTranslation } from '@/i18n/useI18n';
import { attempt, projectError } from '@/lib/projectError';
import { projectBasename } from '@/lib/projectNaming';
import { allowanceItems, shortResetTime } from '@/lib/quotaDisplay';
import { maskTitle } from '@/lib/secretScope';
import { isBuiltinCredential } from '@/lib/tochatModels';
import { cn } from '@/lib/utils';

const MODES: PermissionMode[] = ['default', 'accept_edits', 'auto', 'explore'];
const SELECT = 'w-56 justify-start border border-border [&>svg:last-child]:ms-auto';

/** A text that is saved on purpose: the buttons come with the first change. */
function TextSetting({ label, hint, value, max, required, multiline, placeholder, id, save }: {
	label: string; hint?: string; value: string; max: number; required?: boolean; multiline?: boolean; placeholder?: string; id: string; save: (text: string) => Promise<boolean>;
}) {
	const { t, i18n } = useTranslation(), number = new Intl.NumberFormat(formatLocale(i18n.language));
	const [draft, setDraft] = useState<string | null>(null), [saving, setSaving] = useState(false);
	const text = draft ?? value, changed = draft !== null && draft !== value;
	const commit = async () => {
		if (!changed || saving || (required && !text.trim())) return;
		setSaving(true);
		if (await save(text)) setDraft(null);
		setSaving(false);
	};
	const shared = { id, value: text, maxLength: max, placeholder, 'aria-describedby': hint ? `${id}-hint` : undefined };
	return (
		<div className="border-b border-border py-3 last:border-b-0">
			<label htmlFor={id} className="text-sm">{label}</label>
			{hint && <p id={`${id}-hint`} className="mt-0.5 text-[12px] leading-[18px] text-muted-foreground">{hint}</p>}
			{multiline ? <Textarea {...shared} onChange={(event) => setDraft(event.target.value)} className="mt-2 max-h-72 min-h-24" />
				: <Input {...shared} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) void commit(); }} className="mt-2" />}
			{multiline && <p className="mt-1 text-end text-xs text-muted-foreground tabular-nums">{number.format(text.length)} / {number.format(max)}</p>}
			{changed && <div className="mt-2 flex justify-end gap-2">
				<Button size="sm" variant="ghost" disabled={saving} onClick={() => setDraft(null)}>{t('projects.settings.discard')}</Button>
				<Button size="sm" disabled={saving || (required && !text.trim())} onClick={() => void commit()}>{t('projects.settings.save')}</Button>
			</div>}
		</div>
	);
}

interface PartProps { project: Project; show: (project: Project) => void; update: (input: ProjectInput) => Promise<boolean>; onDelete: () => void }

function General({ project, update, onDelete }: PartProps) {
	const { t } = useTranslation();
	const { sessions, refetch } = useSessions(project.agent_id, project.chat_session_id);
	const chatModel = sessions.find((item) => item.session.id === project.chat_session_id)?.session.config.chat_model_config ?? null;
	const setChatModel = async (config: ChatModelConfig | null) => {
		if (!config) return;
		await attempt(() => sessionApi.update(project.chat_session_id, project.agent_id, { chat_model_config: config }, { silent: true }));
		await refetch();
	};
	const archived = !!project.archived_at;
	return <>
		<Group>
			<div className="flex items-start gap-2 border-b border-border">
				<div className="min-w-0 flex-1"><TextSetting id="project-setting-name" label={t('projects.settings.nameAndIcon')} value={project.name} max={80} required save={(name) => update({ name })} /></div>
				<div className="pt-10.5"><ProjectIconPicker icon={project.icon} onPick={(icon) => void update({ icon })} /></div>
			</div>
			<TextSetting id="project-setting-instructions" label={t('projects.instructions')} hint={t('projects.instructionsPlaceholder')} value={project.instructions} max={project.limits.instructions} multiline save={(instructions) => update({ instructions })} />
		</Group>
		<Group title={t('projects.settings.models')}>
			<Row title={t('projects.settings.coordinatorModel')} description={t('projects.settings.coordinatorModelHint')}><LlmSelect size="default" className={SELECT} includeBuiltin value={chatModel} disabled={project.chat.running} onChange={setChatModel} /></Row>
			<Row title={<>{t('projects.settings.threadModel')}{project.thread_model && <button type="button" onClick={() => void update({ thread_model: null })} className="ms-2 text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground">{t('projects.settings.useDefault')}</button>}</>} description={t('projects.settings.threadModelHint')}>
				<LlmSelect size="default" className={SELECT} includeBuiltin allowClear clearLabel={t('projects.settings.sameModel')} placeholder={t('projects.settings.sameModel')} value={project.thread_model?.chat_model_config ?? null}
					onChange={async (config) => { await update({ thread_model: config && { chat_model_config: config, model_source: isBuiltinCredential(config.credential_id) ? 'official' : 'custom' } }); }} />
			</Row>
		</Group>
		<Group title={t('projects.settings.behavior')}>
			<Toggle name="continue_after_reset" project={project} update={update} />
			<Toggle name="readable" project={project} update={update} />
			<Toggle name="messages" project={project} update={update} />
			<Row title={t(archived ? 'projects.archived' : 'projects.actions.archive')} description={t('projects.settings.archiveHint')}>
				<Button size="sm" variant="outline" data-testid="archive-project" onClick={() => void update({ archived: !archived })}>{archived ? <ArchiveRestore /> : <Archive />}{t(archived ? 'projects.actions.unarchive' : 'projects.settings.archive')}</Button>
			</Row>
		</Group>
		<Group title={t('projects.settings.danger')}>
			<Row title={t('projects.actions.delete')} description={t(project.counts.review ? 'projects.deleteProjectChanges' : 'projects.deleteProject')}><Button size="sm" variant="outline" className="text-destructive hover:bg-destructive-soft" onClick={onDelete}>{t('common.delete')}</Button></Row>
		</Group>
	</>;
}

function Toggle({ name, project, update }: Pick<PartProps, 'project' | 'update'> & { name: 'continue_after_reset' | 'readable' | 'messages' }) {
	const { t } = useTranslation(), label = t(`projects.settings.${name}`);
	return <Row title={label} description={t(`projects.settings.${name}_hint`)}><Switch size="sm" aria-label={label} checked={project[name]} onCheckedChange={(on) => void update({ [name]: on })} /></Row>;
}

function Notifications({ project, update }: PartProps) {
	const { t } = useTranslation(), { on, coordinator, threads } = project.notify;
	return (
		<Group>
			<Row title={t('projects.settings.notifyOn')} description={t('projects.settings.notifyHint')}><Switch size="sm" aria-label={t('projects.settings.notifyOn')} checked={on} onCheckedChange={(value) => void update({ notify: { on: value } })} /></Row>
			<Row title={t('projects.source.coordinator')} description={t('projects.settings.notifyCoordinator')}><Switch size="sm" aria-label={t('projects.source.coordinator')} checked={on && coordinator} disabled={!on} onCheckedChange={(value) => void update({ notify: { coordinator: value } })} /></Row>
			<Row title={t('projects.threads')}><DropdownSelect value={on ? threads : 'off'} disabled={!on} onChange={(value) => void update({ notify: { threads: value as typeof threads } })} aria-label={t('projects.threads')} className="w-56 shrink-0" options={(['needs_you', 'all', 'off'] as const).map((value) => ({ value, label: t(`projects.settings.notify.${value}`) }))} /></Row>
		</Group>
	);
}

function Environment({ project, update }: PartProps) {
	const { t } = useTranslation();
	const { folders, trusted_folders: trusted } = project;
	return <>
		<Group title={t('projects.folders')}>
			<Row title={t('projects.settings.linked')} description={t('projects.foldersHint')}><WorkspacePicker value={null} composer className="px-1.5" onChange={(path) => { if (path && !folders.includes(path)) void update({ folders: [...folders, path] }); }} /></Row>
			{folders.length > 0 && <ul className="border-b border-border py-1">{folders.map((path, index) => (
				<li key={path} data-testid="environment-folder" className="flex min-h-11 items-center gap-2.5 py-1 text-sm">
					<Folder className="size-4 shrink-0 text-muted-foreground" aria-hidden />
					<span className="min-w-0 flex-1"><span className="flex items-center gap-2"><span className="truncate">{projectBasename(path)}</span>
						{index === 0 && <Tag>{t('projects.settings.default')}</Tag>}{trusted.includes(path) && <Tag>{t('projects.settings.trusted')}</Tag>}</span>
						{project.missing_folders.includes(path) ? <span className="block truncate text-xs text-destructive">{t('projects.errors.folder_missing')}</span> : <bdi dir="ltr" className="block truncate text-xs text-muted-foreground" title={path}>{path}</bdi>}</span>
					<DropdownMenu>
						<DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={t('nav.more')}><Ellipsis /></Button></DropdownMenuTrigger>
						<DropdownMenuContent align="end" className="w-auto">
							{index > 0 && <DropdownMenuItem onSelect={() => void update({ folders: [path, ...folders.filter((item) => item !== path)] })}>{t('projects.settings.makeDefault')}</DropdownMenuItem>}
							<DropdownMenuItem onSelect={() => void update({ trusted_folders: trusted.includes(path) ? trusted.filter((item) => item !== path) : [...trusted, path] })}>{t(trusted.includes(path) ? 'projects.settings.untrust' : 'projects.settings.trust')}</DropdownMenuItem>
							<DropdownMenuItem variant="destructive" onSelect={() => void update({ folders: folders.filter((item) => item !== path) })}>{t('projects.removeFolder')}</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
				</li>
			))}</ul>}
			{trusted.length > 0 && <p className="py-2 text-xs leading-5 text-muted-foreground">{t('projects.settings.trustHint')}</p>}
		</Group>
		<Group title={t('projects.settings.rights')}>
			<Row title={t('projects.permission')}><DropdownSelect value={project.permission_mode} onChange={(value) => void update({ permission_mode: value as PermissionMode })} aria-label={t('projects.permission')} className="w-56 shrink-0" options={MODES.map((value) => ({ value, label: t(`permission-mode.${value}`) }))} /></Row>
			<Row title={t('projects.settings.network')} description={t('projects.settings.networkHint')}><DropdownSelect value={project.network} onChange={(value) => void update({ network: value as Project['network'] })} aria-label={t('projects.settings.network')} className="w-56 shrink-0" options={(['ask', 'off'] as const).map((value) => ({ value, label: t(`projects.settings.network_${value}`) }))} /></Row>
		</Group>
	</>;
}
const Tag = ({ children }: { children: ReactNode }) => <span className="shrink-0 rounded-full bg-muted px-2 text-[11px] leading-[18px] text-muted-foreground">{children}</span>;

const Memory = ({ project, show, update }: PartProps) => {
	const { t } = useTranslation();
	return <><Group><TextSetting id="project-setting-goal" label={t('projects.settings.firstGoal')} hint={t('projects.settings.firstGoalHint')} value={project.goal} max={project.limits.goal} multiline placeholder={t('projects.goalPlaceholder')} save={(goal) => update({ goal })} /></Group><ProjectMemory project={project} show={show} /></>;
};

/** What is left of the account's allowance, and how the project's use is shared out. */
function Usage({ project }: PartProps) {
	const { t, i18n } = useTranslation();
	const items = allowanceItems(useAccountQuota().data);
	const sum = ({ input, output }: TokenUse) => input + output, all = sum(project.usage_total);
	const threads = project.threads.map((thread) => ({ id: thread.id, title: maskTitle(thread.title), used: sum(thread.usage) })).filter((item) => item.used).sort((a, b) => b.used - a.used);
	const rows = [{ id: 'chat', title: t('projects.settings.conversation'), used: Math.max(0, all - threads.reduce((total, item) => total + item.used, 0)) }, ...threads];
	const percent = new Intl.NumberFormat(formatLocale(i18n.language), { style: 'percent', maximumFractionDigits: 0 });
	const share = (value: number) => (value && value < 0.01 ? `<${percent.format(0.01)}` : percent.format(value));
	return <>
		{items.length > 0 && <Group title={t('projects.settings.allowance')}>{items.map((item) => {
			const back = shortResetTime(item.resetAt, formatLocale(i18n.language));
			return <Bar key={item.key} title={t(item.key === 'covey' ? 'workspaceMode.quotaTitle' : `subscription.${item.key}`)} note={[t('quotaSettings.remainingPercent', { value: Math.floor(item.remainingPercent) }), back && t('quotaSettings.returns', { time: back })].filter(Boolean).join(' · ')} value={item.remainingPercent / 100} />;
		})}</Group>}
		<Group title={t('projects.settings.shares')}>{all ? rows.map(({ id, title, used }) => <Bar key={id} title={title} note={share(used / all)} value={used / all} />) : <p className="py-3 text-sm text-muted-foreground">{t('projects.settings.noUsage')}</p>}</Group>
	</>;
}
const Bar = ({ title, note, value }: { title: string; note: string; value: number }) => (
	<div className="border-b border-border py-2.5 last:border-b-0">
		<div className="flex items-baseline justify-between gap-4 text-sm"><span className="min-w-0 truncate">{title}</span><span className="shrink-0 text-xs text-muted-foreground tabular-nums">{note}</span></div>
		<div aria-hidden className="mt-1.5 h-1 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-foreground/60" style={{ width: `${Math.min(100, Math.max(0, value * 100))}%` }} /></div>
	</div>
);

function Advanced({ project, show }: PartProps) {
	const { t } = useTranslation();
	const [busy, setBusy] = useState(false);
	const act = async (work: () => Promise<Project>, done?: string) => { setBusy(true); const next = await attempt(work); setBusy(false); if (next) { show(next); if (done) toast.success(done); } };
	const paused = !!project.paused, off = busy || !!project.archived_at;
	return (
		<Group>
			<Row title={t(paused ? 'projects.settings.paused' : 'projects.actions.pause')} description={t('projects.settings.pauseHint')}>
				<Button size="sm" variant="outline" disabled={off} onClick={() => void act(() => paused ? projectApi.resume(project.id) : projectApi.pause(project.id))}>{paused ? <Play /> : <CirclePause />}{t(paused ? 'projects.actions.resume' : 'projects.settings.pause')}</Button>
			</Row>
			<Row title={t('projects.settings.restart')} description={t('projects.settings.restartHint')}><Button size="sm" variant="outline" disabled={off} data-testid="restart-coordinator" onClick={() => void act(() => projectApi.restart(project.id), t('projects.settings.restarted'))}><RotateCw />{t('projects.settings.restartButton')}</Button></Row>
			<Row title={t('projects.actions.newChat')} description={t('projects.settings.newChatHint')}><Button size="sm" variant="outline" disabled={off || project.chat.running} onClick={() => void act(() => projectApi.newChat(project.id))}><MessageSquarePlus />{t('projects.settings.startOver')}</Button></Row>
		</Group>
	);
}

const PARTS = {
	general: [General, Settings], notifications: [Notifications, Bell], memory: [Memory, Brain], environment: [Environment, Laptop], usage: [Usage, ChartLine], advanced: [Advanced, Wrench],
} as const;
/** A little room before these, as the pages belong together. */
const APART: SettingsSection[] = ['environment', 'usage'];

export function ProjectSettingsDialog({ project, section, onSection, show, onDelete }: {
	project: Project; section: SettingsSection | null; onSection: (section: SettingsSection | null) => void; show: (project: Project) => void; onDelete: () => void;
}) {
	const { t } = useTranslation();
	// What was open stays drawn while the window fades out.
	const [last, setLast] = useState<SettingsSection>(section ?? 'general');
	useEffect(() => { if (section) setLast(section); }, [section]);
	const current = section ?? last;
	const update = async (input: ProjectInput) => {
		try { show(await projectApi.update(project.id, input)); return true; } catch (error) { toast.error(projectError(error)); return false; }
	};
	const [Part] = PARTS[current];
	return (
		<Dialog open={!!section} onOpenChange={(open) => !open && onSection(null)}>
			<DialogContent data-testid="project-settings" onOpenAutoFocus={(event) => { event.preventDefault(); (event.currentTarget as HTMLElement).focus({ preventScroll: true }); }} className="flex h-[min(700px,calc(100vh-3rem))] w-[860px]! flex-col max-w-[calc(100vw-2rem)]! gap-0 overflow-hidden p-0">
				<DialogHeader className="shrink-0 border-b border-border px-5 py-3.5"><DialogTitle>{t('projects.edit')}</DialogTitle><DialogDescription className="sr-only">{maskTitle(project.name)}</DialogDescription></DialogHeader>
				<div className="flex min-h-0 flex-1">
				<nav aria-label={t('projects.edit')} className="flex w-40 shrink-0 flex-col gap-0.5 overflow-y-auto border-e border-border bg-sidebar/40 p-2.5 sm:w-48">
					{SETTINGS_SECTIONS.map((item) => {
						const [, Icon] = PARTS[item];
						return <button key={item} type="button" aria-current={item === current ? 'page' : undefined} onClick={() => onSection(item)}
							className={cn('flex h-8 shrink-0 items-center gap-2.5 rounded-lg px-2.5 text-start text-sm transition-colors focus-visible:outline-2 focus-visible:outline-ring', APART.includes(item) && 'mt-3', item === current ? 'bg-accent font-medium' : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground')}><Icon className="size-4 shrink-0" aria-hidden /><span className="truncate">{t(`projects.settings.${item}`)}</span></button>;
					})}
				</nav>
				<div className="settings-content min-w-0 flex-1 overflow-y-auto px-6 py-4">
					<PageHeader title={t(`projects.settings.${current}`)} />
					<Part key={current} project={project} show={show} update={update} onDelete={onDelete} />
				</div>
				</div>
			</DialogContent>
		</Dialog>
	);
}
