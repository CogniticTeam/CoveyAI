// What changed in a conversation's folder, file by file, for the review panel.
//
// Three sources, tried in order:
//   git         everything not committed yet, new files included
//   checkpoint  the folder now against the conversation's earliest snapshot (no Git repository)
//   session     the diffs recorded with each Write/Edit (no snapshot either)
//
// Read-only: nothing is staged, committed or restored. New files need an "intent to add" entry before
// Git will diff them or notice a rename, so that entry goes into a throwaway copy of the index, and the
// objects Git writes on the way go into a throwaway folder as well.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

import { realpathAllowMissing, realpathOrSelf } from '../security.js';
import { fileDiff } from '../tools/builtin.js';
import { SNAPSHOT_FILE_LIMIT, earliestSnapshot, listManagedFiles } from '../tools/checkpoint.js';
import { runGit } from '../tools/git.js';

/** More files than this are counted but not listed. */
export const MAX_REVIEW_FILES = 2000;
/** Characters of one file's patch. The rest is cut at a line end and reported as `truncated`. */
export const MAX_PATCH = 2_000_000;
const LIST_BUFFER = 8_000_000;
/** The tree with nothing in it: the "before" of a repository without a commit. */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
/** The person's own Git settings must not change the output or run a program. */
const QUIET = ['--no-optional-locks', '--literal-pathspecs', '-c', 'core.quotepath=false', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'advice.addEmbeddedRepo=false'];
const DIFF = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-relative', '--submodule=short', '-M'];

const slash = (path) => path.split(sep).join('/');
const isBinary = (buffer) => buffer.subarray(0, 8000).includes(0);

function countLines(text) {
  if (!text) return 0;
  let count = 0;
  for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) count++;
  return text.endsWith('\n') ? count : count + 1;
}

function countPatch(patch) {
  let added = 0, removed = 0;
  for (const line of patch.split('\n')) {
    if (line[0] === '+') added++;
    else if (line[0] === '-') removed++;
  }
  return { added, removed };
}

/** Drops everything before the first hunk: names and modes are already in the list. */
function hunksOf(output) {
  const at = output.startsWith('@@ ') ? 0 : output.indexOf('\n@@ ') + 1;
  if (!at && !output.startsWith('@@ ')) return { patch: '', truncated: false };
  let patch = output.slice(at), truncated = false;
  if (patch.length > MAX_PATCH || output.length >= MAX_PATCH) {
    patch = patch.slice(0, MAX_PATCH);
    patch = patch.slice(0, patch.lastIndexOf('\n'));
    truncated = true;
  }
  return { patch: patch.replace(/\n$/, ''), truncated };
}

function listing(source, root, cwd, files, extra = {}) {
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return {
    source, root, cwd, ...extra,
    total: files.length,
    added: files.reduce((sum, file) => sum + (file.added ?? 0), 0),
    removed: files.reduce((sum, file) => sum + (file.removed ?? 0), 0),
    files: files.slice(0, MAX_REVIEW_FILES),
  };
}

// ---------------------------------------------------------------- Git

/** `{root}` inside a repository, `{code}` with the reason otherwise. */
async function findRepository(cwd) {
  const inside = await runGit(['rev-parse', '--is-inside-work-tree', '--show-toplevel'], cwd, { timeout: 6000 });
  if (inside.ok && /^true\r?\n/.test(inside.stdout)) return { root: resolve(inside.stdout.replace(/^true\r?\n/, '').replace(/\r?\n$/, '')) };
  if (inside.code === -1) return { code: 'git_unavailable' };
  if (inside.stdout.trim() === 'false' || /not a git repository/i.test(inside.stderr)) return { code: 'not_git_repository' };
  return { code: 'git_diff_failed' };
}

