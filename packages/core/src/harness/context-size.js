// How full the context really is. Counting characters can be off by half, depending on the language and the model, so
// the size the provider reported for the last request is the base and only what was added since is estimated.
// Kept in memory for the next question of the same conversation; it holds two numbers and no text.

const MAX_SESSIONS = 50;
const known = new Map(); // sessionId → { model, measured }

/**
 * @param {string|null} sessionId  null for runs that are not a conversation of their own (sub-agents)
 * @param {string} model           a measurement says nothing about another model
 * @param {boolean} neverSmaller   the service has a size check of its own that counts characters: a request may be
 *                                 found larger than estimated, but is never made larger than the estimate allows
 */
export function createContextSize({ sessionId = null, model, neverSmaller = false }) {
  const entry = sessionId ? known.get(sessionId) : null;
  let measured = entry?.model === model ? entry.measured : null; // { actual, estimate } of one and the same request
  let trusted = true;
  const remember = () => {
    if (!sessionId) return;
    known.delete(sessionId); // newest last
    if (measured) known.set(sessionId, { model, measured });
    if (known.size > MAX_SESSIONS) known.delete(known.keys().next().value);
  };
  return {
    /** Real size of a context estimated at `estimate`: the measured part, plus an estimate of what is new. */
    size(estimate) {
      if (!measured) return estimate;
      return estimate >= measured.estimate ? measured.actual + estimate - measured.estimate
        : Math.ceil(estimate * measured.actual / measured.estimate);
    },
    /** The other way round: the largest estimate whose real size stays within `size`. */
    estimateFor(size) {
      if (!measured) return size;
      return size >= measured.actual ? measured.estimate + size - measured.actual
        : Math.floor(size * measured.estimate / measured.actual);
    },
    /** A finished request. Some gateways report nothing, only the uncached part, or a running total: those are left out. */
    observe(estimate, usage) {
      const actual = Number(usage?.prompt_tokens);
      if (!trusted || !(estimate > 0) || !(actual > 0) || !(actual >= (usage.cached_tokens || 0))) return;
      const ratio = actual / estimate;
      if (ratio < 0.4 || ratio > 3) return;
      measured = { actual: neverSmaller ? Math.max(actual, estimate) : actual, estimate };
      remember();
    },
    /** The provider refused a request that should have fitted: its numbers do not describe its own limit. */
    distrust() { measured = null; trusted = false; remember(); },
  };
}

export function forgetContextSizes() { known.clear(); }
