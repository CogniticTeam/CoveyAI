// A private copy of the project for a sub-agent that changes files.
//
// The sub-agent never touches the person's folder: it edits and runs commands in the copy, inside the shell
// sandbox. What it changed comes back as a change set. The main agent applies it through the ordinary
// permission check, and files that changed meanwhile are merged line by line or reported as a conflict,
// never overwritten.
import { execFile } from 'node:child_process';
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { isInside, realpathAllowMissing } from '../security.js';
import { runGit } from '../tools/git.js';
import { fileDiff } from '../tools/builtin.js';
import { IGNORE_DIRS } from '../tools/repomap.js';
import { runSlices } from '../tools/cooperative.js';

const PREFIX = 'covey-copy-';
const MAX_FILES = 20_000;
const MAX_BYTES = 1024 * 1024 * 1024; // on APFS a copy shares its blocks, so this is not disk use
const MAX_CHANGED = 400;
const MAX_TEXT = 2 * 1024 * 1024;
const STALE_MS = 24 * 60 * 60 * 1000;
const slash = path => path.split(sep).join('/');

/** id → { id, sessionId, name, root, dir, work, base, files:Set, changes } */
const copies = new Map();

function* walk(root, dir = root) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (IGNORE_DIRS.has(entry.name) || entry.name.toLowerCase() === '.git') continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(root, path);
    else if (entry.isFile()) yield slash(relative(root, path));
  }
}

/** What belongs to the project: Git's own answer where there is one, so ignored files (.env, caches) stay out. */
export async function projectFiles(root) {
  const listed = await runGit(['ls-files', '-co', '--exclude-standard', '-z'], root, { maxBuffer: 16 * 1024 * 1024 });
  if (listed.ok) return { git: true, files: listed.stdout.split('\0').filter(Boolean) };
  return { git: false, files: [...walk(root)].filter(path => !/(?:^|\/)\.env(?:\.|$)/.test(path)) };
}

function sweepStale() {
  try {
    for (const name of readdirSync(tmpdir())) {
      if (!name.startsWith(PREFIX)) continue;
      const path = join(tmpdir(), name);
      if ([...copies.values()].some(copy => copy.dir === realpathAllowMissing(path))) continue;
      if (Date.now() - statSync(path).mtimeMs > STALE_MS) rmSync(path, { recursive: true, force: true });
    }
  } catch { /* another process may be cleaning too */ }
}

/**
 * Copies a project into `dir`/work, and once more into `dir`/base as the state to compare with.
 * @returns {Promise<{ files: Set<string>, git: boolean, stamps: Record<string, [number, number]> }>} stamps: size and time of each original
 */
export async function copyProject(root, dir, { signal } = {}) {
  const { git, files } = await projectFiles(root);
  if (files.length > MAX_FILES) throw Object.assign(new Error(`项目有 ${files.length} 个文件，超过隔离副本的上限 ${MAX_FILES}`), { code: 'COPY_TOO_LARGE' });
  const work = join(dir, 'work'), base = join(dir, 'base');
  const kept = new Set(), folders = new Set(), stamps = {};
  mkdirSync(work); mkdirSync(base);
  let bytes = 0;
  await runSlices((function* copyAll() {
    for (const path of files) {
      const from = join(root, path);
      let info;
      try { info = lstatSync(from); } catch { continue; } // deleted but still tracked
      // Links could lead out of the project; the copy holds plain files only.
      if (!info.isFile() || !isInside(realpathAllowMissing(from), root)) continue;
      bytes += info.size;
      if (bytes > MAX_BYTES) throw Object.assign(new Error('项目超过 1 GB，无法建立隔离副本'), { code: 'COPY_TOO_LARGE' });
      for (const target of [work, base]) {
        const folder = dirname(join(target, path));
        if (!folders.has(folder)) { mkdirSync(folder, { recursive: true }); folders.add(folder); }
        copyFileSync(from, join(target, path), constants.COPYFILE_FICLONE);
      }
      kept.add(path); stamps[path] = [info.size, info.mtimeMs];
      yield;
    }
  })(), { signal });
  // Installed packages are needed to run checks. The sandbox keeps them read-only.
  for (const path of ['package.json', ...[...kept].filter(file => file.endsWith('/package.json'))]) {
    const modules = join(root, dirname(path), 'node_modules'), link = join(work, dirname(path), 'node_modules');
    if (existsSync(modules) && existsSync(dirname(link)) && !existsSync(link)) symlinkSync(modules, link);
  }
  return { files: kept, git, stamps };
}

