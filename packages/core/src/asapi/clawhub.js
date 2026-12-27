// ClawHub 客户端（clawhub.ai）。接口说明：https://docs.openclaw.ai/clawhub/http-api.md
//
//   GET /api/v1/skills?sort=&category=&cursor=&limit=   目录（真分页，游标是一段 JSON 文本）
//   GET /api/v1/search?q=&category=&limit=              搜索（按相关度一次返回，没有下一页）
//   GET /api/v1/skills/{slug}?ownerHandle=              详情
//   GET /api/v1/skills/{slug}/verify?ownerHandle=       最新版本的文件清单和安全检查结论
//   GET /api/v1/skills/{slug}/file?path=SKILL.md        指定版本的原文
//
// 使用条件：缓存结果、遵守 429 和 Retry-After、链接回 ClawHub 的页面、不暗示对方认可我们、
// 不转存被下架的内容。限流按 IP 计（读 3000 次/分钟）。
//
// - slug 不是全站唯一，必须带发布者。卡片 id 因此是 `发布者/slug`。
// - 列表里的 isSuspicious 不可靠：实测一批标为 false 的技能，verify 的结论是 suspicious。
//   所以安装前总是再问一次 verify，而且不用过期的缓存。
import { createHash } from 'node:crypto';
import { HubError } from './hub-error.js';
import { hubFetch } from './hub-http.js';
import { findLicense, readFrontmatter, skillBody, visibleText } from './skill-file.js';

const SOURCE = 'ClawHub';
const BASE = 'https://clawhub.ai';
const HOSTS = ['clawhub.ai'];
const ID = /^([a-z0-9][\w.-]{0,99})\/([a-z0-9][\w.-]{0,199})$/i;
const SEARCH_LIMIT = 50;

export const DEFAULT_HUB = { hub_id: 'clawhub.ai', display_name: 'ClawHub', description: 'OpenClaw 的公共技能目录，附带安全检查结果', icon_url: null };

const CATEGORY_IDS = ['integrations', 'automation', 'research', 'development', 'productivity', 'communication', 'creative', 'knowledge', 'agents', 'operations', 'security', 'finance', 'lifestyle', 'other'];
export const listCategories = async () => CATEGORY_IDS.map((id) => ({ id, count: null, approximate: false }));

function api(path, params = {}, options = {}) {
	const url = new URL(`/api/v1/${path}`, BASE);
	for (const [name, value] of Object.entries(params)) if (value != null && value !== '') url.searchParams.set(name, String(value));
	return hubFetch(url.href, { source: SOURCE, hosts: HOSTS, ...options });
}

const count = (value) => (Number.isFinite(value) ? value : null);
const words = (value) => (Array.isArray(value) ? value.filter((word) => typeof word === 'string' && word) : []);
const httpsImage = (value) => (typeof value === 'string' && value.startsWith('https://') ? value : null);

/** 目录、搜索、详情三种写法 → SkillCard。 */
function card(raw, owner = raw?.ownerHandle) {
	const id = `${owner ?? ''}/${raw?.slug ?? ''}`;
	if (!ID.test(id)) return null;
	const stats = raw.stats ?? raw.native?.skill?.stats ?? {};
	const updated = count(raw.updatedAt);
	return {
		hub_id: DEFAULT_HUB.hub_id,
		id,
		name: raw.slug,
		// 不同发布者常用同一个 slug；短名被占用时用带发布者的名称安装。
		unique_name: id,
		display_name: visibleText(raw.displayName || raw.slug),
		description: visibleText(raw.summary),
		description_zh: null,
		tags: [...new Set([...words(raw.topics ?? raw.native?.skill?.topics)])].slice(0, 8),
		version: raw.latestVersion?.version ?? raw.version ?? null,
		updated_at: updated ? Math.floor(updated / 1000) : null,
		author: owner,
		icon_url: httpsImage(raw.icon),
		installs: count(stats.installs),
		downloads: count(stats.downloads ?? raw.downloads),
		url: `${BASE}/${owner}/skills/${raw.slug}`,
		markdown: null,
		metadata: { category: words(raw.categories)[0] ?? null },
	};
}

