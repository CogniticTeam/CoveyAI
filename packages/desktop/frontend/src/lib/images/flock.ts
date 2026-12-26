// The flock of a picture in the making: the birds of the website (website/src/flock), small enough for a tile.
// Every bird has a place in each formation and the vertex shader flies it there, so a frame costs the page a few
// numbers. The formations follow each other in a ring, so the show has no end and no seam, however long a picture takes.
// ios/Covey/ImageFlock.swift draws the same thing with the same numbers: change both together.

export const FLOCK_COUNT = 1800;
/** Seconds a formation is held, and seconds the flock takes to the next one. */
export const FLOCK_HOLD = 2.3, FLOCK_TURN = 2.1;
/** The first formation is left sooner: a short wait should already show a change. */
const LEAD = 1.2;

/** How a formation moves: `place()` in the shader. The numbers are the website's. */
const ROAM = 0, HOLD = 1, WHEEL = 2, DRIFT = 9, DISC = 10, STREAM = 11;
type Point = [number, number, number];
type Random = () => number;
type Shape = { move: number; size: number; light: number; zoom: number; point: (random: Random) => Point };

const TAU = Math.PI * 2;
const jitter = (r: Random, p: Point, by: number): Point => [p[0] + (r() - 0.5) * by, p[1] + (r() - 0.5) * by, p[2] + (r() - 0.5) * by];
const ball = (r: Random, size: number): Point => { const y = 1 - 2 * r(), k = Math.sqrt(1 - y * y), t = r() * TAU; return [Math.cos(t) * k * size, y * size, Math.sin(t) * k * size]; };

/** Scattered, geese in a V, the Covey mark, ribbons, a galaxy, a ring: and scattered again. */
export const FLOCK_SHAPES: readonly Shape[] = [
	{ move: ROAM, size: 0.23, light: 0.9, zoom: 1.12, point: r => { const u = r(), t = r() * TAU, d = 3.5 + 10 * Math.sqrt(u), y = (r() - 0.5) * (7 - d * 0.25) + 1.2 * Math.sin(t * 2); return [d * Math.cos(t), y, d * Math.sin(t) * 0.75 - 1]; } },
	{ move: DRIFT, size: 0.3, light: 1, zoom: 0.8, point: r => { const n = Math.floor(r() * 3), k = Math.pow(r(), 0.8), side = r() < 0.5 ? -1 : 1; return jitter(r, [side * k * 13 + (n - 1) * 1.2, 1.2 + k * 4.6 - n * 2.5, -k * 7 - n * 3], 0.9 + k * 0.9); } },
	{ move: HOLD, size: 0.19, light: 0.46, zoom: 1.5, point: r => {
		// A disc with three waves left empty, like the mark. One bird in five stays outside and circles.
		if (r() < 0.2) { const d = 7 + 9 * r(), t = r() * TAU, z = (r() - 0.5) * 12; return [d * Math.cos(t), d * Math.sin(t) * 0.62, z]; }
		const z = (r() - 0.5) * 0.8;
		for (;;) {
			const d = 45 * Math.sqrt(r()), t = r() * TAU, x = d * Math.cos(t), y = d * Math.sin(t), u = 0.883 * x + 0.469 * y;
			const v = 0.469 * x - 0.883 * y + 0.168 * u - 4.02 * Math.sin(0.108 * u) + 1;
			if (Math.min(Math.abs(v), Math.abs(v - 22), Math.abs(v + 22)) > 4.2) return [x * 0.07, y * 0.07, z];
		}
	} },
	{ move: STREAM, size: 0.21, light: 1, zoom: 1.45, point: r => { const n = Math.floor(r() * 5), x = (r() - 0.5) * 36, y = (n - 2) * 1.5 + (r() - 0.5) * 0.7; return [x, y, -n * 1.6 + (r() - 0.5) * 1.2]; } },
	{ move: DISC, size: 0.17, light: 0.85, zoom: 1.02, point: r => {
		if (r() < 0.16) return ball(r, 1.5 * Math.cbrt(r()));
		const k = Math.sqrt(r()), arm = Math.floor(r() * 3) * TAU / 3, t = arm + k * 5.2 + (r() + r() - 1) * 0.55, d = 1 + k * 9.5, y = (r() - 0.5) * 0.9 * (1 - k);
		return [d * Math.cos(t), y, d * Math.sin(t)];
	} },
	{ move: WHEEL, size: 0.22, light: 0.85, zoom: 1.05, point: r => { const u = r(), t = r() * TAU, k = r() * TAU, tube = 0.25 + 1.5 * u * u, d = 7.4 + tube * Math.cos(k); return [d * Math.cos(t) * 1.25, d * Math.sin(t) * 0.78, tube * Math.sin(k) * 1.6 - 1.5]; } },
];

