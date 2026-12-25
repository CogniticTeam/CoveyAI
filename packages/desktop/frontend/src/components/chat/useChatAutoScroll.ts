import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type WheelEvent } from 'react';

import { useMotionSettings } from '@/hooks/useMotionSettings';

/** 允许几像素的排版/缩放误差，避免贴底状态在流式回复中反复切换。 */
const BOTTOM_THRESHOLD = 16;
/** 流式跟随的缓动时间常数（毫秒）：每帧按剩余距离的比例逼近底部，越小跟得越紧。 */
const FOLLOW_TAU_MS = 90;
/** 发送/回到底部时的滑动时长：按距离计算，限制在这个区间内，远距离也不会太慢。 */
const GLIDE_MIN_MS = 220;
const GLIDE_MAX_MS = 480;

/** 起止都平缓的缓动，峰值速度只有线性的 π/2 倍，没有开头的猛冲。 */
/**
 * “回到底部”按钮的滞后阈值：只有暂停跟随（用户主动上滑）且离底超过 SHOW 才出现，
 * 回到离底 HIDE 以内或恢复跟随就消失。跟随动画本身会略微落后于新内容，
 * 不能拿“离底多少”直接决定按钮，否则流式时按钮会反复闪现。
 */
const BUTTON_SHOW_GAP = 120;
const BUTTON_HIDE_GAP = 40;

const easeInOutSine = (t: number) => (1 - Math.cos(Math.PI * t)) / 2;

/**
 * 跟随新消息和流式回复；用户上滑阅读历史时暂停，回到底部后自动恢复。
 *
 * 是否暂停只看用户的输入（滚轮、触摸、按键、拖动滚动条）。排版引起的滚动位置变化
 * ——上方代码块收起占位、气泡替换、浏览器钳制或锚定——都不算用户上滑；早先按
 * “scrollTop 变小就暂停”判断，回答收尾时常被误判，之后的新内容就不再跟随。
 *
 * 滚动是平滑的：
 * - 流式输出时，每帧按剩余距离的比例（时间常数 FOLLOW_TAU_MS）逼近底部，内容
 *   一行行变高时视图连续滑动，不会一格一格跳；突然出现的表格、代码块也分摊到多帧。
 * - 发送新消息或点“回到底部”时，从当前位置缓入缓出滑到底部，时长随距离变化
 *   并限制在 GLIDE_MIN_MS～GLIDE_MAX_MS；途中内容继续变高时终点跟着更新。
 *   离底部超过两屏时先无动画移到离底一屏处再滑，避免远距离滑动又慢又晃。
 * - 用户一滚动就立即中断，不抢控制权。
 * - 系统“减少动态效果”或设置里关闭动效时直接定位到底部。
 */
