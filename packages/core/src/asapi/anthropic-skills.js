// Anthropic 公开的技能（github.com/anthropics/skills）。
//
// 名单来自仓库的 .claude-plugin/marketplace.json，名称和描述来自各自的 SKILL.md。
// 内容只在用户浏览或安装时读取，软件里不附带副本；许可证按每个技能自己的 LICENSE.txt 显示。
// GitHub 在一些网络里连不上，此时改读 jsDelivr 上的同一份文件，并记住能用的那个。
import { hubFetch } from './hub-http.js';
import { skillOrigin } from './modelscope.js';
import { findLicense, readFrontmatter, skillBody, visibleText } from './skill-file.js';

const SOURCE = 'Anthropic';
const REPO = 'anthropics/skills';
const MIRRORS = [`https://raw.githubusercontent.com/${REPO}/main/`, `https://cdn.jsdelivr.net/gh/${REPO}@main/`];
const HOSTS = ['raw.githubusercontent.com', 'cdn.jsdelivr.net', 'data.jsdelivr.com'];
const HOUR = 60 * 60_000;
const ID = /^[a-z0-9][a-z0-9-]{0,99}$/i;

export const DEFAULT_HUB = { hub_id: 'anthropic', display_name: 'Anthropic', description: 'Anthropic 在 GitHub 上公开的技能', icon_url: null };

let mirror = 0;
async function file(path) {
	const first = mirror;
	const get = (index) => hubFetch(MIRRORS[index] + path, { source: SOURCE, hosts: HOSTS, as: 'text', ttlMs: HOUR, stale: true, timeoutMs: 8000 });
	try { return await get(first); }
	catch (error) {
		// 镜像更新较慢，可能还没有新文件；所以 404 也问另一处。
		try { const text = await get(1 - first); mirror = 1 - first; return text; }
		catch { throw error; }
	}
}

async function names() {
	const market = JSON.parse(await file('.claude-plugin/marketplace.json'));
	const paths = (Array.isArray(market?.plugins) ? market.plugins : []).flatMap((plugin) => (Array.isArray(plugin?.skills) ? plugin.skills : []));
	return [...new Set(paths.map((path) => /^(?:\.\/)?skills\/([^/]+)\/?$/.exec(path)?.[1]).filter((id) => id && ID.test(id)))];
}

function card(id, markdown) {
	const head = readFrontmatter(markdown);
	const url = `https://github.com/${REPO}/tree/main/skills/${id}`;
	return {
		hub_id: DEFAULT_HUB.hub_id,
		id,
		name: id,
		unique_name: `anthropic/${id}`,
		display_name: visibleText(head.name) || id,
		description: visibleText(head.description),
		description_zh: null,
		tags: [],
		version: null,
		updated_at: null,
		author: 'anthropics',
		icon_url: null,
		installs: null,
		downloads: null,
		url,
		origin: skillOrigin(url),
		markdown: null,
		metadata: { category: null },
	};
}

/** 全部只有二十个左右，一次列完，搜索在本机进行，搜索词不发给任何人。 */
export async function listSkillCards(_hubId, { q = null } = {}) {
	const ids = await names();
	const cards = await Promise.all(ids.map(async (id) => card(id, await file(`skills/${id}/SKILL.md`).catch(() => ''))));
	const words = (q ?? '').toLowerCase().split(/\s+/).filter(Boolean);
	return { cards: cards.filter((row) => words.every((word) => `${row.name} ${row.display_name} ${row.description}`.toLowerCase().includes(word))), next_cursor: null };
}

export async function getSkillCard(_hubId, cardId) {
	if (!ID.test(cardId) || !(await names()).includes(cardId)) return null;
	const folder = `skills/${cardId}/`;
	const [text, listing] = await Promise.all([
		file(`${folder}SKILL.md`),
		hubFetch(`https://data.jsdelivr.com/v1/packages/gh/${REPO}@main?structure=flat`, { source: SOURCE, hosts: HOSTS, ttlMs: HOUR, stale: true, timeoutMs: 8000 }).catch(() => null),
	]);
	const markdown = skillBody(text, SOURCE);
	const files = (Array.isArray(listing?.files) ? listing.files : []).map((row) => String(row?.name ?? '').slice(1)).filter((name) => name.startsWith(folder)).map((name) => name.slice(folder.length));
	return {
		...card(cardId, markdown), markdown,
		other_files: files.filter((name) => name !== 'SKILL.md'),
		license: await findLicense(readFrontmatter(markdown).license || 'LICENSE.txt', () => file(`${folder}LICENSE.txt`)).then((name) => (name === 'LICENSE.txt' ? null : name)),
	};
}
