// What the service changed about texts, links and names since this version was built. Nothing here when it changed nothing:
// every reader has its built-in value. Kept free of imports so that plain modules can read it; remoteContent.ts fills it.
export type Allowance = Partial<Record<'fiveHour' | 'week', number>>;
export type RemoteContent = {
	revision: number;
	language: string;
	texts: Record<string, string>;
	/** Of consent texts only: which wording this is. */
	versions: Record<string, string>;
	lists: Record<string, string[]>;
	links: Record<string, string>;
	plans: { recommended?: string; names: Record<string, string>; credits?: Record<string, Allowance> };
	models: Record<string, string>;
};
export const NO_CONTENT: RemoteContent = { revision: 0, language: '', texts: {}, versions: {}, lists: {}, links: {}, plans: { names: {} }, models: {} };

let content = NO_CONTENT;
const listeners = new Set<() => void>();
export const remoteContent = () => content;
export function setRemoteContent(next: RemoteContent) { content = next; for (const listener of listeners) listener(); }
export const onRemoteContent = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

const LINKS = {
	terms: 'https://cogniticteam.com/terms/',
	privacy: 'https://cogniticteam.com/privacy/',
	usagePolicy: 'https://cogniticteam.com/policies/agent-model-usage/',
	appeal: 'https://cogniticteam.com/appeal/',
};
export const coveyLink = (name: keyof typeof LINKS) => content.links[name] ?? LINKS[name];

/**
 * Goes behind the name an agreement is kept under. The built-in wording adds nothing, so earlier answers count; another
 * wording has another name and is asked about again.
 */
export function consentVersion(...keys: string[]) {
	const versions = keys.map(key => content.versions[key]).filter(Boolean);
	return versions.length ? `@${versions.join('.')}` : '';
}
