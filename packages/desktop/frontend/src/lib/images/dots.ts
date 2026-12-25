// The dot field a picture in the making had before the flock (flock.ts), kept for machines without WebGL: a grid with
// two slow patches of deeper color.

const PITCH = 40 / 3, INSET = 10, DOT = 1.1;

type Patch = { x: number; y: number; radius: number };

function patch(restX: number, restY: number, time: number, speed: number, width: number, height: number): Patch {
	const short = Math.min(width, height);
	return {
		x: restX * width + Math.sin(time * speed) * short * 0.16,
		y: restY * height + Math.sin(time * speed * 0.8) * short * 0.2,
		radius: short * (0.17 + 0.06 * (1 - Math.cos(time * speed * 1.4)) / 2),
	};
}

/** All dots at `time` seconds; `core` is the radius of the deeper dot on top, 0 where there is none. */
export function dotField(width: number, height: number, time: number): { x: number; y: number; core: number }[] {
	const columns = Math.trunc((width - INSET * 2) / PITCH), rows = Math.trunc((height - INSET * 2) / PITCH);
	if (columns <= 0 || rows <= 0) return [];
	const left = (width - columns * PITCH) / 2, top = (height - rows * PITCH) / 2;
	const patches = [patch(0.27, 0.22, time, 0.42, width, height), patch(0.76, 0.72, time, 0.33, width, height)];
	const dots = [];
	for (let row = 0; row <= rows; row++) for (let column = 0; column <= columns; column++) {
		// The corners stay empty, which rounds the field without a mask.
		if ((row === 0 || row === rows) && (column === 0 || column === columns)) continue;
		const x = left + column * PITCH, y = top + row * PITCH;
		const strength = Math.max(0, ...patches.map(item => 1 - Math.hypot(x - item.x, y - item.y) / item.radius));
		dots.push({ x, y, core: strength > 0 ? DOT * Math.min(1, 0.25 + strength * 1.1) : 0 });
	}
	return dots;
}

export function drawDots(canvas: HTMLCanvasElement, time: number, flows: boolean) {
	const width = canvas.clientWidth, height = canvas.clientHeight, scale = window.devicePixelRatio, pen = canvas.getContext('2d');
	if (!pen || !width || !height) return;
	if (canvas.width !== Math.round(width * scale) || canvas.height !== Math.round(height * scale)) { canvas.width = Math.round(width * scale); canvas.height = Math.round(height * scale); }
	pen.setTransform(scale, 0, 0, scale, 0, 0);
	pen.clearRect(0, 0, width, height);
	pen.fillStyle = getComputedStyle(canvas).color;
	const dots = dotField(width, height, time);
	const fill = (alpha: number, radius: (dot: (typeof dots)[number]) => number) => {
		pen.globalAlpha = alpha;
		pen.beginPath();
		for (const dot of dots) { const r = radius(dot); if (r > 0) { pen.moveTo(dot.x + r, dot.y); pen.arc(dot.x, dot.y, r, 0, Math.PI * 2); } }
		pen.fill();
	};
	fill(flows ? 0.3 : 0.2, () => DOT);
	if (flows) fill(0.72, dot => dot.core);
}
