import { Pencil, X } from 'lucide-react';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { SecretRevealButton } from './SecretReveal';
import { VoiceRecorder } from './VoiceRecorder';
import { Button } from '@/components/ui/button';
import { useSecretDraft } from '@/hooks/useSecretDraft';
import { useTranslation } from '@/i18n/useI18n';
import { cn } from '@/lib/utils';

export interface ChoiceOption {
	label: ReactNode;
	description?: ReactNode;
}

/**
 * 问题卡与权限确认卡共用的外壳：标题行（图标 + 标题 + 关闭）、问题文字、
 * 编号选项、底部「或自行撰写回复」输入行（麦克风 / 跳过 / 发送）。
 *
 * 键盘：数字键直接选对应选项；↑↓ 移动高亮；Enter 发送（输入了文字或已选中时），
 * 否则选中高亮项；Esc 关闭。焦点在卡片外的输入框（例如主输入框）时不接管按键，
 * 避免在别处打字时误选；有弹窗打开时也不接管。
 *
 * `still` 时卡片内没有任何过渡（权限确认卡用）。
 */
export function ChoiceCard({
	icon,
	title,
	headerExtra,
	question,
	children,
	options,
	chosen,
	onPick,
	reply,
	onReplyChange,
	replyPlaceholder,
	replyMaxLength = 500,
	onSend,
	canSend,
	onSkip,
	onClose,
	closeLabel,
	sendLabel,
	busy = false,
	keyboard = true,
	still = false,
	dataAttr,
}: {
	icon: ReactNode;
	title: ReactNode;
	headerExtra?: ReactNode;
	question: ReactNode;
	children?: ReactNode;
	options: ChoiceOption[];
	/** 已选中的选项下标（多选可多个）。 */
	chosen: number[];
	onPick: (index: number) => void;
	reply: string;
	onReplyChange: (text: string) => void;
	replyPlaceholder: string;
	replyMaxLength?: number;
	onSend: () => void;
	canSend: boolean;
	onSkip?: () => void;
	onClose: () => void;
	closeLabel: string;
	sendLabel?: string;
	busy?: boolean;
	keyboard?: boolean;
	still?: boolean;
	dataAttr?: Record<string, string>;
}) {
	const { t } = useTranslation();
	const rootRef = useRef<HTMLDivElement | null>(null);
	const inputRef = useRef<HTMLInputElement | null>(null);
	const [cursor, setCursor] = useState<number | null>(null);
	const [voiceBusy, setVoiceBusy] = useState(false);
	const draft = useSecretDraft({ value: reply, setValue: (text) => onReplyChange(text.slice(0, replyMaxLength)), ref: inputRef });

	// 最新的回调放进 ref，键盘监听只注册一次，不随每次输入重绑。
	const live = useRef({ onPick, onSend, onClose, canSend, busy, cursor, count: options.length, keyboard });
	useLayoutEffect(() => {
		live.current = { onPick, onSend, onClose, canSend, busy, cursor, count: options.length, keyboard };
	});

	// 卡片出现时把焦点移到卡片上，数字键和 Enter 立即可用；
	// 用户正在别的输入框里打字（已有内容）时不抢焦点。
	useEffect(() => {
		if (!keyboard) return;
		const active = document.activeElement as HTMLElement | null;
		const typing = active && isEditable(active) && 'value' in active && String((active as HTMLInputElement).value).length > 0;
		if (!typing) rootRef.current?.focus({ preventScroll: true });
	}, [keyboard]);

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			const s = live.current;
			if (!s.keyboard || e.defaultPrevented || e.isComposing) return;
			if (document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]')) return;
			const target = e.target as HTMLElement | null;
			const inCard = !!target && !!rootRef.current?.contains(target);
			const editable = !!target && isEditable(target);
			if (editable && !inCard) return;
			if (e.key === 'Escape') {
				e.preventDefault();
				if (!s.busy) s.onClose();
				return;
			}
			if (s.busy) return;
			if (editable) {
				if (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
					e.preventDefault();
					if (s.canSend) s.onSend();
				}
				return;
			}
			if (e.metaKey || e.ctrlKey || e.altKey) return;
			if (/^[1-9]$/.test(e.key)) {
				const index = Number(e.key) - 1;
				if (index < s.count) {
					e.preventDefault();
					setCursor(index);
					s.onPick(index);
				}
				return;
			}
			switch (e.key) {
				case 'ArrowUp':
				case 'ArrowDown': {
					if (!s.count) return;
					e.preventDefault();
					const step = e.key === 'ArrowUp' ? -1 : 1;
					setCursor((c) => (c === null ? (step > 0 ? 0 : s.count - 1) : (c + step + s.count) % s.count));
					break;
				}
				case 'Enter': {
					// 焦点在按钮上时交给按钮自己的 Enter（点击）。
					if (target?.tagName === 'BUTTON' && target !== rootRef.current) return;
					e.preventDefault();
					if (s.canSend) s.onSend();
					else if (s.cursor !== null) s.onPick(s.cursor);
					break;
				}
			}
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	}, []);

	const instant = still ? 'transition-none' : '';

	return (
		<div
			ref={rootRef}
			tabIndex={-1}
			{...dataAttr}
			className={cn(
				'w-full overflow-hidden rounded-[22px] bg-card px-5 pt-4 pb-3 text-sm text-foreground shadow-[0_1px_2px_rgb(0_0_0/0.04)] ring ring-border outline-none',
				// 权限确认卡：卡内所有元素（含麦克风等共用按钮）都不做过渡。
				still && '[&_*]:transition-none! [&_*]:animate-none!',
			)}
		>
			<div className="flex items-center gap-2.5">
				<span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground [&_svg]:size-[18px]">{icon}</span>
				<div className="min-w-0 flex-1 truncate text-[14px] text-muted-foreground">{title}</div>
				{headerExtra}
				<Button
					type="button"
					variant="ghost"
					size="icon-sm"
					className={cn('-me-1.5 text-muted-foreground', instant)}
					onClick={onClose}
					disabled={busy}
					aria-label={closeLabel}
					title={closeLabel}
				>
					<X />
				</Button>
			</div>

			<div className="mt-2.5 text-[15px] leading-6 break-words whitespace-pre-wrap">{question}</div>

			{children && <div className="mt-2.5">{children}</div>}

			{options.length > 0 && (
				<div className="-mx-2 mt-2 flex flex-col" role="listbox" aria-multiselectable={undefined}>
					{options.map((opt, i) => {
						const selected = chosen.includes(i);
						return (
							<button
								key={i}
								type="button"
								role="option"
								aria-selected={selected}
								data-choice-option={i + 1}
								disabled={busy}
								onMouseEnter={() => setCursor(i)}
								onFocus={() => setCursor(i)}
								onClick={() => onPick(i)}
								className={cn(
									'flex w-full items-start gap-3 rounded-xl px-2 py-1.5 text-start outline-none disabled:cursor-default',
									still ? 'transition-none' : 'transition-colors duration-100',
									cursor === i && !busy && 'bg-accent',
								)}
							>
								<span
									className={cn(
										'mt-px flex size-6 shrink-0 items-center justify-center rounded-md border text-[12px] tabular-nums',
										still ? 'transition-none' : 'transition-colors duration-100',
										selected
											? 'border-foreground bg-foreground text-background'
											: 'border-border text-muted-foreground',
									)}
								>
									{i + 1}
								</span>
								<span className="min-w-0 flex-1 py-0.5 leading-5">
									<span className="break-words">{opt.label}</span>
									{opt.description && (
										<span className="mt-0.5 block text-[13px] leading-5 text-muted-foreground break-words">
											{opt.description}
										</span>
									)}
								</span>
							</button>
						);
					})}
				</div>
			)}

			<div className="mt-2 flex items-center gap-2" {...draft.scopeProps}>
				<Pencil className="size-4 shrink-0 text-muted-foreground" aria-hidden />
				<input
					ref={inputRef}
					value={draft.display}
					disabled={busy || voiceBusy}
					{...draft.fieldProps}
					onKeyDown={draft.handleUndo}
					maxLength={replyMaxLength}
					placeholder={replyPlaceholder}
					aria-label={replyPlaceholder}
					data-choice-reply
					className="h-9 min-w-0 flex-1 bg-transparent text-[14px] outline-none placeholder:text-muted-foreground/80"
				/>
				{draft.count > 0 && <SecretRevealButton revealed={draft.revealed} onToggle={draft.toggle} />}
				<VoiceRecorder
					className="rounded-full"
					disabled={busy}
					pushToTalk={false}
					onBusyChange={setVoiceBusy}
					onTranscript={(text) => {
						onReplyChange(`${reply.trim() ? `${reply} ` : ''}${text}`.slice(0, replyMaxLength));
						inputRef.current?.focus();
					}}
				/>
				{onSkip && (
					<Button
						type="button"
						variant="outline"
						className={cn('h-8 rounded-full px-3.5', instant)}
						disabled={busy}
						onClick={onSkip}
						data-choice-skip
					>
						{t('questionCard.skip')}
					</Button>
				)}
				<Button
					type="button"
					className={cn(
						'h-8 rounded-full bg-foreground px-3.5 text-background hover:bg-foreground/85 disabled:bg-muted-foreground/40 disabled:opacity-100',
						instant,
					)}
					disabled={busy || !canSend}
					onClick={onSend}
					data-choice-send
				>
					{sendLabel ?? t('questionCard.send')}
				</Button>
			</div>
		</div>
	);
}

function isEditable(el: HTMLElement) {
	return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable;
}
