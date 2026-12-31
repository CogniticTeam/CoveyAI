// Whether Covey may be used where this computer is (GET /mobile/region-access). The account service decides by address and
// account; here its answer stops the models and tasks that do not pass the service: a model with the person's own key,
// ChatGPT, scheduled tasks. Reading conversations goes on. No answer changes nothing, so being offline stops nobody.
export const REGION_ACCESS_PATH = '/mobile/region-access';
export const REGION_CHECK_MS = 30 * 60 * 1000;
const FOCUS_MS = 5 * 60 * 1000;

/**
 * `origins`: the first that answers counts. The address without a relay comes first: it sees where the computer is now,
 * while a relay chosen at the start may be the wrong one after a journey.
 */
/** @param {{origins: () => string[], token: () => string|null, fetcher: typeof fetch, onChange: (restricted: boolean) => void, now?: () => number}} options */
export function createRegionAccess({ origins, token, fetcher, onChange, now = Date.now }) {
  let restricted = false, checkedAt = 0, turn = 0;
  async function check() {
    const mine = ++turn, asked = token();
    checkedAt = now();
    let answer;
    for (const origin of new Set(origins())) {
      try {
        const response = await fetcher(origin + REGION_ACCESS_PATH, {
          credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(6000), headers: asked ? { authorization: `Bearer ${asked}` } : {},
        });
        answer = response.ok ? (await response.json())?.restricted : undefined;
      } catch { continue; }
      if (typeof answer === 'boolean') break;
    }
    // A later question, or another account meanwhile: this answer is about something else.
    if (mine !== turn || asked !== token() || typeof answer !== 'boolean' || answer === restricted) return restricted;
    restricted = answer;
    onChange(restricted);
    return restricted;
  }
  return { check, focused: () => { if (now() - checkedAt >= FOCUS_MS) void check(); }, restricted: () => restricted };
}