/** @returns {Promise<{id: string, work: string, git: boolean}>} */
export async function createCopy({ root, sessionId = null, name = '', signal }) {
  sweepStale();
  const dir = realpathSync(mkdtempSync(join(tmpdir(), PREFIX)));
  const work = join(dir, 'work'), base = join(dir, 'base');
  let copied;
  try { copied = await copyProject(root, dir, { signal }); }
  catch (error) { rmSync(dir, { recursive: true, force: true }); throw error; }
  const id = `chg_${randomUUID().slice(0, 8)}`;
  copies.set(id, { id, sessionId, name, root, dir, work, base, files: copied.files, git: copied.git, changes: null });
  return { id, work, git: copied.git };
}

export const readOrNull = path => { try { return lstatSync(path).isFile() ? readFileSync(path) : null; } catch { return null; } };
export const same = (a, b) => a === null || b === null ? a === b : a.equals(b);
const isText = data => data === null || (data.length <= MAX_TEXT && !data.includes(0));
const text = data => data?.toString('utf8') ?? null;

/** Compares the copy with what it started from. @returns {Promise<Array<{path, status, added, removed, diff}>>} */
export async function collectChanges(id) {
  const copy = copies.get(id);
  if (!copy) return [];
  try { return await compareCopy(copy); }
  catch (error) { if (error.code === 'TOO_MANY_CHANGES') dropCopy(id); throw error; }
}

/** The same for a copy that is kept elsewhere: { root, work, base, files, git }. Sets `copy.changes`. */
export async function compareCopy(copy) {
  const changes = [], created = [];
  const present = new Set(await runSlices((function* list() { const out = []; for (const path of walk(copy.work)) { out.push(path); yield; } return out; })()));
  const note = (path, status, before, after) => {
    const readable = isText(before) && isText(after);
    const diff = readable ? fileDiff(text(before) ?? '', text(after) ?? '', path, null, before === null) : { added: 0, removed: 0, diff: '' };
    changes.push({ path, status, added: diff.added, removed: diff.removed, diff: diff.diff, ...(readable ? {} : { binary: true }) });
  };
  for (const path of present) if (!copy.files.has(path)) created.push(path);
  let ignored = new Set();
  if (copy.git && created.length) {
    const check = paths => new Promise(done => {
      const child = execFile('git', ['check-ignore', '-z', '--stdin'], { cwd: copy.root, maxBuffer: 8 * 1024 * 1024 },
        (error, stdout) => done({ failed: error && error.code !== 1, paths: String(stdout ?? '').split('\0').filter(Boolean) }));
      child.stdin.on('error', () => {});
      child.stdin.end(paths.join('\0'));
    });
    const all = await check(created);
    // One path Git cannot judge (behind a link) makes it give up on the rest.
    if (!all.failed) ignored = new Set(all.paths);
    else for (const path of created.slice(0, MAX_CHANGED)) if ((await check([path])).paths.length) ignored.add(path);
  }
  for (const path of created) if (!ignored.has(path)) note(path, 'added', null, readFileSync(join(copy.work, path)));
  for (const path of copy.files) {
    const before = readOrNull(join(copy.base, path)), after = readOrNull(join(copy.work, path));
    if (!same(before, after)) note(path, after === null ? 'deleted' : 'modified', before, after);
  }
  if (changes.length > MAX_CHANGED) throw Object.assign(new Error(`改动了 ${changes.length} 个文件，超过上限 ${MAX_CHANGED}，已放弃这份改动`), { code: 'TOO_MANY_CHANGES' });
  copy.changes = changes.sort((a, b) => a.path.localeCompare(b.path));
  return copy.changes;
}

