// Two local records of what runs did. Neither leaves this computer.
//
// · trace  asapi/traces/<session>.jsonl — steps, timings and token counts of one conversation, for finding
//          out why a run was slow or stopped. Deleted with the conversation. No message text, no tool output.
// · audit  asapi/audit/<year-month>.jsonl — every action that could change something or was refused, with who
//          allowed it. Credentials are masked. Kept for six months.
//
// Temporary conversations leave neither. A log that cannot be written never stops a run.
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { clearExcept } from '../asapi/clear-except.js';
import { TORA_DIR } from '../config.js';
import { excerptChars } from '../context.js';
import { maskSecrets } from '../secret-text.js';
import { redact } from '../security.js';

const TRACES = join(TORA_DIR, 'asapi', 'traces');
export const AUDIT_DIR = join(TORA_DIR, 'asapi', 'audit');
const MAX_TRACE_BYTES = 2 * 1024 * 1024;
const MAX_AUDIT_BYTES = 10 * 1024 * 1024;
const AUDIT_MONTHS = 6;

export const tracePath = sessionId => {
  if (!/^[\w-]+$/.test(String(sessionId))) throw new Error('非法会话 ID');
  return join(TRACES, `${sessionId}.jsonl`);
};

function append(path, entry, limit) {
  try {
    const line = JSON.stringify(entry) + '\n';
    try { if (statSync(path).size + line.length > limit) renameSync(path, path.replace(/\.jsonl$/, '.old.jsonl')); } catch { /* new file */ }
    appendFileSync(path, line, { mode: 0o600 });
  } catch (error) {
    if (error.code !== 'ENOENT') return;
    try { mkdirSync(join(path, '..'), { recursive: true, mode: 0o700 }); appendFileSync(path, JSON.stringify(entry) + '\n', { mode: 0o600 }); } catch { /* see above */ }
  }
}

const readLines = path => {
  try { return readFileSync(path, 'utf8').split('\n').flatMap(line => { try { return line ? [JSON.parse(line)] : []; } catch { return []; } }); }
  catch { return []; }
};

/** What an action was aimed at: a command, a path, an address. Never file contents or typed text. */
export function auditTarget(name, args = {}) {
  const value = args.command ?? args.path ?? args.file_path ?? args.url ?? args.target_app
    ?? (name === 'Git' ? `git ${args.subcommand ?? ''} ${(Array.isArray(args.args) ? args.args : []).join(' ')}` : args.action ?? args.name ?? '');
  return excerptChars(maskSecrets(redact(String(value))).replace(/\s+/g, ' ').trim(), 300);
}

let sweptMonth = '';
function sweep(month) {
  if (sweptMonth === month) return;
  sweptMonth = month;
  try {
    const old = readdirSync(AUDIT_DIR).filter(name => /^\d{4}-\d{2}/.test(name)).map(name => name.slice(0, 7));
    const keep = new Set([...new Set(old)].sort().slice(-AUDIT_MONTHS));
    for (const name of readdirSync(AUDIT_DIR)) if (/^\d{4}-\d{2}/.test(name) && !keep.has(name.slice(0, 7))) rmSync(join(AUDIT_DIR, name), { force: true });
  } catch { /* nothing recorded yet */ }
}

export function createRunLog({ sessionId, replyId = null }) {
  if (!sessionId) return null;
  const path = tracePath(sessionId);
  let seq = 0;
  return {
    trace(type, data = {}) { append(path, { at: Date.now(), reply: replyId, seq: ++seq, type, ...data }, MAX_TRACE_BYTES); },
    audit(entry) {
      const at = new Date().toISOString(), month = at.slice(0, 7);
      sweep(month);
      append(join(AUDIT_DIR, `${month}.jsonl`), { at, session: sessionId, reply: replyId, ...entry }, MAX_AUDIT_BYTES);
    },
  };
}

export const readTrace = sessionId => readLines(tracePath(sessionId));

/** Newest first. */
export function readAudit({ sessionId, limit = 200 } = {}) {
  let names = [];
  try { names = readdirSync(AUDIT_DIR).filter(name => name.endsWith('.jsonl')).sort((a, b) => b.slice(0, 7).localeCompare(a.slice(0, 7)) || a.length - b.length); } catch { return []; }
  const out = [];
  for (const name of names) {
    for (const entry of readLines(join(AUDIT_DIR, name)).reverse()) {
      if (sessionId && entry.session !== sessionId) continue;
      out.push(entry);
      if (out.length >= limit) return out;
    }
  }
  return out;
}

/** 清空所有数据时调用。 */
/** @param {Set<string>} [kept] conversations whose records stay */
export function clearRunLogs(kept) {
  clearExcept(TRACES, kept);
  if (!kept?.size) return rmSync(AUDIT_DIR, { recursive: true, force: true });
  let names = [];
  try { names = readdirSync(AUDIT_DIR); } catch { return; }
  for (const name of names) {
    const path = join(AUDIT_DIR, name), lines = readLines(path).filter(entry => kept.has(entry.session)).map(entry => JSON.stringify(entry) + '\n');
    if (lines.length) writeFileSync(path, lines.join(''), { mode: 0o600 }); else rmSync(path, { force: true });
  }
}

export function deleteTrace(sessionId) {
  const path = tracePath(sessionId);
  for (const file of [path, path.replace(/\.jsonl$/, '.old.jsonl')]) if (existsSync(file)) rmSync(file, { force: true });
}
