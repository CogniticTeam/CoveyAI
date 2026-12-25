// Smart input: one short, tool-free model call that predicts what the user types next.
//
// Official model → POST <account>/tochat/suggest (the server builds the prompt and keeps the key);
// a model the user configured → a plain chat completion with that model's own endpoint and key.
// Nothing here ever sends tools, starts an Agent run or touches a session record.
import { builtinAuth, PUBLIC_OFFICIAL_MODEL } from './builtin-models.js';
import { CODEX_PROVIDER } from './codex-protocol.js';
import { createClient, chatCompletion } from './model.js';
import { modelFetch } from './model-transport.js';
import { cleanSuggestion, normalizeSuggestInput, suggestMessages, SUGGEST_LIMITS } from './input-suggest-rules.js';

export const SUGGEST_TIMEOUT_MS = 8000;

/** Thrown for a model the smart input cannot call (e.g. a ChatGPT subscription). */
export class SuggestUnavailable extends Error {}

async function officialSuggestion(input, signal) {
  const { baseURL: origin, authToken } = builtinAuth({});
  if (!origin || !authToken) throw new SuggestUnavailable('signed-out');
  const response = await modelFetch(origin.replace(/\/+$/, '') + '/tochat/suggest', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${authToken}`, 'x-tora-feature': 'tocode' },
    body: JSON.stringify({ model: PUBLIC_OFFICIAL_MODEL, ...input }),
    signal,
  });
  if (!response.ok) throw new SuggestUnavailable(`official-${response.status}`);
  const data = await response.json();
  return typeof data?.suggestion === 'string' ? data.suggestion : '';
}

async function customSuggestion(cfg, input, signal) {
  if (cfg.provider === 'tochat-official') return officialSuggestion(input, signal);
  if (cfg.provider === CODEX_PROVIDER) throw new SuggestUnavailable('codex');
  const client = createClient({ ...cfg, temperature: 0.2, thinking: false, thinkingEffort: 'low', maxTokens: SUGGEST_LIMITS.maxTokens });
  const { message } = await chatCompletion(client, { messages: suggestMessages(input), signal });
  return typeof message?.content === 'string' ? message.content : '';
}

/**
 * @param {object|null} cfg resolved run config of a user-configured model, or null for the official model
 * @param {object} rawInput { draft, turns, mode, project }
 * @param {{signal?: AbortSignal}} options
 * @returns {Promise<string>} text to show after the draft ('' when there is no good suggestion)
 */
export async function generateSuggestion(cfg, rawInput, { signal } = {}) {
  const input = normalizeSuggestInput(rawInput);
  if (!input) return '';
  const deadline = AbortSignal.timeout(SUGGEST_TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const raw = cfg ? await customSuggestion(cfg, input, combined) : await officialSuggestion(input, combined);
  return cleanSuggestion(raw, input);
}
