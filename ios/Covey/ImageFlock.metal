// The flock of a picture in the making: the birds of the website, flown by the graphics card.
// place(), seam() and fly() are those of packages/desktop/frontend/src/lib/images/flock.ts: change both together.
#include <metal_stdlib>
using namespace metal;

struct FlockUniforms {
    float4x4 view;
    float time, mixing, size, light, burst, far, ink, pad;
    float2 kinds;
};
struct FlockVertex { float4 position [[position]]; float4 color; };

static float gmod(float x, float y) { return x - y * floor(x / y); }
static float2 turned(float2 p, float w) { float c = cos(w), s = sin(w); return float2(c * p.x + s * p.y, -s * p.x + c * p.y); }
static float3 swirl(float3 p, float t) {
    return float3(sin(p.y * .9 + t) + cos(p.z * .7 - t * .8), sin(p.z * .8 + t * .9) + cos(p.x * .6 + t * .7), sin(p.x * .7 - t * .6) + cos(p.y * .9 + t));
}
static float3 place(float3 home, float kind, float t, float4 seed) {
    float loose = kind < .5 ? 1. : kind < 1.5 ? .035 : kind < 2.5 ? .16 : kind < 9.5 ? .09 : .12;
    float3 p = home;
    if (kind < .5) { p.xz = turned(p.xz, t * .16 * (.6 + seed.x)); p.y += sin(t * .5 + home.x * .5) * .5; }
    else if (kind > 1.5 && kind < 2.5) { p.xy = turned(p.xy, t * (.22 + .10 * seed.y)); }
    else if (kind > 10.5) { p.x = gmod(p.x + t * 1.7 + 18., 36.) - 18.; p.y += sin(p.x * .34 + t * .7 + home.z) * 1.5 + cos(p.x * .17 - t * .4 + home.y) * 1.1; p.z += sin(p.x * .25 + t * .5) * 1.6; }
    else if (kind > 9.5) { p.xz = turned(p.xz, t * .16); p.yz = float2(.62 * p.y + .78 * p.z, -.78 * p.y + .62 * p.z); }
    else if (kind > 8.5) { p.xz = turned(p.xz, sin(t * .35) * .10); p.y += sin(t * .8 + home.x * .35) * .22; }
    return p + swirl(p * .5 + seed.xyz * 3., t * .55) * loose;
}
static float seam(float3 home, float kind, float t) {
    if (kind > 10.5) { float x = gmod(home.x + t * 1.7 + 18., 36.); return smoothstep(0., 2.5, x) * smoothstep(0., 2.5, 36. - x); }
    return 1.;
}
static float3 fly(float3 a, float3 b, float4 seed, float2 kinds, float burst, float t, float turn) {
    float3 p = mix(place(a, kinds.x, t, seed), place(b, kinds.y, t, seed), turn);
    p += swirl(p * .35 + seed.xyz * 6., t) * sin(turn * 3.14159) * 1.5;
    // Sideways more than towards the eye, or a few birds would fill a small picture.
    return p + normalize(seed.xyz - .5) * float3(1., 1., .3) * burst * (6. + 20. * seed.w);
}

vertex FlockVertex flock_vertex(uint vertexID [[vertex_id]], uint instanceID [[instance_id]],
                                const device packed_float3 *shapes [[buffer(0)]], const device float4 *seeds [[buffer(1)]],
                                const device packed_float3 *from [[buffer(2)]], const device packed_float3 *to [[buffer(3)]],
                                constant FlockUniforms &u [[buffer(4)]]) {
    const float3 deep = float3(.05, .13, .95), bright = float3(.12, .62, 1.), spark = float3(.5, .16, 1.);
    float3 shape = shapes[vertexID], a = from[instanceID], b = to[instanceID];
    float4 seed = seeds[instanceID];
    float turn = clamp(u.mixing * 1.6 - seed.w * .6, 0., 1.); turn = turn * turn * (3. - 2. * turn);
    float3 p = fly(a, b, seed, u.kinds, u.burst, u.time, turn), q = fly(a, b, seed, u.kinds, u.burst, u.time + .045, turn), heading = q - p;
    float2 calm = step(.5, u.kinds) * (1. - step(1.5, u.kinds));
    float still = calm.x * (1. - smoothstep(0., .3, turn)) + calm.y * smoothstep(.7, 1., turn);
    float3 f = normalize(mix(heading * 30., float3(-1., 0., 0.), mix(.12, .86, still)) + float3(-.02, 0., 0.));
    float3 up = normalize(float3(.1, 1., .35)), r = normalize(cross(f, up)); up = cross(r, f);
    float flap = .35 + .55 * sin(u.time * (5. + 4. * seed.x) + seed.y * 40.) * mix(1., .15, still);
    float s = u.size * (.55 + .9 * seed.z);
    float3 local = -f * shape.x + r * shape.y * cos(flap) + up * abs(shape.y) * sin(flap);
    float3 n = normalize(up * cos(flap) - r * sign(shape.z) * sin(flap));
    float4 c = u.view * float4(p + local * s, 1.);
    float facing = abs(dot(n, normalize(float3(-.4, .8, .5))));
    float speed = clamp(length(heading) * 7., 0., 1.);
    float h = fract(seed.x * .9 + p.x * .035 + p.y * .03 + u.time * .02);
    float3 col = mix(mix(deep, bright, smoothstep(0., .55, h)), spark, smoothstep(.62, 1., h));
    float pale = step(.88, seed.y) * .9;
    float depth = smoothstep(u.far * 2.2, u.far * .45, c.w) * smoothstep(u.far * .12, u.far * .5, c.w);
    float band = pow(max(0., sin(p.x * .30 + p.y * .22 - u.time * 1.05)), 14.);
    float lit = u.light * (.25 + 1.25 * facing + .5 * speed + 1.5 * band) * depth;
    lit *= mix(seam(a, u.kinds.x, u.time), 1., smoothstep(.85, 1., turn)) * mix(1., seam(b, u.kinds.y, u.time), smoothstep(0., .15, turn));
    // On a dark page the birds are light that adds up, as on the website. On a light page they are ink.
    float3 glow = mix(col, float3(.93, .97, 1.), pale) * lit;
    float cover = clamp(lit * .8, 0., .94);
    FlockVertex out;
    // The matrix is the website's, made for depths from -1 to 1. Here they run from 0 to 1.
    out.position = float4(c.x, c.y, (c.z + c.w) * .5, c.w);
    out.color = mix(float4(glow, clamp(max(glow.r, max(glow.g, glow.b)), 0., 1.)), float4(mix(col, deep * .5, pale) * .82 * cover, cover), u.ink);
    return out;
}

fragment float4 flock_fragment(FlockVertex in [[stage_in]]) { return in.color; }
