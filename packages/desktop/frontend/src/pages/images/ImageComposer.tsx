import { ArrowUp, ChevronDown, Loader2, Lock, Plus } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent, type ReactNode, type RefObject } from 'react';

import type { ImageModel } from '@/api/images';
import { ImageAttachmentTile } from '@/components/chat/ImageAttachmentTile';
import { VoiceRecorder } from '@/components/chat/VoiceRecorder';
import { Button } from '@/components/ui/button';
import {
	DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem,
	DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useMotionSettings } from '@/hooks/useMotionSettings';
import { formatLocale } from '@/i18n';
import { useTranslation } from '@/i18n/useI18n';
import { planTitle } from '@/lib/coveySubscriptions';
import { useImageHint } from '@/lib/images/hints';
import { usePicture } from '@/lib/images/pictures';
import { cn } from '@/lib/utils';

/** A picture that goes with the next request: a file from this computer, or one from the library. */
export type DraftPicture = { key: string; role: 'base' | 'reference'; file?: File; preview?: string; imageId?: string };
export type ImageOptions = { model: string | null; aspect: string; resolution: string | null };

/** A list, not one text: images.test.mjs checks it in every language. */
const HINTS = 'images.hints';
const LINE = 24, PADDING = 6, MAX_LINES = 6;

/** "Seedream 5.0 Flash" → "Flash". */
const shortModelName = (name: string) => name.trim().split(/\s+/).at(-1) ?? name;
export const planName = (id?: string | null) => (id && planTitle(id)) || id || '';

