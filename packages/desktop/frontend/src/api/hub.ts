import { client } from './client';
import type {
	HubBrowseParams,
	HubCategory,
	HubInfo,
	InstallMCPRequest,
	MCPCard,
	MCPHubPage,
	MCPView,
	SkillCard,
	SkillHubPage,
	SkillView,
} from './types';

/**
 * Card ids are opaque and may contain characters that are not path-safe —
 * ClawHub's search endpoint, for one, returns ids containing `:`.
 */
const segment = (value: string) => encodeURIComponent(value);

/** Drop empty filters so the backend applies its own defaults. */
function browseQuery(params?: HubBrowseParams): Record<string, string> {
	const query: Record<string, string> = {};
	if (params?.q) query.q = params.q;
	if (params?.category) query.category = params.category;
	if (params?.cursor) query.cursor = params.cursor;
	if (params?.limit !== undefined) query.limit = String(params.limit);
	return query;
}

/**
 * Resource hubs. Browsing is three levels deep — pick a hub, browse its
 * cards, install one. Cards are never merged across hubs, so each hub
 * paginates on its own.
 */
export const hubApi = {
	mcp: {
		listHubs: () => client.get<HubInfo[]>('/hub/mcp'),

		listCards: (hubId: string, params?: HubBrowseParams) =>
			client.get<MCPHubPage>(`/hub/mcp/${segment(hubId)}/cards`, browseQuery(params)),

		getCard: (hubId: string, cardId: string) =>
			client.get<MCPCard>(`/hub/mcp/${segment(hubId)}/cards/${segment(cardId)}`),

		/**
		 * Renders the card's template with `body.values` into the user's
		 * library. No workspace is involved — putting the MCP into a session
		 * is a separate act. The config is not connection-tested, so a wrong
		 * API key surfaces on first use, not here. A 409 means the name is
		 * taken — retry with `body.name` set.
		 */
		install: (
			hubId: string,
			cardId: string,
			body: InstallMCPRequest,
			options?: { silent?: boolean },
		) =>
			client.post<MCPView>(
				`/hub/mcp/${segment(hubId)}/cards/${segment(cardId)}/install`,
				body,
				undefined,
				options,
			),
	},

	skill: {
		listHubs: () => client.get<HubInfo[]>('/hub/skill'),

		listCards: (hubId: string, params?: HubBrowseParams) =>
			// Silent: the panel shows the failure in place of the list.
			client.get<SkillHubPage>(`/hub/skill/${segment(hubId)}/cards`, browseQuery(params), { silent: true }),

		/**
		 * The hub's category taxonomy. A hub may derive it from a catalog page
		 * rather than exposing an enum — `approximate` on each entry says which.
		 * Empty array when the hub has no categories at all.
		 */
		listCategories: (hubId: string) =>
			client.get<HubCategory[]>(`/hub/skill/${segment(hubId)}/categories`, undefined, { silent: true }),

		/** Unlike the list endpoint, this also fetches the `SKILL.md` body. */
		getCard: (hubId: string, cardId: string) =>
			client.get<SkillCard>(`/hub/skill/${segment(hubId)}/cards/${segment(cardId)}`, undefined, { silent: true }),

		/**
		 * Records the card and its `SKILL.md` in the user's library. No archive
		 * is downloaded and nothing is run. Fails with code `skill_suspicious`
		 * or `skill_unchecked` until the user agrees (`confirm`), and with
		 * `skill_blocked` when the hub calls the skill malicious.
		 */
		install: (hubId: string, cardId: string, body?: { name?: string; confirm?: boolean }) =>
			client.post<SkillView>(
				`/hub/skill/${segment(hubId)}/cards/${segment(cardId)}/install`,
				body ?? {},
				undefined,
				{ silent: true },
			),
	},
};
