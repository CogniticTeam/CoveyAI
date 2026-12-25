#!/usr/bin/env node
// Covey Desktop notification sounds: offline synthesis.
//
// Every sound is built here from sine partials, a strike transient and an
// envelope, so the files are original and safe for the open-source
// repository (no samples, nothing downloaded). Re-run after changing a
// parameter:
//
//   node scripts/sounds/generate.mjs          # write public/sounds/*.ogg
//   node scripts/sounds/generate.mjs --check  # only measure the current files
//   ... --dir <folder>                        # another folder than public/sounds
//
// Needs ffmpeg (with libopus) on PATH for encoding and for the checks.
//
// Sound language
// --------------
// Covey's signature is one interval, the perfect fourth. The three cues that
// matter differ in direction, rhythm and register at once, so they can be
// told apart without looking:
//
//   reply_done    two stacked fourths going up, landing on the tonic: "done"
//   need_confirm  one rising fourth, asked twice, never resolved: "your turn"
//   error         one fourth falling, slower and lower: "didn't work"
//   send          one light tap (off by default)
//
// Crisp by construction: fundamentals above 1 kHz, attacks around 1 ms with a
// short bright strike, no reverb and no stereo detune, and every note is
// damped when the next one starts so nothing rings over anything else.
//
// One instrument per "kind", the user's choice in Settings:
//   ding   crystal  a fingernail on a thin glass (default)
//   crisp  bells    glockenspiel bars with a hard mallet
//   soft   drops    water drops: a tiny pitch glide, the shortest tail
// The keys are what earlier versions saved, so a saved choice keeps working.
//
// Loudness is K-weighted (ITU-R BS.1770, loudest 400 ms) with a fixed
// hierarchy: need_confirm and reply_done at the reference, error 1 LU under,
// send 6 LU under. Peaks stay below -3 dBFS so the lossy encode can't clip.

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const dirArg = process.argv.indexOf('--dir');
const OUT_DIR = dirArg > 0 ? process.argv[dirArg + 1] : join(HERE, '..', '..', 'public', 'sounds');
const SR = 48_000;

const NOTE = {
	E6: 1318.51,
	A6: 1760.0,
	B6: 1975.53,
	D7: 2349.32,
	E7: 2637.02,
};

// ---- Timbres -------------------------------------------------------------
// partials: [frequency ratio, relative level, decay time constant in s]
// strike: a burst of noise between low and high Hz, the contact itself
const TIMBRES = {
	// Modes of a thin glass bowl: widely spaced and airy.
	ding: {
		partials: [
			[1, 1, 0.07],
			[2.32, 0.62, 0.05],
			[4.25, 0.42, 0.03],
			[6.63, 0.16, 0.014],
		],
		attack: 0.0008,
		strike: { level: 0.9, low: 4_500, high: 11_000, ms: 2.5 },
	},
	// Modes of a free metal bar: a pure tone under a hard, short "tk".
	crisp: {
		partials: [
			[1, 1, 0.1],
			[2.756, 0.55, 0.045],
			[5.404, 0.34, 0.018],
		],
		attack: 0.0006,
		strike: { level: 1.2, low: 3_000, high: 9_000, ms: 1.6 },
	},
	// A bubble closing: the pitch glides into the note within a few ms.
	soft: {
		partials: [
			[1, 1, 0.034],
			[2, 0.45, 0.026],
			[3, 0.22, 0.016],
		],
		attack: 0.001,
		strike: { level: 0.6, low: 5_000, high: 12_000, ms: 1.2 },
		glide: { from: 0.62, tau: 0.008 },
	},
};

// ---- Cues ----------------------------------------------------------------
// notes: [note, start s, level, pan]
const CUES = {
	reply_done: {
		notes: [
			['E6', 0, 0.75, -0.12],
			['A6', 0.075, 0.85, 0],
			['D7', 0.15, 1, 0.12],
		],
		length: 0.6,
		gainDb: 0,
	},
	need_confirm: {
		notes: [
			['B6', 0, 0.85, -0.1],
			['E7', 0.08, 0.95, 0.1],
			['B6', 0.28, 0.9, -0.1],
			['E7', 0.36, 1, 0.1],
		],
		length: 0.7,
		gainDb: 0,
	},
	error: {
		notes: [
			['A6', 0, 0.95, 0.05],
			['E6', 0.15, 1, -0.05],
		],
		length: 0.56,
		gainDb: -1,
	},
	send: {
		notes: [['D7', 0, 1, 0]],
		length: 0.18,
		gainDb: -6,
	},
};

