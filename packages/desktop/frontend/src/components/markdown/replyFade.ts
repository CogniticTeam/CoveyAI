import type { Element, ElementContent, Root, Text } from 'hast';
import type { CodeHighlighterPlugin } from 'streamdown';

type HighlightResult = NonNullable<ReturnType<CodeHighlighterPlugin['highlight']>>;

/**
 * 回答文字的输出动画。数值由用户给的参考录屏逐帧量出，与 iOS 的
 * `ios/Covey/ReplyInk.swift`（ReplyFade）相同，改动时两边一起改。
 *
 * 已到达的文字约每 70 毫秒放出一批，一放出就是最终排版，之后只有不透明度从 0 到 1；
 * 没有模糊、位移和光标。
 */
export const REPLY_FADE = {
	/** 两批文字的间隔（毫秒）。 */
	tick: 70,
	/** 一批文字从看不见到完全显示的时长与曲线。 */
	duration: 450,
	curve: [0.2, 0.6, 0.4, 1],
	/** 新的一行（列表项、代码块、表格行、引用）在文字曲线之外，自己还有一段淡入。 */
	rowDelay: 50,
	rowDuration: 180,
	rowCurve: [0.42, 0, 0.58, 1],
	/** 列表的圆点或序号晚一批出现，也更慢。 */
	markerDelay: 75,
	markerDuration: 280,
	markerCurve: [0, 0, 0.58, 1],
	/** 不超过这么多字就一次放完；积压更多时每批放出其中一份，回答结束后每份更大。 */
	pieceLimit: 32,
	liveShare: 6,
	endShare: 3,
	/** 一次到达超过这么多字，不是模型在写，而是在补上错过的内容：直接显示。 */
	catchUp: 600,
	/** 画面停了这么久（窗口在后台）：期间到达的内容直接显示。 */
	standstill: 800,
} as const;

type Curve = readonly [number, number, number, number];

function bezier([x1, y1, x2, y2]: Curve) {
	const at = (s: number, a: number, b: number) => 3 * (1 - s) ** 2 * s * a + 3 * (1 - s) * s * s * b + s ** 3;
	return (progress: number) => {
		if (progress <= 0) return 0;
		if (progress >= 1) return 1;
		let low = 0, high = 1;
		for (let i = 0; i < 18; i++) {
			const middle = (low + high) / 2;
			if (at(middle, x1, x2) < progress) low = middle; else high = middle;
		}
		return at((low + high) / 2, y1, y2);
	};
}

const css = (curve: Curve) => `cubic-bezier(${curve.join(', ')})`;
const textCurve = bezier(REPLY_FADE.curve);
const rowCurve = bezier(REPLY_FADE.rowCurve);
const markerCurve = bezier(REPLY_FADE.markerCurve);

/** 把任意曲线采样成 CSS linear()，交给浏览器播放。 */
function sampled(duration: number, value: (ms: number) => number) {
	const steps = 30;
	return `linear(${Array.from({ length: steps + 1 }, (_, i) => value((duration * i) / steps).toFixed(4)).join(', ')})`;
}

/** 新行里的文字：行的淡入乘以文字自己的淡入。age 是这批文字放出时该行已经出现了多久。 */
const inRowEasing = new Map<number, string>();
function rowTextEasing(age: number) {
	const key = Math.round(age / 10) * 10;
	let easing = inRowEasing.get(key);
	if (!easing) {
		easing = sampled(REPLY_FADE.duration, ms => textCurve(ms / REPLY_FADE.duration) * rowCurve((ms + key - REPLY_FADE.rowDelay) / REPLY_FADE.rowDuration));
		inRowEasing.set(key, easing);
	}
	return easing;
}

const MARKER_MS = REPLY_FADE.markerDelay + REPLY_FADE.duration;
const markerEasing = sampled(MARKER_MS, ms => markerCurve((ms - REPLY_FADE.markerDelay) / REPLY_FADE.markerDuration) * textCurve((ms - REPLY_FADE.markerDelay) / REPLY_FADE.duration));

/** 一批还没完全显示的文字：在原文里的起止位置，和放出的时刻（performance.now()）。 */
export interface Piece { start: number; end: number; born: number }