/** The website's generator: the same numbers on every device. */
export function flockRandom(seed: number): Random {
	let state = seed >>> 0;
	return () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 4294967296; };
}
export const flockSeeds = () => Float32Array.from({ length: FLOCK_COUNT * 4 }, flockRandom(20261223));
export function flockPlaces(shape: number): Float32Array {
	const random = flockRandom(20261223 + shape * 7919), points = new Float32Array(FLOCK_COUNT * 3);
	for (let i = 0; i < FLOCK_COUNT; i++) points.set(FLOCK_SHAPES[shape].point(random), i * 3);
	return points;
}

const smooth = (k: number) => k * k * (3 - 2 * k);
/** Which two formations the flock is between `time` seconds after the work began, and how far along. */
export function flockStage(time: number): { from: number; to: number; mixing: number; size: number; light: number; zoom: number } {
	const cycle = FLOCK_HOLD + FLOCK_TURN, at = Math.max(0, time + (FLOCK_HOLD - LEAD)) / cycle, step = Math.floor(at);
	const from = step % FLOCK_SHAPES.length, to = (step + 1) % FLOCK_SHAPES.length;
	const mixing = Math.max(0, Math.min(1, ((at - step) * cycle - FLOCK_HOLD) / FLOCK_TURN)), k = smooth(mixing), a = FLOCK_SHAPES[from], b = FLOCK_SHAPES[to];
	return { from, to, mixing, size: a.size + (b.size - a.size) * k, light: a.light + (b.light - a.light) * k, zoom: a.zoom + (b.zoom - a.zoom) * k };
}

/** The website's "blue": deep and bright for most birds, a spark for some. */
const DEEP = [0.05, 0.13, 0.95], BRIGHT = [0.12, 0.62, 1], SPARK = [0.5, 0.16, 1];

// place(), seam() and fly() are the website's, without the pointer.
const birds = `#version 300 es
precision highp float;
layout(location=0) in vec3 shape;
layout(location=1) in vec4 seed;
layout(location=2) in vec3 a;
layout(location=3) in vec3 b;
uniform mat4 view; uniform float time, mixing, size, light, burst, far, ink; uniform vec2 kinds; uniform vec3 deep, bright, spark;
out vec4 color;
vec3 swirl(vec3 p,float t){return vec3(sin(p.y*.9+t)+cos(p.z*.7-t*.8),sin(p.z*.8+t*.9)+cos(p.x*.6+t*.7),sin(p.x*.7-t*.6)+cos(p.y*.9+t));}
vec3 place(vec3 home,float kind,float t){
  float loose=kind<.5?1.:kind<1.5?.035:kind<2.5?.16:kind<9.5?.09:.12;
  vec3 p=home;
  if(kind<.5){float w=t*.16*(.6+seed.x);float c=cos(w),s=sin(w);p.xz=mat2(c,-s,s,c)*p.xz;p.y+=sin(t*.5+home.x*.5)*.5;}
  else if(kind>1.5&&kind<2.5){float w=t*(.22+.10*seed.y);float c=cos(w),s=sin(w);p.xy=mat2(c,-s,s,c)*p.xy;}
  else if(kind>10.5){p.x=mod(p.x+t*1.7+18.,36.)-18.;p.y+=sin(p.x*.34+t*.7+home.z)*1.5+cos(p.x*.17-t*.4+home.y)*1.1;p.z+=sin(p.x*.25+t*.5)*1.6;}
  else if(kind>9.5){float w=t*.16;p.xz=mat2(cos(w),-sin(w),sin(w),cos(w))*p.xz;p.yz=mat2(.62,-.78,.78,.62)*p.yz;}
  else if(kind>8.5){float w=sin(t*.35)*.10;p.xz=mat2(cos(w),-sin(w),sin(w),cos(w))*p.xz;p.y+=sin(t*.8+home.x*.35)*.22;}
  return p+swirl(p*.5+seed.xyz*3.,t*.55)*loose;
}
float seam(vec3 home,float kind,float t){
  if(kind>10.5){float x=mod(home.x+t*1.7+18.,36.);return smoothstep(0.,2.5,x)*smoothstep(0.,2.5,36.-x);}
  return 1.;
}
vec3 fly(float t,float turn){
  vec3 p=mix(place(a,kinds.x,t),place(b,kinds.y,t),turn);
  p+=swirl(p*.35+seed.xyz*6.,t)*sin(turn*3.14159)*1.5;
  // Sideways more than towards the eye, or a few birds would fill a small tile.
  return p+normalize(seed.xyz-.5)*vec3(1.,1.,.3)*burst*(6.+20.*seed.w);
}
void main(){
  float turn=clamp(mixing*1.6-seed.w*.6,0.,1.);turn=turn*turn*(3.-2.*turn);
  vec3 p=fly(time,turn),q=fly(time+.045,turn);vec3 heading=q-p;
  vec2 calm=step(.5,kinds)*(1.-step(1.5,kinds));
  float still=calm.x*(1.-smoothstep(0.,.3,turn))+calm.y*smoothstep(.7,1.,turn);
  vec3 f=normalize(mix(heading*30.,vec3(-1.,0.,0.),mix(.12,.86,still))+vec3(-.02,0.,0.));
  vec3 up=normalize(vec3(.1,1.,.35)),r=normalize(cross(f,up));up=cross(r,f);
  float flap=.35+.55*sin(time*(5.+4.*seed.x)+seed.y*40.)*mix(1.,.15,still);
  float s=size*(.55+.9*seed.z);
  vec3 local=-f*shape.x+r*shape.y*cos(flap)+up*abs(shape.y)*sin(flap);
  vec3 n=normalize(up*cos(flap)-r*sign(shape.z)*sin(flap));
  vec4 c=view*vec4(p+local*s,1.);gl_Position=c;
  float facing=abs(dot(n,normalize(vec3(-.4,.8,.5))));
  float speed=clamp(length(heading)*7.,0.,1.);
  float h=fract(seed.x*.9+p.x*.035+p.y*.03+time*.02);
  vec3 col=mix(mix(deep,bright,smoothstep(0.,.55,h)),spark,smoothstep(.62,1.,h));
  float pale=step(.88,seed.y)*.9;
  float depth=smoothstep(far*2.2,far*.45,c.w)*smoothstep(far*.12,far*.5,c.w);
  float band=pow(max(0.,sin(p.x*.30+p.y*.22-time*1.05)),14.);
  float lit=light*(.25+1.25*facing+.5*speed+1.5*band)*depth;
  lit*=mix(seam(a,kinds.x,time),1.,smoothstep(.85,1.,turn))*mix(1.,seam(b,kinds.y,time),smoothstep(0.,.15,turn));
  // On a dark page the birds are light that adds up, as on the website. On a light page they are ink.
  vec3 glow=mix(col,vec3(.93,.97,1.),pale)*lit;
  float cover=clamp(lit*.8,0.,.94);
  color=mix(vec4(glow,clamp(max(glow.r,max(glow.g,glow.b)),0.,1.)),vec4(mix(col,deep*.5,pale)*.82*cover,cover),ink);
}`;
const paint = `#version 300 es
precision highp float;in vec4 color;out vec4 o;void main(){o=color;}`;