// Drops are so short that they need fewer notes; for "error" the glide goes down.
const CUE_OVERRIDES = {
	soft: {
		reply_done: { notes: [['E6', 0, 0.85, -0.12], ['A6', 0.07, 0.9, 0], ['D7', 0.14, 1, 0.12]], length: 0.36 },
		need_confirm: {
			notes: [['B6', 0, 0.9, -0.1], ['E7', 0.07, 1, 0.1], ['B6', 0.25, 0.9, -0.1], ['E7', 0.32, 1, 0.1]],
			length: 0.54,
		},
		error: { notes: [['A6', 0, 0.95, 0.05], ['E6', 0.13, 1, -0.05]], length: 0.36, glideFrom: 1.5 },
		send: { length: 0.12 },
	},
};
const cueFor = (kind, name) => ({ ...CUES[name], ...CUE_OVERRIDES[kind]?.[name] });

const REFERENCE_LUFS = -18; // loudest 400 ms of the reference cues
const PEAK_CEILING_DB = -3;
const LEAD_IN = 0.002; // silence before the first sample, s
const FADE_OUT = 0.03; // raised-cosine fade at the very end, s
const DAMP_TAU = 0.012; // how fast a note dies once the next one starts, s

// ---- DSP helpers ---------------------------------------------------------

