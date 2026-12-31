import { Bot, ChevronDownIcon, ChevronRight, Loader2, Newspaper } from 'lucide-react';
import * as React from 'react';

import { fromDateText, LOCAL_TIMEZONE, newScheduleTime, nowIn, readScheduleTime, toDateText, toScheduleRule, WEEKDAY_KEYS, type ScheduleTime } from './schedule-time';
import type { ChatModelConfig, CreateScheduleRequest, PermissionMode, ScheduleRecord, UpdateScheduleRequest } from '@/api';
import { LlmSelect } from '@/components/select/LlmSelect';
import { PermissionModeSelect } from '@/components/select/PermissionModeSelect';
import { TimezoneSelect } from '@/components/select/TimezoneSelect';
import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownSelect } from '@/components/ui/dropdown-select';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useAgents } from '@/hooks/useAgents';
import { lastUsedModel } from '@/hooks/useRoleModel';
import { currentFormat } from '@/i18n';
import { useTranslation } from '@/i18n/useI18n';
import { IN_BROWSER } from '@/lib/runtime';
import { cn } from '@/lib/utils';
import { useWorkspaceMode } from '@/lib/workspaceMode';

interface Props {
	open: boolean;
	/** The task to change; null makes a new one. */
	schedule: ScheduleRecord | null;
	onOpenChange: (open: boolean) => void;
	onCreate: (body: CreateScheduleRequest) => Promise<unknown>;
	onUpdate: (id: string, body: UpdateScheduleRequest) => Promise<unknown>;
}

interface Form {
	kind: 'task' | 'brief';
	name: string;
	instructions: string;
	topics: string;
	length: 'short' | 'long';
	when: ScheduleTime;
	endDate: string | null;
	timezone: string;
	model: ChatModelConfig | null;
	permission: PermissionMode;
	sameChat: boolean;
}

const NAME_LENGTH = 40;
const splitTopics = (text: string) => text.split(/[\n,，、;；]+/).map((topic) => topic.trim()).filter(Boolean);

function startForm(schedule: ScheduleRecord | null): Form {
	if (!schedule) {
		return {
			kind: 'task', name: '', instructions: '', topics: '', length: 'short', when: newScheduleTime(), endDate: null,
			timezone: LOCAL_TIMEZONE, model: lastUsedModel(), permission: 'auto', sameChat: false,
		};
	}
	const { data } = schedule;
	return {
		kind: data.brief ? 'brief' : 'task', name: data.name, instructions: data.description, topics: data.brief?.topics.join('\n') ?? '',
		length: data.brief?.length ?? 'short', when: readScheduleTime(data), endDate: data.ended_at?.slice(0, 10) ?? null,
		timezone: data.timezone, model: data.chat_model_config, permission: data.permission_mode, sameChat: data.stateful,
	};
}

function DateButton({ date, onSelect, label, required, clearable }: { date: string | null; onSelect: (date: string | null) => void; label: string; required?: boolean; clearable?: boolean }) {
	const { t } = useTranslation();
	const [open, setOpen] = React.useState(false);
	const selected = date ? fromDateText(date) : undefined;
	const pick = (day: Date | undefined) => {
		if (day) onSelect(toDateText(day));
		else if (clearable) onSelect(null);
		setOpen(false);
	};
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild>
				<Button variant="outline" aria-label={label} className="w-full justify-between font-normal">
					<span className={cn('truncate', !selected && 'text-muted-foreground')}>{selected?.toLocaleDateString(currentFormat(), { dateStyle: 'medium' }) ?? t('schedule.pickDate')}</span>
					<ChevronDownIcon className="size-3.5 text-muted-foreground" />
				</Button>
			</PopoverTrigger>
			<PopoverContent className="w-auto p-0" align="start">
				{required
					? <Calendar mode="single" required selected={selected} onSelect={pick} defaultMonth={selected} disabled={{ before: new Date() }} />
					: <Calendar mode="single" selected={selected} onSelect={pick} defaultMonth={selected} disabled={{ before: new Date() }} />}
			</PopoverContent>
		</Popover>
	);
}