/** The website's camera: `distance` back, turned a little. */
export function flockView(ratio: number, distance: number, turnX: number, turnY: number): Float32Array {
	const f = 1 / Math.tan(0.42), near = 0.1, far = 90, a = Math.cos(turnY), b = Math.sin(turnY), c = Math.cos(turnX), d = Math.sin(turnX);
	const r = [a, d * b, -c * b, 0, 0, c, d, 0, b, -d * a, c * a, 0, 0, 0, -distance, 1];
	const p = [f / ratio, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, 2 * far * near / (near - far), 0];
	const out = new Float32Array(16);
	for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) out[i * 4 + j] = p[j] * r[i * 4] + p[4 + j] * r[i * 4 + 1] + p[8 + j] * r[i * 4 + 2] + p[12 + j] * r[i * 4 + 3];
	return out;
}
/** How far back the camera stands for a tile of this shape (width / height). */
export const flockDistance = (ratio: number, zoom: number) => 15.5 / zoom / Math.max(0.52, Math.min(1, ratio / 1.25));

export type FlockFrame = {
	/** Seconds since the job was made: what the birds fly by. */ time: number;
	/** Seconds since the work began: what the formations follow. */ worked: number;
	dark: boolean;
	/** 1 = full strength. Less while the job waits. */ strength: number;
	/** 0 to 1: the flock flies apart as the picture arrives. */ leaving: number;
	/** One picture of the mark, for people who asked for less motion. */ still?: boolean;
};

type Gpu = { gl: WebGL2RenderingContext; at: (name: string) => WebGLUniformLocation | null; places: WebGLBuffer[] };
// One context draws every tile, one after the other: a page may show ten jobs, and a browser gives out few contexts.
let stage: HTMLCanvasElement | null = null, gpu: Gpu | null = null, broken = false;

