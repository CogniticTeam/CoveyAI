// What earlier requests of a conversation were sent with (workspace state, recalled memories), kept for a while so the
// next request can repeat it word for word. Without this the previous request changes as soon as a new one arrives, and
// the provider's prompt cache no longer fits from there on. Only in memory: it is never written to the conversation.
import { createHash } from 'node:crypto';
import { contentToText, isUserRequest } from '../context.js';

const KEEP_MS = 60 * 60_000; // no provider keeps a cache much longer
const MAX_SESSIONS = 50;
const sessions = new Map(); // sessionId → { at, memories: Map(id → content), sent: Map(key → text) }

/** The same words can be asked twice, so the place among equal requests counts too. */
function keysOf(messages) {
  const keys = new Map(), seen = new Map();
  for (const message of messages) {
    if (!isUserRequest(message)) continue;
    const hash = createHash('sha1').update(typeof message.content === 'string' ? message.content : JSON.stringify(message.content ?? contentToText(message.content))).digest('hex');
    const nth = (seen.get(hash) ?? 0) + 1;
    seen.set(hash, nth);
    keys.set(message, `${hash}:${nth}`);
  }
  return keys;
}

export function forgetSentContext(sessionId) { sessions.delete(sessionId); }

/**
 * Remembers `text` for `current` and returns what the requests before it were sent with.
 * Everything is dropped at once when a memory was deleted or changed since (it must not be repeated), or when it takes
 * more than `maxChars`: dropping only the oldest would change the start of every following request.
 * @returns {Map<object, string>} message → text
 */
export function earlierSentContext(sessionId, messages, current, text, { memories = [], maxChars = Infinity, now = Date.now() } = {}) {
  const earlier = new Map();
  if (!sessionId || !current) return earlier;
  const remembered = new Map(memories.map(memory => [memory.id, memory.content]));
  for (const [id, entry] of sessions) if (now - entry.at > KEEP_MS) sessions.delete(id);
  let entry = sessions.get(sessionId);
  if (entry && [...entry.memories].some(([id, content]) => remembered.get(id) !== content)) entry = null;
  const keys = keysOf(messages);
  let chars = 0;
  if (entry) for (const [message, key] of keys) {
    if (message === current || !entry.sent.has(key)) continue;
    earlier.set(message, entry.sent.get(key));
    chars += entry.sent.get(key).length;
  }
  if (chars > maxChars) earlier.clear();
  const sent = new Map([...earlier].map(([message, value]) => [keys.get(message), value]));
  if (text && keys.has(current)) sent.set(keys.get(current), text);
  sessions.delete(sessionId); // newest last
  sessions.set(sessionId, { at: now, memories: remembered, sent });
  if (sessions.size > MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
  return earlier;
}