export function useChatAutoScroll(active: boolean) {
	const { effective } = useMotionSettings();
	const instantRef = useRef(effective === 'off');
	const viewportRef = useRef<HTMLDivElement | null>(null);
	const contentRef = useRef<HTMLDivElement | null>(null);
	const followingRef = useRef(true);
	const previousTopRef = useRef(0);
	const frameRef = useRef<number | null>(null);
	/** 当前滑动：glide 为限时缓动（发送、回到底部），否则为流式跟随的比例逼近。 */
	const glideRef = useRef<{ from: number; start: number; duration: number } | null>(null);
	const lastFrameRef = useRef(0);
	/** 用户按住鼠标/触控（可能在拖滚动条）。 */
	const pointerRef = useRef(false);
	/** 是否显示“回到底部”按钮。 */
	const [detached, setDetached] = useState(false);
	const detachedRef = useRef(false);
	const updateDetached = useCallback((next: boolean) => {
		if (detachedRef.current === next) return;
		detachedRef.current = next;
		setDetached(next);
	}, []);
	/** 按当前离底距离和跟随状态更新按钮（带滞后）。 */
	const syncButton = useCallback(() => {
		const viewport = viewportRef.current;
		if (!viewport || followingRef.current) { updateDetached(false); return; }
		const gap = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
		if (gap > BUTTON_SHOW_GAP) updateDetached(true);
		else if (gap < BUTTON_HIDE_GAP) updateDetached(false);
	}, [updateDetached]);

	useLayoutEffect(() => {
		instantRef.current = effective === 'off';
	}, [effective]);

	const bottomOf = (viewport: HTMLElement) => Math.max(0, viewport.scrollHeight - viewport.clientHeight);

	const atBottom = useCallback(() => {
		const viewport = viewportRef.current;
		return !viewport || bottomOf(viewport) - viewport.scrollTop <= BOTTOM_THRESHOLD;
	}, []);

	const setTop = useCallback((viewport: HTMLElement, top: number) => {
		viewport.scrollTop = top;
		previousTopRef.current = viewport.scrollTop;
	}, []);

	const stop = useCallback(() => {
		if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
		frameRef.current = null;
		glideRef.current = null;
		lastFrameRef.current = 0;
	}, []);

	const scrollToBottom = useCallback(() => {
		const viewport = viewportRef.current;
		if (!viewport) return;
		stop();
		setTop(viewport, bottomOf(viewport));
	}, [setTop, stop]);

	/** 启动逐帧滑动（已在运行则什么都不做）。 */
	const run = useCallback(() => {
		if (frameRef.current !== null) return;
		const loop = (now: number) => {
			frameRef.current = null;
			const viewport = viewportRef.current;
			if (!viewport || !followingRef.current) { stop(); return; }
			const target = bottomOf(viewport);
			const current = viewport.scrollTop;
			const dt = lastFrameRef.current ? Math.min(64, now - lastFrameRef.current) : 16;
			lastFrameRef.current = now;
			const glide = glideRef.current;
			if (glide) {
				const t = Math.min(1, (now - glide.start) / glide.duration);
				setTop(viewport, glide.from + (target - glide.from) * easeInOutSine(t));
				if (t >= 1) glideRef.current = null;
			} else {
				const gap = target - current;
				if (Math.abs(gap) < 0.5) { setTop(viewport, target); lastFrameRef.current = 0; return; }
				setTop(viewport, current + gap * (1 - Math.exp(-dt / FOLLOW_TAU_MS)));
			}
			frameRef.current = requestAnimationFrame(loop);
		};
		frameRef.current = requestAnimationFrame(loop);
	}, [setTop, stop]);

	/** 内容变高：开始（或继续）平滑跟随。 */
	const follow = useCallback(() => {
		const viewport = viewportRef.current;
		if (!viewport || !followingRef.current) return;
		if (instantRef.current) { scrollToBottom(); return; }
		run();
	}, [run, scrollToBottom]);

	/** 发送新消息或点“回到底部”：从当前位置限时滑到底部。 */
	const resume = useCallback(() => {
		followingRef.current = true;
		updateDetached(false);
		const viewport = viewportRef.current;
		if (!viewport) return;
		if (instantRef.current) { scrollToBottom(); return; }
		stop();
		const far = 2 * viewport.clientHeight;
		if (bottomOf(viewport) - viewport.scrollTop > far) setTop(viewport, bottomOf(viewport) - viewport.clientHeight);
		const distance = bottomOf(viewport) - viewport.scrollTop;
		if (distance <= 1) { follow(); return; }
		glideRef.current = {
			from: viewport.scrollTop,
			start: performance.now(),
			duration: Math.min(GLIDE_MAX_MS, Math.max(GLIDE_MIN_MS, distance * 0.35)),
		};
		run();
	}, [follow, run, scrollToBottom, setTop, stop, updateDetached]);

	const pause = useCallback(() => {
		followingRef.current = false;
		stop();
	}, [stop]);

	const onScroll = useCallback(() => {
		const viewport = viewportRef.current;
		if (!viewport) return;
		const change = viewport.scrollTop - previousTopRef.current;
		// 只有用户拖动滚动条往上时才暂停；排版和本组件自己的滑动带来的位置变化不算。
		if (change < -1 && pointerRef.current && !atBottom()) pause();
		else if (change > 0 && atBottom()) followingRef.current = true;
		previousTopRef.current = viewport.scrollTop;
		syncButton();
	}, [atBottom, pause, syncButton]);

	const onWheel = useCallback((event: WheelEvent<HTMLDivElement>) => {
		if (event.deltaY < 0) pause();
		else if (event.deltaY > 0 && atBottom()) { followingRef.current = true; follow(); }
	}, [atBottom, follow, pause]);

	const onKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
		if (['ArrowUp', 'PageUp', 'Home'].includes(event.key)) pause();
		else if (event.key === 'End') resume();
	}, [pause, resume]);

	const onPointerDown = useCallback((event: PointerEvent<HTMLDivElement>) => {
		if (event.button === 0) pointerRef.current = true;
	}, []);

	useLayoutEffect(() => {
		if (!active) {
			followingRef.current = true;
			previousTopRef.current = 0;
			return;
		}
		const viewport = viewportRef.current;
		const content = contentRef.current;
		if (!viewport || !content) return;
		// 打开会话/历史加载完成时直接定位到底部（不做动画），然后监听正文和视口的尺寸变化。
		followingRef.current = true;
		updateDetached(false);
		scrollToBottom();
		// 暂停跟随时内容继续变长，离底距离会变大，按钮也要跟着出现。
		const observer = new ResizeObserver(() => { follow(); syncButton(); });
		observer.observe(content);
		observer.observe(viewport);
		const release = () => { pointerRef.current = false; };
		window.addEventListener('pointerup', release);
		window.addEventListener('pointercancel', release);
		return () => {
			observer.disconnect();
			window.removeEventListener('pointerup', release);
			window.removeEventListener('pointercancel', release);
			stop();
		};
	}, [active, follow, scrollToBottom, stop, syncButton, updateDetached]);

	return { viewportRef, contentRef, onScroll, onWheel, onKeyDown, onPointerDown, pause, resume, scheduleFollow: follow, detached };
}
