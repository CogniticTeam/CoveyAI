// 生成菜单栏 / 托盘图标（Covey 标志的单色线稿：圆角方框 + “<_”）。纯 JS，结果确定。
// 用法：node scripts/generate-tray-icons.mjs
// - trayTemplate.png / @2x：macOS 模板图（黑色 + 透明度，系统按深浅色自动着色）
// - tray.png / @2x：Windows / Linux 托盘用（白底深色描边的方块，在浅色和深色任务栏上都看得清）
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'desktop', 'assets', 'tray');
mkdirSync(out, { recursive: true });

const segment = (px, py, ax, ay, bx, by) => {
	const dx = bx - ax, dy = by - ay;
	const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
	return Math.hypot(px - ax - t * dx, py - ay - t * dy);
};
const roundedRect = (px, py, x0, y0, x1, y1, r) => {
	const cx = Math.max(x0 + r, Math.min(px, x1 - r)), cy = Math.max(y0 + r, Math.min(py, y1 - r));
	const inside = px > x0 && px < x1 && py > y0 && py < y1;
	const d = Math.hypot(px - cx, py - cy) - r;
	return inside && px > x0 + r && px < x1 - r && py > y0 + r && py < y1 - r ? -Math.min(px - x0, x1 - px, py - y0, y1 - py) : d;
};

/** Coverage of the glyph at (x, y) in 16-unit space: 1 inside the strokes. */
function glyph(x, y) {
	const frame = Math.abs(roundedRect(x, y, 1.6, 1.6, 14.4, 14.4, 3.6)) - 0.75;
	const chevron = Math.min(segment(x, y, 8.2, 5.1, 5.2, 8), segment(x, y, 5.2, 8, 8.2, 10.9)) - 0.8;
	const bar = segment(x, y, 10.1, 10.9, 12, 10.9) - 0.8;
	return Math.min(frame, chevron, bar) <= 0;
}

function png(size, pixel) {
	const rows = [];
	const samples = 6;
	for (let py = 0; py < size; py++) {
		rows.push(0);
		for (let px = 0; px < size; px++) {
			let hit = 0;
			for (let sy = 0; sy < samples; sy++) for (let sx = 0; sx < samples; sx++) {
				const x = ((px + (sx + 0.5) / samples) / size) * 16, y = ((py + (sy + 0.5) / samples) / size) * 16;
				if (glyph(x, y)) hit++;
			}
			rows.push(...pixel(hit / (samples * samples), px, py, size));
		}
	}
	const chunk = (type, data) => {
		const body = Buffer.concat([Buffer.from(type), data]);
		const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
		const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(body) >>> 0);
		return Buffer.concat([length, body, crc]);
	};
	const header = Buffer.alloc(13);
	header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4); header[8] = 8; header[9] = 6;
	return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(Buffer.from(rows), { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const template = coverage => [0, 0, 0, Math.round(coverage * 255)];
// 彩色版：圆角方框内填白，描边深灰，任何任务栏底色上都清楚。
const filled = (coverage, px, py, size) => {
	const x = ((px + 0.5) / size) * 16, y = ((py + 0.5) / size) * 16;
	const inside = roundedRect(x, y, 1.6, 1.6, 14.4, 14.4, 3.6) <= 0.75;
	if (coverage > 0) return [38, 40, 45, Math.round(255 * Math.max(coverage, inside ? 1 : coverage))];
	return inside ? [255, 255, 255, 255] : [0, 0, 0, 0];
};

writeFileSync(join(out, 'trayTemplate.png'), png(16, template));
writeFileSync(join(out, 'trayTemplate@2x.png'), png(32, template));
writeFileSync(join(out, 'tray.png'), png(16, filled));
writeFileSync(join(out, 'tray@2x.png'), png(32, filled));
console.log('tray icons written to', out);
