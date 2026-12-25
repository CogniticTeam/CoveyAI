// 语音识别：默认走 DeepSeek 语音转文字（经 Covey 服务端 /tochat/audio/transcriptions），
// 智谱 GLM-ASR-2512 只作回退。
//
// 架构（v5）：
//   1) 已登录 → POST {origin}/tochat/audio/transcriptions（服务端注入
//      DEEPSEEK_API_KEY 转发 DeepSeek ASR，与 iOS/网页的语音转文字同一接口）。
//      响应 JSON: { text, duration_ms }；错误 { detail: "..." }。
//   2) DeepSeek 不可用（网络中断、404 旧服务端、429、5xx）时回退智谱：
//      有自用 GLM Key（~/.tora/voice/voice-config.json）直连智谱，
//      否则走 Covey 免费 ASR 网关 {origin}/asr/v1/audio/transcriptions。
//      400/401/403/413 这类请求本身的问题不回退，直接报错。
//   3) 未登录但配置了自用 GLM Key → 直连智谱（DeepSeek 通道需要登录）。
//
//   · 渲染层录音（16kHz 单声道 Float32 PCM）→ IPC voice:transcribe →
//     主进程编码 WAV → multipart POST → 返回文本。
//   · 限制：DeepSeek 通道 ≤8MiB；智谱回退 ≤30s。录音在编码前截断到 28s，
//     两条通道都能接受。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

// 主进程加载 core 时完成旧数据迁移，语音模块使用同一数据根。
export const TORA_DIR = process.env.TORA_HOME || join(homedir(), '.tora');
export const VOICE_DIR = join(TORA_DIR, 'voice');
const CONFIG_FILE = join(VOICE_DIR, 'voice-config.json');

const COVEY_ORIGIN = 'https://api.cogniticteam.com';
const ASR_ENDPOINT = 'https://open.bigmodel.cn/api/paas/v4/audio/transcriptions';
const DEEPSEEK_ASR_PATH = '/tochat/audio/transcriptions';
const ZHIPU_GATEWAY_PATH = '/asr/v1/audio/transcriptions';
const ASR_MODEL = 'glm-asr-2512';
// 智谱回退上限 30s，留 2s 余量
const MAX_SECONDS = 28;
const SAMPLE_RATE = 16000;

