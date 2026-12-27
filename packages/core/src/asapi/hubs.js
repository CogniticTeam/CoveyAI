// Skill 来源（hub）注册表。
//
// 把它单独拆出来，是为了让路由**按 hubId 分发**而不是硬编码某一个上游。
// 加新源只需要：写一个导出 { DEFAULT_HUB, listSkillCards, getSkillCard } 的模块，
// 需要分类时再导出 listCategories，然后注册进 PROVIDERS。
//
// 已移除的来源（openagentskill.com、skillmd.ai）不再注册。从那里安装的技能，正文在安装时
// 已经存进技能库，照常使用；没有来源可问的查询会安静地返回空，不报错。
import * as anthropic from './anthropic-skills.js';
import * as clawhub from './clawhub.js';
import * as modelscope from './modelscope.js';
import * as skillhub from './skillhub.js';

const PROVIDERS = Object.fromEntries([skillhub, clawhub, anthropic, modelscope].map((provider) => [provider.DEFAULT_HUB.hub_id, provider]));

/** 按顺序展示的 hub 列表。 */
export const HUBS = Object.values(PROVIDERS).map((p) => p.DEFAULT_HUB);

/** 取某个 hub 的适配器；未知 hubId 返回 null，由路由层转 404。 */
export function providerFor(hubId) {
	return Object.prototype.hasOwnProperty.call(PROVIDERS, hubId) ? PROVIDERS[hubId] : null;
}