/** Deterministic PRNG so the strike is identical on every run. */
function mulberry32(seed) {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const dbToGain = (db) => 10 ** (db / 20);
const gainToDb = (g) => 20 * Math.log10(Math.max(g, 1e-12));

function onePoleLowpass(buf, cutoff) {
	const a = Math.exp((-2 * Math.PI * cutoff) / SR);
	let y = 0;
	for (let i = 0; i < buf.length; i += 1) {
		y = (1 - a) * buf[i] + a * y;
		buf[i] = y;
	}
}

function onePoleHighpass(buf, cutoff) {
	const a = Math.exp((-2 * Math.PI * cutoff) / SR);
	let prevX = 0;
	let y = 0;
	for (let i = 0; i < buf.length; i += 1) {
		y = a * (y + buf[i] - prevX);
		prevX = buf[i];
		buf[i] = y;
	}
}

/** Write one note into the stereo buffers; `until` is when the next note damps it. */
function renderNote(L, R, timbre, freq, start, level, pan, glideFrom, until, rand) {
	const t0 = Math.round((LEAD_IN + start) * SR);
	const attackN = Math.max(1, Math.round(timbre.attack * SR));
	// Constant-power pan.
	const angle = ((pan + 1) * Math.PI) / 4;
	const gl = Math.cos(angle) * level;
	const gr = Math.sin(angle) * level;
	// Higher notes ring a little shorter, like a real bar or glass.
	const pitchDecay = Math.sqrt(1_500 / freq);
	const damp = (t) => (t > until ? Math.exp(-(t - until) / DAMP_TAU) : 1);
	const glideTau = timbre.glide?.tau ?? 1;
	const glide = timbre.glide ? (glideFrom ?? timbre.glide.from) - 1 : 0;
	for (const [ratio, amp, decay] of timbre.partials) {
		const f = freq * ratio;
		if (f > 16_000) continue;
		const tau = decay * pitchDecay;
		const n = Math.min(L.length - t0, Math.round(tau * 9 * SR));
		for (let i = 0; i < n; i += 1) {
			const t = i / SR;
			const att = i < attackN ? 0.5 - 0.5 * Math.cos((Math.PI * i) / attackN) : 1;
			// Phase of f * (1 + glide * exp(-t / glideTau)), integrated.
			const phase = 2 * Math.PI * f * (t + glide * glideTau * (1 - Math.exp(-t / glideTau)));
			const v = att * Math.exp(-t / tau) * damp(t) * amp * Math.sin(phase);
			L[t0 + i] += v * gl;
			R[t0 + i] += v * gr;
		}
	}
	const { strike } = timbre;
	const n = Math.round((strike.ms / 1000) * 5 * SR);
	const noise = new Float32Array(n);
	for (let i = 0; i < n; i += 1) noise[i] = rand() * 2 - 1;
	onePoleHighpass(noise, strike.low);
	onePoleHighpass(noise, strike.low);
	onePoleLowpass(noise, strike.high);
	for (let i = 0; i < n && t0 + i < L.length; i += 1) {
		const v = noise[i] * strike.level * Math.min(1, i / 12) * Math.exp(-i / ((strike.ms / 1000) * SR));
		L[t0 + i] += v * gl;
		R[t0 + i] += v * gr;
	}
}

function biquad(x, b0, b1, b2, a1, a2) {
	const y = new Float64Array(x.length);
	let x1 = 0;
	let x2 = 0;
	let y1 = 0;
	let y2 = 0;
	for (let i = 0; i < x.length; i += 1) {
		const v = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
		x2 = x1;
		x1 = x[i];
		y2 = y1;
		y1 = v;
		y[i] = v;
	}
	return y;
}

/** BS.1770 K-weighting at 48 kHz: head shelf, then the low-cut. */
const kWeight = (x) =>
	biquad(
		biquad(x, 1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585),
		1, -2, 1, -1.99004745483398, 0.99007225036621,
	);

/** Highest momentary loudness (400 ms window, zero-padded), LUFS. */
function momentaryLufs(L, R) {
	const win = Math.round(0.4 * SR);
	const l = kWeight(L);
	const r = kWeight(R);
	let sum = 0;
	let best = 0;
	for (let i = 0; i < L.length + win; i += 1) {
		if (i < L.length) sum += l[i] * l[i] + r[i] * r[i];
		if (i >= win && i - win < L.length) sum -= l[i - win] * l[i - win] + r[i - win] * r[i - win];
		best = Math.max(best, sum / win);
	}
	return -0.691 + 10 * Math.log10(Math.max(best, 1e-12));
}

function peakDb(L, R) {
	let p = 0;
	for (let i = 0; i < L.length; i += 1) p = Math.max(p, Math.abs(L[i]), Math.abs(R[i]));
	return gainToDb(p);
}

function render(kind, cueName) {
	const timbre = TIMBRES[kind];
	const cue = cueFor(kind, cueName);
	const total = Math.round((LEAD_IN + cue.length) * SR);
	const L = new Float32Array(total);
	const R = new Float32Array(total);
	const rand = mulberry32(kind.length * 1_000 + cueName.length * 7 + 17);
	cue.notes.forEach(([note, start, level, pan], i) => {
		const until = (cue.notes[i + 1]?.[1] ?? Infinity) - start;
		renderNote(L, R, timbre, NOTE[note], start, level, pan, cue.glideFrom, until, rand);
	});
	// No DC or low thump, then a click-free tail.
	onePoleHighpass(L, 200);
	onePoleHighpass(R, 200);
	const fadeN = Math.round(FADE_OUT * SR);
	for (let i = 0; i < fadeN; i += 1) {
		const g = 0.5 + 0.5 * Math.cos((Math.PI * (i + 1)) / fadeN);
		L[total - fadeN + i] *= g;
		R[total - fadeN + i] *= g;
	}
	const leadN = Math.round(LEAD_IN * SR);
	for (let i = 0; i < leadN; i += 1) {
		L[i] = 0;
		R[i] = 0;
	}
	// Loudness match, then hold the peak ceiling.
	let gain = dbToGain(REFERENCE_LUFS + cue.gainDb - momentaryLufs(L, R));
	const peakAfter = peakDb(L, R) + gainToDb(gain);
	if (peakAfter > PEAK_CEILING_DB) gain *= dbToGain(PEAK_CEILING_DB - peakAfter);
	for (let i = 0; i < total; i += 1) {
		L[i] *= gain;
		R[i] *= gain;
	}
	return { L, R };
}

function wav({ L, R }) {
	const n = L.length;
	const buf = Buffer.alloc(44 + n * 4);
	buf.write('RIFF', 0);
	buf.writeUInt32LE(36 + n * 4, 4);
	buf.write('WAVE', 8);
	buf.write('fmt ', 12);
	buf.writeUInt32LE(16, 16);
	buf.writeUInt16LE(1, 20);
	buf.writeUInt16LE(2, 22);
	buf.writeUInt32LE(SR, 24);
	buf.writeUInt32LE(SR * 4, 28);
	buf.writeUInt16LE(4, 32);
	buf.writeUInt16LE(16, 34);
	buf.write('data', 36);
	buf.writeUInt32LE(n * 4, 40);
	for (let i = 0; i < n; i += 1) {
		buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, L[i])) * 32767), 44 + i * 4);
		buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, R[i])) * 32767), 46 + i * 4);
	}
	return buf;
}

