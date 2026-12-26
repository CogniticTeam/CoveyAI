// 联网工具：WebFetch（抓网页）+ WebSearch（搜索）
//
// 搜索由 DeepSeek Search API 提供，见 ../deepseek-search.js。
// 零依赖：只用 Node 内置 fetch（>=18）。HTML 用正则粗提取 —— 目标不是
// 完美还原 DOM，而是把「人能读的正文」低 token 地喂给模型。
import { redact } from '../security.js';
import { deepSeekSearch, SearchError } from '../deepseek-search.js';
import { toolFailure } from './registry.js';
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';

// 用真实形态的 Chrome UA：大量站点会按 UA 拒绝
// 非浏览器流量 —— 之前带 "Covey/0.1" 的 UA 是「fetch failed / 403」的高发原因。
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const DEFAULT_TIMEOUT = 20000;

// ---------------------------------------------------------- fetcher 注入
//
// Node 内置 fetch（undici）**不读系统代理**，也不走系统证书库 —— 桌面版
// 用户在系统代理/公司证书环境下会大面积「fetch failed」。Electron 的
// net.fetch 走 Chromium 网络栈（系统代理 + 系统证书），由 main.js 在
// app ready 后注入进来；CLI 环境保持 globalThis.fetch 不变。
// 注意运行时读取而非模块加载时固化：测试用例靠替换 globalThis.fetch 生效。
let injectedFetcher = null;
export function setWebFetcher(fn) { injectedFetcher = typeof fn === 'function' ? fn : null; }

// DNS 也允许注入，既让安全检查可在离线测试中稳定复现，也避免把测试的
// DNS 依赖隐藏在全局 fetch mock 后面。
let injectedDnsLookup = null;
export function setWebDnsLookup(fn) { injectedDnsLookup = typeof fn === 'function' ? fn : null; }

function doFetch(url, init) {
  if (injectedFetcher) return injectedFetcher(url, init);
  return globalThis.fetch(url, init);
}

function isBlockedIpv4(address) {
  const octets = address.split('.').map(Number);
  if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = octets;
  return a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 0 || b === 168)) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && octets[2] === 100))) ||
    (a === 203 && b === 0 && octets[2] === 113) ||
    a >= 224;
}

function isBlockedIpv6(address) {
  const ip = address.toLowerCase().replace(/^\[|\]$/g, '');
  // unspecified / loopback / IPv4-mapped、ULA、链路本地、组播均不应由 WebFetch 触达。
  return ip === '::' || ip === '::1' || ip.startsWith('::ffff:') ||
    // NAT64 and 6to4 carry an IPv4 address inside, which may be a private one.
    ip.startsWith('64:ff9b:') || ip.startsWith('2002:') ||
    /^(fc|fd)/.test(ip) || /^fe[89ab]/.test(ip) || ip.startsWith('ff');
}

function isBlockedAddress(address) {
  const family = isIP(address);
  return family === 4 ? isBlockedIpv4(address) : family === 6 ? isBlockedIpv6(address) : true;
}

// 部分系统代理会把所有公网域名解析为 198.18.0.0/15（Fake-IP）。这仍是
// 保留地址，不能直接放行；仅当本机 DNS 的全部结果均落在该段时，才用独立的
// HTTPS DNS 查询核验真实 A/AAAA 记录。校验失败一律拒绝，不把 Fake-IP 当公网。
function isProxyFakeIp(address) {
  if (isIP(address) !== 4) return false;
  const [a, b] = address.split('.').map(Number);
  return a === 198 && (b === 18 || b === 19);
}