/** 不切断代理对、组合 emoji、英文单词和数字。 */
function cutAt(text: string, index: number) {
	if (index >= text.length) return text.length;
	const joins = (code: number) => (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
	let end = index;
	const limit = Math.min(text.length, index + 24);
	while (end < limit) {
		const next = text.charCodeAt(end), previous = text.charCodeAt(end - 1);
		const glued = (next >= 0xdc00 && next <= 0xdfff) || next === 0x200d || next === 0xfe0f || previous === 0x200d;
		if (!glued && !(joins(next) && joins(previous))) break;
		end++;
	}
	return end;
}

/**
 * 行首的标记（“-”“##”“1.”、表头）还没跟上内容时先不放出，否则会先显示成普通文字，
 * 下一批到了再变成列表、标题或表格。
 */
function holdUnfinishedMark(text: string, end: number) {
	const start = text.lastIndexOf('\n', end - 1) + 1;
	const line = text.slice(start, end);
	if (line.trim() && /^\s*(?:[-*+>]|#{1,6}|\d{1,3}[.)]?)?\s*(?:\*{1,3}|_{1,3}|`{1,2}|~{1,2})?\s*$/.test(line)) return start;
	if (!/^\s*\|/.test(line) && line !== '') return end;
	// 表头要等到第二行（|---|）写完才认得出是表格。
	let head = line === '' ? text.lastIndexOf('\n', start - 2) + 1 : start;
	if (!/^\s*\|/.test(text.slice(head, end))) return end;
	const above = text.lastIndexOf('\n', head - 2) + 1;
	if (head > 0 && /^\s*\|/.test(text.slice(above, head)) && /^[\s|:-]+$/.test(text.slice(head, end))) head = above;
	const rows = text.slice(head, end).split('\n');
	const earlier = text.slice(text.lastIndexOf('\n', head - 2) + 1, head);
	if (head > 0 && /^\s*\|/.test(earlier)) return end;
	return rows.length > 1 && /\|\s*$/.test(rows[1]) && /^[\s|:-]{5,}$/.test(rows[1]) ? end : head;
}

/** 下一批放到哪里；还不该放时返回 shown。 */
export function nextCut(text: string, shown: number, live: boolean) {
	const backlog = text.length - shown;
	const size = Math.max(REPLY_FADE.pieceLimit, Math.ceil(backlog / (live ? REPLY_FADE.liveShare : REPLY_FADE.endShare)));
	for (let next = shown + size; ; next += REPLY_FADE.pieceLimit) {
		const end = next >= text.length ? text.length : cutAt(text, next);
		if (end === text.length && !live) return end;
		const held = holdUnfinishedMark(text, end);
		// 标记后面的文字已经到了：多放一些，把整个开头带上。
		if (held > shown || end === text.length) return Math.max(shown, held);
	}
}

const attrs = (piece: Piece, row?: Piece) => {
	const age = row ? piece.born - row.born : Infinity;
	return `${piece.born.toFixed(1)}${age < REPLY_FADE.rowDelay + REPLY_FADE.rowDuration ? ` ${age.toFixed(0)}` : ''}`;
};

/** 自己整体淡入的行内元素（底色、公式要和文字一起出现）。 */
const isWhole = (node: Element) => node.tagName === 'code' || node.tagName === 'img' || (Array.isArray(node.properties?.className) && node.properties.className.some(name => String(name).startsWith('katex')));
const BOXES = new Set(['blockquote', 'hr', 'table', 'tr']);

/**
 * rehype 插件：给落在 pieces 里的文字包一层 span，写明是哪一批（data-reply-fade）；
 * 新出现的列表项、引用、表格行等标上 data-reply-row。动画由 playReplyFades 播放。
 * pieces 的位置相对于本块原文。
 *
 * 写成 [rehypeReplyFade, { pieces }] 使用：Streamdown 按插件名和参数缓存处理器，
 * 用闭包带参数会一直拿到第一次的那个。
 */
export function rehypeReplyFade({ pieces }: { pieces: Piece[] }) {
	return (tree: Root) => {
		if (!pieces.length) return;
		const at = (offset: number) => pieces.find(piece => offset >= piece.start && offset < piece.end);
		let cursor = 0;
		const walk = (parent: Element | Root, row?: Piece) => {
			const children: ElementContent[] = [];
			for (const child of parent.children as ElementContent[]) {
				if (child.type === 'text') { children.push(...split(child, row)); continue; }
				if (child.type === 'element') {
					const start = child.position?.start.offset ?? cursor;
					const end = child.position?.end.offset ?? start;
					const piece = at(start);
					if (child.tagName === 'pre') {
						const code = child.children.find((node): node is Element => node.type === 'element');
						if (piece && code) code.properties = { ...code.properties, dataReplyRow: `box ${piece.born.toFixed(1)}` };
						cursor = end;
					} else if (isWhole(child)) {
						if (piece) child.properties = { ...child.properties, dataReplyFade: attrs(piece, row) };
						cursor = Math.max(cursor, end);
					} else {
						if (piece && (child.tagName === 'li' || BOXES.has(child.tagName))) {
							child.properties = { ...child.properties, dataReplyRow: `${child.tagName === 'li' ? 'item' : 'box'} ${piece.born.toFixed(1)}` };
						}
						walk(child, child.tagName === 'li' ? piece : row);
					}
				}
				children.push(child);
			}
			parent.children = children as never;
		};
		const split = (node: Text, row?: Piece): ElementContent[] => {
			const start = node.position?.start.offset ?? cursor;
			const text = node.value;
			cursor = Math.max(cursor, node.position?.end.offset ?? start + text.length);
			const result: ElementContent[] = [];
			let from = 0;
			for (const piece of pieces) {
				const a = Math.max(from, piece.start - start), b = Math.min(text.length, piece.end - start);
				if (b <= a) continue;
				if (a > from) result.push({ type: 'text', value: text.slice(from, a) });
				const value = text.slice(a, b);
				result.push(value.trim() ? { type: 'element', tagName: 'span', properties: { dataReplyFade: attrs(piece, row) }, children: [{ type: 'text', value }] } : { type: 'text', value });
				from = b;
			}
			if (from === 0) return [node];
			if (from < text.length) result.push({ type: 'text', value: text.slice(from) });
			return result;
		};
		walk(tree);
	};
}

/**
 * 代码由高亮组件按 token 画出，rehype 插不进去：在高亮结果里按批次把 token 切开并标上批次。
 * 只切正在写的几行，其余 token 原样交回。
 */
export function fadeCode(plugin: CodeHighlighterPlugin, current: () => { text: string; pieces: Piece[] }): CodeHighlighterPlugin {
	const mark = (code: string, result: HighlightResult): HighlightResult => {
		const { text, pieces } = current();
		if (!pieces.length || !code) return result;
		let start = text.lastIndexOf(code);
		// 列表里缩进的代码在原文中对不上，按结尾对齐。
		if (start < 0) start = text.trimEnd().length - code.length;
		if (start + code.length <= pieces[0].start) return result;
		let offset = start, changed = false;
		const tokens = result.tokens.map(line => {
			const next: typeof line = [];
			for (const token of line) {
				const end = offset + token.content.length;
				let from = offset;
				for (const piece of pieces) {
					const a = Math.max(from, piece.start), b = Math.min(end, piece.end);
					if (b <= a) continue;
					changed = true;
					if (a > from) next.push({ ...token, content: token.content.slice(from - offset, a - offset) });
					next.push({ ...token, content: token.content.slice(a - offset, b - offset), htmlAttrs: { ...token.htmlAttrs, 'data-reply-fade': attrs(piece) } });
					from = b;
				}
				if (from === offset) next.push(token);
				else if (from < end) next.push({ ...token, content: token.content.slice(from - offset) });
				offset = end;
			}
			offset += 1;
			return next;
		});
		return changed ? { ...result, tokens } : result;
	};
	return {
		...plugin,
		highlight(options, callback) {
			const result = plugin.highlight(options, callback && (value => callback(mark(options.code, value))));
			return result && mark(options.code, result);
		},
	};
}

/** 元素正在播放哪一批的动画。React 复用元素时批次会变，需要换成新的。 */
const playing = new WeakMap<globalThis.Element, { key: string; animation: Animation }>();

function play(element: globalThis.Element, key: string, born: number, keyframes: Keyframe[], options: KeyframeAnimationOptions) {
	const current = playing.get(element);
	if (current?.key === key) return;
	current?.animation.cancel();
	const animation = element.animate(keyframes, { fill: 'backwards', ...options });
	animation.currentTime = Math.max(0, performance.now() - born);
	// 放完就去掉标记：代码的高亮结果会一直留着，不能让标记跟着越积越多。
	animation.onfinish = () => { for (const name of ['data-reply-fade', 'data-reply-row']) if (element.getAttribute(name) === key) element.removeAttribute(name); };
	playing.set(element, { key, animation });
}

/** 按标记播放还没播放的淡入；已经放出一会儿的从对应的进度接着播。交给浏览器合成，不需要每帧更新页面。 */
export function playReplyFades(root: ParentNode) {
	for (const element of root.querySelectorAll('[data-reply-fade]')) {
		const key = element.getAttribute('data-reply-fade')!;
		const [born, age] = key.split(' ').map(Number);
		play(element, key, born, [{ opacity: 0 }, { opacity: 1 }], { duration: REPLY_FADE.duration, easing: age === undefined ? css(REPLY_FADE.curve) : rowTextEasing(age) });
	}
	for (const element of root.querySelectorAll('[data-reply-row]')) {
		const key = element.getAttribute('data-reply-row')!;
		const [kind, time] = key.split(' ');
		if (kind === 'item') {
			// 圆点只能改颜色，不能改不透明度。
			play(element, key, Number(time), [{ color: 'transparent' }, {}], { duration: MARKER_MS, easing: markerEasing, pseudoElement: '::marker' });
		} else {
			const box = element.tagName === 'TABLE' ? element.closest('[data-streamdown="table-wrapper"]') ?? element : element;
			play(box, key, Number(time), [{ opacity: 0 }, { opacity: 1 }], { duration: REPLY_FADE.rowDuration, delay: REPLY_FADE.rowDelay, easing: css(REPLY_FADE.rowCurve) });
		}
	}
}
