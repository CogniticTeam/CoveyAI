// A thread's own copy of a project folder.
//
// Threads work at the same time, so each one that changes files does it in a copy, and what it changed is put into the
// real folder afterwards: through the ordinary permission check when the thread asks for it, or by the person's click.
// Files that changed on both sides are merged line by line or reported as a conflict, never overwritten
// (harness/isolated-workspace.js, which does the same for sub-agents). Unlike those copies, these outlive a restart.
//
// They lie next to Covey's data folder, not in it: commands in the sandbox may not read the data folder.
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { TORA_DIR } from '../config.js';
import { applyChanges, compareCopy, copyProject, projectFiles, readOrNull, same } from '../harness/isolated-workspace.js';
import { isInside, realpathAllowMissing } from '../security.js';
import { runSlices } from '../tools/cooperative.js';

export const COPIES_DIR = `${TORA_DIR.replace(/[\\/]+$/, '')}-projects`;
const placeOf = (projectId, threadId) => {
  if (![projectId, threadId].every(id => /^[\w-]{8,64}$/.test(String(id)))) throw new Error('副本编号无效');
  return join(COPIES_DIR, projectId, threadId);
};
export const copyFolder = (projectId, threadId) => join(placeOf(projectId, threadId), 'work');
export const hasCopy = (projectId, threadId) => existsSync(join(placeOf(projectId, threadId), 'copy.json'));

/** One at a time per folder: comparing and writing must not mix with another thread's. */
const lines = new Map();
function inLine(key, work) {
  const turn = (lines.get(key) ?? Promise.resolve()).then(work, work), settled = turn.catch(() => {});
  lines.set(key, settled);
  void settled.then(() => { if (lines.get(key) === settled) lines.delete(key); });
  return turn;
}

function load(projectId, threadId) {
  const dir = placeOf(projectId, threadId);
  try {
    const { root, git, stamps } = JSON.parse(readFileSync(join(dir, 'copy.json'), 'utf8'));
    return { root, git, stamps, dir, work: join(dir, 'work'), base: join(dir, 'base'), files: new Set(Object.keys(stamps)), changes: null };
  } catch { return null; }
}

function save(copy) {
  const path = join(copy.dir, 'copy.json'), temp = `${path}.tmp`;
  writeFileSync(temp, JSON.stringify({ root: copy.root, git: copy.git, stamps: copy.stamps }));
  renameSync(temp, path);
}

const stampOf = path => { try { const info = lstatSync(path); return info.isFile() ? [info.size, info.mtimeMs] : null; } catch { return null; } };
const sameStamp = (a, b) => a === b || Boolean(a && b && a[0] === b[0] && a[1] === b[1]);

function put(dir, path, data) {
  const target = join(dir, path);
  if (data === null) return rmSync(target, { force: true });
  // The thread owns `work` and may have made a link of a folder; nothing is written through one.
  if (!isInside(realpathAllowMissing(dirname(target)), realpathAllowMissing(dir))) return;
  mkdirSync(dirname(target), { recursive: true });
  const temp = `${target}.${randomUUID().slice(0, 8)}.tmp`;
  let mode = 0o644;
  try { mode = lstatSync(target).mode & 0o777; } catch { /* new */ }
  try { writeFileSync(temp, data, { mode }); renameSync(temp, target); } finally { rmSync(temp, { force: true }); }
}

/** Both sides agree about this file from now on. */
function settle(copy, path) {
  const current = readOrNull(join(copy.root, path)), stamp = stampOf(join(copy.root, path));
  put(copy.base, path, current);
  put(copy.work, path, current);
  if (stamp && current) { copy.stamps[path] = stamp; copy.files.add(path); }
  else { delete copy.stamps[path]; copy.files.delete(path); }
}