/** Runs `work` with an index in which new files under `paths` are known to Git. The repository is not written to. */
async function withNewFiles(root, paths, work) {
  const scratch = await mkdtemp(join(tmpdir(), 'covey-review-'));
  try {
    const where = await runGit(['rev-parse', '--git-path', 'index', '--git-path', 'objects'], root, { timeout: 6000 });
    const [index, objects] = where.stdout.split('\n').map((line) => resolve(root, line.replace(/\r$/, '')));
    if (!where.ok || !objects) return { failed: true };
    const env = { GIT_INDEX_FILE: join(scratch, 'index'), GIT_OBJECT_DIRECTORY: join(scratch, 'objects'), GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(objects) };
    await mkdir(env.GIT_OBJECT_DIRECTORY);
    if (existsSync(index)) await copyFile(index, env.GIT_INDEX_FILE);
    const added = await runGit([...QUIET, 'add', '--intent-to-add', '--ignore-errors', '--', ...paths], root, { env });
    const head = await runGit(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], root, { timeout: 6000 });
    // `add` reports single files it could not read with a plain error code; only a timeout leaves new files out.
    return await work({ env, base: head.ok ? head.stdout.trim() : EMPTY_TREE, incomplete: added.code === null });
  } finally {
    await rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}

const GIT_STATUS = { A: 'added', D: 'deleted', R: 'renamed' };

async function gitChanges(root, cwd) {
  return withNewFiles(root, ['.'], async ({ env, base, incomplete }) => {
    const [raw, stat] = await Promise.all([
      runGit([...QUIET, ...DIFF, '--raw', '-z', base], root, { env, maxBuffer: LIST_BUFFER }),
      runGit([...QUIET, ...DIFF, '--numstat', '-z', '--ignore-submodules=all', base], root, { env, maxBuffer: LIST_BUFFER }),
    ]);
    if (!raw.ok) return { failed: true };
    const counts = new Map();
    const rows = stat.stdout.split('\0');
    for (let i = 0; i < rows.length; i++) {
      const [, added, removed, name] = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(rows[i]) ?? [];
      if (added === undefined) continue;
      // A rename leaves the name empty and sends both paths as records of their own.
      const path = name || rows[(i += 2)];
      counts.set(path, added === '-' ? { added: null, removed: null, binary: true } : { added: Number(added), removed: Number(removed) });
    }
    const files = new Map();
    const parts = raw.stdout.split('\0');
    for (let i = 0; i + 1 < parts.length;) {
      const [, oldMode, newMode, letter] = /^:(\d+) (\d+) \S+ \S+ ([A-Z])/.exec(parts[i++]) ?? [];
      if (!letter) break;
      const oldPath = letter === 'R' || letter === 'C' ? parts[i++] : undefined;
      const path = parts[i++];
      const known = files.get(path);
      const file = known ?? { path, status: GIT_STATUS[letter] ?? 'modified', added: null, removed: null, ...counts.get(path) };
      if (oldPath) file.old_path = oldPath;
      if (letter === 'U') file.conflicted = true;
      if (oldMode === '160000' || newMode === '160000') file.repository = true;
      if (oldMode !== newMode && !/^0+$/.test(oldMode) && !/^0+$/.test(newMode)) file.mode_changed = true;
      files.set(path, file);
    }
    return listing('git', root, cwd, [...files.values()], incomplete ? { incomplete: true } : {});
  });
}

async function gitPatch(root, path, oldPath) {
  const paths = oldPath && oldPath !== path ? [oldPath, path] : [path];
  return withNewFiles(root, paths, async ({ env, base }) => {
    const result = await runGit([...QUIET, ...DIFF, '-U3', base, '--', ...paths], root, { env, maxBuffer: MAX_PATCH });
    if (!result.ok && !result.stdout) return { failed: true };
    return { ...hunksOf(result.stdout), binary: /^Binary files /m.test(result.stdout.slice(0, 4000)) };
  });
}

// ---------------------------------------------------------------- Without Git

