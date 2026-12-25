import { useMemo, useRef } from 'react';

import { type Piece } from '@/components/markdown/replyFade';
import { usePacedReply, usePlayReplyFades, useReplyFadeEnabled } from '@/components/markdown/useReplyFade';

const NONE: Piece[] = [];

/**
 * 纯文本版的回答淡入：与 Markdown 正文同一套节拍和曲线（见 replyFade.ts），用于工具名、
 * 命令、参数和工具输出这类不走 Markdown 的文字。只有还没完全显示的几批带标记，
 * 可放进 <pre>，保留原有的换行与等宽排版。
 *
 * @param streaming 文字还在增长（例如模型正在写工具参数）。
 * @param reveal    挂载时已有的文字也从头放出来（流式过程中一次到齐的工具输出）；
 *                  历史消息不要传，否则打开旧会话会重播。
 */
export function InkText({ text, streaming = false, reveal = false, className }: {
	text: string;
	streaming?: boolean;
	reveal?: boolean;
	className?: string;
}) {
	const enabled = useReplyFadeEnabled();
	const root = useRef<HTMLSpanElement>(null);
	const paced = usePacedReply(text, streaming, enabled, reveal);
	usePlayReplyFades(root, enabled && paced.pieces.length > 0);
	const pieces = enabled ? paced.pieces : NONE;
	const shown = enabled ? paced.text : text;
	const settled = pieces[0]?.start ?? shown.length;
	const parts = useMemo(() => pieces.map(piece => (
		<span key={piece.start} data-reply-fade={piece.born.toFixed(1)}>{shown.slice(piece.start, piece.end)}</span>
	)), [pieces, shown]);
	return <span ref={root} className={className}>{shown.slice(0, settled)}{parts}</span>;
}
