// Notices when a run keeps repeating calls that return nothing new.
//
// "Nothing new" means the same tool, arguments and result were all seen before in
// this run. Any new result, however small, starts over. Turns are counted, not calls,
// so one batch of repeated samples is one step. Waiting on purpose is never a stall.
// Clicks, key presses, MCP calls and silent commands can change something while always
// answering the same, so an unchanged answer from them is not evidence of a stall.
import { createHash } from 'node:crypto';

const NOTICE_AT = 3;
const STOP_AT = 16;
const MAX_CYCLE = 3; // distinct calls a stuck run may alternate between
const WAITING_MS = 1000;
const REMEMBERED = 400;
const MAX_REREADS = 3; // after that, trimming the context is no longer an excuse
const TELLING = new Set(['Read', 'Glob', 'Grep', 'RepoMap', 'Lsp', 'Search', 'ToolSearch', 'ToolOutput', 'TaskGet', 'TaskList', 'Skill', 'WebSearch', 'WebFetch', 'Edit', 'Write', 'Bash', 'Word', 'Excel', 'PowerPoint']);

const stable = value => Array.isArray(value) ? value.map(stable)
  : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value;
const timeless = text => text.replace(/\b\d+(?:\.\d+)?\s*(?:ms|s)\b/g, '<time>').replace(/\b(duration_ms)\s+[\d.]+/g, '$1 <time>');

const silent = (name, result) => name === 'Bash' && !/\S/.test(String(result ?? '').replace(/^exit_code: \S+/, ''));

function waits(name, args, durationMs) {
  return durationMs >= WAITING_MS || (name === 'Bash' && /\b(?:sleep|wait|--watch)\b/.test(String(args?.command ?? '')));
}

export function createProgressMonitor() {
  const seen = new Map(); // fingerprint → { turns, last, epoch }
  let epoch = 0;
  let streak = 0, cycle = new Set(), turn = 0, turnFresh = false, turnRepeats = false;

  function closeTurn() {
    if (turnFresh || !turnRepeats) { streak = 0; cycle = new Set(); }
    else streak++;
    turnFresh = turnRepeats = false;
  }

  return {
    /** Earlier results may have left the context, so reading each of them once more is useful. */
    contextChanged() { epoch++; },
    /** Returns { note } to append to the result, or { stop: true }. Uses the raw tool result. */
    observe({ turn: current, name, args, result, image, durationMs }) {
      if (current !== turn) { closeTurn(); turn = current; }
      if (!TELLING.has(name) || silent(name, result)) { turnFresh = true; return {}; }
      const fingerprint = createHash('sha256').update(JSON.stringify([name, stable(args), timeless(String(result ?? ''))])).update(image ?? '').digest('base64');
      const entry = seen.get(fingerprint) ?? { turns: 0, last: 0, rereads: 0, epoch };
      const reread = entry.epoch !== epoch && entry.rereads < MAX_REREADS;
      if (reread) entry.rereads++;
      entry.epoch = epoch;
      if (entry.last !== current) { entry.turns++; entry.last = current; }
      seen.delete(fingerprint); seen.set(fingerprint, entry);
      if (seen.size > REMEMBERED) seen.delete(seen.keys().next().value);
      if (entry.turns === 1 || reread || waits(name, args, durationMs)) { turnFresh = true; return {}; }
      turnRepeats = true;
      cycle.add(fingerprint);
      if (!turnFresh && streak + 1 >= STOP_AT && cycle.size <= MAX_CYCLE) return { stop: true };
      if (entry.turns < NOTICE_AT || entry.turns % NOTICE_AT) return {};
      return { note: `[Covey Harness] 这次调用与之前完全相同，已是第 ${entry.turns} 次，没有得到新信息。请使用已有结果推进任务，或换一种方法；确实受阻时直接说明原因。` };
    },
  };
}
