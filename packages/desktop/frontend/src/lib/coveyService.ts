type RegionalService = { edition: 'china' | 'global' | null; origin: string };
type ServiceBridge = { getAccountService?: () => RegionalService | null };

const bridge = typeof window === 'undefined' ? undefined : (window as Window & { toraWindow?: ServiceBridge }).toraWindow;
const regional = bridge?.getAccountService?.();
/** Shown next to the logo. The global edition is the standard Covey and carries no label. */
export const coveyEdition = regional?.edition === 'china' ? '中国版' : null;

export function authBaseURL() {
	return regional?.edition
		? regional.origin
		: (localStorage.getItem('tora_auth_api') || 'https://api.cogniticteam.com').replace(/\/+$/, '');
}