async function lookupRealAddresses(host) {
  try {
    const answers = await Promise.all(['A', 'AAAA'].map(async (type) => {
      const url = `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=${type}`;
      const res = await doFetch(url, {
        headers: { accept: 'application/dns-json' },
        redirect: 'manual',
        signal: AbortSignal.timeout(6000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      if (body?.Status !== 0) throw new Error(`DNS status ${body?.Status}`);
      const recordType = type === 'A' ? 1 : 28;
      return (body.Answer || []).filter((entry) => entry.type === recordType).map((entry) => entry.data);
    }));
    return answers.flat();
  } catch {
    throw new Error('当前网络返回代理虚拟 IP，但无法独立核验目标域名的公网地址；已安全中止抓取。');
  }
}

async function assertPublicHost(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') ||
      host === 'ip6-localhost' || host === 'ip6-loopback' || host === 'broadcasthost') {
    throw new Error('已拒绝本机或局域网地址。WebFetch 只能访问公开互联网地址。');
  }
  if (isIP(host)) {
    if (isBlockedAddress(host)) throw new Error('已拒绝本机、私网或保留 IP 地址。WebFetch 只能访问公开互联网地址。');
    return;
  }

  let records;
  try {
    records = injectedDnsLookup
      ? await injectedDnsLookup(host)
      : await dnsLookup(host, { all: true, verbatim: true });
  } catch {
    throw new Error(`域名无法解析：${host}`);
  }
  let addresses = Array.isArray(records) ? records.map((r) => typeof r === 'string' ? r : r?.address) : [];
  if (addresses.length && addresses.every(isProxyFakeIp)) {
    addresses = await lookupRealAddresses(host);
  }
  if (!addresses.length || addresses.some((address) => isBlockedAddress(address || ''))) {
    throw new Error('已拒绝解析到本机、私网或保留 IP 的地址。WebFetch 只能访问公开互联网地址。');
  }
}

/**
 * 把 undici 层层包裹的 fetch 错误（`TypeError: fetch failed` + cause 链）
 * 翻译成人能看懂的排查方向。cause 链可能多层（如 fetch failed →
 * connect → getaddrinfo ENOTFOUND），沿链找第一个带 code 的错误定类。
 */
export function describeFetchError(e, timeout) {
  if (/^(已拒绝|域名无法解析|无法解析 URL|只允许 http\/https|重定向次数|当前网络返回代理虚拟 IP)/.test(e?.message || '')) {
    return e.message;
  }
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError') {
    return `请求超过 ${timeout}ms 未响应（站点太慢或网络不通，可稍后重试）`;
  }
  const causes = [];
  let c = e;
  while (c && causes.length < 8) { causes.push(c); c = c.cause; }
  const withCode = causes.find((x) => x?.code);
  const code = withCode?.code || '';
  const detail = (withCode?.message || e?.message || String(e)).trim();
  const HINTS = {
    ENOTFOUND: '域名无法解析（不存在、拼写有误，或当前网络的 DNS 拦了它）',
    EAI_AGAIN: '域名解析暂时失败（DNS 服务不可用或网络波动）',
    ECONNREFUSED: '目标端口没有服务在监听（服务未启动或端口不对）',
    ECONNRESET: '连接被目标站或中间设备强制断开（常见于站点拒绝非浏览器流量或网络被拦截）',
    EPROTO: 'TLS 握手失败（站点证书异常，或中间设备拦截了 HTTPS）',
    ETIMEDOUT: '连接超时（目标不可达或被防火墙丢弃）',
    UND_ERR_CONNECT_TIMEOUT: '连接超时（目标不可达或被防火墙丢弃）',
    UND_ERR_SOCKET: '连接中途断开',
    CERT_HAS_EXPIRED: '站点证书已过期',
    DEPTH_ZERO_SELF_SIGNED_CERT: '站点使用自签名证书，无法通过校验',
    UNABLE_TO_VERIFY_LEAF_SIGNATURE: '站点证书链无法校验',
  };
  const reason = HINTS[code] || detail || '未知网络错误';
  const proxyHint = injectedFetcher
    ? ''
    : '当前 CLI 的 Node fetch 未接入系统代理；仅设置 HTTPS_PROXY/HTTP_PROXY 未必生效。可改用桌面端的系统代理通道。';
  return `${reason}${code ? ` [${code}]` : ''}。${proxyHint}`;
}

/** Reads at most `maximum` bytes; a page that never ends must not fill the memory. */
async function readBounded(res, maximum = 8 * 1024 * 1024) {
  const reader = res.body?.getReader?.();
  if (!reader) return Buffer.from(await res.text()).subarray(0, maximum);
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks);
    size += value.byteLength;
    chunks.push(value);
    if (size > maximum) { await reader.cancel().catch(() => {}); return Buffer.concat(chunks); }
  }
}

