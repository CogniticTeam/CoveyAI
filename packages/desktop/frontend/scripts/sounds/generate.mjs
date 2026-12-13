#!/usr/bin/env node
// Covey Desktop notification sounds: offline synthesis.
//
// Every sound is built here from sine partials, an envelope and a small
// algorithmic room, so the files are original and safe for the open-source
// repository (no samples, nothing downloaded). Re-run after changing a
// parameter:
//
//   node scripts/sounds/generate.mjs          # write public/sounds/*.ogg
//   node scripts/sounds/generate.mjs --check  # only measure the current files
//
// Needs ffmpeg (with libopus) on PATH for encoding and for the checks.
//
// Sound language
// --------------
// One instrument family per "kind" (the user's choice in Settings: ding =
// glass, crisp = wood, soft = felt). Inside a family the cue is told apart
// by pitch and rhythm, all notes from D major pentatonic so every cue is
// in the same key:
//
//   reply_done    A5 -> D6     rising fourth that lands on the tonic: "done"
//   need_confirm  B5 . B5      two even taps on one pitch: "your turn"
//   error         D5 -> B4     falling third, darker and lower: "didn't work"
//   send          D6           one short soft tap: "sent"
//
// Loudness is matched on the loudest 400 ms window, with a fixed hierarchy:
// need_confirm and reply_done at the reference level, error 1.5 dB under,
// send 6 dB under. Peaks stay below -3 dBFS so the lossy encode can't clip.

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = join(HERE, '..', '..', 'public', 'sounds');
const SR = 48_000;

const NOTE = {
	B4: 493.88,
	D5: 587.33,
	A5: 880.0,
	B5: 987.77,
	D6: 1174.66,
};

// ---- Timbres -------------------------------------------------------------
// partials: [frequency ratio, relative level, decay time constant in s]
const TIMBRES = {
	// Glass: clean fundamental, a soft octave and a faint inharmonic shimmer.
	ding: {
		partials: [
			[1, 1, 0.34],
			[2.0, 0.16, 0.2],
			[2.76, 0.07, 0.13],
			[5.4, 0.025, 0.06],
		],
		attack: 0.004,
		lowpass: 7_500,
		click: 0,
		room: 0.13,
	},
	// Wood: marimba-like, short and rounded, with a tiny mallet contact.
	crisp: {
		partials: [
			[1, 1, 0.2],
			[3.93, 0.2, 0.045],
			[9.8, 0.04, 0.014],
		],
		attack: 0.0025,
		lowpass: 9_000,
		click: 0.035,
		room: 0.1,
	},
	// Felt: warm and slow-ish, almost no overtones.
	soft: {
		partials: [
			[1, 1, 0.42],
			[2.0, 0.09, 0.22],
			[3.0, 0.025, 0.1],
		],
		attack: 0.012,
		lowpass: 3_600,
		click: 0,
		room: 0.16,
	},
};

// ---- Cues ----------------------------------------------------------------
// notes: [note, start s, level, pan]
const CUES = {
	reply_done: {
		notes: [
			['A5', 0, 1, -0.12],
			['D6', 0.09, 0.78, 0.12],
		],
		length: 0.56,
		gainDb: 0,
		darken: 1,
		decayScale: 1,
	},
	need_confirm: {
		notes: [
			['B5', 0, 0.86, -0.06],
			['B5', 0.15, 1, 0.06],
		],
		length: 0.52,
		gainDb: 0,
		darken: 1,
		decayScale: 0.85,
	},
	error: {
		notes: [
			['D5', 0, 1, 0.05],
			['B4', 0.11, 0.9, -0.05],
		],
		length: 0.56,
		gainDb: -1.5,
		darken: 0.55,
		decayScale: 1,
	},
	send: {
		notes: [['D6', 0, 1, 0]],
		length: 0.16,
		gainDb: -6,
		darken: 0.9,
		decayScale: 0.4,
	},
};

const REFERENCE_DB = -21; // loudest 400 ms window RMS of the reference cues
const PEAK_CEILING_DB = -3;
const LEAD_IN = 0.003; // silence before the first sample, s
const FADE_OUT = 0.04; // raised-cosine fade at the very end, s

// ---- DSP helpers ---------------------------------------------------------

/** Deterministic PRNG so the room and the click are identical on every run. */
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

/** Write one note into the stereo buffers. */
function renderNote(L, R, timbre, freq, start, level, pan, cue, rand) {
	const t0 = Math.round((LEAD_IN + start) * SR);
	const attackN = Math.max(1, Math.round(timbre.attack * SR));
	// Constant-power pan.
	const angle = ((pan + 1) * Math.PI) / 4;
	const gl = Math.cos(angle);
	const gr = Math.sin(angle);
	// Higher notes ring a little shorter, like a real bar or glass.
	const pitchDecay = Math.sqrt(880 / freq);
	for (const [ratio, amp, decay] of timbre.partials) {
		const f = freq * ratio;
		if (f > SR / 2.2) continue;
		const tau = decay * pitchDecay * cue.decayScale;
		const n = Math.min(L.length - t0, Math.round(tau * 7 * SR));
		// A hair of detune between the channels gives width without chorus.
		const fl = f * (1 - 0.0006);
		const fr = f * (1 + 0.0006);
		const phase = rand() * Math.PI * 2;
		for (let i = 0; i < n; i += 1) {
			const t = i / SR;
			const att = i < attackN ? 0.5 - 0.5 * Math.cos((Math.PI * i) / attackN) : 1;
			const env = att * Math.exp(-t / tau) * amp * level;
			L[t0 + i] += env * gl * Math.sin(2 * Math.PI * fl * t + phase);
			R[t0 + i] += env * gr * Math.sin(2 * Math.PI * fr * t + phase);
		}
	}
	if (timbre.click > 0) {
		// Mallet contact: 5 ms of band-limited noise, already faded in and out.
		const n = Math.round(0.005 * SR);
		const click = new Float32Array(n);
		for (let i = 0; i < n; i += 1) {
			const w = Math.sin((Math.PI * i) / n);
			click[i] = (rand() * 2 - 1) * w * w;
		}
		onePoleLowpass(click, 5_000);
		for (let i = 0; i < n && t0 + i < L.length; i += 1) {
			L[t0 + i] += click[i] * timbre.click * level * gl;
			R[t0 + i] += click[i] * timbre.click * level * gr;
		}
	}
}