export async function listSkillCards(_hubId, { q = null, category = null, cursor = null, limit = 20 } = {}) {
	const query = q?.trim();
	if (query) {
		const data = await api('search', { q: query, category, limit: SEARCH_LIMIT, nonSuspiciousOnly: true }, { stale: true });
		const results = Array.isArray(data?.results) ? data.results : [];
		// 只列 ClawHub 自己托管的；其他目录的条目没有可核对的版本和检查结论。
		return { cards: results.filter((row) => !row.install || row.install.kind === 'clawhub').map((row) => card(row)).filter(Boolean), next_cursor: null };
	}
	const data = await api('skills', { sort: 'recommended', category, cursor, limit: Math.min(Math.max(Number(limit) || 20, 1), 50), nonSuspiciousOnly: true }, { stale: true });
	return { cards: (Array.isArray(data?.items) ? data.items : []).map((row) => card(row)).filter(Boolean), next_cursor: data?.nextCursor || null };
}

/** verify 的结论 → clean / suspicious / blocked / unchecked。看不懂的一律当作没有检查过。 */
function safety(detail, verified) {
	const status = verified?.security?.status, moderation = detail?.moderation;
	const summary = visibleText(verified?.security?.summary).slice(0, 600) || null;
	const reasons = words(verified?.reasons);
	if (moderation?.isMalwareBlocked || [status, moderation?.verdict].some((word) => /malicious|malware|blocked/i.test(word ?? '')) || reasons.some((reason) => /malware|malicious|blocked/i.test(reason))) return { level: 'blocked', summary };
	if (moderation?.isSuspicious || /suspicious/i.test(status ?? '')) return { level: 'suspicious', summary };
	return verified?.ok === true && status === 'clean' ? { level: 'clean', summary } : { level: 'unchecked', summary };
}

export async function getSkillCard(_hubId, cardId, { fresh = false } = {}) {
	const [, owner, slug] = ID.exec(cardId) ?? [];
	if (!slug) return null;
	const path = `skills/${encodeURIComponent(slug)}`, query = { ownerHandle: owner };
	const [detail, verified] = await Promise.all([api(path, query), api(`${path}/verify`, query, fresh ? { ttlMs: 0 } : {})]);
	const found = card({ ...detail?.skill, latestVersion: detail?.latestVersion, categories: detail?.skill?.categories }, owner);
	if (!found) return null;
	const verdict = safety(detail, verified);
	const result = { ...found, version: verified?.version ?? found.version, metadata: { ...found.metadata, safety: verdict.level, safety_summary: verdict.summary } };
	// 被判为恶意的内容不下载。
	if (verdict.level === 'blocked') return result;

	const readFile = (name) => api(`${path}/file`, { ...query, path: name, version: verified?.version }, { as: 'text' });
	const files = (Array.isArray(verified?.artifact?.files) ? verified.artifact.files : []).filter((file) => typeof file?.path === 'string');
	const main = files.find((file) => file.path === 'SKILL.md') ?? files.find((file) => /^skills?\.md$/i.test(file.path));
	const text = await readFile(main?.path ?? 'SKILL.md');
	// 检查结论只对那一份文件有效，内容必须与清单一致。
	if (main?.sha256 && createHash('sha256').update(text).digest('hex') !== main.sha256) {
		throw new HubError('ClawHub 返回的文件与安全检查的版本不一致', { status: 502, code: 'skill_changed' });
	}
	const markdown = skillBody(text, SOURCE);
	const licenseFile = files.find((file) => /^licen[sc]e(\.\w+)?$/i.test(file.path))?.path;
	return {
		...result, markdown,
		other_files: files.map((file) => file.path).filter((name) => name !== main?.path && !/^(skill-card\.md|_meta\.json)$/.test(name)),
		license: await findLicense(detail?.latestVersion?.license || readFrontmatter(markdown).license, licenseFile && (() => readFile(licenseFile))),
	};
}
