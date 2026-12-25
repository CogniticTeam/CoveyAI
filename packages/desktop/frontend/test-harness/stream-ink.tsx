// 无头验证用：挂载真正的 Markdown 组件，按网络突发节奏喂入模拟回答，并记录帧间隔。
// 由 scripts/test-stream-ink-ui.mjs 构建和驱动，不进入应用包。
import { cjk } from '@streamdown/cjk';
import { code } from '@streamdown/code';
import { math } from '@streamdown/math';
import { mermaid } from '@streamdown/mermaid';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Streamdown } from 'streamdown';
import 'streamdown/styles.css';

import '../src/index.css';
import '../src/styles/covey-design.css';
import { Markdown } from '@/components/markdown';
import { initializeI18n } from '@/i18n';

type Run = { text: string; burst?: number; interval?: number; legacy?: boolean; marker?: string; /** 按给定时刻到达：[毫秒, 文字]。 */ script?: Array<[number, string]> };
type Stats = { frames: number[]; heights: number[]; done: boolean; doneAt: number; start: number; fadesMax: number; moved: number; spansMax: number; drops: string[]; progress: Array<[number, number]>; streamEnd: number; fullAt: number };

const LEGACY = { animation: 'blurIn', duration: 120, stagger: 25, maxBacklogMs: 140, easing: 'cubic-bezier(0.18, 0.65, 0.24, 1)', sep: 'char' } as const;

declare global { interface Window { __run: (run: Run) => void; __stats: Stats } }

function Harness() {
	const [run, setRun] = useState<Run | null>(null);
	const [text, setText] = useState('');
	const [streaming, setStreaming] = useState(false);
	const viewport = useRef<HTMLDivElement>(null);
	const content = useRef<HTMLDivElement>(null);

	useEffect(() => { window.__run = next => { setText(''); setRun(next); }; }, []);

	useEffect(() => {
		if (!run) return;
		const stats: Stats = window.__stats = { frames: [], heights: [], done: false, doneAt: 0, start: performance.now(), fadesMax: 0, moved: 0, spansMax: 0, drops: [], progress: [], streamEnd: 0, fullAt: 0 };
		let sent = 0, timer = 0, raf = 0, last = performance.now();
		setStreaming(true);
		const burst = run.burst ?? 30;
		const send = () => {
			sent = Math.min(run.text.length, sent + 2 + Math.floor(Math.random() * burst));
			setText(run.text.slice(0, sent));
			if (sent < run.text.length) timer = window.setTimeout(send, (run.interval ?? 60) * (0.4 + Math.random()));
			else { stats.streamEnd = performance.now(); setStreaming(false); }
		};
		const timers: number[] = [];
		if (run.script) {
			let text = '';
			for (const [time, piece] of run.script) timers.push(window.setTimeout(() => { text += piece; setText(text); }, time));
			timers.push(window.setTimeout(() => { stats.streamEnd = performance.now(); setStreaming(false); }, run.script.at(-1)![0] + 30));
		} else send();
		const frame = (now: number) => {
			stats.frames.push(now - last); last = now;
			const root = content.current;
			if (root) {
				const h = root.scrollHeight, prev = stats.heights.at(-1) ?? 0;
				const tailKids = [...(root.firstElementChild?.children ?? [])].slice(-2).map(el => `${el.tagName}.${(el.className || '').toString().slice(0, 40)}:${Math.round(el.getBoundingClientRect().height)}`).join(' | ');
				if (h < prev - 2 && stats.drops.length < 6) stats.drops.push(`${prev}->${h} before[${(window as unknown as { __lastKids: string }).__lastKids}] after[${tailKids}]`);
				(window as unknown as { __lastKids: string }).__lastKids = tailKids;
				stats.heights.push(h);
				stats.progress.push([now, root.textContent?.length ?? 0]);
				if (!stats.fullAt && run.marker && root.textContent?.includes(run.marker)) stats.fullAt = now;
				const fades = root.querySelectorAll<HTMLElement>('[data-reply-fade]');
				stats.fadesMax = Math.max(stats.fadesMax, fades.length);
				for (const fade of fades) { const style = getComputedStyle(fade); if (style.filter !== 'none' || style.transform !== 'none') stats.moved++; }
				stats.spansMax = Math.max(stats.spansMax, root.querySelectorAll('span[data-sd-animate],[data-reply-fade]').length);
			}
			const vp = viewport.current;
			if (vp) vp.scrollTop = vp.scrollHeight;
			raf = requestAnimationFrame(frame);
		};
		raf = requestAnimationFrame(frame);
		return () => { clearTimeout(timer); timers.forEach(clearTimeout); cancelAnimationFrame(raf); };
	}, [run]);

	useLayoutEffect(() => {
		const stats = window.__stats;
		if (!stats || streaming || !run || text.length < run.text.length) return;
		// 文字全部显示且没有淡入标记时视为结束。
		const check = () => {
			const root = content.current;
			const shown = root?.textContent?.replace(/\s/g, '').length ?? 0;
			if (root && !root.querySelector('[data-reply-fade]') && shown > 0) { stats.done = true; stats.doneAt = performance.now(); }
			else requestAnimationFrame(check);
		};
		requestAnimationFrame(check);
	}, [streaming, text, run]);

	return (
		<div ref={viewport} id="viewport" style={{ height: '100vh', overflowY: 'auto', padding: '24px 32px', maxWidth: 760, margin: '0 auto' }}>
			<div ref={content} id="content">
				{run?.legacy
					? <Streamdown plugins={{ code, math, cjk, mermaid }} controls={false} animated={LEGACY} isAnimating={streaming} className="cn-markdown w-full min-w-0 overflow-hidden">{text}</Streamdown>
					: <Markdown key={run ? 'run' : 'idle'} animated isAnimating={streaming} opening>{text}</Markdown>}
			</div>
		</div>
	);
}

await initializeI18n();
createRoot(document.getElementById('root')!).render(<Harness />);