// ---- Checks on the encoded files -----------------------------------------

function measure(file) {
	const duration = Number(
		execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], {
			encoding: 'utf8',
		}).trim(),
	);
	// Pad with silence so the 400 ms momentary-loudness window sees the whole cue.
	// ffmpeg prints filter reports on stderr.
	const { stderr: stats } = spawnSync(
		'ffmpeg',
		[
			'-hide_banner', '-nostats', '-i', file,
			'-af', 'apad=pad_dur=0.5,astats=metadata=0:reset=0,ebur128=peak=true',
			'-f', 'null', '-',
		],
		{ encoding: 'utf8' },
	);
	return { duration, stats };
}

/** Largest sample in the first 2 ms and the last 5 ms: pops show up here. */
function edgesDb(file) {
	const raw = execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', file, '-f', 'f32le', '-ac', '2', '-ar', String(SR), '-'], {
		maxBuffer: 64 * 1024 * 1024,
	});
	const s = new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4);
	const head = Math.round(0.002 * SR) * 2;
	const tail = Math.round(0.005 * SR) * 2;
	let h = 0;
	let t = 0;
	for (let i = 0; i < head; i += 1) h = Math.max(h, Math.abs(s[i]));
	for (let i = s.length - tail; i < s.length; i += 1) t = Math.max(t, Math.abs(s[i]));
	return { head: gainToDb(h), tail: gainToDb(t) };
}

/** In-place radix-2 FFT. */
function fft(re, im) {
	const n = re.length;
	for (let i = 1, j = 0; i < n; i += 1) {
		let bit = n >> 1;
		for (; j & bit; bit >>= 1) j ^= bit;
		j ^= bit;
		if (i < j) [re[i], re[j]] = [re[j], re[i]];
	}
	for (let len = 2; len <= n; len <<= 1) {
		for (let i = 0; i < n; i += len) for (let k = 0; k < len / 2; k += 1) {
			const w = (-2 * Math.PI * k) / len;
			const a = i + k;
			const b = a + len / 2;
			const x = re[b] * Math.cos(w) - im[b] * Math.sin(w);
			const y = re[b] * Math.sin(w) + im[b] * Math.cos(w);
			re[b] = re[a] - x;
			im[b] = im[a] - y;
			re[a] += x;
			im[a] += y;
		}
	}
}

/** What "crisp" means in numbers: brightness, attack of the first note, decay of the last. */
function character(file) {
	const raw = execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', file, '-f', 'f32le', '-ac', '1', '-ar', String(SR), '-'], { maxBuffer: 64 * 1024 * 1024 });
	const s = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
	const re = new Float64Array(65_536);
	const im = new Float64Array(65_536);
	re.set(s.subarray(0, 65_536));
	fft(re, im);
	let total = 0;
	let weighted = 0;
	let bright = 0;
	let harsh = 0;
	for (let i = 1; i < 32_768; i += 1) {
		const f = (i * SR) / 65_536;
		const p = re[i] ** 2 + im[i] ** 2;
		total += p;
		weighted += p * f;
		if (f >= 2_000 && f <= 8_000) bright += p;
		if (f >= 3_000 && f <= 5_000) harsh += p;
	}
	// Peak envelope over 1.5 ms, longer than one period of every fundamental here.
	const w = Math.round(0.0015 * SR);
	const env = s.map((_, i) => { let m = 0; for (let k = Math.max(0, i - w); k <= i; k += 1) m = Math.max(m, Math.abs(s[k])); return m; });
	const firstPeak = env.subarray(0, Math.round(0.06 * SR)).reduce((a, b) => Math.max(a, b), 0);
	const at = (level) => env.findIndex((v) => v >= firstPeak * level);
	let peakAt = 0;
	const max = env.reduce((a, b) => Math.max(a, b), 0);
	for (let i = env.length - 1; i > 0; i -= 1) if (env[i] > max * 0.1) { peakAt = i; break; }
	const tailEnd = peakAt;
	for (let i = Math.max(0, tailEnd - Math.round(0.5 * SR)); i <= tailEnd; i += 1) if (env[i] >= max * 0.7) peakAt = i;
	return {
		centroid: Math.round(weighted / total),
		bright: Math.round((100 * bright) / total),
		harsh: Math.round((100 * harsh) / total),
		attackMs: ((at(0.9) - at(0.1)) / SR * 1000).toFixed(1),
		decayMs: Math.round((tailEnd - peakAt) / SR * 1000),
	};
}

