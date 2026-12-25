import { isBuiltinCredential } from '../../builtin-models.js';
import { CODEX_CREDENTIAL_ID, CODEX_PROVIDER } from '../../codex-protocol.js';
import { generateSuggestion, SuggestUnavailable } from '../../input-suggest.js';
import { resolveRunCfg } from '../bridge.js';
import { loadConfig } from '../../config.js';
import { getCredential } from '../store.js';
import { readBody, json } from './shared.js';
import { NEXT } from './next.js';

// The official route can be missing (older server) or refuse for a while (rate limit).
// Remember that briefly instead of asking it on every pause in typing.
let officialPausedUntil = 0;
// Short and self-healing: one failed call must never switch the feature off for long.
const PAUSE_MS = { 404: 2 * 60_000, 429: 15_000, default: 10_000 };
const NO_PAUSE = new Set(['signed-out', 'official-401', 'official-403']);
/** Local diagnostics, readable at GET /chat/suggest/status (no text, no context). */
const stats = { requests: 0, official: 0, custom: 0, empty: 0, failures: 0, lastError: null, lastAt: null };

/** The conversation's own model, only when the user configured it themselves. */
function customModelConfig(model) {
  if (!model || typeof model !== 'object' || typeof model.model !== 'string' || !model.model) return null;
  if (isBuiltinCredential(model.credential_id) || model.credential_id === CODEX_CREDENTIAL_ID || model.type === CODEX_PROVIDER) return null;
  // Never fall through to a global default endpoint: the model must be one the user added.
  const own = model.credential_id ? !!getCredential(model.credential_id)?.data?.base_url
    : false;
  const listed = (loadConfig().modelList || []).some(item => item.enabled && !item.isOfficial && !String(item.baseURL || '').includes('/official/v1') && item.model === model.model);
  if (!own && !listed) return null;
  try {
    const cfg = resolveRunCfg({ config: { chat_model_config: { credential_id: model.credential_id || undefined, model: model.model, type: model.type } } });
    return cfg.provider === 'tochat-official' || cfg.provider === CODEX_PROVIDER ? null : cfg;
  } catch { return null; }
}

/**
 * POST /chat/suggest — ghost text for the composer. Always answers 200 with
 * `{ suggestion }` ('' when there is nothing good); failures stay silent by design.
 * The official model is tried first; the conversation's own custom model is the fallback.
 */
export async function routeSuggest({ req, res, p, method }) {
  if (p === '/chat/suggest/status' && method === 'GET') return json(res, 200, { ...stats, pausedForMs: Math.max(0, officialPausedUntil - Date.now()) });
  if (p !== '/chat/suggest' || method !== 'POST') return NEXT;
  stats.requests += 1; stats.lastAt = new Date().toISOString();
  const controller = new AbortController();
  // The composer aborts stale requests; stop the upstream call with it.
  res.on('close', () => { if (!res.writableFinished) controller.abort(); });
  let body;
  try { body = await readBody(req); } catch { return json(res, 200, { suggestion: '', source: null }); }
  const input = { draft: body?.draft, turns: body?.turns, mode: body?.mode, project: body?.project };
  const attempts = [];
  if (Date.now() >= officialPausedUntil) attempts.push(['official', null]);
  const custom = customModelConfig(body?.model);
  if (custom) attempts.push(['custom', custom]);
  for (const [source, cfg] of attempts) {
    try {
      const suggestion = await generateSuggestion(cfg, input, { signal: controller.signal });
      if (source === 'official') officialPausedUntil = 0;
      stats[source] += 1; if (!suggestion) stats.empty += 1;
      return json(res, 200, { suggestion, source });
    } catch (error) {
      if (controller.signal.aborted) { if (!res.writableEnded) res.destroy(); return; }
      // A slow or failed official call is not retried on another model: that would double the cost
      // and the wait. Only an official model that cannot answer at all hands over to the custom one.
      stats.failures += 1; stats.lastError = `${source}:${error instanceof SuggestUnavailable ? error.message : error?.name || 'error'}`;
      if (!(error instanceof SuggestUnavailable)) break;
      if (source === 'official' && !NO_PAUSE.has(error.message)) {
        const status = Number(error.message.split('-')[1]);
        officialPausedUntil = Date.now() + (PAUSE_MS[status] ?? PAUSE_MS.default);
      }
    }
  }
  return json(res, 200, { suggestion: '', source: null });
}

/** Test hook: forget a remembered official pause. */
export function resetSuggestPause() { officialPausedUntil = 0; }
