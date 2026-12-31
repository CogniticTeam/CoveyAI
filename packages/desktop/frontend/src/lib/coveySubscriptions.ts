import bundledPlans from './coveySubscriptionPlans.json';
import { remoteContent } from './remoteContentState';
import type { AgentQuota } from '@/lib/tochatModels';

type SubscriptionTier = {
	id: string;
	name: string;
	monthlyUSD: number;
	yearlyUSD?: number;
	/** Shared allowance for the official models. `workLimits` in the file is only the server's older DeepSeek-only limit. */
	credits?: Partial<Record<'fiveHour' | 'week', number>>;
};

/** The plans in order. Their names and allowances can be newer than this version: see `planTitle` and `planCredits`. */
export const subscriptionTiers: readonly SubscriptionTier[] = bundledPlans;
export const planTitle = (id: string) => remoteContent().plans.names[id] ?? subscriptionTiers.find(tier => tier.id === id)?.name;
/** As the service counts it now, so that a comparison on the plan page is never an old one. */
export const planCredits = (id: string) => remoteContent().plans.credits?.[id] ?? subscriptionTiers.find(tier => tier.id === id)?.credits;

/**
 * How a plan's allowance compares with a plan people know (Free, or Pro for the plans above it).
 * Clients never show the amounts themselves. The ratio comes from the plan data, and `atLeast`
 * says the windows differ: then it is the smallest one, so the claim holds for all of them.
 */
export function planAllowance(id: string): { base: string; times: number; atLeast: boolean } | null {
	const rank = subscriptionTiers.findIndex(tier => tier.id === id);
	const proRank = subscriptionTiers.findIndex(tier => tier.id === 'pro');
	const tier = subscriptionTiers[rank];
	const base = subscriptionTiers[rank > proRank ? proRank : 0];
	const credits = tier && planCredits(tier.id), baseCredits = base && planCredits(base.id);
	if (!credits || !baseCredits || tier === base) return null;
	const ratios = (['fiveHour', 'week'] as const).flatMap(key => credits[key] && baseCredits[key] ? [credits[key] / baseCredits[key]] : []);
	if (!ratios.length) return null;
	const times = Math.floor(Math.min(...ratios) * 10) / 10;
	return { base: planTitle(base.id) ?? base.name, times, atLeast: ratios.some(ratio => ratio > times) };
}

export function subscriptionName(subscription: AgentQuota['subscription']) {
	if (!subscription) return 'Free';
	return planTitle(subscription.planId)
		?? subscription.name ?? subscription.planId;
}
