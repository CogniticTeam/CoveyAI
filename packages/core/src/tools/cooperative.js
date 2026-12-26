// Long file work without freezing the app: the local service shares a process with the window.
//
// The work is a generator that yields between files. `runSlices` drives it in short slices and lets
// everything else run in between, so a search over a large project can also be stopped at once.
import { Script, createContext } from 'node:vm';

const SLICE_MS = 12;
const STUCK_MS = 1500;
const abortedError = () => Object.assign(new Error('已中止'), { code: 'ABORTED' });

const step = new Script('work()');

/**
 * A pattern such as /(a+)+$/ can keep one `test` busy for hours, and nothing inside this thread can
 * interrupt it. Running a slice through `vm` gives it a time limit that can.
 */
function guarded(work, limitMs) {
  let result;
  try { step.runInContext(createContext({ work: () => { result = work(); } }), { timeout: limitMs }); }
  catch (error) {
    if (error?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw Object.assign(new Error('处理时间过长'), { code: 'TOOK_TOO_LONG' });
    throw error;
  }
  return result;
}

/** @returns {Promise<any>} what the generator returns */
export async function runSlices(generator, { signal, guard = false } = {}) {
  const slice = () => {
    const until = performance.now() + SLICE_MS;
    let next;
    do next = generator.next(); while (!next.done && performance.now() < until);
    return next;
  };
  for (;;) {
    if (signal?.aborted) throw abortedError();
    const next = guard ? guarded(slice, STUCK_MS) : slice();
    if (next.done) return next.value;
    await new Promise(setImmediate);
  }
}

export function runNow(generator) {
  let next;
  do next = generator.next(); while (!next.done);
  return next.value;
}
