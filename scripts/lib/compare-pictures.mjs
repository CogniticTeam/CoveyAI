// Pixel comparison of two folders of PNG files. Usage: node scripts/lib/compare-pictures.mjs <before> <after>
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
const [, , a, b] = process.argv, other = new Set(readdirSync(b));
const pixels = file => execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 28 });
let same = 0, different = 0;
for (const name of readdirSync(a).filter(name => name.endsWith('.png') && other.has(name))) {
	const width = readFileSync(join(a, name)).readUInt32BE(16), x = pixels(join(a, name)), y = pixels(join(b, name));
	let count = 0, most = 0, box = [1e9, 1e9, -1, -1];
	if (x.length !== y.length) { console.log(name, 'size differs'); different++; continue; }
	for (let i = 0; i < x.length; i += 3) {
		const d = Math.max(Math.abs(x[i] - y[i]), Math.abs(x[i + 1] - y[i + 1]), Math.abs(x[i + 2] - y[i + 2]));
		if (!d) continue;
		const p = i / 3, px = p % width, py = Math.floor(p / width);
		count++; most = Math.max(most, d); box = [Math.min(box[0], px), Math.min(box[1], py), Math.max(box[2], px), Math.max(box[3], py)];
	}
	if (count) { different++; console.log(`${name}: ${count} pixels, up to ${most}/255, area ${box}`); } else same++;
}
console.log(`${same} identical, ${different} different`);