/** Small Schroeder room: 4 damped combs + 2 allpasses per channel. */
function room(input, seedOffset) {
	// Freeverb's comb lengths (25-34 ms): long enough to sound diffuse rather
	// than metallic; low feedback keeps the decay to roughly 0.3 s.
	const combDelays = [1116, 1188, 1277, 1356, 1422, 1491].map((d) => Math.round(((d + seedOffset) * SR) / 44_100));
	const allpassDelays = [556, 341].map((d) => Math.round(((d + seedOffset) * SR) / 44_100));
	const feedback = 0.5;
	const damp = 0.45;
	const out = new Float32Array(input.length);
	for (const delay of combDelays) {
		const line = new Float32Array(delay);
		let idx = 0;
		let store = 0;
		for (let i = 0; i < input.length; i += 1) {
			const y = line[idx];
			store = y * (1 - damp) + store * damp;
			line[idx] = input[i] + store * feedback;
			idx = (idx + 1) % delay;
			out[i] += y / combDelays.length;
		}
	}
	for (const delay of allpassDelays) {
		const line = new Float32Array(delay);
		let idx = 0;
		for (let i = 0; i < out.length; i += 1) {
			const buffered = line[idx];
			const y = -out[i] + buffered;
			line[idx] = out[i] + buffered * 0.5;
			idx = (idx + 1) % delay;
			out[i] = y;
		}
	}
	return out;
}

function loudestWindowRmsDb(L, R) {
	const pad = Math.round(0.4 * SR);
	// 400 ms, the same window as EBU R128 momentary loudness (zero-padded
	// for cues shorter than that).
	const win = Math.round(0.4 * SR);
	let sum = 0;
	let best = 0;
	for (let i = 0; i < L.length + pad; i += 1) {
		const m = i < L.length ? (L[i] + R[i]) / 2 : 0;
		sum += m * m;
		if (i >= win && i - win < L.length) {
			const o = (L[i - win] + R[i - win]) / 2;
			sum -= o * o;
		}
		if (i >= win - 1) best = Math.max(best, sum / win);
	}
	return gainToDb(Math.sqrt(best));
}

function peakDb(L, R) {
	let p = 0;
	for (let i = 0; i < L.length; i += 1) p = Math.max(p, Math.abs(L[i]), Math.abs(R[i]));
	return gainToDb(p);
}

function render(kind, cueName) {
	const timbre = TIMBRES[kind];
	const cue = CUES[cueName];
	const total = Math.round((LEAD_IN + cue.length) * SR);
	const L = new Float32Array(total);
	const R = new Float32Array(total);
	const rand = mulberry32(kind.length * 1_000 + cueName.length * 7 + 17);
	for (const [note, start, level, pan] of cue.notes) {
		renderNote(L, R, timbre, NOTE[note], start, level, pan, cue, rand);
	}
	// Tone colour: the timbre's ceiling, pulled down further for dark cues.
	onePoleLowpass(L, timbre.lowpass * cue.darken);
	onePoleLowpass(R, timbre.lowpass * cue.darken);
	// Room on a mono send, decorrelated per side.
	const send = new Float32Array(total);
	for (let i = 0; i < total; i += 1) send[i] = (L[i] + R[i]) / 2;
	const wetL = room(send, 0);
	const wetR = room(send, 23);
	for (let i = 0; i < total; i += 1) {
		L[i] = L[i] * (1 - timbre.room * 0.5) + wetL[i] * timbre.room * 2.2;
		R[i] = R[i] * (1 - timbre.room * 0.5) + wetR[i] * timbre.room * 2.2;
	}
	// No DC or sub rumble, then a click-free tail.
	onePoleHighpass(L, 70);
	onePoleHighpass(R, 70);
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
	let gain = dbToGain(REFERENCE_DB + cue.gainDb - loudestWindowRmsDb(L, R));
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
		if (!(duration >= 0.08 && duration <= 0.6)) problems.push('duration');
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
			cue,
			result: problems.length ? `FAIL ${problems.join(', ')}` : 'ok',
		});
	}
	console.table(rows);
	// Same cue across kinds should land within 2 LU of each other.
	for (const cue of Object.keys(CUES)) {
		const ms = rows.filter((r) => r.cue === cue).map((r) => Number(r.maxM));
		const spread = Math.max(...ms) - Math.min(...ms);
		const line = `${cue}: loudness spread across kinds ${spread.toFixed(1)} LU`;
		if (!(spread <= 2)) {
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
						'-c:a', 'libopus', '-b:a', '64k', '-vbr', 'on', '-application', 'audio',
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