function ScheduleForm({ schedule, onOpenChange, onCreate, onUpdate }: Omit<Props, 'open'>) {
	const { t } = useTranslation();
	const { agents } = useAgents();
	const currentMode = useWorkspaceMode();
	const mode = schedule ? schedule.data.workspace_mode ?? 'corvo' : currentMode;
	const [form, setForm] = React.useState(() => startForm(schedule));
	const [saving, setSaving] = React.useState(false);
	const [advanced, setAdvanced] = React.useState(false);
	const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((prev) => ({ ...prev, [key]: value }));
	const setWhen = (part: Partial<ScheduleTime>) => setForm((prev) => ({ ...prev, when: { ...prev.when, ...part } }));

	const brief = form.kind === 'brief', { when } = form;
	const topics = splitTopics(form.topics);
	const agentId = schedule?.agent_id ?? agents[0]?.id;
	const rule = toScheduleRule(when);
	const past = !!rule.once_at && rule.once_at <= nowIn(form.timezone);
	const valid = (brief ? topics.length > 0 : !!form.instructions.trim()) && (when.frequency === 'custom' || !!when.time) && !past && !!agentId && !!form.model;

	const switchKind = (kind: Form['kind']) => setForm((prev) => ({
		...prev, kind,
		// 简报默认每天早上 8 点；“仅一次”和“每月”对简报没有意义。
		...(kind === 'brief' ? { when: { ...prev.when, frequency: ['once', 'monthly'].includes(prev.when.frequency) ? 'daily' as const : prev.when.frequency, time: '08:00' } } : {}),
	}));

	const save = async () => {
		if (!valid || !form.model || !agentId || saving) return;
		setSaving(true);
		const firstLine = form.instructions.trim().split('\n')[0];
		const body = {
			name: form.name.trim() || (brief
				? t('schedule.brief.defaultName', { topics: topics.slice(0, 2).join(t('tool.display.group.separator')) })
				: firstLine.length > NAME_LENGTH ? `${firstLine.slice(0, NAME_LENGTH)}…` : firstLine),
			description: brief ? '' : form.instructions.trim(),
			brief: brief ? { topics, range: when.frequency === 'weekly' ? 'week' as const : 'day' as const, length: form.length } : null,
			...rule, ended_at: when.frequency === 'once' ? null : form.endDate, timezone: form.timezone,
			chat_model_config: form.model, stateful: form.sameChat, permission_mode: form.permission, locale: currentFormat(),
		};
		try {
			// A one-time task that is over starts again once it has a new time.
			if (schedule) await onUpdate(schedule.id, { ...body, ...(schedule.data.once_at && rule.once_at !== schedule.data.once_at ? { enabled: true } : {}) });
			else await onCreate({ ...body, agent_id: agentId, workspace_mode: mode });
			onOpenChange(false);
		} catch { /* The API client has said what went wrong; the form stays as it is. */ } finally { setSaving(false); }
	};

	const frequencies = ([
		['once', 'schedule.freqOnce'], ['daily', 'schedule.freqDaily'], ['weekdays', 'schedule.brief.weekdays'], ['weekly', 'schedule.freqWeekly'],
		['monthly', 'schedule.freqMonthly'], ['custom', 'schedule.freqCustom'],
	] as const).filter(([value]) => (value !== 'custom' || when.frequency === 'custom') && !(brief && (value === 'once' || value === 'monthly')));

	return (
		<>
			<DialogHeader>
				<DialogTitle>{t(schedule ? 'schedule.editTitle' : 'schedule.createSchedule.title')}</DialogTitle>
				<DialogDescription className="sr-only">{t('schedule.subtitle')}</DialogDescription>
			</DialogHeader>

			<div className="no-scrollbar -mx-4 max-h-[74vh] overflow-y-auto px-4 py-1">
				<FieldGroup className="gap-4">
					{!schedule && (
						<div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={t('schedule.brief.kind')}>
							{(['task', 'brief'] as const).map((kind) => (
								<button key={kind} type="button" role="radio" aria-checked={form.kind === kind} data-testid={`schedule-kind-${kind}`} onClick={() => switchKind(kind)}
									className={cn('rounded-lg border p-3 text-start transition-colors', form.kind === kind ? 'border-primary bg-primary/5' : 'hover:bg-muted/50')}>
									<span className="flex items-center gap-1.5 text-sm font-medium">
										{kind === 'brief' ? <Newspaper className="size-3.5" /> : <Bot className="size-3.5" />}
										{t(`schedule.brief.kinds.${kind}`)}
									</span>
									<span className="mt-0.5 block text-xs text-muted-foreground">{t(`schedule.brief.kindsDesc.${kind}`)}</span>
								</button>
							))}
						</div>
					)}

					{brief ? (
						<Field>
							<FieldLabel htmlFor="schedule-topics">{t('schedule.brief.topics')}</FieldLabel>
							<Textarea id="schedule-topics" value={form.topics} onChange={(e) => set('topics', e.target.value)} placeholder={t('schedule.brief.topicsPlaceholder')}
								className="min-h-[88px]" data-testid="schedule-brief-topics" />
							<span className="text-xs text-muted-foreground">{t('schedule.brief.topicsHint')}</span>
						</Field>
					) : (
						<Field>
							<FieldLabel htmlFor="schedule-instructions">{t('schedule.instructions')}</FieldLabel>
							<Textarea id="schedule-instructions" value={form.instructions} onChange={(e) => set('instructions', e.target.value)}
								placeholder={t('schedule.instructionsPlaceholder')} className="min-h-[84px]" data-testid="schedule-instructions" />
						</Field>
					)}

					<Field>
						<FieldLabel htmlFor="schedule-name">{t('common.name')}</FieldLabel>
						<Input id="schedule-name" value={form.name} maxLength={120} onChange={(e) => set('name', e.target.value)}
							placeholder={t(brief ? 'schedule.brief.namePlaceholder' : 'schedule.namePlaceholder')} />
					</Field>

					<Field>
						<FieldLabel>{t('schedule.frequency')}</FieldLabel>
						<div className="flex gap-2 *:min-w-0 *:flex-1">
							<DropdownSelect value={when.frequency} onChange={(value) => setWhen({ frequency: value as ScheduleTime['frequency'] })} aria-label={t('schedule.frequency')}
								options={frequencies.map(([value, key]) => ({ value, label: t(key) }))} />
							{when.frequency === 'once' && <DateButton required date={when.date} onSelect={(date) => date && setWhen({ date })} label={t('common.date')} />}
							{when.frequency === 'weekly' && <DropdownSelect value={String(when.weekday)} onChange={(value) => setWhen({ weekday: Number(value) })} aria-label={t('common.date')}
								options={WEEKDAY_KEYS.map((key, index) => ({ value: String(index), label: t(`schedule.${key}`) }))} />}
							{when.frequency === 'monthly' && <DropdownSelect value={String(when.day)} onChange={(value) => setWhen({ day: Number(value) })} aria-label={t('common.date')}
								options={Array.from({ length: 31 }, (_, index) => ({ value: String(index + 1), label: `${index + 1}${t('schedule.dayOfMonthSuffix')}` }))} />}
							{when.frequency === 'custom'
								? <Input readOnly value={when.cron} aria-label={t('schedule.freqCustom')} className="font-mono" />
								: <Input type="time" value={when.time} onChange={(e) => setWhen({ time: e.target.value })} aria-label={t('common.time')}
									className="appearance-none [&::-webkit-calendar-picker-indicator]:hidden" />}
						</div>
						{past && <span role="alert" className="text-xs text-destructive">{t('schedule.pastTime')}</span>}
						{when.frequency === 'monthly' && when.day > 28 && <span className="text-xs text-muted-foreground">{t('schedule.monthlyShort')}</span>}
					</Field>

					<div className="flex flex-col gap-3 [&>[data-orientation=horizontal]>:last-child:not([role=switch])]:w-56">
						<Field orientation="horizontal">
							<FieldLabel>{t('common.model')}</FieldLabel>
							<LlmSelect size="default" className="justify-start border border-border [&>svg:last-child]:ms-auto" includeBuiltin value={form.model} onChange={(value) => set('model', value)} />
						</Field>
						{brief ? (
							<Field orientation="horizontal">
								<FieldLabel>{t('schedule.brief.length')}</FieldLabel>
								<DropdownSelect value={form.length} onChange={(value) => set('length', value === 'long' ? 'long' : 'short')} aria-label={t('schedule.brief.length')}
									options={(['short', 'long'] as const).map((value) => ({ value, label: t(`schedule.brief.${value}`) }))} />
							</Field>
						) : (
							<Field orientation="horizontal">
								<FieldLabel>{t('schedule.permissionMode')}</FieldLabel>
								<PermissionModeSelect size="default" unattended value={form.permission} onChange={(value) => set('permission', value)} />
							</Field>
						)}

						<button type="button" aria-expanded={advanced} onClick={() => setAdvanced((shown) => !shown)} className="flex w-fit items-center gap-1 text-sm text-muted-foreground transition-colors hover:text-foreground">
							<ChevronRight className={cn('size-3.5 transition-transform', advanced && 'rotate-90 rtl:-rotate-90')} />
							{t('settings.advanced.title')}
						</button>
						{advanced && (
							<>
								<Field orientation="horizontal">
									<FieldLabel>{t('schedule.timezone')}</FieldLabel>
									<TimezoneSelect size="default" value={form.timezone} onChange={(value) => set('timezone', value)} />
								</Field>
								{when.frequency !== 'once' && (
									<Field orientation="horizontal">
										<FieldLabel>{t('schedule.endAt')}</FieldLabel>
										<div><DateButton clearable date={form.endDate} onSelect={(date) => set('endDate', date)} label={t('schedule.endAt')} /></div>
									</Field>
								)}
								{!brief && (
									<Field orientation="horizontal">
										<div className="flex flex-1 flex-col gap-0.5">
											<FieldLabel htmlFor="schedule-same-chat">{t('schedule.stateful')}</FieldLabel>
											<span className="text-xs text-muted-foreground">{t('schedule.statefulDesc')}</span>
										</div>
										<Switch id="schedule-same-chat" checked={form.sameChat} onCheckedChange={(value) => set('sameChat', value)} />
									</Field>
								)}
							</>
						)}
					</div>

					<div className="text-xs leading-5 text-muted-foreground" data-testid="schedule-note">
						<p>{t(brief ? 'schedule.brief.note' : 'schedule.permissionNote')}</p>
						{!IN_BROWSER && <p>{t('schedule.whenOpen')}</p>}
						{!brief && <p>{t('schedule.whenMissed')}</p>}
					</div>
				</FieldGroup>
			</div>

			<DialogFooter>
				<Button variant="ghost" onClick={() => onOpenChange(false)} disabled={saving}>{t('common.cancel')}</Button>
				<Button onClick={() => void save()} disabled={saving || !valid}>
					{saving && <Loader2 className="size-3.5 animate-spin" />}
					{t(schedule ? 'common.save' : 'common.create')}
				</Button>
			</DialogFooter>
		</>
	);
}

export function ScheduleFormDialog({ open, ...props }: Props) {
	return (
		<Dialog open={open} onOpenChange={props.onOpenChange}>
			<DialogContent className="w-[540px]! max-w-[calc(100vw-2rem)]!">
				{/* Mounted anew each time, so that a cancelled change is gone. */}
				<ScheduleForm key={props.schedule?.id ?? 'new'} {...props} />
			</DialogContent>
		</Dialog>
	);
}
