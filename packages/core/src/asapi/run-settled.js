// A reply has ended and its conversation is saved. run-attention.js reports the end earlier, while the record is still
// being written; whoever reads the result or starts the next reply waits for this instead.
const listeners = new Set();
/** @param {(sessionId: string, end: { reason?: string, error?: { type: string, message: string, code?: string } | null }) => void} listener */
export function onRunSettled(listener) { listeners.add(listener); return () => listeners.delete(listener); }
export function emitRunSettled(sessionId, end) {
  for (const listener of listeners) { try { listener(sessionId, end); } catch (error) { console.error('[run-settled]', error?.message || error); } }
}
