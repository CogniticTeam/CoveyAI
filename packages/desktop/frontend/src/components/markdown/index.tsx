import { cjk } from '@streamdown/cjk';
import { code } from '@streamdown/code';
import { math } from '@streamdown/math';
import { mermaid } from '@streamdown/mermaid';
import 'katex/dist/katex.min.css';
import * as React from 'react';
import { Block, parseMarkdownIntoBlocks, Streamdown, type BlockProps } from 'streamdown';

import { fadeCode, rehypeReplyFade, type Piece } from '@/components/markdown/replyFade';
import { type PacedReply, usePacedReply, usePlayReplyFades, useReplyFadeEnabled } from '@/components/markdown/useReplyFade';
import { useThreadLinks } from '@/components/project/ThreadMention';
import { useTranslation } from '@/i18n/useI18n';
import { rightToLeft } from '@/lib/direction';
import { normalizeMath, withoutPendingMath } from '@/lib/mathMarkup';
import { cn } from '@/lib/utils';

const DEFAULT_PLUGINS = { code, math, cjk, mermaid };

/** 本次解析出的各块在原文里的起点，用来把批次对应到块。 */
class BlockStarts {
	starts: number[] = [];
	set(blocks: string[], length: number) {
		// 从结尾对齐：正在写的总是最后几块。
		let start = length - blocks.reduce((sum, block) => sum + block.length, 0);
		this.starts = blocks.map(block => { const at = start; start += block.length; return at; });
	}
}
/** 已放出的文字和正在淡入的批次，供异步的代码高亮读取。 */
class CurrentReply {
	value: PacedReply = { text: '', pieces: [] };
	set(value: PacedReply) { this.value = value; }
}
const FadeContext = React.createContext<{ pieces: Piece[]; blocks: BlockStarts }>({ pieces: [], blocks: new BlockStarts() });

/** 只有还有文字在淡入的块带插件；其他块参数不变，仍被 Streamdown 的 memo 跳过，不重新解析。 */
const FadingBlock = React.memo(function FadingBlock(props: BlockProps & { fades: string }) {
	const { fades, rehypePlugins, ...rest } = props;
	const plugins = React.useMemo(
		(): BlockProps['rehypePlugins'] => fades ? [...(rehypePlugins ?? []), [rehypeReplyFade, { pieces: JSON.parse(fades) as Piece[] }]] : rehypePlugins,
		[rehypePlugins, fades],
	);
	return <Block {...rest} rehypePlugins={plugins} />;
});

function FadeAwareBlock(props: BlockProps) {
	const { pieces, blocks } = React.useContext(FadeContext);
	const start = blocks.starts[props.index] ?? 0, end = start + props.content.length;
	const own = pieces.filter(piece => piece.end > start && piece.start < end)
		.map(piece => ({ start: piece.start - start, end: piece.end - start, born: piece.born }));
	return <FadingBlock {...props} fades={own.length ? JSON.stringify(own) : ''} />;
}

function Markdown({
	className,
	plugins = DEFAULT_PLUGINS,
	controls = false,
	animated,
	isAnimating,
	opening = false,
	children,
	...props
}: React.ComponentProps<typeof Streamdown> & {
	/** 回答刚开始写：挂载时已有的第一批字也淡入。 */
	opening?: boolean;
}) {
	const { t } = useTranslation();
	const threadLinks = useThreadLinks();
	// 系统“减少动态效果”或设置里关闭动效时：文字按到达原样上屏。
	const fading = useReplyFadeEnabled(animated === true) && typeof children === 'string';
	// 公式统一写成渲染库认识的 $$；正在写的公式先不上屏，写完整再出现，不会闪出源码。
	const written = typeof children === 'string' ? children : '';
	const source = React.useMemo(() => normalizeMath(isAnimating ? withoutPendingMath(written) : written), [written, isAnimating]);
	const root = React.useRef<HTMLDivElement>(null);
	const paced = usePacedReply(source, !!isAnimating, fading, opening);
	usePlayReplyFades(root, fading && paced.pieces.length > 0);

	const [blocks] = React.useState(() => new BlockStarts());
	const parseBlocks = React.useCallback((markdown: string) => {
		const parsed = parseMarkdownIntoBlocks(markdown);
		blocks.set(parsed, markdown.length);
		return parsed;
	}, [blocks]);
	const fadeValue = React.useMemo(() => ({ pieces: paced.pieces, blocks }), [paced.pieces, blocks]);
	// 高亮是异步的，回来时要按当时的批次标记，所以经由一个可变的位置传给它。
	const [current] = React.useState(() => new CurrentReply());
	React.useLayoutEffect(() => { current.set(paced); });
	const fadingPlugins = React.useMemo(
		() => fading && plugins.code ? { ...plugins, code: fadeCode(plugins.code, () => current.value) } : plugins,
		[fading, plugins, current],
	);
	// 按节奏放出的文字可能正好停在一段公式中间。
	const shown = paced.text.length < source.length ? withoutPendingMath(paced.text) : paced.text;
	const live = !!(fading ? isAnimating || paced.text !== source || paced.pieces.length > 0 : isAnimating);
	const translations = React.useMemo(() => ({
		openExternalLink: t('markdown.openExternalLink'),
		externalLinkWarning: t('markdown.externalLinkWarning'),
		copyLink: t('markdown.copyLink'),
		copied: t('markdown.copied'),
		openLink: t('markdown.openLink'),
		close: t('markdown.close'),
	}), [t]);

	// Where Arabic or Hebrew is involved, each block runs in the direction of its own first letters (styles/rtl.css).
	const directed = rightToLeft() || (typeof children === 'string' && /[\u0590-\u08ff]/.test(children));

	return (
		<FadeContext.Provider value={fadeValue}>
			{/* display:contents 不影响排版，只用来找到正在淡入的元素。 */}
			<div ref={root} style={{ display: 'contents' }}>
			<Streamdown
				data-slot="markdown"
				dir={directed ? 'auto' : undefined}
				plugins={fadingPlugins}
				controls={controls}
				animated={false}
				isAnimating={live}
				BlockComponent={fading ? FadeAwareBlock : undefined}
				parseMarkdownIntoBlocksFn={fading ? parseBlocks : undefined}
				translations={translations}
				components={threadLinks}
				className={cn('cn-markdown w-full min-w-0 overflow-hidden', live && 'cn-markdown-live', className)}
				{...props}
			>
				{fading ? shown : typeof children === 'string' ? source : children}
			</Streamdown>
			</div>
		</FadeContext.Provider>
	);
}

export { Markdown };