/** Takes over what changed in the folder since, except in files the thread has changed itself: those meet when it is applied. */
async function refresh(copy, signal) {
  const { files } = await projectFiles(copy.root);
  let changed = false;
  await runSlices((function* all() {
    for (const path of new Set([...files, ...copy.files])) {
      yield;
      const from = join(copy.root, path), stamp = stampOf(from);
      if (sameStamp(stamp, copy.stamps[path] ?? null)) continue;
      // Not a plain file inside the folder (a link, or gone while listed): treated as not there.
      if (stamp && !isInside(realpathAllowMissing(from), realpathAllowMissing(copy.root))) continue;
      const before = readOrNull(join(copy.base, path));
      if (!same(before, readOrNull(join(copy.work, path)))) continue;
      settle(copy, path); changed = true;
    }
  })(), { signal });
  if (changed) save(copy);
}

/**
 * The folder a thread works in, made on first use and brought up to date with the original each time it goes on.
 * Fails with code COPY_TOO_LARGE when the folder cannot be copied within reason.
 */
export function openCopy(projectId, threadId, root, { signal } = {}) {
  const real = realpathAllowMissing(root);
  return inLine(real, async () => {
    if (!existsSync(real)) throw Object.assign(new Error(`找不到文件夹：${root}`), { code: 'FOLDER_MISSING' });
    const existing = load(projectId, threadId);
    if (existing && existing.root === real && existsSync(existing.work)) { await refresh(existing, signal); return existing.work; }
    const dir = placeOf(projectId, threadId);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      const copied = await copyProject(real, dir, { signal });
      save({ dir, root: real, git: copied.git, stamps: copied.stamps });
    } catch (error) { rmSync(dir, { recursive: true, force: true }); throw error; }
    return join(dir, 'work');
  });
}

/** What the thread changed and the folder does not have yet. */
export async function pendingChanges(projectId, threadId) {
  const copy = load(projectId, threadId);
  if (!copy) return [];
  return compareCopy(copy);
}

const MINE = 'the thread\'s version', THEIRS = 'the folder\'s version';
const isText = data => data === null || (data.length <= 2 * 1024 * 1024 && !data.includes(0));
const unresolved = data => isText(data) && data !== null && data.includes(`<<<<<<< ${MINE}`) && data.includes(`>>>>>>> ${THEIRS}`);

/**
 * Both sides changed the same place: the thread's file gets both versions between marks, the way Git does it, and from
 * then on the folder's version counts as known. Nothing is lost, and a file with marks in it is never delivered.
 * @returns {Promise<boolean>} false when the file cannot be merged as text (a picture, or deleted on one side)
 */
