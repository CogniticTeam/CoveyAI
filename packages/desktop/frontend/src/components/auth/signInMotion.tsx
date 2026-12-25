/**
 * Motion for the sign-in screens. One table of times, one curve, one order:
 * the old content goes first, the card then settles to its new size while the new content arrives.
 *
 * Nothing here delays the interface. New content is in place and usable from its first frame; what leaves is
 * only a picture of itself (an inert copy) that fades out. An interrupted change continues from where it was.
 *
 * The same file is used by Desktop (packages/desktop/frontend/src/components/auth) and by the web chat
 * (website/tochat/src). Keep both copies identical.
 */
import { Component, createRef, useLayoutEffect, useRef, type ReactNode } from 'react';

export type MotionLevel = 'off' | 'gentle' | 'standard' | 'fast';

/** Sets off gently and settles slowly, so a resizing card never lurches on its first frame. */
const EASE = 'cubic-bezier(.32,.72,0,1)';
const TIME = { leave: 120, wait: 60, arrive: 260, card: 380, enter: 440, stagger: 28, page: 240 };
/** Small answers often come back at once; the card waits this long before making room for a busy state. */
const BUSY_PATIENCE = 140;
const SPEED = { off: 0, fast: 0.7, standard: 1, gentle: 1.25 };
const DISTANCE = { off: 0, fast: 8, standard: 12, gentle: 6 };
const LOADER = '#root .startup-loading-surface';

export const motionLevel = (settings: { effective: MotionLevel; pageEnabled: boolean }): MotionLevel => settings.pageEnabled ? settings.effective : 'off';

// ---- Copies of what is leaving ----

/** An inert copy of `node` as it looks now. Call `start` once the copy is in the page. */
function picture(node: HTMLElement) {
	const copy = node.cloneNode(true) as HTMLElement;
	const from = [node, ...node.querySelectorAll<HTMLElement>('*')], to = [copy, ...copy.querySelectorAll<HTMLElement>('*')];
	const loops: { target: Element; time: CSSNumberish | null }[] = [];
	for (const animation of node.getAnimations({ subtree: true })) {
		const effect = animation.effect as KeyframeEffect | null;
		const target = effect?.pseudoElement ? undefined : to[from.indexOf(effect?.target as HTMLElement)];
		if (!target || !effect) continue;
		if (effect.getTiming().iterations === Infinity) { target.dataset.pictureLoop = ''; loops.push({ target, time: animation.currentTime }); continue; }
		const style = getComputedStyle(effect.target as Element);
		target.style.opacity = style.opacity;
		target.style.transform = style.transform;
		target.style.strokeDashoffset = style.strokeDashoffset;
	}
	from.forEach((source, index) => {
		const target = to[index];
		for (const name of ['id', 'name', 'autocomplete', 'data-testid', 'data-auth-step', 'autofocus']) target.removeAttribute(name);
		if (!(source instanceof HTMLInputElement) || !(target instanceof HTMLInputElement) || source.type === 'file') return;
		// The dots of a password are part of the picture, the password is not.
		target.removeAttribute('value');
		target.value = source.type === 'password' ? '•'.repeat(source.value.length) : source.value;
	});
	copy.inert = true;
	copy.setAttribute('aria-hidden', 'true');
	copy.dataset.picture = '';
	copy.style.pointerEvents = 'none';
	return { copy, start: () => { for (const { target, time } of loops) for (const animation of target.getAnimations()) animation.currentTime = time; } };
}

function fadeAway(element: HTMLElement, duration: number, shift = 0) {
	const done = () => element.remove();
	const animation = element.animate([{ opacity: getComputedStyle(element).opacity, transform: 'none' }, { opacity: 0, transform: `translateX(${shift}px)` }], { duration, easing: 'ease-out', fill: 'forwards' });
	animation.onfinish = animation.oncancel = done;
	window.setTimeout(done, duration + 500); // A hidden window may never report the end.
}

/** On removal, leaves a picture behind in the same place that fades out. */
export function useLeavingPicture<T extends HTMLElement>(level: MotionLevel) {
	const ref = useRef<T>(null), current = useRef(level);
	useLayoutEffect(() => { current.current = level; }, [level]);
	useLayoutEffect(() => {
		const node = ref.current;
		return () => {
			const parent = node?.parentElement;
			if (!node || !parent || current.current === 'off') return;
			const { copy, start } = picture(node);
			Object.assign(copy.style, { position: 'absolute', inset: 'auto', margin: '0', left: `${node.offsetLeft}px`, top: `${node.offsetTop}px`, width: `${node.offsetWidth}px` });
			queueMicrotask(() => {
				if (node.isConnected || !parent.isConnected) return;
				parent.append(copy);
				start();
				fadeAway(copy, TIME.leave * SPEED[current.current]);
			});
		};
	}, []);
	return ref;
}

