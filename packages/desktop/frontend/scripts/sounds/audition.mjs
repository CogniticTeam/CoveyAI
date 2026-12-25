#!/usr/bin/env node
// Export the notification sounds as MP3 for listening outside the app: one
// reel per timbre (done, needs you, error, send, with a pause between) and
// every cue on its own. Nothing is played on this machine.
//
//   node scripts/sounds/audition.mjs [out dir]
//
// Default output: <system temp>/covey-sounds. Needs ffmpeg (libmp3lame).

import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SOUNDS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'public', 'sounds');
const out = resolve(process.argv[2] ?? join(tmpdir(), 'covey-sounds'));
const KINDS = [['ding', '水晶杯'], ['crisp', '钟琴'], ['soft', '水滴']];
const CUES = [['reply_done', '1-完成'], ['need_confirm', '2-需要你处理'], ['error', '3-出错'], ['send', '4-发送']];
const SLOT = 1.9; // seconds per cue in the reel

const ffmpeg = (...args) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' });
const mp3 = ['-c:a', 'libmp3lame', '-b:a', '192k', '-map_metadata', '-1'];

mkdirSync(out, { recursive: true });
for (const [kind, label] of KINDS) {
	const inputs = CUES.map(([cue]) => join(SOUNDS, `${kind}-${cue}.ogg`));
	inputs.forEach((file, i) => ffmpeg('-i', file, '-af', 'adelay=60:all=1,apad=pad_dur=0.3', ...mp3, join(out, `${label}-${CUES[i][1]}.mp3`)));
	const pads = inputs.map((_, i) => `[${i}]adelay=100:all=1,apad=whole_dur=${SLOT}[p${i}]`).join(';');
	const chain = `${pads};${inputs.map((_, i) => `[p${i}]`).join('')}concat=n=${inputs.length}:v=0:a=1[a]`;
	ffmpeg(...inputs.flatMap((file) => ['-i', file]), '-filter_complex', chain, '-map', '[a]', ...mp3, join(out, `${label}-连播.mp3`));
}
console.log(out);