function prepare(): Gpu | null {
	if (broken) return null;
	if (!stage) {
		stage = document.createElement('canvas');
		stage.addEventListener('webglcontextlost', event => { event.preventDefault(); gpu = null; });
	}
	const gl = stage.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: true, depth: false, stencil: false, powerPreference: 'low-power' });
	if (!gl || gl.isContextLost()) { if (!gl) broken = true; return null; }
	const program = gl.createProgram()!;
	for (const [type, source] of [[gl.VERTEX_SHADER, birds], [gl.FRAGMENT_SHADER, paint]] as const) {
		const shader = gl.createShader(type)!;
		gl.shaderSource(shader, source); gl.compileShader(shader); gl.attachShader(program, shader);
	}
	gl.linkProgram(program);
	if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { broken = true; return null; }
	gl.useProgram(program);
	const buffer = (data: Float32Array) => { const made = gl.createBuffer()!; gl.bindBuffer(gl.ARRAY_BUFFER, made); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW); return made; };
	// Two wings, meeting along the body.
	const wing = (side: number) => [[0, 0], [0.27, 0], [0.77, 0.5], [0, 0], [0.77, 0.5], [0.5, 0.5]].flatMap(([x, y]) => [x - 0.3, y * side, side]);
	buffer(new Float32Array([...wing(1), ...wing(-1)]));
	gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
	buffer(flockSeeds());
	gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 0, 0); gl.vertexAttribDivisor(1, 1);
	for (const slot of [2, 3]) { gl.enableVertexAttribArray(slot); gl.vertexAttribDivisor(slot, 1); }
	const places = FLOCK_SHAPES.map((_, index) => buffer(flockPlaces(index)));
	const cache = new Map<string, WebGLUniformLocation | null>();
	gl.enable(gl.BLEND);
	for (const [name, value] of [['deep', DEEP], ['bright', BRIGHT], ['spark', SPARK]] as const) gl.uniform3fv(gl.getUniformLocation(program, name), value);
	return { gl, places, at: name => { if (!cache.has(name)) cache.set(name, gl.getUniformLocation(program, name)); return cache.get(name)!; } };
}

/** Draws one frame into a tile's own canvas. False where the machine has no WebGL: the caller draws its dots instead. */
export function drawFlock(canvas: HTMLCanvasElement, frame: FlockFrame): boolean {
	const scale = Math.min(window.devicePixelRatio || 1, 2), width = Math.round(canvas.clientWidth * scale), height = Math.round(canvas.clientHeight * scale);
	if (!width || !height) return true;
	gpu ??= prepare();
	const pen = gpu && canvas.getContext('2d');
	if (!gpu || !pen || !stage) return false;
	const { gl, at, places } = gpu;
	// Only ever grown, so tiles of different sizes do not make it be laid out again for each of them.
	if (stage.width < width || stage.height < height) { stage.width = Math.max(stage.width, width); stage.height = Math.max(stage.height, height); }
	if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
	const step = frame.still ? { ...flockStage(0), from: 2, to: 2, mixing: 0, size: FLOCK_SHAPES[2].size, light: FLOCK_SHAPES[2].light, zoom: FLOCK_SHAPES[2].zoom } : flockStage(frame.worked);
	const ratio = width / height, distance = flockDistance(ratio, step.zoom), time = frame.still ? 12 : frame.time + 12;
	gl.viewport(0, 0, width, height);
	gl.enable(gl.SCISSOR_TEST); gl.scissor(0, 0, width, height);
	gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
	if (frame.dark) gl.blendFunc(gl.ONE, gl.ONE); else gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
	gl.bindBuffer(gl.ARRAY_BUFFER, places[step.from]); gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 0, 0);
	gl.bindBuffer(gl.ARRAY_BUFFER, places[step.to]); gl.vertexAttribPointer(3, 3, gl.FLOAT, false, 0, 0);
	// The scene leans slowly from side to side, where the website leans to the pointer.
	gl.uniformMatrix4fv(at('view'), false, flockView(ratio, distance, 0.04, frame.still ? 0 : Math.sin(time * 0.21) * 0.14));
	gl.uniform1f(at('time'), time); gl.uniform1f(at('mixing'), step.mixing); gl.uniform1f(at('size'), step.size * 1.2); gl.uniform1f(at('far'), distance);
	// A tile is small: fewer birds than on the website, each a little larger and brighter.
	gl.uniform1f(at('light'), step.light * 1.9 * frame.strength * (1 - frame.leaving));
	// Birds fly in from all sides when the job begins, and out again when the picture is there.
	const opening = frame.still ? 0 : Math.pow(Math.max(0, 1 - frame.time / 1.9), 3) * 1.6;
	gl.uniform1f(at('burst'), opening + frame.leaving * frame.leaving * 0.9);
	gl.uniform1f(at('ink'), frame.dark ? 0 : 1);
	gl.uniform2f(at('kinds'), FLOCK_SHAPES[step.from].move, FLOCK_SHAPES[step.to].move);
	gl.drawArraysInstanced(gl.TRIANGLES, 0, 12, FLOCK_COUNT);
	pen.setTransform(1, 0, 0, 1, 0, 0);
	pen.clearRect(0, 0, width, height);
	pen.drawImage(stage, 0, stage.height - height, width, height, 0, 0, width, height);
	return true;
}
