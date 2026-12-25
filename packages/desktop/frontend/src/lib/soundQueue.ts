// 提示音的唯一调度入口：决定一个事件响不响、什么时候响。不碰音频，方便测试。
//
// - 合并：第一个事件到来后等 120ms，期间到的事件只留优先级最高的一个，
//   几个任务同时结束只响一声；
// - 不连响：一声响过后 2.5 秒内，同级和更低级的事件直接丢掉（SSE 重放也走这条）；
// - 不打断：更重要的事件等正在响的那声结束再响，不会切出半截音。
//   自定义音效可能很长，不等，直接淡出接管；
// - 过期作废：迟到的提示音没有意义（没有输出设备、界面卡住），不补响。

export type SoundEvent = 'reply_done' | 'need_confirm' | 'error' | 'send';

/** 需要你处理 > 出错 > 回复完成 > 发送。 */
export const SOUND_PRIORITY: Record<SoundEvent, number> = { send: 0, reply_done: 1, error: 2, need_confirm: 3 };

export const MERGE_MS = 120;
export const REPEAT_MS = 2_500;
export const GAP_MS = 80;
export const STALE_MS = 3_000;
/** 音频还没回报时长时，先按这么久算占用。 */
const LOADING_MS = 1_000;

/** 一声正在响的音。 */
export interface Voice {
	/** 剩余时长，毫秒；自定义音效不等它结束，给 Infinity。 */
	duration: number;
	stop: () => void;
	/** 响完（或被停掉）时回调一次。 */
	onEnd: (callback: () => void) => void;
}

export interface SoundQueueDeps {
	/** 开始播放；不该响或来不及响时返回 null，失败可以抛错。 */
	start: (event: SoundEvent, preview: boolean) => Promise<Voice | null>;
	now: () => number;
	/** 定时执行，返回取消函数。 */
	delay: (callback: () => void, ms: number) => () => void;
}

interface Slot {
	priority: number;
	startedAt: number;
	busyUntil: number;
	voice: Voice | null;
	ended: boolean;
}

export function createSoundQueue({ start, now, delay }: SoundQueueDeps) {
	let last: Slot | null = null;
	let pending: { event: SoundEvent; at: number } | null = null;
	let cancelTimer: (() => void) | null = null;

	const sounding = (slot: Slot) => !slot.ended && (slot.voice !== null || now() < slot.busyUntil);
	const waitFor = (slot: Slot | null) =>
		slot && !slot.ended && Number.isFinite(slot.busyUntil) ? Math.max(0, slot.busyUntil + GAP_MS - now()) : 0;

	function arm(ms: number) {
		cancelTimer?.();
		cancelTimer = delay(flush, ms);
	}

	async function begin(event: SoundEvent, preview: boolean) {
		last?.voice?.stop();
		const slot: Slot = {
			priority: preview ? Number.POSITIVE_INFINITY : SOUND_PRIORITY[event],
			startedAt: now(),
			busyUntil: now() + LOADING_MS,
			voice: null,
			ended: false,
		};
		last = slot;
		// 没响成就当没发生过，不挡后面的提示音。
		const release = () => { if (last === slot) last = null; };
		try {
			const voice = await start(event, preview);
			if (!voice) return release();
			// 加载期间已经被另一声（试听）取代。
			if (last !== slot) return voice.stop();
			slot.voice = voice;
			slot.busyUntil = now() + voice.duration;
			voice.onEnd(() => {
				slot.ended = true;
				slot.voice = null;
			});
		} catch {
			release();
		} finally {
			// 真实时长已知（或没响成），排队中的不必按估计值等。
			if (pending && last === (slot.voice ? slot : null)) arm(waitFor(last));
		}
	}

	function flush() {
		cancelTimer = null;
		if (!pending) return;
		if (now() - pending.at > STALE_MS) {
			pending = null;
			return;
		}
		const wait = waitFor(last);
		if (wait > 0) return arm(wait);
		const { event } = pending;
		pending = null;
		void begin(event, false);
	}

	return {
		/** 任务事件：排队等合并。 */
		push(event: SoundEvent) {
			const priority = SOUND_PRIORITY[event];
			if (last && priority <= last.priority && (sounding(last) || now() - last.startedAt < REPEAT_MS)) {
				// 试听结束后不再压着真正的提示音。
				if (last.priority !== Number.POSITIVE_INFINITY || sounding(last)) return;
			}
			if (pending) {
				if (priority > SOUND_PRIORITY[pending.event]) pending = { event, at: pending.at };
				return;
			}
			pending = { event, at: now() };
			arm(Math.max(MERGE_MS, waitFor(last)));
		},
		/** 设置里的试听：立刻响，打断正在响的和排队中的。 */
		preview(event: SoundEvent) {
			cancelTimer?.();
			cancelTimer = null;
			pending = null;
			void begin(event, true);
		},
	};
}