async function mark(copy, path) {
  const base = readOrNull(join(copy.base, path)), mine = readOrNull(join(copy.work, path)), theirs = readOrNull(join(copy.root, path));
  if (!mine || !theirs || ![base, mine, theirs].every(isText)) return false;
  const before = join(copy.dir, `before-${randomUUID()}`);
  try {
    writeFileSync(before, base ?? '');
    const both = await new Promise((done, failed) => execFile('git', ['merge-file', '-p', '--quiet', '-L', MINE, '-L', 'before', '-L', THEIRS, join(copy.work, path), before, join(copy.root, path)],
      { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => error && !(error.code > 0 && error.code < 128) ? failed(error) : done(stdout)));
    put(copy.work, path, both);
    put(copy.base, path, theirs);
    copy.stamps[path] = stampOf(join(copy.root, path));
    copy.files.add(path);
    return true;
  } catch { return false; }
  finally { rmSync(before, { force: true }); }
}

/** What the last delivery replaced, so that it can be taken back. */
const undoFile = copy => join(copy.dir, 'undo.json');
const encode = data => data === null ? null : data.toString('base64');
const decode = text => text === null ? null : Buffer.from(text, 'base64');

/**
 * Puts the thread's changes into the folder: all of them, or none when something conflicts, unless `skipConflicts`.
 * `markConflicts` prepares the conflicting files in the copy for the thread to sort out.
 * @returns {Promise<{ applied: Array<object>, merged: string[], conflicts: string[], marked: string[], unresolved: string[], left: Array<object> }>}
 */
export function deliver(projectId, threadId, { paths = null, skipConflicts = false, markConflicts = false } = {}) {
  const first = load(projectId, threadId);
  if (!first) return Promise.resolve({ applied: [], merged: [], conflicts: [], marked: [], unresolved: [], left: [] });
  return inLine(first.root, async () => {
    if (!existsSync(first.root)) throw Object.assign(new Error(`找不到文件夹：${first.root}`), { code: 'FOLDER_MISSING' });
    const copy = load(projectId, threadId);
    const all = await compareCopy(copy);
    const wanted = all.filter(change => !paths?.length || paths.includes(change.path));
    const open = wanted.filter(({ path }) => unresolved(readOrNull(join(copy.work, path)))).map(change => change.path);
    if (open.length) return { applied: [], merged: [], conflicts: [], marked: [], unresolved: open, left: all };
    const before = Object.fromEntries(wanted.map(({ path }) => [path, readOrNull(join(copy.root, path))]));
    const result = await applyChanges(copy, { only: wanted.map(change => change.path), skipConflicts });
    const marked = [];
    if (markConflicts) for (const path of result.conflicts) if (await mark(copy, path)) marked.push(path);
    if (result.conflicts.length && !skipConflicts) { save(copy); return { applied: [], merged: [], conflicts: result.conflicts, marked, unresolved: [], left: all }; }
    if (result.applied.length) {
      writeFileSync(undoFile(copy), JSON.stringify(result.applied.map(path => ({ path, before: encode(before[path]), after: encode(readOrNull(join(copy.root, path))) }))), { mode: 0o600 });
    }
    for (const { path } of wanted) if (!result.conflicts.includes(path)) settle(copy, path);
    save(copy);
    const done = new Set(result.applied);
    return { applied: wanted.filter(change => done.has(change.path)), merged: result.merged, conflicts: result.conflicts, marked, unresolved: [], left: await compareCopy(copy) };
  });
}

export const canUndo = (projectId, threadId) => existsSync(join(placeOf(projectId, threadId), 'undo.json'));

/**
 * Takes the last delivery back out of the folder. A file somebody has changed since stays as it is.
 * The thread keeps its version, so the changes are waiting to be delivered again.
 */
export function undoDelivery(projectId, threadId) {
  const first = load(projectId, threadId);
  if (!first || !canUndo(projectId, threadId)) return Promise.resolve({ restored: [], kept: [] });
  return inLine(first.root, async () => {
    const copy = load(projectId, threadId), restored = [], kept = [];
    for (const { path, before, after } of JSON.parse(readFileSync(undoFile(copy), 'utf8'))) {
      const was = decode(before), target = join(copy.root, path);
      if (!same(readOrNull(target), decode(after))) { kept.push(path); continue; }
      put(copy.root, path, was);
      put(copy.base, path, was);
      const stamp = stampOf(target);
      if (stamp) { copy.stamps[path] = stamp; copy.files.add(path); } else { delete copy.stamps[path]; copy.files.delete(path); }
      restored.push(path);
    }
    rmSync(undoFile(copy), { force: true });
    save(copy);
    return { restored, kept };
  });
}

/** Gives up what the thread changed: the copy is as the folder again. */
export function discardChanges(projectId, threadId) {
  const first = load(projectId, threadId);
  if (!first) return Promise.resolve();
  return inLine(first.root, async () => {
    const copy = load(projectId, threadId);
    for (const { path, status } of await compareCopy(copy)) {
      if (status === 'added') rmSync(join(copy.work, path), { force: true });
      put(copy.work, path, readOrNull(join(copy.base, path)));
    }
  });
}

export function removeCopy(projectId, threadId) { rmSync(placeOf(projectId, threadId), { recursive: true, force: true }); }
export function removeProjectCopies(projectId) {
  if (/^[\w-]{8,64}$/.test(String(projectId))) rmSync(join(COPIES_DIR, projectId), { recursive: true, force: true });
}

/** Copies whose project or thread is gone, left behind when Covey was closed halfway through a deletion. */
export function sweepCopies(isKnown) {
  let projects = [];
  try { projects = readdirSync(COPIES_DIR); } catch { return; }
  for (const projectId of projects) {
    let threads = [];
    try { threads = readdirSync(join(COPIES_DIR, projectId)); } catch { continue; }
    for (const threadId of threads) if (!isKnown(projectId, threadId)) { try { removeCopy(projectId, threadId); } catch { /* not one of ours */ } }
  }
}