/** Many Chinese sites still answer in GBK or Big5; read as UTF-8 they are unreadable. */
function decodePage(bytes, ctype) {
  const head = bytes.subarray(0, 4096).toString('latin1');
  const named = /charset\s*=\s*["']?\s*([\w-]+)/i.exec(ctype)?.[1]
    ?? (/html|xml/i.test(ctype) || !ctype ? /<meta[^>]{0,200}?charset\s*=\s*["']?\s*([\w-]+)/i.exec(head)?.[1] ?? /^\s*<\?xml[^>]{0,100}encoding=["']([\w-]+)/i.exec(head)?.[1] : null);
  try { return new TextDecoder(named || 'utf-8').decode(bytes); }
  catch { return new TextDecoder().decode(bytes); }
}

export function truncate(s, limit) {
  if (s.length <= limit) return s;
  const head = Math.floor(limit * 0.75);
  const tail = Math.floor(limit * 0.2);
  return `${s.slice(0, head)}\n…[已截断 ${s.length - head - tail} 字符，如需更多请用更精确的 URL 或减少 max_chars]…\n${s.slice(-tail)}`;
}

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'",
  '#34': '"', '#x27': "'", '#x2F': '/', mdash: '—', ndash: '–', hellip: '…',
  ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', middot: '·', copy: '©'
};

function decodeEntities(s) {
  return s.replace(/&(#x?[0-9A-Fa-f]+|[A-Za-z]+);/g, (m, code) => {
    if (ENTITIES[code] != null) return ENTITIES[code];
    if (code[0] === '#') {
      const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return m;
  });
}

/** 极简 HTML → 纯文本 */
export function htmlToText(html) {
  let s = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|svg|template|iframe)[\s\S]*?<\/\1>/gi, '')
    .replace(/<(br|\/p|\/div|\/li|\/tr|\/h[1-6]|\/section|\/article|\/blockquote)[^>]*>/gi, '\n')
    .replace(/<(p|div|li|tr|h[1-6]|section|article|blockquote|pre)[^>]*>/gi, '\n')
    .replace(/<t[dh][^>]*>/gi, ' | ')
    .replace(/<[^>]+>/g, '');
  s = decodeEntities(s);
  s = s.replace(/[ \t\u00a0]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n');
  return s.trim();
}

/** 从 <title> 里拿标题（搜索结果展示用） */
export function extractTitle(html) {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return m ? decodeEntities(m[1]).replace(/\s+/g, ' ').trim().slice(0, 200) : '';
}

export function assertHttpUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { throw new Error(`无法解析 URL：${raw}`); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error(`只允许 http/https 协议（收到 ${u.protocol}）—— file:// 等本地协议被拒绝。`);
  }
  return u;
}

/**
 * WebFetch 不应成为从模型到本机元数据服务、Docker/Redis 管理口或公司内网的跳板。
 * 每次请求（包括重定向目标）均复核字面 IP 和 DNS 解析结果。
 */
export async function assertPublicHttpUrl(raw) {
  const u = assertHttpUrl(raw);
  await assertPublicHost(u.hostname);
  return u;
}

function isRedirect(status) {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

async function fetchPublicUrl(initialUrl, init) {
  let u = await assertPublicHttpUrl(initialUrl);
  for (let redirects = 0; redirects <= 5; redirects++) {
    // 禁用 fetch 自己的自动跳转；否则一次公开 URL 的 30x 可绕过后续校验。
    const res = await doFetch(u.toString(), { ...init, redirect: 'manual' });
    if (!isRedirect(res.status)) return { res, url: u };
    const location = res.headers.get('location');
    if (!location) return { res, url: u };
    if (redirects === 5) throw new Error('重定向次数超过 5 次，已中止请求。');
    u = await assertPublicHttpUrl(new URL(location, u).toString());
  }
  throw new Error('重定向次数超过 5 次，已中止请求。');
}

/**
 * Downloads one public page, following redirects under the same address checks.
 * @returns {Promise<{url: URL, res: Response, ctype: string, bytes: Buffer, text: () => string}>}
 * Throws with a readable message; when `signal` fired, with its reason.
 */
export async function fetchPage(address, { signal, timeout = DEFAULT_TIMEOUT, maximum } = {}) {
  const deadline = AbortSignal.timeout(timeout);
  try {
    const { res, url } = await fetchPublicUrl(address, {
      redirect: 'follow',
      headers: { 'user-agent': UA, accept: 'text/html,application/json,text/plain,*/*' },
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    });
    const ctype = res.headers.get('content-type') || '';
    let bytes;
    try { bytes = await readBounded(res, maximum); }
    catch (e) { throw Object.assign(new Error(`读取响应失败: ${e?.message || e}`), { reading: true }); }
    return { url, res, ctype, bytes, text: () => decodePage(bytes, ctype) };
  } catch (e) {
    if (signal?.aborted) throw signal.reason ?? e;
    throw e.reading ? e : new Error(`抓取失败: ${describeFetchError(e, timeout)}`);
  }
}

// ------------------------------------------------------------- WebFetch

export const webFetchTool = {
  name: 'WebFetch',
  description:
    '抓取一个 http(s) URL 并返回可读正文（HTML 会转成纯文本）。用于查文档、看报错页面、读最新 API 说明。' +
    '不要用它访问内网地址；返回内容可能被截断，必要时用 max_chars 调整。',
  parameters: {
    type: 'object',
    properties: {
      url: { type: 'string', description: '要抓取的完整 URL（http/https）' },
      max_chars: { type: 'number', description: '返回正文的最大字符数，默认沿用工具输出上限' },
      raw: { type: 'boolean', description: 'true = 返回原始响应体（不转纯文本），默认 false' }
  },
  required: ['url']
  },
  async execute({ url, max_chars, raw = false }, ctx, options) {
    const limit = Number.isFinite(max_chars) ? Math.max(500, Math.min(max_chars, 200000))
      : (ctx?.toolOutputLimit ?? 6000);
    const timeout = ctx?.webTimeout ?? DEFAULT_TIMEOUT;
    let page;
    try { page = await fetchPage(url, { signal: ctx?.signal, timeout }); }
    catch (e) {
      if (ctx?.signal?.aborted) return toolFailure(options, 'aborted', '已中止：用户停止了本次回复。', { retryable: false });
      return toolFailure(options, 'network', e.message);
    }
    const { res, url: u, ctype } = page, body = page.text();
    let text = body;
    if (!raw && /html/i.test(ctype)) {
      const title = extractTitle(body);
      text = (title ? `# ${title}\n\n` : '') + htmlToText(body);
    } else if (!raw && /json/i.test(ctype)) {
      try { text = JSON.stringify(JSON.parse(body), null, 2); } catch { /* 保留原文 */ }
    }
    const header = `GET ${u.toString()}\nstatus: ${res.status} ${res.statusText}\ncontent-type: ${ctype || 'unknown'}\n`;
    const shown = redact(header + '\n' + truncate(text, limit));
    return res.ok ? shown : toolFailure(options, 'http-error', shown);
  }
};

// ------------------------------------------------------------ WebSearch

/** One line of plain text: a result must never be able to forge another numbered row. */
const oneLine = (value, limit) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);

function webAddress(value) {
  try {
    const url = new URL(String(value));
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : '';
  } catch { return ''; }
}

/** DeepSeek's results as { title, url, snippet }, without unusable or repeated addresses. */
function textHits(results, limit) {
  const seen = new Set(), hits = [];
  for (const row of results) {
    const url = webAddress(row.url);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const date = /^\d{4}-\d{2}-\d{2}/.exec(row.date ?? '')?.[0];
    const text = oneLine(row.summary || row.snippet, 300);
    hits.push({ title: oneLine(row.title, 200) || new URL(url).hostname, url, snippet: [date, text].filter(Boolean).join(' · ') });
    if (hits.length === limit) break;
  }
  return hits;
}

// chat-sources.js and the app read this layout back: "N. title\n   url\n   snippet".
const listed = hits => hits.map((hit, i) => `${i + 1}. ${hit.title}\n   ${hit.url}${hit.snippet ? `\n   ${hit.snippet}` : ''}`).join('\n\n');

/** `meta.web_search.error` picks the wording the app shows; the text is for the model. */
function searchFailure(error, ctx, options) {
  if (ctx?.signal?.aborted) return toolFailure(options, 'aborted', '搜索失败: 已中止，用户停止了本次回复。', { retryable: false });
  const code = error instanceof SearchError ? error.code : 'unavailable';
  const result = toolFailure(options, `search-${code}`, `搜索失败: ${error instanceof SearchError ? error.message : '搜索服务暂不可用。'}`,
    error?.retryable === false ? { retryable: false } : {});
  if (typeof result === 'object') result.meta.web_search = { error: code };
  return result;
}

// ---- pictures

const IMAGE_TYPES = /^data:image\/(?:jpeg|jpg|png|gif|webp);base64,([A-Za-z0-9+/=\s]+)$/i;
// Base64 adds a third; the service takes a request of up to 12 MiB.
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const IMAGE_TIMEOUT = 60000;

// The desktop app scales large pictures down with the system's decoder before they are sent. Without it
// (command line) they go as they are.
let prepareImage = null;
export function setSearchImagePreparer(fn) { prepareImage = typeof fn === 'function' ? fn : null; }

/** The picture to search with, as DeepSeek takes it. Only pictures the person attached can be chosen. */
async function queryImage(number, ctx) {
  const images = ctx?.attachedImages?.() ?? [];
  const source = images[Math.max(1, Math.floor(Number(number)) || 1) - 1];
  if (!source) throw new SearchError('no-image', { retryable: false });
  let data = IMAGE_TYPES.exec(source)?.[1];
  if (!data) throw new SearchError('image-invalid', { retryable: false });
  if (prepareImage) {
    // A picture the system cannot decode is sent unchanged; DeepSeek decides.
    try { data = (await prepareImage(Buffer.from(data, 'base64')))?.toString('base64') || data; } catch { /* unchanged */ }
  }
  data = data.replace(/\s+/g, '');
  if (data.length * 0.75 > MAX_IMAGE_BYTES) throw new SearchError('image-too-large', { retryable: false });
  return { base64: data };
}

const pictureAddress = value => { const url = webAddress(value); return url.startsWith('https:') && url.length <= 4096 ? url : ''; };

/** Pictures with the page each one is on. DeepSeek's own links need no key and work for seven days. */
function imageHits(results, limit) {
  const seen = new Set(), hits = [];
  for (const row of results) {
    const page = webAddress(row.url), found = row.image ?? {};
    const original = pictureAddress(found.originurl);
    const url = pictureAddress(found.url) || original;
    const thumbnail = pictureAddress(found.thumbnail_url) || url;
    if (!page || !thumbnail || seen.has(url || thumbnail)) continue;
    seen.add(url || thumbnail);
    const title = oneLine(row.title || found.image_alt, 200) || new URL(page).hostname;
    hits.push({
      title, url: page,
      snippet: [oneLine(found.image_alt, 120), oneLine(row.snippet, 200), original && `原图 ${original}`].filter(Boolean).join(' · '),
      image: { url: url || thumbnail, thumbnail, title, page, site: oneLine(row.site_name, 60) || new URL(page).hostname },
    });
    if (hits.length === limit) break;
  }
  return hits;
}

export const webSearchTool = {
  name: 'WebSearch',
  description:
    '用 DeepSeek 搜索查资料，返回若干条「标题 + URL + 日期与摘要」。用于查最新 API、报错信息、库版本。' +
    '搜索词支持 site:、-排除词、"精确短语"、after:2025-01-01、before:。拿到 URL 后可以用 WebFetch 读正文。' +
    'type="images" 按文字找图片，用户想看图、找图时使用；type="by_image" 用用户附上的图片找相似图片和出处，' +
    '仅在用户要求用图片查找时使用，图片会发送给 DeepSeek。找到的图片会直接显示给用户，回答里不要重复贴图片。',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: '搜索关键词。type="by_image" 时是可选的辅助说明，没有就传空字符串' },
      type: { type: 'string', enum: ['web', 'images', 'by_image'], description: '搜索方式，默认 web（网页）' },
      image: { type: 'number', description: '仅 type="by_image"：用最近一条带图片的用户消息里的第几张图，默认 1' },
      limit: { type: 'number', description: '返回条数，默认 8，最多 20' }
    },
    required: ['query']
  },
  async execute({ query, type = 'web', image, limit = 8 }, ctx, options) {
    const q = String(query ?? '').trim();
    const byImage = type === 'by_image', pictures = byImage || type === 'images';
    if (!q && !byImage) return toolFailure(options, 'invalid-arguments', '搜索失败: query 不能为空。');
    const count = Math.max(1, Math.min(Math.floor(Number(limit)) || 8, 20));
    try {
      const request = { ...(pictures ? { type: byImage ? 'image_to_image' : 'text_to_image' } : {}),
        ...(q ? { query: q } : {}), ...(byImage ? { image: await queryImage(image, ctx) } : {}), count, need_content: false };
      const base = ctx?.webTimeout ?? DEFAULT_TIMEOUT;
      const results = await deepSeekSearch(request, { signal: ctx?.signal, timeout: byImage ? Math.max(base, IMAGE_TIMEOUT) : base });
      const hits = pictures ? imageHits(results, count) : textHits(results, count);
      const label = oneLine(q, 200) || '附件图片';
      const text = redact(hits.length ? `搜索「${label}」共 ${hits.length} 条${pictures ? '图片，已显示给用户' : ''}：\n\n${listed(hits)}`
        : `搜索「${label}」未找到结果。可以换个说法再搜。`);
      if (!options?.structuredErrors) return text;
      return { text, meta: { web_search: { count: hits.length, ...(pictures && hits.length ? { images: hits.map(hit => hit.image) } : {}) } } };
    } catch (error) {
      return searchFailure(error, ctx, options);
    }
  }
};

export const webTools = [webFetchTool, webSearchTool];
