/**
 * Web chat only: the answer of Google, Apple or GitHub arrives as #signin?flow=…&code=…. It is taken out of the address
 * as soon as the page loads, so it stays out of the history, of a reload and of a copied link.
 */
export type SignInReturn = { flow: string; code: string | null };

let arrived: SignInReturn | null = null;
if (typeof window !== 'undefined' && window.location.hash.startsWith('#signin?')) {
	const params = new URLSearchParams(window.location.hash.slice('#signin?'.length));
	arrived = { flow: params.get('flow') ?? '', code: params.get('code') };
	window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
}
export function takeSignInReturn(): SignInReturn | null {
	const value = arrived;
	arrived = null;
	return value;
}
