// Commands that go on while the agent works on: servers, long builds and tests.
//
// A command gets here in two ways: the agent starts it with `background`, or it is still running when the time to wait for
// it is over. Either way it is the same process in the same sandbox as before; only nobody waits for it any more. Each
// one belongs to a conversation. It ends with a stop from the agent or the person, when the reply that started it is
// stopped, when the conversation is deleted, and together with Covey (process-tree.js).
import { randomUUID } from 'node:crypto';
import { endSupervised, spawnSupervised, stopSupervised } from '../process-tree.js';
import { redact } from '../security.js';
import { prepareShellSandbox, SANDBOX_PREAMBLE } from './shell-sandbox.js';
import { cleanShellOutput, QUIET_PREAMBLE, shellGroups, shellPath, spawnOptions } from './shell.js';

export const MAX_IN_SESSION = 8;
const MAX_IN_ALL = 16;
const KEPT_OUTPUT = 400_000; // characters for each command; the oldest lines go first
const KEPT_FINISHED = 10; // for each conversation
const KEEP_FINISHED_MS = 30 * 60_000;
const SHELL_START_MS = 15_000;

const jobs = new Map();
const listeners = new Set();
/** @param {(sessionId: string) => void} listener called when a conversation's list of running commands changes */
export function onBackgroundChange(listener) { listeners.add(listener); return () => listeners.delete(listener); }
const changed = (job) => { if (job.listed) for (const listener of listeners) { try { listener(job.sessionId); } catch { /* the command does not depend on who watches */ } } };

/** Output by lines, so that a key is never cut in two between one reading and the next, and always masked. */
class OutputLog {
  text = '';
  dropped = 0; // lines no longer kept
  append(chunk) {
    this.text += chunk;
    if (this.text.length < KEPT_OUTPUT * 1.25) return;
    const cut = this.text.indexOf('\n', this.text.length - KEPT_OUTPUT);
    const at = cut < 0 ? this.text.length - KEPT_OUTPUT : cut + 1;
    this.dropped += this.text.slice(0, at).split('\n').length - 1;
    this.text = this.text.slice(at);
  }
  /** Masking keeps line breaks, so numbers of lines stay valid. The last line may still grow and is shown again then. */
  since(line) {
    const lines = redact(this.text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\n]*\u0007|\u001b[=>]/g, '').replace(/\r(?=\n)/g, '')).split('\n');
    const from = Math.max(0, line - this.dropped);
    return { text: cleanShellOutput(lines.slice(from).join('\n')), missed: Math.max(0, this.dropped - line), next: this.dropped + lines.length - 1 };
  }
}

class Job {
  id = `cmd_${randomUUID().slice(0, 6)}`;
  status = 'running'; // running | exited | stopped
  exitCode = null;
  startedAt = Date.now();
  endedAt = null;
  listed = false; // in the background, not just waited for
  told = false; // the agent knows that it ended
  read = 0; // first line the agent has not seen
  output = new OutputLog();
  waiting = new Set();

  constructor({ command, cwd, network = null, outside = '', sessionId, run }) {
    Object.assign(this, { command, cwd, network, outside, sessionId, run });
  }
  append(chunk) {
    if (!chunk) return;
    this.output.append(chunk);
    for (const check of [...this.waiting]) check();
  }
  finish(code) {
    if (this.status !== 'running') return;
    this.status = this.stopping ? 'stopped' : 'exited';
    this.exitCode = Number.isInteger(code) ? code : null;
    this.endedAt = Date.now();
    this.cleanup?.();
    for (const check of [...this.waiting]) check();
    if (!this.listed) jobs.delete(this.id); // it was waited for to the end
    changed(this);
    tidy();
  }
  /** What the agent has not seen yet. */
  takeNew() {
    const { text, missed, next } = this.output.since(this.read);
    this.read = next;
    if (this.status !== 'running') this.told = true;
    return { text, missed };
  }
  /** Ends when the command does, when `until` appears in output not read yet, after `ms`, or with the signal. */
  wait(ms, { signal, until = '' } = {}) {
    const over = () => this.status !== 'running' || signal?.aborted || (until && this.output.since(this.read).text.includes(until));
    if (ms <= 0 || over()) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => { clearTimeout(timer); this.waiting.delete(check); signal?.removeEventListener('abort', done); resolve(); };
      const check = () => { if (over()) done(); };
      const timer = setTimeout(done, ms);
      this.waiting.add(check);
      signal?.addEventListener('abort', done, { once: true });
    });
  }
  async stop() {
    if (this.status !== 'running') return;
    this.stopping = true;
    if (this.dispose && process.platform === 'win32') this.dispose(); else stopSupervised(this.proc);
    await this.wait(5000);
    if (this.status === 'running') { this.kill(); await this.wait(2000); }
  }
  kill() {
    this.stopping = true;
    if (this.dispose) this.dispose();
    else if (this.proc) endSupervised(this.proc);
  }
}

function tidy() {
  const finished = [...jobs.values()].filter((job) => job.status !== 'running').sort((a, b) => b.endedAt - a.endedAt), kept = new Map();
  for (const job of finished) {
    const count = (kept.get(job.sessionId) ?? 0) + 1;
    kept.set(job.sessionId, count);
    if (count > KEPT_FINISHED || Date.now() - job.endedAt > KEEP_FINISHED_MS) jobs.delete(job.id);
  }
}

