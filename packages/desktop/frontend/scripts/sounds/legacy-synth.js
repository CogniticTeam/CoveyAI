// The Web Audio synth that Covey Desktop used for notification sounds before
// public/sounds (src/lib/sound.ts up to the sound redesign), kept only so
// scripts/sounds/preview.mjs can play old and new side by side. Safe to
// delete together with that comparison.
let audioCtx = null;
const reverbCache = new WeakMap();
function getAudioContext() {
    if (!audioCtx) {
        const Ctor = window.AudioContext ??
            window.webkitAudioContext;
        audioCtx = new Ctor();
    }
    return audioCtx;
}
function getReverbImpulse(ctx) {
    const cached = reverbCache.get(ctx);
    if (cached)
        return cached;
    // 很短的双声道 room impulse：只负责给尾音增加空间，不制造明显回声。
    const length = Math.floor(ctx.sampleRate * 0.72);
    const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let channel = 0; channel < impulse.numberOfChannels; channel += 1) {
        const data = impulse.getChannelData(channel);
        for (let i = 0; i < length; i += 1) {
            const progress = i / length;
            const decay = Math.pow(1 - progress, 3.4);
            data[i] = (Math.random() * 2 - 1) * decay * (channel === 0 ? 0.92 : 1);
        }
    }
    reverbCache.set(ctx, impulse);
    return impulse;
}
/** 每次播放独立的输出总线，避免快速连续试听时音量包络互相覆盖。 */
function createOutputBus(ctx, volume) {
    const input = ctx.createGain();
    const dry = ctx.createGain();
    const wet = ctx.createGain();
    const reverb = ctx.createConvolver();
    const colour = ctx.createBiquadFilter();
    const compressor = ctx.createDynamicsCompressor();
    const output = ctx.createGain();
    dry.gain.value = 0.9;
    wet.gain.value = 0.14;
    reverb.buffer = getReverbImpulse(ctx);
    colour.type = 'lowpass';
    colour.frequency.value = 12_500;
    colour.Q.value = 0.22;
    compressor.threshold.value = -24;
    compressor.knee.value = 18;
    compressor.ratio.value = 3.2;
    compressor.attack.value = 0.004;
    compressor.release.value = 0.18;
    output.gain.value = Math.min(1, Math.max(0, volume)) * 0.72;
    input.connect(dry);
    dry.connect(colour);
    input.connect(reverb);
    reverb.connect(wet);
    wet.connect(colour);
    colour.connect(compressor);
    compressor.connect(output);
    output.connect(ctx.destination);
    const nodes = [input, dry, wet, reverb, colour, compressor, output];
    return {
        input,
        disposeAfter(seconds) {
            window.setTimeout(() => {
                for (const node of nodes)
                    node.disconnect();
            }, Math.ceil(seconds * 1000));
        },
    };
}
/** 平滑起音、自然衰减的单层泛音；每层都做轻微频率漂移，避免机械感。 */
function voice(ctx, destination, options) {
    const { frequency, startAt, duration, level, type = 'sine', attack = 0.008, pan = 0, detune = 0, glide = 0.996, } = options;
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const envelope = ctx.createGain();
    const stereo = ctx.createStereoPanner();
    const endAt = startAt + duration;
    osc.type = type;
    osc.detune.value = detune;
    osc.frequency.setValueAtTime(frequency, startAt);
    osc.frequency.exponentialRampToValueAtTime(frequency * glide, endAt);
    filter.type = 'lowpass';
    filter.frequency.value = Math.min(15_000, Math.max(3_800, frequency * 7));
    filter.Q.value = 0.35;
    stereo.pan.value = Math.min(1, Math.max(-1, pan));
    envelope.gain.setValueAtTime(0.0001, startAt);
    envelope.gain.linearRampToValueAtTime(Math.max(0.0001, level), startAt + attack);
    envelope.gain.exponentialRampToValueAtTime(0.0001, endAt);
    osc.connect(filter);
    filter.connect(envelope);
    envelope.connect(stereo);
    stereo.connect(destination);
    osc.start(startAt);
    osc.stop(endAt + 0.04);
}
/** 一颗带自然泛音的玻璃质感音符。 */
function bell(ctx, destination, frequency, startAt, duration, level, pan) {
    voice(ctx, destination, { frequency, startAt, duration, level, pan });
    voice(ctx, destination, {
        frequency: frequency * 2.01,
        startAt: startAt + 0.002,
        duration: duration * 0.68,
        level: level * 0.22,
        pan: -pan * 0.65,
        detune: 2,
    });
    voice(ctx, destination, {
        frequency: frequency * 3.98,
        startAt: startAt + 0.004,
        duration: duration * 0.4,
        level: level * 0.065,
        pan: pan * 0.4,
        detune: -3,
    });
}
/** 清脆音色的极短空气瞬态，让声音清楚但不尖锐。 */
function airTransient(ctx, destination, startAt) {
    const duration = 0.045;
    const buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * duration), ctx.sampleRate);
    const samples = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i += 1) {
        const decay = Math.pow(1 - i / samples.length, 3);
        samples[i] = (Math.random() * 2 - 1) * decay;
    }
    const source = ctx.createBufferSource();
    const highpass = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    source.buffer = buffer;
    highpass.type = 'highpass';
    highpass.frequency.value = 4_200;
    highpass.Q.value = 0.5;
    gain.gain.value = 0.035;
    source.connect(highpass);
    highpass.connect(gain);
    gain.connect(destination);
    source.start(startAt);
}
async function playSynth(kind, volume) {
    const ctx = getAudioContext();
    if (ctx.state === 'suspended')
        await ctx.resume().catch(() => undefined);
    const t = ctx.currentTime + 0.025;
    const bus = createOutputBus(ctx, volume);
    if (kind === 'ding') {
        bell(ctx, bus.input, 659.25, t, 0.62, 0.34, -0.12);
        bell(ctx, bus.input, 987.77, t + 0.075, 0.76, 0.27, 0.14);
    }
    else if (kind === 'crisp') {
        airTransient(ctx, bus.input, t);
        bell(ctx, bus.input, 783.99, t, 0.24, 0.3, -0.18);
        bell(ctx, bus.input, 1174.66, t + 0.07, 0.42, 0.3, 0.18);
    }
    else {
        voice(ctx, bus.input, { frequency: 392, startAt: t, duration: 0.7, level: 0.2, type: 'triangle', pan: -0.16, attack: 0.028 });
        voice(ctx, bus.input, { frequency: 493.88, startAt: t + 0.085, duration: 0.76, level: 0.17, type: 'triangle', pan: 0.08, attack: 0.032 });
        voice(ctx, bus.input, { frequency: 587.33, startAt: t + 0.17, duration: 0.82, level: 0.14, type: 'sine', pan: 0.18, attack: 0.035 });
    }
    bus.disposeAfter(1.9);
}

window.playLegacySound = playSynth;