export function ImageComposer({ fieldRef, prompt, onPrompt, pictures, onRemovePicture, onFiles, onPickFiles, models, model, options, onOptions, onLocked, sending, disabled, covered, promptLimit, onSend, status }: {
	fieldRef: RefObject<HTMLTextAreaElement | null>;
	prompt: string;
	onPrompt: (value: string | ((current: string) => string)) => void;
	pictures: readonly DraftPicture[];
	onRemovePicture: (key: string) => void;
	onFiles: (files: File[]) => void;
	onPickFiles: () => void;
	models: readonly ImageModel[];
	model: ImageModel | null;
	options: ImageOptions;
	onOptions: (change: Partial<ImageOptions>) => void;
	onLocked: () => void;
	sending: boolean;
	disabled: boolean;
	/** A dialog is in front: the changing line rests. */
	covered: boolean;
	promptLimit: number;
	onSend: () => void;
	status: ReactNode;
}) {
	const { t } = useTranslation();
	const [focused, setFocused] = useState(false);
	const [voiceBusy, setVoiceBusy] = useState(false);
	const [tall, setTall] = useState(false);
	const oneLine = useRef(0);
	const spoken = useRef(false);
	const { effective } = useMotionSettings();
	const lines = t(HINTS, { returnObjects: true }) as unknown as string[];
	const idle = !prompt && !focused && !pictures.length && !voiceBusy && !sending && !covered && !disabled;
	const hint = useImageHint(Array.isArray(lines) ? lines : [], idle, effective !== 'off');
	const editing = pictures.some(picture => picture.role === 'base');
	const canSend = !!prompt.trim() && !!model && !sending && !disabled && !voiceBusy;

	// One line until the text needs more; then the text stands above the buttons, and goes back only once it would fit.
	useLayoutEffect(() => {
		const field = fieldRef.current;
		if (!field) return;
		if (!tall) oneLine.current = field.clientWidth;
		const style = getComputedStyle(field), pen = document.createElement('canvas').getContext('2d');
		let wide = prompt.includes('\n');
		if (pen && !wide) {
			pen.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
			wide = pen.measureText(prompt).width > oneLine.current - 24;
		}
		setTall(wide);
		field.style.height = 'auto';
		field.style.height = `${Math.min(field.scrollHeight, LINE * MAX_LINES + PADDING * 2)}px`;
		if (!spoken.current) return;
		// Spoken text shows its end, where typing would go on.
		field.setSelectionRange(field.value.length, field.value.length);
		field.scrollTop = field.scrollHeight;
	}, [fieldRef, prompt, tall]);

	const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
		// Enter that confirms Chinese input must not send.
		if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
		event.preventDefault();
		if (canSend) onSend();
	};
	const paste = (event: ClipboardEvent) => {
		const files = [...event.clipboardData.files].filter(file => file.type.startsWith('image/'));
		if (!files.length) return;
		event.preventDefault();
		onFiles(files);
	};
	const transcript = useCallback((text: string) => {
		spoken.current = true;
		onPrompt(current => (current.trim() ? `${current} ${text}` : text));
		fieldRef.current?.focus();
	}, [fieldRef, onPrompt]);

	return (
		<div className="relative mx-auto w-full max-w-[720px]">
			<div className="composer-shell pointer-events-auto relative flex w-full flex-col border border-border bg-card" data-composer-variant="capsule"
				data-multiline={tall ? 'true' : 'false'} data-has-attachments={pictures.length ? 'true' : undefined} data-testid="image-composer">
				{pictures.length > 0 && (
					<ul className="flex max-w-full gap-2 overflow-x-auto px-1 pt-1 pb-2" aria-label={t(editing ? 'images.composer.editing' : 'images.composer.references')}>
						{pictures.map(picture => <li key={picture.key}><DraftTile picture={picture} sending={sending} onRemove={() => onRemovePicture(picture.key)} /></li>)}
					</ul>
				)}
				<div className="composer-body relative flex min-w-0 flex-col">
					<div className="composer-editor relative min-w-0">
						<textarea
							ref={fieldRef}
							data-testid="image-prompt"
							value={prompt}
							rows={1}
							maxLength={promptLimit}
							onChange={event => { spoken.current = false; onPrompt(event.target.value); }}
							onKeyDown={keyDown}
							onPaste={paste}
							onFocus={() => setFocused(true)}
							onBlur={() => setFocused(false)}
							readOnly={sending || voiceBusy}
							disabled={disabled}
							aria-label={t(editing ? 'images.composer.editLabel' : 'images.composer.label')}
							className="block w-full resize-none border-0 bg-transparent px-2 text-[15px] outline-none disabled:cursor-not-allowed"
							style={{ lineHeight: `${LINE}px`, paddingBlock: PADDING }}
						/>
						{!prompt && !voiceBusy && (
							<span aria-hidden data-testid="image-hint" className={cn('pointer-events-none absolute inset-x-2 top-[6px] truncate text-[15px] leading-6 text-muted-foreground transition-opacity duration-250 motion-reduce:transition-none', !hint.visible && !editing && 'opacity-0')}>
								{editing ? t('images.composer.editLabel') : hint.text}
							</span>
						)}
						{voiceBusy && !prompt && <span role="status" className="pointer-events-none absolute inset-x-2 top-[6px] truncate text-[15px] leading-6 text-muted-foreground">{t('images.composer.listening')}</span>}
					</div>
					<div className="composer-controls flex min-w-0 items-center justify-between gap-2">
						<div className="composer-leading-controls flex items-center">
							<Tooltip>
								<TooltipTrigger asChild>
									<Button type="button" variant="ghost" size="icon" className="rounded-[12px]" aria-label={t('images.composer.add')} onClick={onPickFiles}
										disabled={sending || disabled || !model || pictures.length >= (model.capabilities.maxInputImages ?? 0)}><Plus className="size-5" /></Button>
								</TooltipTrigger>
								<TooltipContent>{t('images.composer.add')}</TooltipContent>
							</Tooltip>
						</div>
						<div className="composer-trailing-controls flex items-center gap-1">
							<div><ModelMenu models={models} model={model} options={options} onOptions={onOptions} onLocked={onLocked} disabled={sending || disabled} /></div>
							<VoiceRecorder className="rounded-[12px]" disabled={sending || disabled} onBusyChange={setVoiceBusy} onTranscript={transcript} />
							<Tooltip>
								<TooltipTrigger asChild>
									<Button type="button" size="icon" className="btn-brand shrink-0" data-testid="image-send" aria-label={t(sending ? 'images.composer.sending' : 'images.composer.send')} disabled={!canSend} onClick={onSend}>
										{sending ? <Loader2 className="size-4 animate-spin" /> : <ArrowUp className="size-4" />}
									</Button>
								</TooltipTrigger>
								<TooltipContent>{t('images.composer.send')}</TooltipContent>
							</Tooltip>
						</div>
					</div>
				</div>
			</div>
			<div className="pointer-events-auto mt-1.5 flex min-h-5 items-center px-2 text-[13px] leading-5 text-muted-foreground">{status}</div>
		</div>
	);
}

function DraftTile({ picture, sending, onRemove }: { picture: DraftPicture; sending: boolean; onRemove: () => void }) {
	const { t } = useTranslation();
	const kept = usePicture(picture.preview ? null : picture.imageId ?? null, 'thumb');
	return (
		<div className="relative">
			<ImageAttachmentTile src={picture.preview ?? kept.url ?? undefined} loading={!picture.preview && !kept.url && !kept.error} onRemove={sending ? undefined : onRemove} />
			{picture.role === 'base' && <span className="pointer-events-none absolute inset-x-1 bottom-1 truncate rounded-md bg-black/65 px-1 text-center text-[10px] leading-4 font-medium text-white">{t('images.composer.base')}</span>}
		</div>
	);
}

