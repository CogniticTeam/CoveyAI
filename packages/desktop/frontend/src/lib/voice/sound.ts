// Sound as Breeze streams it: 16-bit little-endian mono samples at 24 kHz.
const RATE = 24_000;

export function fromBase64(text: string): Uint8Array<ArrayBuffer> {
	const raw = atob(text), bytes = new Uint8Array(raw.length);
	for (let at = 0; at < raw.length; at++) bytes[at] = raw.charCodeAt(at);
	return bytes;
}
function toFloats(bytes: Uint8Array): Float32Array<ArrayBuffer> {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), floats = new Float32Array(bytes.byteLength >> 1);
	for (let at = 0; at < floats.length; at++) floats[at] = view.getInt16(at * 2, true) / 32768;
	return floats;
}
function join(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
	const all = new Uint8Array(parts.reduce((total, part) => total + part.byteLength, 0));
	let at = 0;
	for (const part of parts) { all.set(part, at); at += part.byteLength; }
	return all;
}

/** Plays samples while they are still arriving. */
export class LivePlayer {
	// The context runs at the rate of the samples, so pieces join without a click.
	private context = new AudioContext({ sampleRate: RATE });
	private until = 0;
	private length = 0;
	private rest: Uint8Array | null = null;
	private plan: { at: number; from: number; length: number }[] = [];
	private last: AudioBufferSourceNode | null = null;
	private stopped = false;
	private finished: (() => void) | null = null;

	push(chunk: Uint8Array) {
		if (this.stopped || !chunk.byteLength) return;
		let bytes = this.rest ? join([this.rest, chunk]) : chunk;
		this.rest = bytes.byteLength % 2 ? bytes.slice(-1) : null;
		if (this.rest) bytes = bytes.subarray(0, -1);
		if (!bytes.byteLength) return;
		const floats = toFloats(bytes), buffer = this.context.createBuffer(1, floats.length, RATE), source = this.context.createBufferSource();
		buffer.copyToChannel(floats, 0);
		source.buffer = buffer;
		source.connect(this.context.destination);
		// After a gap in the connection the rest starts a little later, not on top of itself.
		const at = Math.max(this.until, this.context.currentTime + (this.until > this.context.currentTime ? 0 : 0.08));
		source.start(at);
		this.plan.push({ at, from: this.length, length: buffer.duration });
		this.until = at + buffer.duration;
		this.length += buffer.duration;
		this.last = source;
		if (this.context.state === 'suspended') void this.context.resume();
	}
	/** Seconds of the sound that have been heard. */
	get time(): number {
		const now = this.context.currentTime;
		for (let at = this.plan.length - 1; at >= 0; at--) if (this.plan[at].at <= now) return this.plan[at].from + Math.min(this.plan[at].length, now - this.plan[at].at);
		return 0;
	}
	/** How much is still waiting to be heard. */
	get ahead(): number { return Math.max(0, this.until - this.context.currentTime); }
	/** Resolves when everything pushed so far has been heard, or on `stop`. */
	drain(): Promise<void> {
		const { last } = this;
		if (this.stopped || !last || this.ahead <= 0) return Promise.resolve();
		return new Promise(done => { this.finished = done; last.onended = () => done(); });
	}
	stop() {
		if (this.stopped) return;
		this.stopped = true;
		this.finished?.();
		void this.context.close().catch(() => { /* Already closed. */ });
	}
}