export const changeSet = (id, sessionId) => {
  const copy = copies.get(id);
  return copy?.changes && copy.sessionId === sessionId ? copy : null;
};

/** Both sides changed the file since the copy was made: keep both when they touch different lines. */
async function merge(copy, path, current) {
  const base = readOrNull(join(copy.base, path)), theirs = readOrNull(join(copy.work, path));
  if (!current || !base || !theirs || ![current, base, theirs].every(isText)) return null;
  const ours = join(copy.dir, `ours-${randomUUID()}`);
  try {
    writeFileSync(ours, current);
    return await new Promise(done => execFile('git', ['merge-file', '-p', '--quiet', ours, join(copy.base, path), join(copy.work, path)],
      { encoding: 'buffer', maxBuffer: 4 * MAX_TEXT }, (error, stdout) => done(error ? null : stdout)));
  } catch { return null; }
  finally { rmSync(ours, { force: true }); }
}

/** The parent folder really inside the project; a link on the way, even a broken one, is refused. */
function placeInside(root, path) {
  const parent = dirname(join(root, path));
  for (let dir = parent; dir !== root && isInside(dir, root); dir = dirname(dir)) {
    try { if (lstatSync(dir).isSymbolicLink()) return false; } catch { /* not there yet */ }
  }
  return isInside(realpathAllowMissing(parent), root);
}

function put(root, path, data) {
  const dest = join(root, path), parent = realpathAllowMissing(dirname(dest));
  let mode = 0o644;
  try { const info = lstatSync(dest); if (!info.isFile()) throw new Error('同名位置不是普通文件'); mode = info.mode & 0o777; } catch (error) { if (error.code !== 'ENOENT') throw error; }
  mkdirSync(parent, { recursive: true });
  const temp = join(parent, `.tora-write-${randomUUID()}.tmp`);
  try { writeFileSync(temp, data, { mode, flag: 'wx' }); renameSync(temp, dest); } finally { rmSync(temp, { force: true }); }
}

/**
 * Puts a change set into the project: all of it, or nothing when something conflicts, unless
 * `skipConflicts` says to go on with the rest.
 * @returns {Promise<{applied: string[], merged: string[], conflicts: string[]}>}
 */
export async function applyChanges(copy, { only = null, skipConflicts = false } = {}) {
  const plan = [], merged = [], conflicts = [];
  for (const { path } of copy.changes) {
    if (only && !only.includes(path)) continue;
    if (!placeInside(copy.root, path)) { conflicts.push(path); continue; }
    const base = readOrNull(join(copy.base, path)), wanted = readOrNull(join(copy.work, path));
    const current = readOrNull(join(copy.root, path));
    if (same(current, wanted)) continue;
    if (same(current, base) && (current !== null || !existsSync(join(copy.root, path)))) { plan.push([path, wanted]); continue; }
    const both = await merge(copy, path, current);
    if (both) { plan.push([path, both]); merged.push(path); } else conflicts.push(path);
  }
  if (conflicts.length && !skipConflicts) return { applied: [], merged: [], conflicts };
  const applied = [];
  for (const [path, data] of plan) {
    if (data === null) rmSync(join(copy.root, path)); else put(copy.root, path, data);
    applied.push(path);
  }
  return { applied, merged, conflicts };
}

export function dropCopy(id) {
  const copy = copies.get(id);
  copies.delete(id);
  if (copy) rmSync(copy.dir, { recursive: true, force: true });
}

export function dropSessionCopies(sessionId) {
  for (const copy of [...copies.values()]) if (copy.sessionId === sessionId) dropCopy(copy.id);
}

process.once('exit', () => { for (const id of [...copies.keys()]) dropCopy(id); });