// ---- Whole screens: checking, sign-in, success, offline ----

let covering = false;

/**
 * One full screen of the gate. When it is replaced, its picture stays on top and fades out. If the next screen is
 * only the loading mark, the picture waits up to `patience` for the real one, so short waits never flash.
 */
export function GateScreen({ level, patience = 0, appear = false, className, children }: { level: MotionLevel; patience?: number; appear?: boolean; className?: string; children: ReactNode }) {
	const ref = useRef<HTMLDivElement>(null), current = useRef(level);
	useLayoutEffect(() => { current.current = level; }, [level]);
	useLayoutEffect(() => {
		const node = ref.current, gate = node?.parentElement;
		if (!node || !gate) return;
		if (appear && current.current !== 'off') node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: TIME.page * SPEED[current.current], easing: 'ease-out' });
		return () => {
			if (current.current === 'off') return;
			const { copy, start } = picture(node), page = gate.cloneNode(false) as HTMLElement;
			queueMicrotask(() => {
				if (node.isConnected || covering) return;
				page.style.zIndex = '310'; // Above the loading mark (300).
				page.style.pointerEvents = 'none';
				page.dataset.picture = '';
				page.append(copy);
				// Newer pictures go underneath the ones already fading.
				document.body.insertBefore(page, document.querySelector('body > [data-picture]'));
				start();
				const release = () => { covering = false; fadeAway(page, TIME.page * SPEED[current.current]); };
				const since = performance.now();
				const waitForScreen = () => {
					if (!document.querySelector(LOADER) || performance.now() - since >= patience) release();
					else requestAnimationFrame(waitForScreen);
				};
				covering = true;
				waitForScreen();
			});
		};
	}, [appear, patience]);
	return <div ref={ref} className={className}>{children}</div>;
}

// ---- The card and its steps ----

type Place = { height: number; top?: number; follow?: number };
type CardProps = {
	/** The step element inside must carry data-auth-step and change its key together with `step`. */
	step: string;
	/** Depth of the step: going deeper arrives from the end side, going back from the start side. */
	order: number;
	level: MotionLevel;
	busy?: boolean;
	/** 'card' lifts the whole card in; 'content' only fades its content, for a card inside a dialog. */
	entrance?: 'card' | 'content';
	className: string;
	children: ReactNode;
};
type Before = { place: Place; box: DOMRect; leaving: ReturnType<typeof picture>; hadFollow: boolean };

/**
 * The card keeps one continuous body: its height and position glide between steps and when a message or button
 * appears. An element marked data-auth-follow (the legal line) stays attached instead of fading.
 */
export class SignInCard extends Component<CardProps> {
	private card = createRef<HTMLElement>();
	private body = createRef<HTMLDivElement>();
	private resize?: ResizeObserver;
	private morphing?: Animation;
	private following?: Animation;
	private settled: Place = { height: 0 };
	private width = 0;
	private readyAt = 0;

	private get speed() { return SPEED[this.props.level]; }
	private step() { return this.body.current?.querySelector<HTMLElement>('[data-auth-step]') ?? null; }
	private follow() { return this.body.current?.querySelector<HTMLElement>('[data-auth-follow]') ?? null; }

	/** Where things are on screen now, also halfway through a change. */
	private now(): Place {
		const rect = this.card.current!.getBoundingClientRect(), follow = this.follow();
		return { height: rect.height, top: rect.top, follow: follow ? follow.getBoundingClientRect().top - rect.top : undefined };
	}
	private stop() { this.morphing?.cancel(); this.following?.cancel(); this.morphing = this.following = undefined; }

	/** Glides from `from` to the natural size, which must already be laid out. */
	private glide(from: Place, delay = 0) {
		const card = this.card.current!;
		this.stop();
		const to = this.now(), follow = this.follow();
		this.settled = { height: to.height, follow: to.follow };
		const grows = Math.abs(to.height - from.height) >= 1;
		if (!grows && (from.top === undefined || Math.abs(to.top! - from.top) < 1)) return;
		const timing: KeyframeAnimationOptions = { duration: TIME.card * this.speed, easing: EASE, delay: delay * this.speed, fill: 'backwards' };
		card.dataset.gliding = '';
		const morphing = this.morphing = card.animate([{ height: `${from.height}px` }, { height: `${to.height}px` }], timing);
		const offset = from.top === undefined ? 0 : from.top - card.getBoundingClientRect().top;
		// One animation for both, so the edges can never drift apart.
		if (Math.abs(offset) >= 0.5) (morphing.effect as KeyframeEffect).setKeyframes([{ height: `${from.height}px`, transform: `translateY(${offset}px)` }, { height: `${to.height}px`, transform: 'translateY(0)' }]);
		if (follow && from.follow !== undefined && Math.abs(from.follow - to.follow!) >= 0.5) this.following = follow.animate([{ transform: `translateY(${from.follow - to.follow!}px)` }, { transform: 'translateY(0)' }], timing);
		morphing.onfinish = morphing.oncancel = () => { if (this.morphing === morphing || !this.morphing) delete card.dataset.gliding; };
	}

