// The lifecycle of one run, as the interface and the log see it.
//
// starting → planning → running ⇄ waiting | paused | verifying → completed | failed | cancelled
//
// The state follows from what really happens (a tool starts, a confirmation opens, a check runs);
// the model cannot set it. A finished run stays finished.
export const FINAL_STATES = new Set(['completed', 'failed', 'cancelled']);
const DONE = { completed: 'completed', aborted: 'cancelled' };

export function createRunState(emit, now = Date.now) {
  let state = 'starting', since = now(), seq = 0;
  const holds = new Map(); // waiting and paused can overlap with running tools
  let activity = 'planning';

  function show(next, detail) {
    if (FINAL_STATES.has(state) || next === state) return;
    const previous = state, at = now();
    state = next;
    emit({ type: 'run-state', state, previous, seq: ++seq, elapsedMs: at - since, ...detail });
    since = at;
  }
  const settle = detail => show(holds.has('paused') ? 'paused' : holds.has('waiting') ? 'waiting' : activity, detail);

  return {
    get current() { return state; },
    /** What the run is doing when nothing holds it: 'planning', 'running' or 'verifying'. */
    activity(next) { activity = next; settle(); },
    /** Something the run cannot get past by itself. Returns the release. */
    hold(kind, detail) {
      holds.set(kind, (holds.get(kind) ?? 0) + 1);
      settle(detail);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const left = holds.get(kind) - 1;
        if (left) holds.set(kind, left); else holds.delete(kind);
        settle();
      };
    },
    finish(reason) { holds.clear(); show(DONE[reason] ?? 'failed', { reason }); },
  };
}
