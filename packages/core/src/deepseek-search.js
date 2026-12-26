// DeepSeek Search API, through the Covey service (POST <account>/tochat/deepseek/proxy/v1/tools/search).
//
// The service adds the official key, so the key never reaches this device and every model (official, custom,
// ChatGPT account) searches the same way. Searching needs a signed-in account and takes nothing from the
// allowance; only the text handed to the model counts as input. There is no other search service behind it:
// when it cannot answer, the person is told why.
// Request and answer are DeepSeek's own: https://api-docs.deepseek.com/zh-cn/guides/search/
import { builtinAuth } from './builtin-models.js';
import { modelFetch } from './model-transport.js';

const PATH = '/tochat/deepseek/proxy/v1/tools/search';
const MAX_QUERY = 1000;
const MAX_ANSWER = 4 * 1024 * 1024;
// A search only reads, and one that failed is not billed, so it may be sent once more.
const AGAIN = new Set([408, 500, 502, 503, 504]);

/** What the model reads. The app shows its own wording for `code`, in the person's language. */
const REASONS = {
  'signed-out': '联网搜索需要登录 Covey 账号。请告诉用户先登录；不要改用其他搜索网站绕过。',
  'rate-limited': '搜索次数过多，请稍后再试。',
  blocked: '搜索内容没有通过 DeepSeek 的内容审核。',
  'no-image': '对话里没有找到用户附上的图片。请让用户把要查找的图片附在消息里。',
  'image-invalid': '这张图片无法用于搜索：格式不受支持（支持 JPEG、PNG、GIF、WebP），或单边不在 10～8192 像素之间。',
  'image-too-large': '图片太大，无法用于搜索。请换一张小一些的图片。',
  timeout: '搜索超时，请稍后再试。',
  network: '连接不上搜索服务，请检查网络后再试。',
  unavailable: 'DeepSeek 搜索暂不可用，请稍后再试。',
};

export class SearchError extends Error {
  constructor(code, { retryable = true } = {}) {
    super(REASONS[code] ?? REASONS.unavailable);
    this.code = code;
    this.retryable = retryable;
  }
}

async function readAnswer(response) {
  const reader = response.body?.getReader?.();
  if (!reader) return response.text();
  const decoder = new TextDecoder();
  let text = '', size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > MAX_ANSWER) { await reader.cancel().catch(() => {}); throw new SearchError('unavailable'); }
    text += decoder.decode(value, { stream: true });
  }
}

function refusal(status, detail, withImage) {
  if (status === 401) return new SearchError('signed-out', { retryable: false });
  if (status === 429) return new SearchError('rate-limited');
  if (status === 400 && /content exists risk/i.test(detail)) return new SearchError('blocked', { retryable: false });
  if (withImage && status === 413) return new SearchError('image-too-large', { retryable: false });
  if (withImage && status === 400) return new SearchError('image-invalid', { retryable: false });
  return new SearchError('unavailable', { retryable: status >= 500 || status === 408 });
}

const pause = (ms, signal) => new Promise((resolve, reject) => {
  const stop = () => { clearTimeout(timer); reject(signal.reason); };
  const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);
  if (signal?.aborted) stop();
  else signal?.addEventListener('abort', stop, { once: true });
});

/**
 * @param {object} request fields of DeepSeek's request body
 * @param {{signal?: AbortSignal, timeout?: number, retryDelay?: number}} options
 * @returns {Promise<Array<object>>} DeepSeek's `results`, [] when nothing matched
 * Throws SearchError, or the abort reason when `signal` fired.
 */
export async function deepSeekSearch(request, { signal, timeout = 20000, retryDelay = 600 } = {}) {
  const { baseURL, authToken } = builtinAuth({});
  if (!baseURL || !authToken) throw new SearchError('signed-out', { retryable: false });
  const url = baseURL.replace(/\/+$/, '') + PATH;
  const body = JSON.stringify({ ...request, ...(request.query ? { query: [...request.query].slice(0, MAX_QUERY).join('') } : {}) });
  for (let attempt = 0; ; attempt++) {
    const deadline = AbortSignal.timeout(timeout);
    try {
      const response = await modelFetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${authToken}` },
        body,
        redirect: 'error', // the account token goes to the Covey service only
        signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      });
      const text = await readAnswer(response);
      if (!response.ok) {
        if (attempt === 0 && AGAIN.has(response.status)) { await pause(retryDelay, signal); continue; }
        throw refusal(response.status, text, Boolean(request.image));
      }
      let answer;
      try { answer = JSON.parse(text); } catch { throw new SearchError('unavailable'); }
      if (!Array.isArray(answer?.results)) throw new SearchError('unavailable');
      return answer.results.filter(row => row && typeof row === 'object');
    } catch (error) {
      if (signal?.aborted) throw signal.reason ?? error;
      if (error instanceof SearchError) throw error;
      if (deadline.aborted) throw new SearchError('timeout');
      throw new SearchError('network');
    }
  }
}
