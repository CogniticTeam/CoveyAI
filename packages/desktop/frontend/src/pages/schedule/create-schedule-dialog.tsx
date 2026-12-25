import { format } from 'date-fns';
import { Bot, ChevronDownIcon, CircleAlert, Loader2, Newspaper, PlusCircle } from 'lucide-react';
import * as React from 'react';

import type { ChatModelConfig, PermissionMode } from '@/api';
import { LlmSelect } from '@/components/select/LlmSelect';
import { PermissionModeSelect } from '@/components/select/PermissionModeSelect';
import { TimezoneSelect } from '@/components/select/TimezoneSelect';
import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useAgents } from '@/hooks/useAgents';
import { useSchedules } from '@/hooks/useSchedules';
import { useTranslation } from '@/i18n/useI18n';

interface Props {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onCreated?: () => void;
}

type FreqType = 'once' | 'daily' | 'weekdays' | 'weekly' | 'monthly';
type Kind = 'task' | 'brief';

function getDefaultForm() {
	const now = new Date();
	const hh = String(now.getHours()).padStart(2, '0');
	const mm = String(now.getMinutes()).padStart(2, '0');
	return {
		kind: 'task' as Kind,
		topics: '',
		briefLength: 'short' as 'short' | 'long',
		name: '',
		description: '',
		freq: 'daily' as FreqType,
		date: now,
		time: `${hh}:${mm}`,
		endDate: undefined as Date | undefined,
		agentId: '',
		chatModelConfig: null as ChatModelConfig | null,
		permissionMode: 'dont_ask' as PermissionMode,
		timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
		stateful: false,
	};
}

function buildCronExpr(freq: FreqType, time: string, date: Date | undefined): string {
	const [h, m] = time.split(':').map(Number);
	switch (freq) {
		case 'daily':
			return `${m} ${h} * * *`;
		case 'weekdays':
			return `${m} ${h} * * 1-5`;
		case 'weekly': {
			const weekday = date ? date.getDay() : 1;
			return `${m} ${h} * * ${weekday}`;
		}
		case 'monthly': {
			const monthDay = date ? date.getDate() : 1;
			return `${m} ${h} ${monthDay} * *`;
		}
		default:
			return '';
	}
}

function DatePickerButton({
	date,
	onSelect,
	placeholder,
	disabled,
}: {
	date: Date | undefined;
	onSelect: (d: Date | undefined) => void;
	placeholder: string;
	disabled?: boolean;
}) {
	return (
		<Popover>
			<PopoverTrigger asChild>
				<Button
					variant="outline"
					disabled={disabled}
					className="w-32 justify-between font-normal"
				>
					{date ? format(date, 'PPP') : placeholder}
					<ChevronDownIcon className="size-3.5 text-muted-foreground" />
				</Button>
			</PopoverTrigger>
			<PopoverContent className="w-auto p-0" align="start">
				<Calendar
					mode="single"
					selected={date}
					onSelect={onSelect}
					captionLayout="dropdown"
				/>
			</PopoverContent>
		</Popover>
	);
}

