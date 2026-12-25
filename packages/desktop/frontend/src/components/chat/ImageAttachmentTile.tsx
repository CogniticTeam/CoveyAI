import { ImageIcon, Loader2, XIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/lib/utils';

/**
 * 上传图片只显示缩略图，不显示文件名（输入框和已发送消息共用）。
 * 没有可显示的像素时（读取中，或模型不读图、只取了识别文字）显示图片图标。
 */
export function ImageAttachmentTile({
	src,
	loading = false,
	onRemove,
	className,
}: {
	src?: string;
	loading?: boolean;
	onRemove?: () => void;
	className?: string;
}) {
	const { t } = useTranslation();
	const label = t('messageBubble.image');
	return (
		<div
			data-slot="attachment"
			data-kind="image"
			data-state={loading ? 'processing' : 'done'}
			className={cn(
				'group/image-tile relative size-14 shrink-0 overflow-hidden rounded-xl border bg-muted text-muted-foreground',
				className,
			)}
		>
			{src ? (
				<img
					src={src}
					alt={label}
					className={cn('size-full object-cover transition-opacity', loading && 'opacity-60')}
					draggable={false}
				/>
			) : (
				<span className="flex size-full items-center justify-center" role="img" aria-label={label}>
					{!loading && <ImageIcon className="size-5" />}
				</span>
			)}
			{loading && (
				<span className="pointer-events-none absolute inset-0 flex items-center justify-center text-foreground">
					<Loader2 className="size-4 animate-spin" />
				</span>
			)}
			{onRemove && (
				<button
					type="button"
					onClick={onRemove}
					aria-label={t('textInput.removeImage')}
					className="absolute top-1 right-1 z-10 flex size-5 items-center justify-center rounded-full bg-black/60 text-white opacity-90 transition-opacity hover:bg-black/75 hover:opacity-100 focus-visible:opacity-100"
				>
					<XIcon className="size-3" />
				</button>
			)}
		</div>
	);
}

/** 只有真正的像素来源才能当缩略图；covey-attachment: 只是本机识别文字后的占位地址。 */
export function imageBlockSrc(source: { type: string; url?: string; data?: string; media_type: string }): string | undefined {
	if (source.type === 'base64' && source.data) return `data:${source.media_type};base64,${source.data}`;
	if (source.type === 'url' && source.url && !source.url.startsWith('covey-attachment:')) return source.url;
	return undefined;
}