function parseStats(stderr) {
	const pick = (re) => {
		const all = [...stderr.matchAll(re)];
		return all.length ? Number(all[all.length - 1][1]) : NaN;
	};
	// Overall section of astats comes last.
	const peak = pick(/Peak level dB:\s*(-?[\d.]+)/g);
	const truePeak = pick(/Peak:\s*(-?[\d.]+) dBFS/g);
	// Highest momentary loudness reported while the cue plays.
	const momentary = [...stderr.matchAll(/M:\s*(-?[\d.]+)/g)].map((m) => Number(m[1]));
	const maxM = momentary.length ? Math.max(...momentary) : NaN;
	return { peak, truePeak, maxM };
}

function check() {
	const files = readdirSync(OUT_DIR).filter((f) => f.endsWith('.ogg')).sort();
	const rows = [];
	let ok = true;
	for (const f of files) {
		const path = join(OUT_DIR, f);
		const { duration, stats } = measure(path);
		const { peak, truePeak, maxM } = parseStats(stats);
		const cue = Object.keys(CUES).find((c) => f.endsWith(`-${c}.ogg`));
		const edges = edgesDb(path);
		const problems = [];
		if (!(edges.head < -40 && edges.tail < -40)) problems.push('edge pop');
		if (!(duration >= 0.08 && duration <= 1)) problems.push('duration');
		if (!(truePeak <= -1)) problems.push('true peak');
		if (Number.isNaN(maxM)) problems.push('loudness');
		if (problems.length) ok = false;
		rows.push({
			file: f,
			ms: Math.round(duration * 1000),
			kb: (statSync(path).size / 1024).toFixed(1),
			peak: peak.toFixed(1),
			truePeak: truePeak.toFixed(1),
			maxM: maxM.toFixed(1),
			edges: `${edges.head.toFixed(0)}/${edges.tail.toFixed(0)}`,
			...character(path),
			cue,
			result: problems.length ? `FAIL ${problems.join(', ')}` : 'ok',
		});
	}
	console.table(rows);
	// Same cue across kinds should land within 1 LU of each other.
	for (const cue of Object.keys(CUES)) {
		const ms = rows.filter((r) => r.cue === cue).map((r) => Number(r.maxM));
		const spread = Math.max(...ms) - Math.min(...ms);
		const line = `${cue}: loudness spread across kinds ${spread.toFixed(1)} LU`;
		if (!(spread <= 1)) {
			ok = false;
			console.log(`FAIL ${line}`);
		} else {
			console.log(`ok   ${line}`);
		}
	}
	if (!ok) process.exitCode = 1;
}

function generate() {
	mkdirSync(OUT_DIR, { recursive: true });
	const tmp = mkdtempSync(join(tmpdir(), 'covey-sounds-'));
	try {
		for (const kind of Object.keys(TIMBRES)) {
			for (const cue of Object.keys(CUES)) {
				const wavPath = join(tmp, `${kind}-${cue}.wav`);
				writeFileSync(wavPath, wav(render(kind, cue)));
				execFileSync(
					'ffmpeg',
					[
						'-hide_banner', '-loglevel', 'error', '-y', '-i', wavPath,
						'-c:a', 'libopus', '-b:a', '96k', '-vbr', 'on', '-application', 'audio',
						'-map_metadata', '-1', '-fflags', '+bitexact', '-flags:a', '+bitexact',
						join(OUT_DIR, `${kind}-${cue}.ogg`),
					],
					{ stdio: 'inherit' },
				);
			}
		}
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
}

if (!process.argv.includes('--check')) generate();
check();
