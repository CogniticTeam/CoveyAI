// The live flock beside the sign-in form: thousands of folded chevrons drawn with WebGL2 and no library.
// Made from the website's flock (website/src/flock/engine.ts). Its own here: the rising flight (kind 12), daylight for the
// light theme, and the formations in shapes.ts.
//
// Every bird knows a place in each formation. The page says which two formations it is between
// (a number slides from one to the next), and the vertex shader does the flying, so
// the main thread only sends a few numbers per frame. Light is added in three passes: the birds,
// a blurred copy, and a last pass that puts both together.
import { palettes, type Palette } from './palettes';
import { build, type Formation, type Places } from './shapes';
export type { Formation } from './shapes';

const birds = `#version 300 es
precision highp float;
layout(location=0) in vec3 shape;   // the folded chevron: x along the body, y along the wing, z = side
layout(location=1) in vec4 seed;
layout(location=2) in vec3 a;       // place in the formation being left
layout(location=3) in vec3 b;       // place in the formation being joined
uniform mat4 view; uniform float time, mixing, size, light, burst, punch, far, presence; uniform vec2 crowd; uniform vec3 pointer; uniform vec2 kinds; uniform vec3 deep, bright, spark;
out vec3 color;
vec3 swirl(vec3 p,float t){return vec3(sin(p.y*.9+t)+cos(p.z*.7-t*.8),sin(p.z*.8+t*.9)+cos(p.x*.6+t*.7),sin(p.x*.7-t*.6)+cos(p.y*.9+t));}
vec3 place(vec3 home,float kind,float t){
  float loose=kind>11.5?.30:kind<.5?1.:kind<1.5?.035:kind<2.5?.16:kind<3.5?.12:kind<4.5?.10:kind<5.5?.05:kind<7.5?.10:kind<8.5?.035:kind<9.5?.09:.12;
  vec3 p=home;
  if(kind<.5){float w=t*.16*(.6+seed.x);float c=cos(w),s=sin(w);p.xz=mat2(c,-s,s,c)*p.xz;p.y+=sin(t*.5+home.x*.5)*.5;}
  else if(kind>1.5&&kind<2.5){float w=t*(.22+.10*seed.y);float c=cos(w),s=sin(w);p.xy=mat2(c,-s,s,c)*p.xy;}
  else if(kind>2.5&&kind<3.5){p.z=mod(p.z+t*3.4+40.,44.)-36.;float w=p.z*.05+t*.05;p.xy=mat2(cos(w),-sin(w),sin(w),cos(w))*p.xy;}
  else if(kind>3.5&&kind<4.5)p.y+=sin(p.x*.42+t*1.1)*.9+cos(p.z*.5+t*.8)*.6;
  else if(kind>11.5){
    // Three bands of birds climb and wind round each other, wider and narrower as they go.
    p.y=mod(p.y+t*1.25+16.,32.)-16.;float w=p.y*.24+t*.20,wide=1.+.42*sin(p.y*.27-t*.42);p.xz=mat2(cos(w),-sin(w),sin(w),cos(w))*p.xz*wide;
    p.x+=sin(p.y*.17+t*.31)*1.9;p.z+=cos(p.y*.13-t*.23)*1.4;}
  else if(kind>10.5){p.x=mod(p.x+t*1.7+18.,36.)-18.;p.y+=sin(p.x*.34+t*.7+home.z)*1.5+cos(p.x*.17-t*.4+home.y)*1.1;p.z+=sin(p.x*.25+t*.5)*1.6;}
  else if(kind>9.5){float w=t*.16;p.xz=mat2(cos(w),-sin(w),sin(w),cos(w))*p.xz;p.yz=mat2(.62,-.78,.78,.62)*p.yz;}
  else if(kind>8.5){float w=sin(t*.35)*.10;p.xz=mat2(cos(w),-sin(w),sin(w),cos(w))*p.xz;p.y+=sin(t*.8+home.x*.35)*.22;}
  else if(kind>7.5){float w=sin(t*.45)*.42;p.xz=mat2(cos(w),-sin(w),sin(w),cos(w))*p.xz;p.y+=sin(t*.7)*.16;}
  else if(kind>6.5)p.y+=sin(t*.9+1.7*(step(-2.1,home.x)+step(2.1,home.x))+2.3*(step(-2.1,home.y)+step(2.1,home.y)))*.35;
  else if(kind>4.5){float w=t*.25;p.xz=mat2(cos(w),-sin(w),sin(w),cos(w))*p.xz;}
  return p+swirl(p*.5+seed.xyz*3.,t*.55)*loose;
}
// The tunnel and the stream begin again at their ends. A bird goes dark before it is moved there.
float seam(vec3 home,float kind,float t){
  if(kind>2.5&&kind<3.5){float z=mod(home.z+t*3.4+40.,44.);return smoothstep(0.,3.,z)*smoothstep(0.,3.,44.-z);}
  if(kind>11.5){float y=mod(home.y+t*1.25+16.,32.);return smoothstep(0.,3.,y)*smoothstep(0.,3.,32.-y);}
  if(kind>10.5){float x=mod(home.x+t*1.7+18.,36.);return smoothstep(0.,2.5,x)*smoothstep(0.,2.5,36.-x);}
  return 1.;
}
vec3 fly(float t,float turn){
  vec3 p=mix(place(a,kinds.x,t),place(b,kinds.y,t),turn);
  float arc=sin(turn*3.14159);
  p+=swirl(p*.35+seed.xyz*6.,t)*arc*1.5;
  p+=normalize(seed.xyz-.5)*burst*(6.+20.*seed.w);
  vec3 away=p-pointer;float near=exp(-dot(away,away)*.30/(1.+punch*7.))*presence;
  return p+away/sqrt(dot(away,away)+.12)*near*(1.7+punch*4.5);
}
void main(){
  float turn=clamp(mixing*1.6-seed.w*.6,0.,1.);turn=turn*turn*(3.-2.*turn);
  vec3 p=fly(time,turn),q=fly(time+.045,turn);vec3 heading=q-p;
  vec2 calm=step(.5,kinds)*(1.-step(1.5,kinds))+step(7.5,kinds)*(1.-step(8.5,kinds));
  // Birds that hold a shape face one way. Each turns to it as it arrives, not all at one moment.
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
  vec3 white=vec3(.93,.97,1.);
  float h=fract(seed.x*.9+p.x*.035+p.y*.03+time*.02);
  vec3 col=mix(mix(deep,bright,smoothstep(0.,.55,h)),spark,smoothstep(.62,1.,h));
  col=mix(col,white,step(.88,seed.y)*.9);
  if(kinds.x>4.5&&kinds.x<5.5||kinds.y>4.5&&kinds.y<5.5){float k=(kinds.x>4.5&&kinds.x<5.5?1.-mixing:0.)+(kinds.y>4.5&&kinds.y<5.5?mixing:0.);vec3 green=mix(vec3(.02,.42,.20),vec3(.25,1.,.55),seed.x);green=mix(green,seed.x>.5?vec3(1.,.62,.12):vec3(1.,.16,.14),step(.90,seed.y));col=mix(col,green,k);}
  float depth=smoothstep(far*2.2,far*.45,c.w)*smoothstep(far*.12,far*.5,c.w);
  // A band of light runs through the flock.
  float band=pow(max(0.,sin(p.x*.30+p.y*.22-time*1.05)),14.);
  color=col*light*(.25+1.25*facing+.5*speed+1.5*band)*depth;
  color*=mix(seam(a,kinds.x,time),1.,smoothstep(.85,1.,turn))*mix(1.,seam(b,kinds.y,time),smoothstep(0.,.15,turn));
  // When there are to be fewer birds, the last ones fade out.
  color*=clamp((crowd.x-float(gl_InstanceID))/crowd.y,0.,1.);
}`;
const birdLight = `#version 300 es
precision highp float;in vec3 color;out vec4 o;void main(){o=vec4(color,1.);}`;
const screen = `#version 300 es
out vec2 uv;void main(){uv=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(uv*2.-1.,0.,1.);}`;
const blur = `#version 300 es
precision highp float;in vec2 uv;out vec4 o;uniform sampler2D from;uniform vec2 dir;uniform float cut;
void main(){vec3 c=vec3(0.);float w[5]=float[](.227,.194,.121,.054,.016);for(int i=-4;i<=4;i++){vec3 s=texture(from,uv+dir*float(i)).rgb;c+=max(s-cut,0.)*w[abs(i)];}o=vec4(c,1.);}`;
const finish = `#version 300 es
precision highp float;in vec2 uv;out vec4 o;uniform sampler2D base,near,far;uniform float time,ratio,fade,day;uniform vec2 glow;uniform float dim;uniform vec3 deep;
float n(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);}
void main(){vec2 d=(uv-glow)*vec2(ratio,1.);float a=exp(-dot(d,d)*3.2);
  vec3 ground=vec3(.0085,.0125,.038)+(deep*.17+vec3(.004,.02,.036))*a*(.35+.65*dim);
  vec3 c=ground+texture(base,uv).rgb+texture(near,uv).rgb*.55+texture(far,uv).rgb*1.05;
  if(day>.5){
    // The same birds by daylight: what glows at night is ink here, on a pale sky.
    vec3 glowing=texture(base,uv).rgb+texture(near,uv).rgb*.30+texture(far,uv).rgb*.42;
    float ink=1.-exp(-dot(glowing,vec3(.38,.42,.34))*1.55);
    vec3 hue=glowing/(max(glowing.r,max(glowing.g,glowing.b))+.0001);
    vec3 sky=mix(vec3(.835,.885,.975),vec3(.945,.962,.992),smoothstep(0.,1.,uv.y*.8+.15*sin(uv.x*3.)))+vec3(.03,.025,.01)*a;
    vec3 bird=mix(hue*vec3(.34,.50,.98),deep*vec3(1.2,1.3,.78),.42);
    vec3 page=mix(sky,bird,clamp(ink,0.,.96))+(n(uv*900.+fract(time))-.5)*.010;
    o=vec4(mix(vec3(.886,.918,.980),page,fade),1.);return;}
  c=c/(1.+c*.32);c*=1.-.35*dot(uv-.5,uv-.5)*2.;c=pow(c,vec3(.88));c+=(n(uv*900.+fract(time))-.5)*.012;
  o=vec4(mix(vec3(.0235,.0314,.0784),c,fade),1.);}`;

