import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { nextCut, playReplyFades, REPLY_FADE, type Piece } from '@/components/markdown/replyFade';
import { useMotionSettings } from '@/hooks/useMotionSettings';

/** 回答的淡入是否开启：设置里的“回复流动效果”打开，且系统没有要求减少动态效果。 */
export function useReplyFadeEnabled(animated = true) {
	const { effective, streamEnabled } = useMotionSettings();
	return animated && effective !== 'off' && streamEnabled;
}

export interface PacedReply {
	text: string;
	/** 还没完全显示的几批，从旧到新。 */
	pieces: Piece[];
}

const NONE: Piece[] = [];

/**
 * 把一阵一阵到达的文字按固定节拍分批放出（见 replyFade.ts）。每一批只更新一次页面，
 * 淡入本身由浏览器播放，所以长回答也只是每 70 毫秒重排一次最后一块。
 *
 * @param reveal 挂载时已有的文字也从头放出（新回答的第一批、一次到齐的工具输出）；
 *               历史消息和切回会话不要传，否则会重播。
 */
export function usePacedReply(target: string, streaming: boolean, enabled: boolean, reveal = false): PacedReply {
	const start = reveal && enabled ? 0 : target.length;
	const [state, setState] = useState<PacedReply>(() => ({ text: target.slice(0, start), pieces: NONE }));
	const refs = useRef({ target, streaming, shown: start, pieces: NONE, next: 0, last: 0, timer: 0, frame: 0, settling: false });

	useLayoutEffect(() => {
		const now = refs.current;
		const arrived = target.length - now.target.length;
		const replaced = !target.startsWith(now.target.slice(0, Math.min(now.shown, 64)));
		now.streaming = streaming;
		now.target = target;
		if (!enabled || replaced || target.length < now.shown || arrived > REPLY_FADE.catchUp) {
			// 换了内容、关掉动画或补上错过的一大段：直接显示，不从旧位置续播。
			now.shown = target.length;
			now.pieces = NONE;
			setState(prev => prev.text === target && !prev.pieces.length ? prev : { text: target, pieces: NONE });
		}
	}, [target, streaming, enabled]);

	useEffect(() => {
		if (!enabled) return;
		const now = refs.current;
		if (now.frame) return;
		// 正在等最后一批显示完时又有新文字到达：不等了，按节拍放出。
		if (now.timer) {
			if (!now.settling || now.shown >= now.target.length) return;
			window.clearTimeout(now.timer);
			now.timer = 0;
		}
		if (now.shown >= now.target.length && !now.pieces.length) return;

		const wait = (ms: number) => {
			// 快到点时交给下一帧，让每一批正好落在画面刷新上。
			if (ms > 20) now.timer = window.setTimeout(() => { now.timer = 0; now.frame = requestAnimationFrame(step); }, ms - 12);
			else now.frame = requestAnimationFrame(step);
		};
		const step = () => {
			now.frame = 0;
			const time = performance.now();
			const full = now.target;
			const alive = now.pieces.filter(piece => time - piece.born < REPLY_FADE.duration + REPLY_FADE.markerDelay);
			const stood = now.last > 0 && time - now.last > REPLY_FADE.standstill && now.shown < full.length;
			now.last = time;
			if (stood) {
				now.shown = full.length;
				now.pieces = NONE;
				setState({ text: full, pieces: NONE });
			} else if (now.shown < full.length && time >= now.next - 4) {
				const end = nextCut(full, now.shown, now.streaming);
				if (end > now.shown) {
					now.next = time - now.next < REPLY_FADE.tick / 2 ? now.next + REPLY_FADE.tick : time + REPLY_FADE.tick;
					now.pieces = [...alive, { start: now.shown, end, born: time }];
					now.shown = end;
					setState({ text: end === full.length ? full : full.slice(0, end), pieces: now.pieces });
				} else if (!alive.length && now.pieces.length) {
					now.pieces = NONE;
					setState(prev => ({ ...prev, pieces: NONE }));
				}
			} else if (!alive.length && now.pieces.length) {
				// 最后一批显示完：去掉标记，恢复成普通文字。
				now.pieces = NONE;
				setState(prev => ({ ...prev, pieces: NONE }));
			}
			now.settling = now.shown >= full.length;
			if (!now.settling) wait(Math.max(0, now.next - time));
			else if (now.pieces.length) wait(REPLY_FADE.duration + REPLY_FADE.markerDelay - (time - now.pieces.at(-1)!.born));
			else now.last = 0;
		};
		now.settling = false;
		// 上一批之后已经停下来等过网络，不算画面停住。
		now.last = 0;
		wait(Math.max(0, now.next - performance.now()));
	});

	useEffect(() => {
		const now = refs.current;
		return () => {
			if (now.timer) window.clearTimeout(now.timer);
			if (now.frame) cancelAnimationFrame(now.frame);
			now.timer = 0;
			now.frame = 0;
		};
	}, []);

	return state;
}

/** 有新标记的元素出现时，在这一帧画出来之前播放它的淡入（代码高亮等异步更新也在内）。 */
export function usePlayReplyFades(root: React.RefObject<HTMLElement | null>, live: boolean) {
	useLayoutEffect(() => {
		const element = root.current;
		if (!live || !element) return;
		playReplyFades(element);
		const observer = new MutationObserver(() => playReplyFades(element));
		observer.observe(element, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-reply-fade', 'data-reply-row'] });
		return () => observer.disconnect();
	}, [live, root]);
}

/** 已经从头放过的文字块。切走再切回来时不重播。 */
const opened = new Set<string>();

/** 这个文字块是不是刚开始写：是的话第一批字也要淡入。 */
export function useReplyOpening(id: string | undefined, createdAt: string | undefined, writing: boolean) {
	const [opening] = useState(() => {
		const time = createdAt ? Date.parse(createdAt) : NaN;
		const key = `${id ?? ''}|${createdAt ?? ''}`;
		return writing && Date.now() - time < 5_000 && !opened.has(key);
	});
	useEffect(() => {
		if (!opening) return;
		if (opened.size > 500) opened.clear();
		opened.add(`${id ?? ''}|${createdAt ?? ''}`);
	}, [opening, id, createdAt]);
	return opening;
}