export function CreateScheduleDialog({ open, onOpenChange, onCreated }: Props) {
	const { t } = useTranslation();
	const { create } = useSchedules();
	const { agents } = useAgents();
	const [form, setForm] = React.useState(getDefaultForm);
	const [loading, setLoading] = React.useState(false);
	const [error, setError] = React.useState('');

	React.useEffect(() => {
		if (open) {
			setForm(getDefaultForm());
			setError('');
		}
	}, [open]);

	React.useEffect(() => {
		if (agents.length > 0 && !form.agentId) {
			setForm((prev) => ({ ...prev, agentId: agents[0].id }));
		}
	}, [agents, form.agentId]);

	const set = <K extends keyof ReturnType<typeof getDefaultForm>>(
		key: K,
		value: ReturnType<typeof getDefaultForm>[K],
	) => setForm((prev) => ({ ...prev, [key]: value }));

	const brief = form.kind === 'brief';
	const topics = form.topics.split(/[\n,，、;；]+/).map((topic) => topic.trim()).filter(Boolean);
	const isValid =
		(brief ? topics.length > 0 : !!form.name.trim()) && !!form.date && !!form.time && !!form.agentId && !!form.chatModelConfig;

	const switchKind = (kind: Kind) => setForm((prev) => ({
		...prev,
		kind,
		// 简报默认每天早上 8 点；“仅一次”和“每月”对简报没有意义。
		...(kind === 'brief' ? { freq: prev.freq === 'once' || prev.freq === 'monthly' ? 'daily' as FreqType : prev.freq, time: '08:00' } : {}),
	}));

	const handleSubmit = async () => {
		setError('');
		if (!isValid) return;
		setLoading(true);
		try {
			let cronExpression: string;

			const d = new Date(form.date!);
			const [h, m] = form.time.split(':').map(Number);
			d.setHours(h, m, 0, 0);

			if (form.freq === 'once') {
				cronExpression = `${m} ${h} ${d.getDate()} ${d.getMonth() + 1} *`;
			} else {
				cronExpression = buildCronExpr(form.freq, form.time, form.date);
			}

			await create({
				name: form.name.trim() || (brief ? t('schedule.brief.defaultName', { topics: topics.slice(0, 2).join('、') }) : ''),
				description: brief ? '' : form.description.trim(),
				...(brief ? { brief: { topics, range: form.freq === 'weekly' ? 'week' : 'day', length: form.briefLength } } : {}),
				cron_expression: cronExpression,
				timezone: form.timezone,
				agent_id: form.agentId,
				chat_model_config: form.chatModelConfig!,
				enabled: true,
				stateful: form.stateful,
				permission_mode: form.permissionMode,
			});
			onCreated?.();
			onOpenChange(false);
		} catch (e) {
			setError(String(e));
		} finally {
			setLoading(false);
		}
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="!w-[500px] !max-w-[500px]">
				<DialogHeader>
					<DialogTitle>{t('schedule.createSchedule.title')}</DialogTitle>
					<DialogDescription>
						{t('schedule.createSchedule.description')}
					</DialogDescription>
				</DialogHeader>

				<div className="no-scrollbar -mx-4 max-h-[75vh] overflow-y-auto px-4">
					<FieldGroup className="[&>[data-orientation=horizontal]>:last-child]:w-48">
						<div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={t('schedule.brief.kind')}>
							{(['task', 'brief'] as const).map((kind) => (
								<button
									key={kind}
									type="button"
									role="radio"
									aria-checked={form.kind === kind}
									data-testid={`schedule-kind-${kind}`}
									onClick={() => switchKind(kind)}
									className={`rounded-lg border p-3 text-left transition-colors ${form.kind === kind ? 'border-primary bg-primary/5' : 'hover:bg-muted/50'}`}
								>
									<div className="flex items-center gap-1.5 text-sm font-medium">
										{kind === 'brief' ? <Newspaper className="size-3.5" /> : <Bot className="size-3.5" />}
										{t(`schedule.brief.kinds.${kind}`)}
									</div>
									<div className="mt-0.5 text-xs text-muted-foreground">{t(`schedule.brief.kindsDesc.${kind}`)}</div>
								</button>
							))}
						</div>

						{brief && (
							<Field>
								<FieldLabel>{t('schedule.brief.topics')}</FieldLabel>
								<Textarea
									value={form.topics}
									onChange={(e) => set('topics', e.target.value)}
									placeholder={t('schedule.brief.topicsPlaceholder')}
									className="min-h-[88px]"
									data-testid="schedule-brief-topics"
								/>
								<span className="text-xs text-muted-foreground">{t('schedule.brief.topicsHint')}</span>
							</Field>
						)}

						<Field>
							<FieldLabel>{t('common.name')}</FieldLabel>
							<Input
								value={form.name}
								onChange={(e) => set('name', e.target.value)}
								placeholder={brief ? t('schedule.brief.namePlaceholder') : t('schedule.createSchedule.namePlaceholder')}
							/>
						</Field>

						{!brief && <Field>
							<FieldLabel>{t('schedule.createSchedule.descriptionLabel')}</FieldLabel>
							<Textarea
								value={form.description}
								onChange={(e) => set('description', e.target.value)}
								placeholder={t('schedule.createSchedule.descriptionPlaceholder')}
								className="min-h-[150px]"
							/>
						</Field>}

						<div className="flex gap-3">
							<Field className="flex-1">
								<FieldLabel>{t('common.date')}</FieldLabel>
								<DatePickerButton
									date={form.date}
									onSelect={(d) => d && set('date', d)}
									placeholder={t('schedule.pickDate')}
								/>
							</Field>
							<Field className="w-48">
								<FieldLabel>{t('common.time')}</FieldLabel>
								<Input
									type="time"
									value={form.time}
									onChange={(e) => set('time', e.target.value)}
									className="appearance-none [&::-webkit-calendar-picker-indicator]:hidden [&::-webkit-calendar-picker-indicator]:appearance-none"
								/>
							</Field>
						</div>

						<Field orientation={'horizontal'}>
							<FieldLabel>{t('schedule.timezone')}</FieldLabel>
							<TimezoneSelect
								size="default"
								value={form.timezone}
								onChange={(v) => set('timezone', v)}
							/>
						</Field>

						<Field orientation={'horizontal'}>
							<FieldLabel>{t('schedule.frequency')}</FieldLabel>
							<Select
								value={form.freq}
								onValueChange={(v) => set('freq', v as FreqType)}
							>
								<SelectTrigger>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{!brief && <SelectItem value="once">{t('schedule.freqOnce')}</SelectItem>}
									<SelectItem value="daily">{t('schedule.freqDaily')}</SelectItem>
									<SelectItem value="weekdays">{t('schedule.brief.weekdays')}</SelectItem>
									<SelectItem value="weekly">
										{t('schedule.freqWeekly')}
									</SelectItem>
									{!brief && <SelectItem value="monthly">
										{t('schedule.freqMonthly')}
									</SelectItem>}
								</SelectContent>
							</Select>
						</Field>

						<Field orientation={'horizontal'}>
							<FieldLabel
								className={form.freq === 'once' ? 'text-muted-foreground' : ''}
							>
								{t('schedule.endAt')}
							</FieldLabel>
							<DatePickerButton
								date={form.freq === 'once' ? undefined : form.endDate}
								onSelect={(d) => set('endDate', d)}
								placeholder={t('schedule.pickDate')}
								disabled={form.freq === 'once'}
							/>
						</Field>

						<Field orientation={'horizontal'}>
							<FieldLabel>{t('common.model')}</FieldLabel>
							<LlmSelect
								size="default"
								value={form.chatModelConfig}
								onChange={(v) => set('chatModelConfig', v)}
							/>
						</Field>

						{brief ? (
							<>
								<Field orientation={'horizontal'}>
									<FieldLabel>{t('schedule.brief.length')}</FieldLabel>
									<Select value={form.briefLength} onValueChange={(v) => set('briefLength', v === 'long' ? 'long' : 'short')}>
										<SelectTrigger><SelectValue /></SelectTrigger>
										<SelectContent>
											<SelectItem value="short">{t('schedule.brief.short')}</SelectItem>
											<SelectItem value="long">{t('schedule.brief.long')}</SelectItem>
										</SelectContent>
									</Select>
								</Field>
								<p className="rounded-lg bg-muted/50 p-3 text-xs leading-5 text-muted-foreground" data-testid="schedule-brief-note">
									{t('schedule.brief.note')}
								</p>
							</>
						) : <>
						<Field orientation={'horizontal'}>
							<FieldLabel>{t('schedule.permissionMode')}</FieldLabel>
							<PermissionModeSelect
								size="default"
								value={form.permissionMode}
								onChange={(v) => set('permissionMode', v)}
							/>
						</Field>

						<Field>
							<div className="flex flex-row items-center justify-between">
								<div className="flex flex-col gap-y-0.5">
									<FieldLabel>{t('schedule.stateful')}</FieldLabel>
									<span className="text-xs text-muted-foreground">
										{t('schedule.statefulDesc')}
									</span>
								</div>
								<Switch
									checked={form.stateful}
									onCheckedChange={(v) => set('stateful', v)}
								/>
							</div>
						</Field>
						</>}

						{error && <p className="text-sm text-destructive">{error}</p>}
					</FieldGroup>
				</div>

				<DialogFooter>
					<Button variant="ghost" onClick={() => onOpenChange(false)} disabled={loading}>
						<CircleAlert className="size-3.5" />
						{t('common.cancel')}
					</Button>
					<Button onClick={handleSubmit} disabled={loading || !isValid}>
						{loading ? (
							<Loader2 className="size-3.5 animate-spin" />
						) : (
							<PlusCircle className="size-3.5" />
						)}
						{loading ? t('common.creating') : t('common.create')}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