export type Pose = { /** 1.4 = 40% of the way from formation 1 to 2 of `path`. */ at: number; path: Formation[]; x?: number; y?: number; zoom?: number; /** How bright: 1 on an open stage, less behind words. */ dim?: number; colours: [Palette, Palette, number] };
export type Flock = { pose: (pose: Pose) => void; point: (x: number, y: number) => void; /** still: draw the wanted pose at once, as one picture. */ frame: (now: number, still?: boolean) => void; kick: () => void; destroy: () => void; /** Fewer and coarser birds below 1. */ quality: number; /** Slow down and stop; `settled` once that is done. */ resting: boolean; /** Drawn for a light page. */ day: boolean; settled: () => boolean; /** After the browser gave a lost WebGL context back. */ restore: () => void };

export function createFlock(canvas: HTMLCanvasElement, count: number, opening: boolean): Flock | null {
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, failIfMajorPerformanceCaveat: true, powerPreference: 'high-performance' });
  if (!gl) return null;
  let state = 20261223;
  const random = () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 4294967296; };
  const seeds = Float32Array.from({ length: count * 4 }, random);
  // Two wings, meeting along the body.
  const wing = (side: number) => [[0, 0], [.27, 0], [.77, .5], [0, 0], [.77, .5], [.5, .5]].flatMap(([x, y]) => [x - .3, y * side, side]);
  // Built when first needed; a page uses three or four.
  const known = new Map<Formation, Places>();
  const places = (name: Formation) => { let made = known.get(name); if (!made) known.set(name, made = build(name, count)); return made; };
  const program = (vertex: string, fragment: string) => {
    const made = gl.createProgram()!;
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = gl.createShader(type)!; gl.shaderSource(shader, source); gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? 'shader');
      gl.attachShader(made, shader);
    }
    gl.linkProgram(made);
    if (!gl.getProgramParameter(made, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(made) ?? 'program');
    const cache = new Map<string, WebGLUniformLocation | null>();
    return { use: () => gl.useProgram(made), at: (name: string) => { if (!cache.has(name)) cache.set(name, gl.getUniformLocation(made, name)); return cache.get(name)!; } };
  };
  /** Everything that lives on the graphics card, apart from the pictures below. Where the flock is lives outside, so it survives a lost context. */
  const prepare = () => {
    const float = !!gl.getExtension('EXT_color_buffer_float') || !!gl.getExtension('EXT_color_buffer_half_float');
    const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
    const buffer = (data: Float32Array, slot: number, width: number, each: number, usage: number = gl.STATIC_DRAW) => {
      const made = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, made); gl.bufferData(gl.ARRAY_BUFFER, data, usage);
      gl.enableVertexAttribArray(slot); gl.vertexAttribPointer(slot, width, gl.FLOAT, false, 0, 0); gl.vertexAttribDivisor(slot, each); return made;
    };
    buffer(new Float32Array([...wing(1), ...wing(-1)]), 0, 3, 0);
    buffer(seeds, 1, 4, 1);
    const slots = [buffer(new Float32Array(count * 3), 2, 3, 1, gl.DYNAMIC_DRAW), buffer(new Float32Array(count * 3), 3, 3, 1, gl.DYNAMIC_DRAW)];
    return { float, vao, slots, holding: [null, null] as (Formation | null)[], bird: program(birds, birdLight), blurring: program(screen, blur), last: program(screen, finish) };
  };
  let gpu = prepare();
  const hold = (slot: number, name: Formation) => { if (gpu.holding[slot] === name) return; gpu.holding[slot] = name; gl.bindBuffer(gl.ARRAY_BUFFER, gpu.slots[slot]); gl.bufferData(gl.ARRAY_BUFFER, places(name).points, gl.DYNAMIC_DRAW); };

  // Smooth edges: birds are drawn into a multisampled buffer first.
  let smooth: { frame: WebGLFramebuffer; store: WebGLRenderbuffer } | null = null;
  type Target = { frame: WebGLFramebuffer; texture: WebGLTexture; w: number; h: number };
  let targets: Target[] = [], width = 0, height = 0;
  const target = (w: number, h: number): Target => {
    const texture = gl.createTexture()!; gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gpu.float ? gl.RGBA16F : gl.RGBA8, w, h, 0, gl.RGBA, gpu.float ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, null);
    for (const [key, value] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, key, value);
    const frame = gl.createFramebuffer()!; gl.bindFramebuffer(gl.FRAMEBUFFER, frame); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    return { frame, texture, w, h };
  };
  const drop = () => { if (smooth) { gl.deleteFramebuffer(smooth.frame); gl.deleteRenderbuffer(smooth.store); smooth = null; } for (const { frame, texture } of targets) { gl.deleteFramebuffer(frame); gl.deleteTexture(texture); } targets = []; };

  let wanted: Pose = { at: 0, path: ['rise'], colours: ['blue', 'blue', 0] };
  // `path` is what the flock flies along: the page's `route`, or on the way to a new route a detour that
  // starts where the flock is and joins the route at `base`. A long jump down the page is a detour too. `lead` is how much later things are in it.
  let route: Formation[] = [], path: Formation[] = ['rise'], lead = 0, base = 0, drawn = false;
  const now_ = { at: 0, x: 0, y: 0, zoom: 1, dim: 0, colours: palettes.blue.flat() };
  const soon = { x: 0, y: 0, zoom: 1 };
  // The clock only counts what is shown, so time spent in a hidden tab or asleep does not move a bird.
  let clock = 12, rate = 1, age = 0, shade = 0, before = 0, shown = count, speed = 0;
  let aim: [number, number] | null = null, pointer = [0, 0], tilt = [0, 0], presence = 0, blast = 0, punch = 0;
  function reroute(next: Pose) {
    route = next.path; lead = base = 0;
    if (!drawn) { path = [...route]; now_.at = next.at; return; }
    const at = Math.max(0, Math.min(path.length - 1, now_.at)), from = Math.floor(at), k = at - from, here = k ? path.slice(from, from + 2) : [path[from]];
    const same = route.findIndex((name, i) => name === here[0] && (!k || route[i + 1] === here[1]) && Math.abs(i + k - next.at) <= 1);
    if (same >= 0) { path = [...route]; now_.at = same + k; return; }
    // Finish the change under way, then join the new route where the page is, not at its beginning.
    base = Math.min(route.length - 1, Math.floor(next.at));
    const met = here.at(-1) === route[base] ? 1 : 0;
    path = [...here, ...route.slice(base + met)]; lead = here.length - met - base; now_.at = k;
  }
  const flock: Flock = {
    quality: 1, resting: false, day: false, frame,
    pose: next => { if (next.path.join() !== route.join() || next.at < base || Math.abs(next.at + lead - now_.at) > 2.2) reroute(next); wanted = next; },
    point: (x, y) => { aim = Math.abs(x) > 5 ? null : [x, y]; },
    kick: () => { blast = 1; },
    settled: () => rate < .02 && Math.abs(wanted.at + lead - now_.at) < .01,
    restore: () => { smooth = null; targets = []; width = height = 0; gpu = prepare(); shade = 0; },
    destroy: () => { drop(); gl.getExtension('WEBGL_lose_context')?.loseContext(); },
  };
  function resize() {
    const scale = Math.min(devicePixelRatio || 1, 2) * flock.quality;
    const w = Math.max(2, Math.round(canvas.clientWidth * scale)), h = Math.max(2, Math.round(canvas.clientHeight * scale));
    if (w === width && h === height) return;
    canvas.width = width = w; canvas.height = height = h; drop();
    const part = (by: number) => target(Math.max(1, Math.round(w / by)), Math.max(1, Math.round(h / by)));
    const store = gl!.createRenderbuffer()!, frame = gl!.createFramebuffer()!, format = gpu.float ? gl!.RGBA16F : gl!.RGBA8;
    const samples = (gl!.getInternalformatParameter(gl!.RENDERBUFFER, format, gl!.SAMPLES) as Int32Array | null)?.find(value => value <= 4) ?? 0;
    gl!.bindRenderbuffer(gl!.RENDERBUFFER, store); gl!.renderbufferStorageMultisample(gl!.RENDERBUFFER, samples, format, w, h);
    gl!.bindFramebuffer(gl!.FRAMEBUFFER, frame); gl!.framebufferRenderbuffer(gl!.FRAMEBUFFER, gl!.COLOR_ATTACHMENT0, gl!.RENDERBUFFER, store);
    if (gl!.checkFramebufferStatus(gl!.FRAMEBUFFER) === gl!.FRAMEBUFFER_COMPLETE) smooth = { frame, store }; else { gl!.deleteFramebuffer(frame); gl!.deleteRenderbuffer(store); }
    targets = [part(1), part(3), part(3), part(9), part(9)];
  }
  function matrix(ratio: number, distance: number, turnX: number, turnY: number, dx: number, dy: number) {
    const f = 1 / Math.tan(.42), near = .1, far = 90, a = Math.cos(turnY), b = Math.sin(turnY), c = Math.cos(turnX), d = Math.sin(turnX);
    const r = [a, d * b, -c * b, 0, 0, c, d, 0, b, -d * a, c * a, 0, dx, dy, -distance, 1];
    const p = [f / ratio, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, 2 * far * near / (near - far), 0];
    const out = new Float32Array(16);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) out[i * 4 + j] = p[j] * r[i * 4] + p[4 + j] * r[i * 4 + 1] + p[8 + j] * r[i * 4 + 2] + p[12 + j] * r[i * 4 + 3];
    return out;
  }
  function pass(to: Target | null, from: Target, dx: number, dy: number, cut: number) {
    gl!.bindFramebuffer(gl!.FRAMEBUFFER, to!.frame); gl!.viewport(0, 0, to!.w, to!.h); const { blurring } = gpu; blurring.use();
    gl!.activeTexture(gl!.TEXTURE0); gl!.bindTexture(gl!.TEXTURE_2D, from.texture);
    gl!.uniform1i(blurring.at('from'), 0); gl!.uniform2f(blurring.at('dir'), dx / to!.w, dy / to!.h); gl!.uniform1f(blurring.at('cut'), cut); gl!.drawArrays(gl!.TRIANGLES, 0, 3);
  }
  function frame(ms: number, still = false) {
    const start = still || !drawn;
    if (!drawn) { before = ms; shown = count * Math.max(.4, flock.quality); }
    resize();
    const { bird, last, vao } = gpu, step = Math.max(0, Math.min(.05, (ms - before) / 1000)), near = (speed: number) => 1 - Math.exp(-step * speed); before = ms;
    rate = still ? 0 : rate + ((flock.resting ? 0 : 1) - rate) * near(5); clock += step * rate;
    if (still) age = shade = 99; else { age += step; shade += step / .7; }
    const time = clock;
    const ease = start ? 1 : near(4.2), goal = wanted.at + lead;
    // Changes of formation gather speed and slow down, at most two and a half a second.
    speed += (Math.max(-2.5, Math.min(2.5, (goal - now_.at) * 4.5)) - speed) * near(12);
    const next = now_.at + speed * step, there = still || (goal - now_.at) * (goal - next) <= 0;
    now_.at = there ? goal : Math.max(0, next); if (there) speed = 0;
    if (still) now_.at = Math.round(now_.at); else if (Math.abs(goal - now_.at) < .0005 && Math.abs(speed) < .01) now_.at = goal;
    if ((lead || base) && now_.at >= lead + base) { path = [...route]; now_.at -= lead; lead = base = 0; }
    drawn = true; blast *= Math.exp(-step * 2.6); punch += (blast - punch) * near(16);
    shown += (count * Math.max(.4, flock.quality) - shown) * near(1.5);
    // Two steps, so that the scene also starts to move gently.
    const glide = start ? 1 : near(8.5);
    for (const [key, rest] of [['x', 0], ['y', 0], ['zoom', 1]] as const) { soon[key] += ((wanted[key] ?? rest) - soon[key]) * glide; now_[key] += (soon[key] - now_[key]) * glide; }
    const [one, two, share] = wanted.colours, other = palettes[two].flat();
    now_.colours = palettes[one].flat().map((value, i) => now_.colours[i] + (value + (other[i] - value) * share - now_.colours[i]) * ease);
    now_.dim += ((wanted.dim ?? 1) - now_.dim) * ease;
    // Where the pointer pushes, how much, and how far the scene leans to it. Without a pointer all three let go slowly.
    if (aim) { const to = aim; pointer = presence < .02 ? [...to] : pointer.map((value, i) => value + (to[i] - value) * near(9)); }
    presence += ((aim ? 1 : 0) - presence) * near(aim ? 9 : 4); tilt = tilt.map((value, i) => value + ((aim?.[i] ?? 0) - value) * near(aim ? 6 : 3));
    const ratio = width / height, fit = Math.min(1, ratio / 1.25);
    const at = Math.max(0, Math.min(path.length - 1, now_.at)), from = Math.min(path.length - 1, Math.floor(at)), to = Math.min(path.length - 1, from + 1);
    hold(0, path[from]); hold(1, path[to]);
    const distance = 15.5 / now_.zoom / Math.max(.52, fit);
    const [px, py] = tilt;
    const view = matrix(ratio, distance, -py * .10 + .04, px * .16, now_.x, now_.y);

    gl!.bindFramebuffer(gl!.FRAMEBUFFER, smooth?.frame ?? targets[0].frame); gl!.viewport(0, 0, width, height); gl!.clearColor(0, 0, 0, 1); gl!.clear(gl!.COLOR_BUFFER_BIT);
    gl!.enable(gl!.BLEND); gl!.blendFunc(gl!.ONE, gl!.ONE); gl!.bindVertexArray(vao); bird.use();
    gl!.uniformMatrix4fv(bird.at('view'), false, view); gl!.uniform1f(bird.at('time'), time); gl!.uniform1f(bird.at('mixing'), at - from);
    const { size: sizeA, light: lightA, move: moveA } = places(path[from]), { size: sizeB, light: lightB, move: moveB } = places(path[to]), k = at - from;
    gl!.uniform1f(bird.at('size'), sizeA + (sizeB - sizeA) * k); gl!.uniform1f(bird.at('light'), (lightA + (lightB - lightA) * k) * Math.sqrt(9000 / count) * now_.dim); gl!.uniform1f(bird.at('punch'), punch); gl!.uniform1f(bird.at('presence'), presence); gl!.uniform2f(bird.at('crowd'), shown * 1.06, count * .06); gl!.uniform1f(bird.at('far'), distance); gl!.uniform1f(bird.at('burst'), opening ? Math.pow(Math.max(0, 1 - age / 1.9), 3) * 1.6 : 0);
    const reach = distance * Math.tan(.42); gl!.uniform3f(bird.at('pointer'), pointer[0] * reach * ratio - now_.x, pointer[1] * reach - now_.y, 0);
    gl!.uniform2f(bird.at('kinds'), moveA, moveB); ['deep', 'bright', 'spark'].forEach((name, i) => gl!.uniform3fv(bird.at(name), now_.colours.slice(i * 3, i * 3 + 3)));
    gl!.drawArraysInstanced(gl!.TRIANGLES, 0, 12, Math.min(count, Math.ceil(shown * 1.06)));
    gl!.disable(gl!.BLEND);
    if (smooth) { gl!.bindFramebuffer(gl!.READ_FRAMEBUFFER, smooth.frame); gl!.bindFramebuffer(gl!.DRAW_FRAMEBUFFER, targets[0].frame); gl!.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl!.COLOR_BUFFER_BIT, gl!.NEAREST); }
    pass(targets[1], targets[0], 1, 0, .18); pass(targets[2], targets[1], 0, 1, 0); pass(targets[3], targets[2], 1.2, 0, 0); pass(targets[4], targets[3], 0, 1.2, 0); pass(targets[3], targets[4], 2, 0, 0); pass(targets[4], targets[3], 0, 2, 0);
    gl!.bindFramebuffer(gl!.FRAMEBUFFER, null); gl!.viewport(0, 0, width, height); last.use();
    [targets[0], targets[2], targets[4]].forEach((item, i) => { gl!.activeTexture(gl!.TEXTURE0 + i); gl!.bindTexture(gl!.TEXTURE_2D, item.texture); gl!.uniform1i(last.at(['base', 'near', 'far'][i]), i); });
    gl!.uniform1f(last.at('time'), time); gl!.uniform1f(last.at('ratio'), ratio); gl!.uniform1f(last.at('day'), flock.day ? 1 : 0); gl!.uniform1f(last.at('fade'), Math.min(1, shade)); gl!.uniform1f(last.at('dim'), now_.dim); gl!.uniform3fv(last.at('deep'), now_.colours.slice(0, 3));
    gl!.uniform2f(last.at('glow'), .5 + now_.x * .02 + px * .05, .55 + now_.y * .03 + py * .05); gl!.drawArrays(gl!.TRIANGLES, 0, 3);
  }
  return flock;
}