const running = (sessionId) => [...jobs.values()].filter((job) => job.listed && job.status === 'running' && (!sessionId || job.sessionId === sessionId));
export const hasRoom = (sessionId) => running(sessionId).length < MAX_IN_SESSION && running().length < MAX_IN_ALL;
/** Process groups Covey's own commands run in. A server one of them started is no other program (occupiedPorts). */
export const ownGroups = () => [...shellGroups(), ...[...jobs.values()].filter((job) => job.status === 'running' && job.proc?.pid).map((job) => job.proc.pid)];

/** From here on nobody waits for the command. False when there is no room for another one. */
export function moveToBackground(job) {
  if (!hasRoom(job.sessionId)) return false;
  job.listed = true;
  changed(job);
  return true;
}

/** Takes over a command whose shell stopped waiting for it (shell.js). */
export function adoptJob({ proc, dispose }, details) {
  if (!hasRoom(details.sessionId)) return null;
  const job = Object.assign(new Job(details), { proc, dispose });
  jobs.set(job.id, job);
  moveToBackground(job);
  return job;
}

/**
 * Runs one command in a process of its own, in the project's sandbox. `sandbox` is what the person's decision allows.
 * The shell reads the person's settings as the lasting one does, otherwise their tools would not be found.
 */
export function startJob({ sandbox, ...details }) {
  const job = new Job(details), launch = prepareShellSandbox(details.cwd, { ...sandbox, ownGroups: ownGroups() });
  const cleanup = () => { try { launch.cleanup(); } catch { /* the folder goes with the system's temporary files */ } };
  job.cleanup = cleanup;
  try {
    const shell = shellPath(), bash = process.platform === 'win32' ? shell : '';
    const start = (interactive) => {
      // What the person's settings print comes before the mark and is left out.
      const mark = `__COVEY_BEGIN_${randomUUID()}__`;
      // A proxy is another program: with the local network only, a request to the own server must not take the way through it.
      const direct = job.network === 'local' ? 'unset http_proxy https_proxy all_proxy HTTP_PROXY HTTPS_PROXY ALL_PROXY\n' : '';
      const script = `${interactive ? QUIET_PREAMBLE : ''}${direct}${launch.executable && process.platform === 'darwin' ? SANDBOX_PREAMBLE : ''}printf '%s\\n' '${mark}'\n${details.command}`;
      const args = [...(interactive ? ['-i'] : []), '-c', script];
      const proc = spawnSupervised(launch.executable || shell, launch.executable ? [...launch.args, shell, ...args] : args, spawnOptions(details.cwd, launch.env), { merge: true, bash });
      job.proc = proc;
      let before = '', begun = false, over = false, error = null;
      const end = (code) => {
        if (over || job.proc !== proc) return;
        over = true;
        clearTimeout(slow);
        if (!begun && interactive && !error && !job.stopping) return start(false);
        if (!begun) job.append(error ? `执行失败: ${error.message}` : before);
        job.finish(code);
      };
      // Settings that hang or fail must not keep the command from running. It has not begun yet, so nothing runs twice.
      const slow = setTimeout(() => { if (!begun && interactive && !over && !job.stopping) { endSupervised(proc); start(false); } }, SHELL_START_MS);
      proc.stdout.setEncoding('utf8').on('data', (chunk) => {
        if (begun) return job.proc === proc && job.append(chunk);
        before = (before + chunk).slice(-64_000);
        const at = before.indexOf(`${mark}\n`);
        if (at < 0) return;
        begun = true;
        clearTimeout(slow);
        job.append(before.slice(at + mark.length + 1));
        before = '';
      });
      proc.on('error', (failure) => { error = failure; end(-1); });
      proc.on('close', (code) => end(code));
      // Output normally ends with the command. A program that got away may hold it open, which is no reason to wait.
      proc.on('exit', (code) => setTimeout(() => { proc.stdout.destroy(); end(code); }, 2000).unref());
    };
    start(true);
  } catch (error) { cleanup(); throw error; }
  jobs.set(job.id, job);
  return job;
}

export const findJob = (sessionId, id) => { const job = jobs.get(String(id ?? '')); return job?.sessionId === sessionId ? job : null; };
/** Everything known in a conversation, the newest first. */
export const jobsOf = (sessionId) => [...jobs.values()].filter((job) => job.listed && job.sessionId === sessionId).sort((a, b) => b.startedAt - a.startedAt);
export const backgroundRunning = () => running().length > 0;

/** Ended since the agent last looked. Each one is reported once. */
export function takeEnded(sessionId) {
  const ended = jobsOf(sessionId).filter((job) => job.status !== 'running' && !job.told);
  for (const job of ended) job.told = true;
  return ended;
}

const stopAll = (list) => Promise.all(list.map((job) => job.stop()));
/** The reply was stopped: what it started ends too. Servers from earlier replies stay. */
export const stopRunJobs = (run) => stopAll([...jobs.values()].filter((job) => job.run === run));
/** The conversation is gone, its output with it. */
export const dropSessionJobs = (sessionId) => drop([...jobs.values()].filter((job) => job.sessionId === sessionId));
/** @param {Set<string>} [kept] conversations whose commands go on */
export const dropAllJobs = (kept) => drop([...jobs.values()].filter((job) => !kept?.has(job.sessionId)));
function drop(own) {
  for (const job of own) { jobs.delete(job.id); job.listed = false; }
  return stopAll(own);
}
/** Covey quits. The closing pipes would end them as well; asked first, a server can shut down properly. */
export const stopAllJobs = () => stopAll([...jobs.values()].filter((job) => job.status === 'running'));
