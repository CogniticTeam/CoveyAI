// 公共技能来源的客户端错误类型。
//
// 所有来源的客户端共用同一个错误形状：路由只认 `instanceof HubError`，
// 界面只认 `code`（文案在前端翻译），不必按来源分支。
const CODE_BY_STATUS = { 0: 'hub_offline', 403: 'skill_blocked', 404: 'not_found', 429: 'hub_limited', 504: 'hub_timeout' };

export class HubError extends Error {
	constructor(message, { status = 0, upstream = null, code = null, retryAfter = null } = {}) {
		super(message);
		this.name = 'HubError';
		/** 建议回给前端的 HTTP 状态码；0 表示"连不上"。 */
		this.status = status;
		/** 上游原始响应片段，便于排错。 */
		this.upstream = upstream;
		this.code = code ?? CODE_BY_STATUS[status] ?? 'hub_unavailable';
		/** 被限流时上游要求等待的秒数；不知道就是 null。 */
		this.retryAfter = retryAfter;
	}
}

/** 历史别名：skillhub.js 早先导出的是这个名字。 */
export const SkillHubError = HubError;
