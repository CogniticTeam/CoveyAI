// Whether the account's allowance for official models is there again. Only looks at percentages the service answers with.
import { builtinAuth } from '../builtin-models.js';

/** @returns {Promise<null | { back: boolean, at: number | null }>} null: not known now (signed out, no network); at: when it returns */
export async function officialAllowance() {
  const { baseURL, authToken } = builtinAuth({});
  if (!baseURL || !authToken) return null;
  try {
    const res = await fetch(`${baseURL}/tochat/quota`, { redirect: 'error', signal: AbortSignal.timeout(12_000), headers: { authorization: `Bearer ${authToken}` } });
    if (!res.ok) return null;
    const quota = await res.json(), windows = Array.isArray(quota.windows) ? quota.windows : [];
    const empty = windows.filter(item => !(item.remainingPercent > 0));
    const times = empty.map(item => Date.parse(item.resetAt)).filter(Number.isFinite);
    return { back: quota.canUseAgent !== false && !quota.usedUp && !empty.length, at: times.length ? Math.max(...times) : null };
  } catch { return null; }
}