function readConfig() {
  try {
    return JSON.parse(readFileSync(CONFIG_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function writeConfig(patch) {
  if (!existsSync(VOICE_DIR)) mkdirSync(VOICE_DIR, { recursive: true });
  const next = { ...readConfig(), ...patch };
  writeFileSync(CONFIG_FILE, JSON.stringify(next, null, 2));
  return next;
}

/** 配置 GLM-ASR 的 API Key（初始化时写入一次）。 */
export function setAsrApiKey(key) {
  writeConfig({ glmAsrKey: String(key || '').trim() });
  return voiceStatus();
}

/**
 * 资源状态（麦克风按钮用它决定能不能录音）。
 * 已登录走 DeepSeek（失败回退智谱）；未登录但有自用 GLM Key 则直连智谱。
 * @param {{token?: string|null}} [opts]
 */
export function voiceStatus(opts = {}) {
  const key = readConfig().glmAsrKey ?? '';
  const ready = !!(key || opts.token);
  return {
    dir: VOICE_DIR,
    modelReady: ready,
    packagesReady: ready,
    installed: ready,
    cloud: true,
    channel: opts.token ? 'deepseek' : (key ? 'byok' : 'none'),
  };
}

// ---------------------------------------------------------------- WAV 编码

/** Float32 [-1,1] PCM → 16-bit 单声道 WAV Buffer（超长截断到 MAX_SECONDS）。 */
export function encodeWav(samples) {
  const maxLen = SAMPLE_RATE * MAX_SECONDS;
  const src = samples.length > maxLen ? samples.subarray(0, maxLen) : samples;
  const dataLen = src.length * 2;
  const buf = Buffer.alloc(44 + dataLen);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataLen, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);       // fmt chunk 大小
  buf.writeUInt16LE(1, 20);        // PCM
  buf.writeUInt16LE(1, 22);        // 单声道
  buf.writeUInt32LE(SAMPLE_RATE, 24);
  buf.writeUInt32LE(SAMPLE_RATE * 2, 28); // 字节率
  buf.writeUInt16LE(2, 32);        // 块对齐
  buf.writeUInt16LE(16, 34);       // 位深
  buf.write('data', 36);
  buf.writeUInt32LE(dataLen, 40);
  for (let i = 0; i < src.length; i++) {
    const v = Math.max(-1, Math.min(1, src[i]));
    buf.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  return buf;
}

// ---------------------------------------------------------------- 转写

function errorDetail(text) {
  try {
    const j = JSON.parse(text);
    return String(j?.detail?.message ?? j?.detail ?? '').slice(0, 300);
  } catch {
    return '';
  }
}

function wavForm(wav, extra = {}) {
  const form = new FormData();
  for (const [k, v] of Object.entries(extra)) form.append(k, v);
  form.append('file', new Blob([wav], { type: 'audio/wav' }), 'voice-input.wav');
  return form;
}

/** 这些状态说明 DeepSeek 通道暂时不可用，可以换智谱再试一次。 */
function shouldFallback(status) {
  return status === 404 || status === 408 || status === 429 || status >= 500;
}

async function transcribeDeepSeek(wav, origin, token, fetchImpl) {
  let res;
  try {
    res = await fetchImpl(`${origin}${DEEPSEEK_ASR_PATH}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: wavForm(wav),
    });
  } catch (error) {
    const err = new Error(`DeepSeek 语音识别连接失败：${error?.message || error}`);
    err.fallback = true;
    throw err;
  }
  if (!res.ok) {
    const detail = errorDetail(await res.text().catch(() => ''));
    const err = new Error(detail || `DeepSeek 语音识别失败（HTTP ${res.status}）`);
    err.status = res.status;
    err.fallback = shouldFallback(res.status);
    throw err;
  }
  const json = await res.json();
  return String(json?.text ?? '').trim();
}

async function transcribeZhipu(wav, { key, token, origin }, fetchImpl) {
  const endpoint = key ? ASR_ENDPOINT : `${origin}${ZHIPU_GATEWAY_PATH}`;
  const res = await fetchImpl(endpoint, {
    method: 'POST',
    headers: { authorization: `Bearer ${key || token}` },
    body: wavForm(wav, { model: ASR_MODEL, stream: 'false' }),
  });
  if (!res.ok) {
    const detail = errorDetail(await res.text().catch(() => ''));
    throw new Error(`GLM-ASR HTTP ${res.status}：${detail}`);
  }
  const json = await res.json();
  return String(json?.text ?? '').trim();
}

/**
 * 转写 16kHz 单声道 PCM（渲染层经 IPC 送来的原始采样）。
 * 已登录：DeepSeek 优先，通道不可用时回退智谱；未登录：只有自用 GLM Key 可用。
 * @param {Float32Array} samples
 * @param {{token?: string|null, origin?: string, fetch?: typeof fetch, onFallback?: (error: Error) => void}} [opts]
 * @returns {Promise<string>} 识别文本（静音/空音频返回空串）
 */
export async function transcribeSamples(samples, opts = {}) {
  const key = readConfig().glmAsrKey ?? '';
  const token = opts.token ?? '';
  if (!key && !token) {
    throw new Error('未登录 Covey 账号，语音识别不可用');
  }
  if (!samples || samples.length < SAMPLE_RATE * 0.2) return ''; // <0.2s 视为误触

  const wav = encodeWav(samples);
  const origin = String(opts.origin || COVEY_ORIGIN).replace(/\/+$/, '');
  const fetchImpl = opts.fetch || fetch;
  if (!token) return transcribeZhipu(wav, { key, token, origin }, fetchImpl);
  try {
    return await transcribeDeepSeek(wav, origin, token, fetchImpl);
  } catch (error) {
    if (!error?.fallback) throw error;
    opts.onFallback?.(error);
    try {
      return await transcribeZhipu(wav, { key, token, origin }, fetchImpl);
    } catch {
      // 回退也失败时报 DeepSeek 的原始错误，主通道的问题更有用。
      throw error;
    }
  }
}