function ModelMenu({ models, model, options, onOptions, onLocked, disabled }: {
	models: readonly ImageModel[]; model: ImageModel | null; options: ImageOptions; onOptions: (change: Partial<ImageOptions>) => void; onLocked: () => void; disabled: boolean;
}) {
	const { t, i18n } = useTranslation();
	useEffect(() => {
		// A model without the chosen shape or size goes back to its own defaults.
		if (!model) return;
		if (options.aspect !== 'auto' && !model.aspectRatios.includes(options.aspect)) onOptions({ aspect: 'auto' });
		if (options.resolution && !model.resolutions.some(item => item.id === options.resolution)) onOptions({ resolution: null });
	}, [model, onOptions, options.aspect, options.resolution]);
	if (!model) return null;
	const usual = model.resolutions.find(item => item.default) ?? model.resolutions[0];
	const resolution = options.resolution ?? usual?.id;
	/** Only said when a size uses more of the allowance than the usual one. */
	const more = (multiple?: number | null) => {
		const base = usual?.usage?.multiple;
		return base && multiple && multiple > base ? t('images.model.usage', { times: new Intl.NumberFormat(formatLocale(i18n.language), { maximumFractionDigits: 1 }).format(multiple / base) }) : null;
	};
	const aspectName = (value: string) => (value === 'auto' ? t('images.model.auto') : value);
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button type="button" variant="ghost" data-testid="image-model" disabled={disabled} className="h-8 gap-1 rounded-[12px] px-2 text-[13px] font-normal text-(--text-secondary)"
					aria-label={t('images.model.current', { model: model.name })}>
					{shortModelName(model.name)}{options.aspect !== 'auto' && <span className="text-muted-foreground">{options.aspect}</span>}
					<ChevronDown className="size-3.5 text-muted-foreground" />
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent side="top" align="end" className="w-64">
				<DropdownMenuLabel>{t('images.model.title')}</DropdownMenuLabel>
				<DropdownMenuRadioGroup value={model.id} onValueChange={value => onOptions({ model: value })}>
					{models.map(item => {
						const text = (
							<span className="flex min-w-0 flex-1 flex-col">
								<span className="truncate text-[13px] leading-5">{item.name}</span>
								<span className="truncate text-xs leading-4 text-muted-foreground">{item.allowed ? t(`images.model.about.${item.id.replace(/^.*-/, '')}`, { defaultValue: item.tagline ?? '' }) : t('images.model.requires', { plan: planName(item.minimumPlan) })}</span>
							</span>
						);
						return item.allowed
							? <DropdownMenuRadioItem key={item.id} value={item.id} data-model={item.id}>{text}</DropdownMenuRadioItem>
							: <DropdownMenuItem key={item.id} data-model={item.id} onSelect={onLocked}>{text}<Lock className="size-3.5 text-muted-foreground" /></DropdownMenuItem>;
					})}
				</DropdownMenuRadioGroup>
				<DropdownMenuSeparator />
				<DropdownMenuSub>
					<DropdownMenuSubTrigger><span className="flex-1">{t('images.model.aspect')}</span><span className="text-muted-foreground">{aspectName(options.aspect)}</span></DropdownMenuSubTrigger>
					<DropdownMenuSubContent className="w-36">
						<DropdownMenuRadioGroup value={options.aspect} onValueChange={aspect => onOptions({ aspect })}>
							{model.aspectRatios.map(value => <DropdownMenuRadioItem key={value} value={value}><AspectShape value={value} />{aspectName(value)}</DropdownMenuRadioItem>)}
						</DropdownMenuRadioGroup>
					</DropdownMenuSubContent>
				</DropdownMenuSub>
				{model.resolutions.length > 1 && (
					<DropdownMenuSub>
						<DropdownMenuSubTrigger><span className="flex-1">{t('images.model.resolution')}</span><span className="text-muted-foreground">{resolution}</span></DropdownMenuSubTrigger>
						<DropdownMenuSubContent className="w-48">
							<DropdownMenuRadioGroup value={resolution} onValueChange={value => onOptions({ resolution: value === usual?.id ? null : value })}>
								{model.resolutions.map(item => (
									<DropdownMenuRadioItem key={item.id} value={item.id}><span className="flex-1">{item.id}</span>{more(item.usage?.multiple) && <span className="text-xs text-muted-foreground">{more(item.usage?.multiple)}</span>}</DropdownMenuRadioItem>
								))}
							</DropdownMenuRadioGroup>
						</DropdownMenuSubContent>
					</DropdownMenuSub>
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

function AspectShape({ value }: { value: string }) {
	const [w, h] = value.split(':').map(Number), largest = Math.max(w, h) || 1;
	return (
		<span aria-hidden className="grid size-4 shrink-0 place-items-center">
			<span className={cn('block rounded-[2px] border-[1.5px] border-current text-muted-foreground', !w && 'size-3 border-dashed')} style={w ? { width: Math.max(5, 14 * w / largest), height: Math.max(5, 14 * h / largest) } : undefined} />
		</span>
	);
}
