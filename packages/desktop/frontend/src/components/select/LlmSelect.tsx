/** Claude-style model menu: numbered models, a thinking-effort submenu and a "more models" submenu. Context uses the model maximum. */
import { Ban, Box, Check, ChevronDown, ChevronRight, LockKeyhole, Plus, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import type { ChatModelConfig, CredentialView, ModelCard } from '@/api';
import { ModelInfo } from '@/components/select/ModelInfo';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { ProviderIcon } from '@/components/ui/provider-icon';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useAvailableModels } from '@/hooks/useAvailableModels';
import { useSideSubmenu } from '@/hooks/useSideSubmenu';
import { useTranslation } from '@/i18n/useI18n.ts';
import { OPEN_SETTINGS_EVENT, openSettings } from '@/lib/openSettings';
import { hasModelInfo, isBuiltinCredential, modelAllowedInMode, modelAvailable, modelRequiredPlan, toChatModel } from '@/lib/tochatModels';
import { cn } from '@/lib/utils';
import { modelAllowedIn, type WorkspaceMode } from '@/lib/workspaceMode';
import { credentialLabel } from '@/utils/common';

/** One row of the flattened picker: a model plus where it came from. */
interface ModelEntry {
	type: string;
	credential: CredentialView;
	model: ModelCard;
}

function thinkingSettings(model: ModelCard | undefined) {
	const properties = model?.parameter_schema?.properties as Record<string, { type?: string; enum?: unknown[]; default?: unknown }> | undefined;
	const declared = properties?.thinkingEffort;
	const supported = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
	const levels = Array.isArray(declared?.enum)
		? [...new Set(declared.enum.filter((level): level is string => typeof level === 'string' && supported.has(level)))] : [];
	if (properties?.thinking?.type === 'boolean') {
		if (levels.length) {
			if (!levels.includes('none')) levels.unshift('off');
		} else levels.push('off', 'on');
	}
	const defaultLevel = typeof declared?.default === 'string' && levels.includes(declared.default)
		? declared.default : levels.includes('high') ? 'high' : levels.at(-1) ?? '';
	return { levels, defaultLevel };
}

function thinkingLevelOf(parameters: Record<string, unknown> | undefined, model: ModelCard | undefined): string {
	const { levels, defaultLevel } = thinkingSettings(model);
	if (!levels.length) return '';
	if (parameters?.thinking === false) return levels.find(level => level === 'off' || level === 'none') ?? levels[0];
	const requested = parameters?.thinkingEffort;
	if (typeof requested === 'string' && levels.includes(requested)) return requested;
	if (requested === 'low' && levels.includes('minimal')) return 'minimal';
	if (requested === 'max' || requested === 'xhigh') return levels.at(-1) ?? defaultLevel;
	return defaultLevel;
}

function parametersWithThinking(parameters: Record<string, unknown> | undefined, level: string) {
	const next: Record<string, unknown> = { ...parameters, contextWindow: 'max', thinking: level !== 'off' && level !== 'none' };
	if (level === 'off' || level === 'on') delete next.thinkingEffort;
	else next.thinkingEffort = level;
	return next;
}


/**
 * Provider key for a single model.
 *
 * Credentials are one-per-provider ({@link credential.data.provider}), except
 * the synthesized `cocode-models` credential, which bundles models added
 * through the settings window and carries a per-model map instead. Unknown
 * providers fall through to `custom`, which renders the generic cube.
 */
function providerKeyOf(credential: CredentialView, modelName: string): string {
	if (/gemini/i.test(modelName)) return 'gemini';
	const data = credential.data as Record<string, unknown>;
	const map = data.model_providers as Record<string, unknown> | undefined;
	const mapped = map?.[modelName];
	if (typeof mapped === 'string' && mapped) return mapped;
	const provider = data.provider;
	return typeof provider === 'string' && provider ? provider : 'custom';
}