/** Every file this conversation wrote with Write/Edit, with its most recent diff. */
export function recordedFiles(record, root) {
  const files = new Map();
  for (const message of record?.display ?? []) {
    if (message.role !== 'assistant' || !Array.isArray(message.content)) continue;
    const calls = new Map(message.content.filter((block) => block.type === 'tool_call' && ['Write', 'Edit'].includes(block.name)).map((block) => [block.id, block]));
    const place = (file) => {
      const full = realpathAllowMissing(resolve(root, file)), inside = relative(root, full);
      return { full, path: inside && inside.split(sep)[0] !== '..' && !isAbsolute(inside) ? slash(inside) : slash(full) };
    };
    for (const block of message.content) {
      const office = block.type === 'tool_result' && block.state === 'success' && block.metadata?.office_file;
      if (typeof office?.path === 'string') {
        const { full, path } = place(office.path);
        files.set(path, { full, patch: '', truncated: false, binary: true, created: files.get(path)?.created || office.state !== 'updated' });
        continue;
      }
      const call = block.type === 'tool_result' && block.state === 'success' && typeof block.metadata?.diff === 'string' && calls.get(block.id);
      if (!call || !block.metadata.diff.trim()) continue;
      let input;
      try { input = typeof call.input === 'string' ? JSON.parse(call.input) : call.input; } catch { continue; }
      const file = input?.path || input?.file_path;
      if (typeof file !== 'string' || !file) continue;
      const { full, path } = place(file);
      const { patch, truncated } = hunksOf(block.metadata.diff);
      files.set(path, { full, patch, truncated, created: files.get(path)?.created || /^--- \/dev\/null$/m.test(block.metadata.diff) });
    }
  }
  return files;
}

function recordedEntry(path, { full, patch, created, binary }) {
  return { path, status: !existsSync(full) ? 'deleted' : created ? 'added' : 'modified', ...(binary ? { added: null, removed: null, binary } : countPatch(patch)), recorded: true };
}

/** Runs `work` over `items`, a few at a time, so a large folder does not hold up the app. */
async function each(items, work, width = 6) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, async () => { while (next < items.length) await work(items[next++]); }));
}