	componentDidMount() {
		const card = this.card.current!, body = this.body.current!, { level, entrance = 'card' } = this.props;
		this.width = body.offsetWidth;
		this.settled = this.now();
		this.readyAt = performance.now() + TIME.enter;
		if (level !== 'off') {
			const duration = TIME.enter * this.speed, distance = DISTANCE[level];
			if (entrance === 'card') card.animate([{ opacity: 0, transform: `translateY(${distance}px)` }, { opacity: 1, transform: 'translateY(0)' }], { duration, easing: EASE, fill: 'backwards' });
			[...this.step()?.children ?? []].forEach((child, index) => {
				if (child.hasAttribute('data-auth-follow')) return;
				child.animate([{ opacity: 0, transform: `translateY(${distance / 2}px)`, offset: 0 }], { duration, easing: EASE, delay: (TIME.wait + Math.min(index, 7) * TIME.stagger) * this.speed, fill: 'backwards' });
			});
		}
		// Messages, a cancel button or a QR code change the size without changing the step.
		this.resize = new ResizeObserver(() => {
			const width = body.offsetWidth, height = body.getBoundingClientRect().height + this.frame();
			const instant = width !== this.width || this.props.level === 'off' || performance.now() < this.readyAt;
			this.width = width;
			if (instant) { this.stop(); this.settled = this.now(); return; }
			if (Math.abs(height - this.settled.height) < 1) return;
			this.glide(this.morphing?.playState === 'running' ? this.now() : { ...this.settled }, this.props.busy ? BUSY_PATIENCE : 0);
		});
		this.resize.observe(body);
	}
	/** Height of the card around its body. */
	private frame() {
		const style = getComputedStyle(this.card.current!);
		return [style.paddingTop, style.paddingBottom, style.borderTopWidth, style.borderBottomWidth].reduce((sum, value) => sum + Number.parseFloat(value), 0);
	}

	getSnapshotBeforeUpdate(previous: CardProps): Before | null {
		const step = this.step();
		if (previous.step === this.props.step || this.props.level === 'off' || !step) return null;
		return { place: this.now(), box: step.getBoundingClientRect(), leaving: picture(step), hadFollow: !!this.follow() };
	}

	componentDidUpdate(previous: CardProps, _state: unknown, before: Before | null) {
		const card = this.card.current!, step = this.step();
		if (previous.step === this.props.step || !step) return;
		if (!before) { this.stop(); this.settled = this.now(); return; }
		const { place, box, leaving, hadFollow } = before, distance = DISTANCE[this.props.level];
		const forward = this.props.order >= previous.order, rtl = getComputedStyle(card).direction === 'rtl';
		const side = forward !== rtl ? 1 : -1, keepsFollow = hadFollow && !!this.follow();
		this.readyAt = 0;
		this.glide(place);

		const { copy, start } = leaving, now = card.getBoundingClientRect(), style = getComputedStyle(card);
		if (keepsFollow) copy.querySelector<HTMLElement>('[data-auth-follow]')?.style.setProperty('visibility', 'hidden');
		Object.assign(copy.style, { position: 'absolute', margin: '0', left: `${box.left - now.left - Number.parseFloat(style.borderLeftWidth)}px`, top: `${box.top - now.top - Number.parseFloat(style.borderTopWidth)}px`, width: `${box.width}px`, height: `${box.height}px` });
		card.append(copy);
		start();
		fadeAway(copy, TIME.leave * this.speed, -side * distance / 2);

		// Only the start is given: a disabled button must arrive at its own, lower opacity.
		for (const child of step.children) {
			if (keepsFollow && child.hasAttribute('data-auth-follow')) continue;
			const timing: KeyframeAnimationOptions = { delay: TIME.wait * this.speed, fill: 'backwards' };
			child.animate([{ opacity: 0, offset: 0 }], { ...timing, duration: TIME.arrive * this.speed, easing: 'ease-out' });
			child.animate([{ transform: `translateX(${side * distance}px)` }, { transform: 'translateX(0)' }], { ...timing, duration: TIME.card * this.speed, easing: EASE });
		}
	}

	componentWillUnmount() { this.resize?.disconnect(); this.stop(); }

	render() {
		return <section ref={this.card} className={this.props.className}><div ref={this.body} className="flow-root">{this.props.children}</div></section>;
	}
}