interface Props extends Omit<React.ComponentPropsWithoutRef<typeof Button>, 'onChange' | 'value'> {
	value?: ChatModelConfig | null;
	/** 输入卡片底部的紧凑文字式触发器。 */
	composer?: boolean;
	/**
	 * Called when the user selects a model, or — when `allowClear` is true —
	 * clears the selection (in which case `null` is emitted).
	 */
	onChange?: (value: ChatModelConfig | null) => void | Promise<void>;
	onAddCredential?: () => void;
	refetchTrigger?: number;
	/** Override the trigger label shown when no model is selected. */
	placeholder?: string;
	/**
	 * When true, append a "clear selection" item to the dropdown that emits
	 * `null` via `onChange`. Used by the fallback selector.
	 */
	allowClear?: boolean;
	/** Override the label of the "clear selection" item. */
	clearLabel?: string;
	includeBuiltin?: boolean;
	builtinMode?: 'tocode' | 'work' | 'chat';
	modelFilter?: (name: string) => boolean;
	/** Leaves out the official models that this mode does not offer. */
	workspaceMode?: WorkspaceMode;
}

/** How many models sit directly in the menu (all official ones always do); the rest live under "More models". */
const PRIMARY_COUNT = 4;

export function LlmSelect({
	value,
	composer = false,
	onChange,
	onAddCredential,
	refetchTrigger,
	placeholder,
	allowClear = false,
	clearLabel,
	includeBuiltin = false,
	builtinMode = 'tocode',
	modelFilter,
	workspaceMode,
	disabled = false,
	className,
	...props
}: Props) {
	const [saving, setSaving] = useState(false);
	const saveLock = useRef(false);
	const locked = disabled || saving;
	const { groups, loading, refetch, builtinQuota, builtinUnavailable, error } = useAvailableModels(false, includeBuiltin);
	const { t } = useTranslation();
	const groupEntries = Object.entries(groups)
		.map(([type, items]) => [type, items.map(item => ({
			...item, models: modelFilter ? item.models.filter(model => modelFilter(model.name)) : item.models,
		})).filter(item => item.models.length > 0)] as const)
		.filter(([, usable]) => usable.length > 0);

	const allEntries: ModelEntry[] = groupEntries.flatMap(([type, usable]) =>
		usable.flatMap(({ credential, models }) => models.map((model) => ({ type, credential, model }))),
	);
	// Two groups: official models first, then the user's own (custom) models.
	const entries: ModelEntry[] = allEntries
		.filter(entry => !isBuiltinCredential(entry.credential.id) || modelAllowedInMode(entry.model.name,builtinMode,builtinQuota?.models))
		.filter(entry => !workspaceMode || modelAllowedIn(workspaceMode, { credential_id: entry.credential.id, model: entry.model.name }))
		.sort((a, b) => Number(isBuiltinCredential(b.credential.id)) - Number(isBuiltinCredential(a.credential.id)));
	const customSources = new Set(entries.filter(entry => !isBuiltinCredential(entry.credential.id)).map(entry => entry.credential.id)).size;
	const hasOptions = entries.length > 0;
	const isSelected = (entry: ModelEntry) => entry.credential.id === value?.credential_id && entry.model.name === value?.model;
	const selectedEntry = entries.find(isSelected);

	// Claude-style menu: the first few models sit in the menu itself, numbered for
	// keyboard picks; the selected model always stays visible there.
	const officialCount = entries.filter(entry => isBuiltinCredential(entry.credential.id)).length;
	const primaryCount = PRIMARY_COUNT + Math.max(0, officialCount - 1);
	const primary = entries.slice(0, primaryCount);
	const selectedIndex = selectedEntry ? entries.indexOf(selectedEntry) : -1;
	if (selectedIndex >= primaryCount) {
		primary[primaryCount - 1] = entries[selectedIndex];
		primary.sort((a, b) => entries.indexOf(a) - entries.indexOf(b));
	}
	const rest = entries.filter(entry => !primary.includes(entry));

	useEffect(() => {
		if (refetchTrigger !== undefined && refetchTrigger > 0) refetch();
	}, [refetchTrigger, refetch]);

	const save = useCallback(async (next: ChatModelConfig | null) => {
		if (disabled || saveLock.current || !onChange) return;
		saveLock.current = true;
		setSaving(true);
		try {
			await onChange(next);
		} catch {
			// The API client reports failures; the parent retains its confirmed value.
		} finally {
			saveLock.current = false;
			setSaving(false);
		}
	}, [disabled, onChange]);

	const entryDisabled = (entry: ModelEntry) => locked || (isBuiltinCredential(entry.credential.id) && (builtinUnavailable || !modelAvailable(entry.model.name,builtinQuota?.models,builtinMode)));
	/** The plan that opens this model when the account's own plan does not include it. */
	const lockedPlan = (entry: ModelEntry) => !builtinUnavailable && isBuiltinCredential(entry.credential.id) ? modelRequiredPlan(entry.model.name, builtinQuota?.models, builtinMode) : '';
	const unlock = () => { setPopOpen(false); openSettings('subscription'); };
	const entryName = (entry: ModelEntry) => isBuiltinCredential(entry.credential.id) ? toChatModel(entry.model.name,builtinQuota?.models).name : entry.model.name;
	const contextLabel = (size: number) => t('llm-select.contextBadge', { size: size >= 1000000 ? `${Number((size / 1000000).toFixed(3))}M` : `${Math.round(size / 1000)}K` });

	const [popOpen, setPopOpen] = useState(false);
	const { submenu, side: submenuSide, menuRef, submenuRef, openSubmenu, closeSubmenu, hoverRow, keepSubmenu, trackPointer } = useSideSubmenu<'effort' | 'more'>();
	const [lockHint, setLockHint] = useState('');

	const selectEntry = (entry: ModelEntry) => {
		if (entryDisabled(entry)) return;
		const parameters = { ...value?.parameters, contextWindow: 'max', contextSize: entry.model.context_size };
		const level = thinkingLevelOf(parameters, entry.model);
		setPopOpen(false);
		if (isSelected(entry)) return;
		void save({
			type: entry.type,
			credential_id: entry.credential.id,
			model: entry.model.name,
			parameters: level ? parametersWithThinking(parameters, level) : parameters,
		});
	};
	const handleSelect = (event: React.MouseEvent<HTMLButtonElement>) => {
		selectEntry(entries[Number(event.currentTarget.dataset.modelIndex)]);
	};

	const displayLabel = value?.model
		? isBuiltinCredential(value.credential_id)
			? (modelAllowedInMode(value.model,builtinMode) ? toChatModel(value.model,builtinQuota?.models).name : t('agentSection.modelUnavailable'))
			: value.model
		: loading
			? t('llm-select.loading')
			: (placeholder ?? t('llm-select.placeholder'));

	const { levels, defaultLevel } = thinkingSettings(selectedEntry?.model);
	const shownLevel = thinkingLevelOf(value?.parameters, selectedEntry?.model);
	const confirmedLevel = value?.parameters?.thinking === false && shownLevel !== 'off' && shownLevel !== 'none' ? '' : shownLevel;
	const levelLabel = (level: string) => t(`llm-select.level.${level === 'none' ? 'off' : level}`);
	const topLevel = levels.at(-1);

	const handleThinking = async (level: string) => {
		setPopOpen(false);
		if (!value || !levels.includes(level) || level === confirmedLevel) return;
		await save({ ...value, parameters: parametersWithThinking(value.parameters, level) });
	};

	// Close when settings open, and on any pointer down outside.
	useEffect(() => {
		const closeForSettings = () => setPopOpen(false);
		window.addEventListener(OPEN_SETTINGS_EVENT, closeForSettings);
		return () => {
			window.removeEventListener(OPEN_SETTINGS_EVENT, closeForSettings);
		};
	}, []);
	useEffect(() => {
		if (!popOpen) return;
		const onDocPointerDown = (e: PointerEvent) => {
			const target = e.target;
			if (target instanceof Element && target.closest('[data-slot="popover-content"],[data-slot="popover-trigger"],[data-slot="tooltip-content"]')) return;
			setPopOpen(false);
		};
		document.addEventListener('pointerdown', onDocPointerDown, true);
		return () => document.removeEventListener('pointerdown', onDocPointerDown, true);
	}, [popOpen]);

	const onMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
		if (/^[1-9]$/.test(event.key) && !submenu && !(event.target instanceof HTMLInputElement)) {
			const entry = primary[Number(event.key) - 1];
			if (entry) { event.preventDefault(); selectEntry(entry); }
			return;
		}
		if (event.key === 'ArrowLeft' && submenu) { event.preventDefault(); closeSubmenu(true); return; }
		if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
		// The arrows stay in the submenu while the focus is there, and skip it otherwise.
		const inSubmenu = !!submenuRef.current?.contains(document.activeElement);
		const items = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('[data-menu-item]:not(:disabled)') ?? [])]
			.filter(item => inSubmenu === !!submenuRef.current?.contains(item));
		if (!items.length) return;
		event.preventDefault();
		const at = items.indexOf(document.activeElement as HTMLButtonElement);
		const next = event.key === 'ArrowDown' ? (at + 1) % items.length : (at - 1 + items.length) % items.length;
		items[next].focus();
	};

	const itemClass = 'flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[14px] text-foreground outline-none motion-safe:transition-colors hover:bg-accent focus-visible:bg-accent disabled:cursor-not-allowed disabled:opacity-50';
	const separator = <div role="separator" className="mx-2.5 my-1.5 h-px bg-border" />;
	// Beside the menu where there is room, its bottom level with the row that opens it; on a narrow window, under that row.
	const submenuClass = submenuSide === 'inline'
		? 'py-1 ps-3'
		: cn(
			'absolute bottom-0 z-10 w-72 overflow-y-auto rounded-2xl border border-border bg-popover p-1.5 text-popover-foreground shadow-[0_8px_28px_-6px_rgba(0,0,0,0.18),0_2px_6px_rgba(0,0,0,0.06)] dark:shadow-[0_12px_32px_-8px_rgba(0,0,0,0.6)]',
			submenuSide === 'right' ? 'left-full ms-3' : 'right-full me-3',
		);
	const submenuRow = (key: 'effort' | 'more', label: string, trailing: React.ReactNode, content: React.ReactNode) => (
		<div className="relative">
			<button
				type="button"
				data-menu-item
				data-submenu-row={key}
				aria-haspopup="menu"
				aria-expanded={submenu === key}
				onMouseEnter={event => hoverRow(key, event)}
				onMouseLeave={keepSubmenu}
				// Beside the menu a press never closes what hovering opened. Space moves into the submenu.
				onClick={event => { if (submenu === key && submenuSide === 'inline') closeSubmenu(); else openSubmenu(key, event.detail === 0); }}
				onKeyDown={event => { if (event.key === 'ArrowRight' || event.key === 'Enter') { event.preventDefault(); openSubmenu(key, true); } }}
				className={cn(itemClass, submenu === key && 'bg-accent')}
			>
				<span className="min-w-0 flex-1 truncate">{label}</span>
				{trailing && <span className="shrink-0 text-[13px] text-muted-foreground">{trailing}</span>}
				<ChevronRight className={cn('size-4 shrink-0 text-muted-foreground', submenu === key && submenuSide === 'inline' && 'rotate-90')} />
			</button>
			{submenu === key && (
				<div
					ref={submenuRef}
					role="menu"
					aria-label={label}
					data-testid={key === 'effort' ? 'reasoning-effort' : 'more-models'}
					data-side={submenuSide}
					onMouseEnter={keepSubmenu}
					className={cn(submenuClass, submenuSide !== 'inline' && (key === 'more' ? 'max-h-[min(26rem,calc(100vh-1rem))]' : 'max-h-[calc(100vh-1rem)]'))}
				>
					{content}
				</div>
			)}
		</div>
	);
	const groupLabel = (entry: ModelEntry) => t(isBuiltinCredential(entry.credential.id) ? 'llm-select.officialModels' : 'llm-select.customModels');
	const groupHeading = (list: ModelEntry[], index: number) => {
		const entry = list[index], previous = list[index - 1];
		const official = isBuiltinCredential(entry.credential.id);
		const newGroup = !previous || isBuiltinCredential(previous.credential.id) !== official;
		// Several custom sources: name each one under the custom group.
		const newSource = !official && customSources > 1 && (newGroup || previous.credential.id !== entry.credential.id);
		return <>
			{newGroup && <div data-testid="model-group" className={cn('px-2.5 pb-1 text-[12px] font-medium text-muted-foreground', index === 0 ? 'pt-1' : 'pt-2')}>{groupLabel(entry)}</div>}
			{newSource && <div className="px-2.5 pb-0.5 pt-1 text-[11px] text-muted-foreground/80">{credentialLabel(entry.credential, t('common.coveyModels'))}</div>}
		</>;
	};
	const modelRow = (entry: ModelEntry, shortcut?: number) => {
		const selected = isSelected(entry), plan = lockedPlan(entry);
		const info = isBuiltinCredential(entry.credential.id) && hasModelInfo(entry.model.name);
		const row = (
			<button
				key={`${entry.credential.id}:${entry.model.name}`}
				type="button"
				data-menu-item
				data-model-index={entries.indexOf(entry)}
				title={plan ? undefined : contextLabel(entry.model.context_size)}
				aria-current={selected || undefined}
				onMouseEnter={shortcut ? event => hoverRow(null, event) : undefined}
				onMouseLeave={shortcut ? keepSubmenu : undefined}
				// A locked model stays hoverable and focusable, so its tooltip can say how to unlock it.
				// Pressing it keeps the tooltip open.
				onPointerDown={plan ? event => event.preventDefault() : undefined}
				onClick={plan ? event => event.preventDefault() : handleSelect}
				onKeyDown={plan ? event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); unlock(); } } : undefined}
				disabled={!plan && entryDisabled(entry)}
				aria-disabled={plan ? true : undefined}
				data-locked={plan || undefined}
				className={cn(itemClass, plan && 'cursor-default text-muted-foreground')}
			>
				{!composer && <ProviderIcon keyName={providerKeyOf(entry.credential, entry.model.name)} size="size-4" fallback={<Box className="size-3.5 shrink-0 text-muted-foreground" />} />}
				<span className="min-w-0 flex-1 truncate">{entryName(entry)}</span>
				{info && <span aria-hidden="true" className="size-6 shrink-0" />}
				{plan
					? <LockKeyhole aria-hidden="true" className="mx-0.5 size-3.5 shrink-0 text-muted-foreground" />
					: selected
					? <Check className="size-[18px] shrink-0 text-(--toggle)" />
					: shortcut ? <span aria-hidden="true" className="w-[18px] shrink-0 text-center text-[13px] tabular-nums text-muted-foreground">{shortcut}</span> : null}
			</button>
		);
		if (!plan) return !info ? row : (
			// Beside the row, not inside it: a button cannot hold another one. The row keeps room for it.
			<div className="relative">
				{row}
				<ModelInfo name={entryName(entry)} schedule={builtinQuota?.models?.find(model => model.id === entry.model.name)?.schedule} className="absolute end-[34px] top-1" />
			</div>
		);
		return (
			// Held back while a submenu is open: the pointer may only be crossing this row to reach it.
			<Tooltip key={`${entry.credential.id}:${entry.model.name}`} delayDuration={120} open={lockHint === entry.model.name && !submenu} onOpenChange={open => setLockHint(open ? entry.model.name : '')}>
				<TooltipTrigger asChild>{row}</TooltipTrigger>
				<TooltipContent side="right" sideOffset={10} collisionPadding={8} onPointerDownOutside={event => event.preventDefault()} data-testid="model-unlock" className="flex-col items-start gap-2 rounded-lg px-3 py-2.5">
					<span>{t('llm-select.unlockHint', { plan })}</span>
					<button type="button" onClick={unlock} className="h-6 rounded-md bg-(--tooltip-foreground) px-2.5 text-xs font-medium text-(--tooltip) outline-none motion-safe:transition-opacity hover:opacity-85 focus-visible:opacity-85">
						{t('llm-select.unlock')}
					</button>
				</TooltipContent>
			</Tooltip>
		);
	};

	const effortMenu = levels.length > 0 ? <>
		<p className="px-2.5 pb-1.5 pt-1 text-[13px] leading-5 text-muted-foreground">{t('llm-select.thinkingHint')}</p>
		{levels.map(level => (
			<button
				key={level}
				type="button"
				data-menu-item
				data-testid="reasoning-effort-tick"
				data-effort={level}
				aria-pressed={confirmedLevel === level}
				disabled={locked}
				onClick={() => void handleThinking(level)}
				className={itemClass}
			>
				<span>{levelLabel(level)}</span>
				{level === defaultLevel && levels.length > 2 && <span className="rounded-md bg-foreground/[0.07] px-1.5 py-0.5 text-[11px] text-muted-foreground">{t('llm-select.recommended')}</span>}
				{level === topLevel && (level === 'max' || level === 'xhigh') && <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/12 px-1.5 py-0.5 text-[11px] text-amber-700 dark:text-amber-400"><TriangleAlert className="size-3" />{t('llm-select.moreUsage')}</span>}
				<span className="flex-1" />
				{confirmedLevel === level && <Check className="size-[18px] shrink-0 text-(--toggle)" />}
			</button>
		))}
	</> : <p className="px-2.5 py-2 text-[13px] leading-5 text-muted-foreground" data-testid="thinking-unavailable">{t('llm-select.thinkingUnavailable')}</p>;
	const moreMenu = <>
		{rest.map((entry, index) => (
			<div key={`${entry.credential.id}:${entry.model.name}`}>
				{groupHeading(rest, index)}
				{modelRow(entry)}
			</div>
		))}
		{allowClear && <>
			{rest.length > 0 && separator}
			<button type="button" data-menu-item onClick={() => { setPopOpen(false); void save(null); }} disabled={locked || !value} className={cn(itemClass, 'text-muted-foreground')}>
				<Ban className="size-4" />
				<span>{clearLabel ?? t('llm-select.clear')}</span>
			</button>
		</>}
	</>;

	return (
		<Popover open={popOpen} onOpenChange={open => { setPopOpen(open); closeSubmenu(); setLockHint(''); if (open && (builtinUnavailable || error)) refetch(); }}>
			<PopoverTrigger asChild>
				<Button
					variant="ghost"
					size="sm"
					className={cn(
						'gap-1.5 rounded-lg font-normal',
						composer ? 'h-7 max-w-60 border-0 bg-transparent px-2 text-[13px] text-foreground hover:bg-accent aria-expanded:bg-accent' : 'border border-transparent hover:border-border hover:bg-transparent',
						className,
					)}
					{...props}
					disabled={locked}
				>
					{!composer && <ProviderIcon
						keyName={selectedEntry ? providerKeyOf(selectedEntry.credential, selectedEntry.model.name) : 'custom'}
						size="size-4"
						fallback={<Box className="size-3.5 shrink-0 text-muted-foreground" />}
					/>}
					<span className={cn('truncate', composer ? 'max-w-40' : 'max-w-56')}>{displayLabel}</span>
					{value?.model && confirmedLevel && <span className="shrink-0 text-muted-foreground">{levelLabel(confirmedLevel)}</span>}
					{!composer && <ChevronDown className="size-3.5 text-muted-foreground" />}
				</Button>
			</PopoverTrigger>
			<PopoverContent
				align={composer ? 'end' : 'start'}
				sideOffset={6}
				collisionPadding={8}
				// Opens in place without the popover zoom: the picker must feel instant even in long chats.
				className="w-72 max-w-[calc(100vw-16px)] gap-0 overflow-visible rounded-2xl p-1.5 data-open:animate-none data-closed:animate-none"
				data-testid="model-picker"
				onKeyDown={onMenuKeyDown}
			>
				<div ref={menuRef} role="menu" aria-label={t('llm-select.placeholder')} onPointerMove={trackPointer} className={cn('flex max-h-[calc(var(--radix-popover-content-available-height)-14px)] flex-col *:shrink-0', submenu && submenuSide === 'inline' && 'overflow-y-auto')}>
					{!loading && !hasOptions ? (
						<div className="px-2.5 py-3 text-sm text-muted-foreground">
							<p className="font-medium text-foreground">{t('llm-select.empty.title')}</p>
							<p className="mt-1 text-xs">{t('llm-select.empty.description')}</p>
						</div>
					) : (
						// Only the models scroll when the window is short; the rows below them stay in reach.
						<div data-testid="model-list" className={cn(!(submenu && submenuSide === 'inline') && '-mx-1.5 min-h-16 shrink! overflow-y-auto px-1.5')}>
							{primary.map((entry, index) => (
								<div key={`${entry.credential.id}:${entry.model.name}`}>
									{groupHeading(primary, index)}
									{modelRow(entry, index + 1)}
								</div>
							))}
						</div>
					)}

					{hasOptions && <>
						{separator}
						{submenuRow('effort', t('llm-select.thinking'), confirmedLevel ? levelLabel(confirmedLevel) : undefined, effortMenu)}
					</>}
					{(rest.length > 0 || allowClear) && <>
						{separator}
						{submenuRow('more', t('llm-select.moreModels'), undefined, moreMenu)}
					</>}

					{separator}
					{(error || builtinUnavailable) && <div className="px-2.5 py-2 text-xs text-muted-foreground">
						<p>{t('applicationModes.connectError')}</p><button type="button" className="mt-1 text-foreground underline" onClick={refetch}>{t('error.retry')}</button>
					</div>}
					<button
						type="button"
						data-menu-item
						id={props.id === 'tour-llm-select' ? 'tour-add-model' : undefined}
						onMouseEnter={event => hoverRow(null, event)}
						onMouseLeave={keepSubmenu}
						onClick={() => { setPopOpen(false); onAddCredential?.(); }}
						className={cn(itemClass, 'text-muted-foreground hover:text-foreground')}
					>
						<Plus className="size-4" />
						<span>{t('llm-select.addCredential')}</span>
					</button>
				</div>
			</PopoverContent>
		</Popover>
	);
}
