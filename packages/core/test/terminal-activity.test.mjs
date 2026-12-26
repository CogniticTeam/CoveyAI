import test from 'node:test';
import assert from 'node:assert/strict';
import { closeTerminals, createTerminal, killTerminal, terminalCommandRunning, writeTerminal } from '../src/asapi/terminal.js';

const until = async (value, what) => {
  for (const end = Date.now() + 8000; Date.now() < end;) { if (terminalCommandRunning() === value) return; await new Promise(done => setTimeout(done, 100)); }
  assert.fail(what);
};

test('a terminal counts as busy only while a command runs in it', { skip: process.platform === 'win32' }, async () => {
  const { id } = createTerminal({ shell: '/bin/sh' });
  try {
    assert.equal(terminalCommandRunning(), false, 'just opened');
    writeTerminal(id, 'sleep 30');
    await new Promise(done => setTimeout(done, 300));
    assert.equal(terminalCommandRunning(), false, 'not entered yet');
    writeTerminal(id, '\r');
    await until(true, 'the command was not noticed');
    writeTerminal(id, 'echo next\r');
    assert.equal(terminalCommandRunning(), true);
  } finally { killTerminal(id); }
  assert.equal(terminalCommandRunning(), false, 'closed');

  const short = createTerminal({ shell: '/bin/sh' });
  try {
    writeTerminal(short.id, 'sleep 1; true\r');
    await until(true, 'the short command was not noticed');
    await until(false, 'still busy after the command ended');
  } finally { killTerminal(short.id); }
});

test('quitting ends the commands in every terminal, not only the shells', { skip: process.platform === 'win32' }, async () => {
  const { pid, id } = createTerminal({ shell: '/bin/sh' });
  writeTerminal(id, 'sleep 60\r');
  await until(true, 'the command was not noticed');
  closeTerminals();
  const alive = () => { try { process.kill(-pid, 0); return true; } catch { return false; } };
  for (const end = Date.now() + 5000; alive() && Date.now() < end;) await new Promise(done => setTimeout(done, 50));
  assert.equal(alive(), false);
});
