// 技能来源共用的只读请求：限定域名、限定大小、缓存，并遵守 429 的等待时间。
//
// 桌面端直接从用户的电脑发出；网页版里 `fetch` 由网页服务代发（website/tochat/src/core/net.ts），
// 那里的重定向要逐个地址再检查一遍，所以这里也自己跟随重定向，并且每一跳都必须留在允许的域名里。
import { HubError } from './hub-error.js';

const TIMEOUT_MS = 12_000;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const MAX_ENTRIES = 300;
const DEFAULT_WAIT_S = 60;
const MAX_WAIT_S = 15 * 60;

/** url → { at, value }。上游要求第三方目录缓存结果；同一地址的并发请求也只发一次。 */
const cache = new Map();
const pending = new Map();
/** 域名 → 可以再次请求的时间。 */
const waitUntil = new Map();

/** 只用于测试。 */
export function resetHubHttp() { cache.clear(); pending.clear(); waitUntil.clear(); }

function remember(key, value) {
	cache.delete(key);
	cache.set(key, { at: Date.now(), value });
	if (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value);
}

function limited(source, seconds) {
	return new HubError(`${source} 暂时限制了访问`, { status: 429, retryAfter: Math.max(1, Math.ceil(seconds)) });
}

function allowedURL(value, base, hosts, source) {
	const url = new URL(value, base);
	if (url.protocol !== 'https:' || url.username || url.password || url.port || !hosts.includes(url.hostname)) {
		throw new HubError(`${source} 返回了不允许的地址`, { status: 502 });
	}
	return url;
}

async function readText(res, maxBytes, source) {
	if (!res.body) return '';
	const reader = res.body.getReader();
	const chunks = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > maxBytes) {
			reader.cancel().catch(() => {});
			throw new HubError(`${source} 返回的内容过大`, { status: 502, code: 'skill_too_large' });
		}
		chunks.push(value);
	}
	return Buffer.concat(chunks).toString('utf8');
}

async function request(href, { source, hosts, as, timeoutMs, maxBytes }) {
	const signal = AbortSignal.timeout(timeoutMs);
	try {
		let url = allowedURL(href, undefined, hosts, source);
		for (let hop = 0; ; hop += 1) {
			const wait = (waitUntil.get(url.hostname) ?? 0) - Date.now();
			if (wait > 0) throw limited(source, wait / 1000);
			const res = await fetch(url.href, {
				headers: { Accept: as === 'json' ? 'application/json' : 'text/plain, text/markdown, */*;q=0.5' },
				redirect: 'manual',
				signal,
			});
			const location = res.headers.get('location');
			if (res.status >= 300 && res.status < 400 && location) {
				res.body?.cancel().catch(() => {});
				if (hop >= MAX_REDIRECTS) throw new HubError(`${source} 重定向次数过多`, { status: 502 });
				url = allowedURL(location, url, hosts, source);
				continue;
			}
			if (res.status === 429) {
				res.body?.cancel().catch(() => {});
				const header = res.headers.get('retry-after');
				const asked = Number(header) || (Date.parse(header ?? '') - Date.now()) / 1000 || DEFAULT_WAIT_S;
				const seconds = Math.min(Math.max(asked, 1), MAX_WAIT_S);
				waitUntil.set(url.hostname, Date.now() + seconds * 1000);
				throw limited(source, seconds);
			}
			const text = await readText(res, maxBytes, source);
			if (!res.ok) {
				throw new HubError(`${source} 返回了 ${res.status}`, { status: res.status, upstream: text.slice(0, 500) });
			}
			if (as !== 'json') return text;
			try { return JSON.parse(text); }
			catch { throw new HubError(`${source} 返回的不是 JSON`, { status: 502 }); }
		}
	} catch (error) {
		if (error instanceof HubError) throw error;
		if (signal.aborted) throw new HubError(`${source} 响应超时`, { status: 504 });
		throw new HubError(`无法连接 ${source}`, { status: 0 });
	}
}

/**
 * @param {string} href
 * @param {{source: string, hosts: string[], as?: 'json'|'text', ttlMs?: number, stale?: boolean, timeoutMs?: number, maxBytes?: number}} options
 *   stale：上游连不上或限流时，允许用已过期的缓存（目录可以旧，安全检查结果不可以）。
 */
export async function hubFetch(href, { source, hosts, as = 'json', ttlMs = 5 * 60_000, stale = false, timeoutMs = TIMEOUT_MS, maxBytes = MAX_BYTES }) {
	const hit = cache.get(href);
	if (hit && Date.now() - hit.at < ttlMs) return hit.value;
	let running = pending.get(href);
	if (!running) {
		running = request(href, { source, hosts, as, timeoutMs, maxBytes })
			.then((value) => { remember(href, value); return value; })
			.finally(() => pending.delete(href));
		pending.set(href, running);
	}
	try {
		return await running;
	} catch (error) {
		if (stale && hit && error.status !== 404) return hit.value;
		throw error;
	}
}
