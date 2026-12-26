import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const base = realpathSync(mkdtempSync(join(tmpdir(), 'covey-checkpoint-')));
process.env.TORA_HOME = join(base, 'home');
const { snapshot, restore, listCheckpoints, earliestSnapshot, CHECKPOINTS_DIR } = await import('../src/tools/checkpoint.js');
after(() => rmSync(base, { recursive: true, force: true }));

let count = 0;
function workspace() {
  const cwd = join(base, `w${++count}`), sessionId = `s${count}`;
  mkdirSync(cwd);
  const file = name => join(cwd, name);
  return { cwd, sessionId, file, put: (name, data) => writeFileSync(file(name), data), get: name => readFileSync(file(name), 'utf8'),
    snap: (turn, label) => snapshot(cwd, { sessionId, turn, label }), back: id => restore(sessionId, id, cwd) };
}

test('going back never removes files the checkpoint could not hold', () => {
  const w = workspace();
  w.put('a.txt', 'one'); w.put('video.bin', Buffer.alloc(3 * 1024 * 1024, 7));
  const point = w.snap(1);
  assert.equal(point.skipped, 1);
  w.put('a.txt', 'two'); w.put('new.txt', 'later');
  const result = w.back(point.id);
  assert.equal(w.get('a.txt'), 'one');
  assert.equal(statSync(w.file('video.bin')).size, 3 * 1024 * 1024);
  assert.equal(existsSync(w.file('new.txt')), false);
  assert.deepEqual([result.restored, result.deleted, result.failed], [1, 1, []]);
});

test('a file added later that is too large to save is kept and reported', () => {
  const w = workspace();
  w.put('a.txt', 'one');
  const point = w.snap(1);
  w.put('big.bin', Buffer.alloc(3 * 1024 * 1024));
  assert.deepEqual(w.back(point.id).kept, ['big.bin']);
  assert.ok(existsSync(w.file('big.bin')));
});

test('going back can itself be undone', () => {
  const w = workspace();
  w.put('a.txt', 'one');
  const point = w.snap(1);
  w.put('a.txt', 'edited by hand'); w.put('extra.txt', 'extra');
  const { undo_id: undo } = w.back(point.id);
  assert.equal(w.get('a.txt'), 'one');
  assert.equal(w.back(undo).ok, true);
  assert.deepEqual([w.get('a.txt'), w.get('extra.txt')], ['edited by hand', 'extra']);
});

test('nothing is written through a link that leaves the workspace', () => {
  const w = workspace(), outside = join(base, 'outside');
  mkdirSync(outside); writeFileSync(join(outside, 'victim.txt'), 'untouched');
  mkdirSync(w.file('dir')); w.put('dir/victim.txt', 'saved'); w.put('a.txt', 'one');
  const point = w.snap(1);
  rmSync(w.file('dir'), { recursive: true }); symlinkSync(outside, w.file('dir'));
  rmSync(w.file('a.txt')); symlinkSync(join(outside, 'victim.txt'), w.file('a.txt'));
  const result = w.back(point.id);
  assert.equal(readFileSync(join(outside, 'victim.txt'), 'utf8'), 'untouched');
  assert.equal(w.get('a.txt'), 'one');
  assert.match(result.failed.join(), /^dir\/victim\.txt：/);
});

test('scripts stay executable', () => {
  const w = workspace();
  w.put('run.sh', '#!/bin/sh\n'); chmodSync(w.file('run.sh'), 0o755);
  const point = w.snap(1);
  rmSync(w.file('run.sh'));
  w.back(point.id);
  assert.equal(statSync(w.file('run.sh')).mode & 0o777, 0o755);
});

test('checkpoints written by earlier versions restore without deleting what they do not list', () => {
  const w = workspace();
  w.put('a.txt', 'one');
  const point = w.snap(1);
  const path = join(CHECKPOINTS_DIR, w.sessionId, `cp-${point.id}.json`);
  const { complete: _c, ...old } = JSON.parse(readFileSync(path, 'utf8'));
  writeFileSync(path, JSON.stringify({ ...old, skipped: 1 }));
  w.put('b.bin', 'x');
  assert.deepEqual(w.back(point.id).kept, ['b.bin']);
});

test('a checkpoint of another folder is refused', () => {
  const w = workspace(), other = workspace();
  w.put('a.txt', 'one'); other.put('mine.txt', 'mine');
  const point = w.snap(1);
  assert.equal(restore(w.sessionId, point.id, other.cwd).ok, false);
  assert.equal(other.get('mine.txt'), 'mine');
});

test('unchanged turns share a checkpoint, edits are always noticed, and the first one is never dropped', () => {
  const w = workspace();
  w.put('a.txt', 'v0');
  const first = w.snap(1);
  assert.equal(w.snap(2).id, first.id);
  for (let i = 1; i <= 90; i++) { w.put('a.txt', `v${i % 10}`); w.snap(i + 2); }
  const listed = listCheckpoints(w.sessionId);
  assert.ok(listed.length <= 71, String(listed.length));
  assert.equal(earliestSnapshot(w.sessionId, w.cwd).entries['a.txt'] !== undefined, true);
  assert.equal(listed[0].id, first.id);
  w.back(first.id);
  assert.equal(w.get('a.txt'), 'v0');
});

test('a snapshot cut off half way leaves nothing that is later taken for the whole file', () => {
  const w = workspace();
  w.put('a.txt', 'whole content');
  const point = w.snap(1), dir = join(CHECKPOINTS_DIR, w.sessionId);
  const { entries } = JSON.parse(readFileSync(join(dir, `cp-${point.id}.json`), 'utf8'));
  writeFileSync(join(dir, 'objects', entries['a.txt']), 'who'); writeFileSync(join(dir, 'writing'), '');
  const next = w.snap(2, 'again');
  w.put('a.txt', 'changed');
  w.back(next.id);
  assert.equal(w.get('a.txt'), 'whole content');
});