/** A real line diff between two texts. Git compares files outside a repository too; without it, one coarse hunk. */
async function diffTexts(before, after, path) {
  const scratch = await mkdtemp(join(tmpdir(), 'covey-review-'));
  try {
    await Promise.all([writeFile(join(scratch, 'a'), before), writeFile(join(scratch, 'b'), after)]);
    const result = await runGit([...QUIET, ...DIFF, '--no-index', '-U3', '--', 'a', 'b'], scratch, { maxBuffer: MAX_PATCH });
    // `--no-index` answers 1 when the files differ.
    if (result.code === 0 || (result.code === 1 && result.stdout)) return hunksOf(result.stdout);
    return hunksOf(fileDiff(before.toString('utf8'), after.toString('utf8'), path).diff);
  } finally {
    await rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}

/** Line counts of a changed pair, kept because an unchanged file is asked for again after every reply. */
const counted = new Map();
async function countPair(before, after, key, path) {
  if (!counted.has(key)) {
    if (counted.size > 2000) counted.clear();
    const { patch, truncated } = await diffTexts(before, after, path);
    counted.set(key, truncated ? { added: null, removed: null } : countPatch(patch));
  }
  return counted.get(key);
}

const hashOf = (buffer) => createHash('sha1').update(buffer).digest('hex');
/** The snapshot's time is written after its files were read; anything touched near it is compared by content. */
const MARGIN_MS = 10_000;

async function snapshotChanges(record, root, snapshot) {
  const since = Date.parse(snapshot.at) - MARGIN_MS;
  const present = new Map(listManagedFiles(root).map((full) => [slash(relative(root, full)), full]));
  const files = [], created = [], gone = [];
  await each([...present], async ([path, full]) => {
    const before = snapshot.entries[path];
    try {
      const info = await lstat(full);
      // ctime moves with every change of the content, also when the modification time is set back.
      if (info.ctimeMs < since) return;
      if (info.size > SNAPSHOT_FILE_LIMIT) {
        if (before || info.birthtimeMs >= since) files.push({ path, status: before ? 'modified' : 'added', added: null, removed: null, too_large: true });
        return;
      }
      const now = await readFile(full), hash = hashOf(now);
      if (before === hash) return;
      if (!before) { created.push({ path, hash, now }); return; }
      const then = await readFile(snapshot.objectPath(before));
      if (isBinary(now) || isBinary(then)) files.push({ path, status: 'modified', added: null, removed: null, binary: true });
      else files.push({ path, status: 'modified', ...await countPair(then, now, `${before}:${hash}`, path) });
    } catch { /* removed or unreadable while listing */ }
  });
  for (const [path, hash] of Object.entries(snapshot.entries)) if (!present.has(path) && !existsSync(join(root, path))) gone.push({ path, hash });
  for (const { path, hash, now } of created) {
    const from = now.length ? gone.findIndex((file) => file.hash === hash) : -1;
    if (from >= 0) files.push({ path, old_path: gone.splice(from, 1)[0].path, status: 'renamed', added: 0, removed: 0 });
    else files.push({ path, status: 'added', ...(isBinary(now) ? { added: null, removed: null, binary: true } : { added: countLines(now.toString('utf8')), removed: 0 }) });
  }
  await each(gone, async ({ path, hash }) => {
    const then = await readFile(snapshot.objectPath(hash)).catch(() => null);
    files.push({ path, status: 'deleted', ...(!then || isBinary(then) ? { added: null, removed: null, binary: Boolean(then) } : { added: 0, removed: countLines(then.toString('utf8')) }) });
  });
  // Snapshots leave out hidden and generated folders; what was written there is known from the conversation.
  const listed = new Set(files.map((file) => file.path));
  for (const [path, file] of recordedFiles(record, root)) {
    if (!listed.has(path) && !present.has(path) && !(path in snapshot.entries) && existsSync(file.full)) files.push(recordedEntry(path, file));
  }
  return listing('checkpoint', root, root, files, { base_at: snapshot.at });
}

async function snapshotPatch(record, root, snapshot, path, oldPath) {
  const before = snapshot.entries[oldPath || path];
  const full = join(root, path);
  // Links are left out of snapshots and must not be followed out of the folder here either.
  const info = realpathOrSelf(full) === full ? await lstat(full).catch(() => null) : null;
  if (!before && !listManagedFiles(root).includes(full)) {
    const file = recordedFiles(record, root).get(path);
    return file ? { patch: file.patch, truncated: file.truncated, binary: Boolean(file.binary) } : { missing: true };
  }
  if (info && info.size > SNAPSHOT_FILE_LIMIT) return { patch: '', truncated: false, binary: false, too_large: true };
  const [then, now] = await Promise.all([
    before ? readFile(snapshot.objectPath(before)) : Buffer.alloc(0),
    info?.isFile() ? readFile(full) : Buffer.alloc(0),
  ]);
  if (isBinary(then) || isBinary(now)) return { patch: '', truncated: false, binary: true };
  return { ...await diffTexts(then, now, path), binary: false };
}

// ---------------------------------------------------------------- Entry points

async function pickSource(record) {
  const cwd = record?.config?.cwd || null;
  if (!cwd) return { error: 'no_workspace' };
  const root = realpathAllowMissing(cwd);
  if (!existsSync(root)) return { error: 'folder_missing' };
  const repository = await findRepository(root);
  if (repository.root) return { cwd: root, repository: repository.root };
  const snapshot = earliestSnapshot(record.id, root) ?? (cwd === root ? null : earliestSnapshot(record.id, cwd));
  return { cwd: root, snapshot, error: repository.code };
}

/** The changed files, without their contents. `error_code` says why there is nothing to compare with. */
export async function reviewChanges(record) {
  const from = await pickSource(record);
  if (!from.cwd) return { files: [], total: 0, added: 0, removed: 0, error_code: from.error };
  if (from.repository) {
    const result = await gitChanges(from.repository, from.cwd);
    return result.failed ? { files: [], total: 0, added: 0, removed: 0, error_code: 'git_diff_failed' } : result;
  }
  if (from.snapshot) return snapshotChanges(record, from.cwd, from.snapshot);
  const files = [...recordedFiles(record, from.cwd)].map(([path, file]) => recordedEntry(path, file));
  return listing('session', from.cwd, from.cwd, files, files.length ? {} : { error_code: from.error });
}

/** One file's hunks. `path` and `oldPath` are the names the list gave. */
export async function reviewFile(record, path, oldPath) {
  const from = await pickSource(record);
  if (!from.cwd) return { error_code: from.error };
  if (from.repository) {
    const result = await gitPatch(from.repository, path, oldPath);
    return result.failed ? { error_code: 'git_diff_failed' } : result;
  }
  if (from.snapshot) return snapshotPatch(record, from.cwd, from.snapshot, path, oldPath);
  const file = recordedFiles(record, from.cwd).get(path);
  return file ? { patch: file.patch, truncated: file.truncated, binary: Boolean(file.binary) } : { missing: true };
}
