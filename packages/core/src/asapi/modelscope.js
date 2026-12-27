// ModelScope（魔搭）客户端。接口说明：https://modelscope.cn/.well-known/openapi.json
//
//   GET /openapi/v1/skills?search=&filter.category=&page_number=&page_size=   目录和搜索（真分页，total 准确）
//   GET /openapi/v1/skills/{id}                                              详情
//   GET /skills/{id}/resolve/master/{文件}                                    原文
//   GET /api/v1/skills/{id}/repo/files                                       文件清单
//
// 后两个不在公开的接口说明里，是网站自己使用的地址；清单读不到时只是少显示一行。
// 详情里的 install_command 会让人运行下载来的脚本，这里不使用，也不展示。
// id 形如 `@anthropics/pdf` 或 `iic/fun-denoise`。它没有公布安全检查结果。
import { hubFetch } from './hub-http.js';
import { findLicense, readFrontmatter, skillBody, visibleText } from './skill-file.js';

const SOURCE = 'ModelScope';
const BASE = 'https://modelscope.cn';
const HOSTS = ['modelscope.cn', 'www.modelscope.cn'];
const ID = /^@?[\w-][\w.-]{0,99}\/[\w-][\w.-]{0,199}$/;
const PAGE_SIZE = 20;

export const DEFAULT_HUB = { hub_id: 'modelscope.cn', display_name: 'ModelScope', description: '魔搭社区的技能广场', icon_url: null };

const CATEGORY_IDS = ['developer-tools', 'frontend-development', 'mobile-development', 'cloud-devops', 'code-quality-testing', 'ai-media', 'marketing-seo', 'skill-management', 'other'];
export const listCategories = async () => CATEGORY_IDS.map((id) => ({ id, count: null, approximate: false }));

const read = (path, options) => hubFetch(new URL(path, BASE).href, { source: SOURCE, hosts: HOSTS, ...options });

/** GitHub 上的同一个目录 → 同一个标识，用来认出两个来源里的同一份技能。 */
export function skillOrigin(url) {
	const m = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/tree\/[^/]+\/([\w./-]+?)\/?$/i.exec(url ?? '');
	return m ? `github:${m[1]}/${m[2]}`.toLowerCase() : null;
}

function card(raw) {
	if (!raw || raw.private || !ID.test(raw.id ?? '')) return null;
	// last_modified 是目录统一刷新的时间；没有文件时间的条目写成 1970 年。
	const updated = Date.parse(raw.file_last_modified ?? '');
	const short = raw.id.split('/')[1];
	return {
		hub_id: DEFAULT_HUB.hub_id,
		id: raw.id,
		name: short,
		unique_name: raw.id,
		display_name: visibleText(raw.display_name || short),
		description: visibleText(raw.locales?.en?.description || raw.description),
		description_zh: visibleText(raw.locales?.zh?.description || raw.description) || null,
		tags: (Array.isArray(raw.custom_tag) ? raw.custom_tag : []).filter((tag) => typeof tag === 'string' && tag).slice(0, 8),
		version: null,
		updated_at: updated > 86_400_000 ? Math.floor(updated / 1000) : null,
		author: raw.developer || raw.owner || raw.id.split('/')[0].replace(/^@/, ''),
		icon_url: typeof raw.logo_url === 'string' && raw.logo_url.startsWith('https://') ? raw.logo_url : null,
		installs: null,
		downloads: Number.isFinite(raw.downloads) ? raw.downloads : null,
		url: `${BASE}/skills/${raw.id}`,
		origin: skillOrigin(raw.source_url),
		markdown: null,
		metadata: { category: raw.category || null },
	};
}

export async function listSkillCards(_hubId, { q = null, category = null, cursor = null } = {}) {
	const page = Math.max(1, Number.parseInt(cursor, 10) || 1);
	const query = new URLSearchParams({ page_number: String(page), page_size: String(PAGE_SIZE) });
	if (q?.trim()) query.set('search', q.trim());
	if (category) query.set('filter.category', category);
	const data = (await read(`/openapi/v1/skills?${query}`, { stale: true }))?.data;
	const rows = Array.isArray(data?.skills) ? data.skills : [];
	return { cards: rows.map(card).filter(Boolean), next_cursor: rows.length && page * PAGE_SIZE < (data?.total ?? 0) ? String(page + 1) : null };
}

export async function getSkillCard(_hubId, cardId) {
	if (!ID.test(cardId)) return null;
	const file = (name) => read(`/skills/${cardId}/resolve/master/${name}`, { as: 'text' });
	const [detail, text, listing] = await Promise.all([
		read(`/openapi/v1/skills/${cardId}`),
		file('SKILL.md'),
		read(`/api/v1/skills/${cardId}/repo/files?Revision=master&Recursive=true`).catch(() => null),
	]);
	const found = card(detail?.data);
	if (!found) return null;
	const markdown = skillBody(text, SOURCE);
	const files = (Array.isArray(listing?.Data?.Files) ? listing.Data.Files : []).filter((row) => row?.Type === 'blob' && typeof row.Path === 'string').map((row) => row.Path);
	const licenseFile = files.find((name) => /^licen[sc]e(\.\w+)?$/i.test(name));
	return {
		...found, markdown,
		other_files: files.filter((name) => name !== 'SKILL.md' && !/^(\.git|\.msc|configuration\.json$)/.test(name)),
		license: await findLicense(detail.data.license || readFrontmatter(markdown).license, licenseFile && (() => file(licenseFile))),
	};
}
