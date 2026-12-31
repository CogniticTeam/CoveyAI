// Sub-agents that work while the main agent goes on.
//
// Each one belongs to the reply that started it and never outlives it: stopping the reply, or its end for any other
// reason, stops them. Until every result was handed over the reply does not end as completed (agent.js, awaitAgents).
// They write nothing into the person's project: those that change code do it in a copy (isolated-workspace.js), and the
// main agent takes the changes over through the ordinary permission check.
import { randomUUID } from 'node:crypto';
import { builtinConcurrency } from '../builtin-models.js';

/** Working at the same time, however many the plan allows. */
const MAX_AT_ONCE = 4;
const agents = new Map(); // id → Agent
const queues = new Map(); // run → [start]
const listeners = new Set();
/** @param {(sessionId: string) => void} listener called when a conversation's list of working sub-agents changes */
export function onAgentsChange(listener) { listeners.add(listener); return () => listeners.delete(listener); }
const changed = agent => { if (agent.sessionId) for (const listener of listeners) { try { listener(agent.sessionId); } catch { /* the work does not depend on who watches */ } } };

class Agent {
  id = `agent_${randomUUID().slice(0, 6)}`;
  status = 'queued'; // queued | running | finished | stopped
  startedAt = Date.now();
  endedAt = null;
  result = null; // { ok, text, meta } as a tool returns it
  handedOver = false; // the main agent has the result
  told = false; // it knows that there is one
  steering = [];
  waiting = new Set();
  abort = new AbortController();

  constructor(details) { Object.assign(this, details); }
  get over() { return this.status === 'finished' || this.status === 'stopped'; }
  finish(status, result) {
    if (this.over) return;
    this.status = status; this.result = result; this.endedAt = Date.now();
    for (const done of [...this.waiting]) done();
    changed(this);
  }
}

const ofRun = run => [...agents.values()].filter(agent => agent.run === run);
const runningIn = run => ofRun(run).filter(agent => agent.status === 'running').length;

/** The main agent's own requests count towards what an account may have open, so one place stays free for it. */
const places = official => official ? Math.max(1, Math.min(MAX_AT_ONCE, builtinConcurrency() - 1)) : MAX_AT_ONCE;

function startNext(run) {
  const queue = queues.get(run) ?? [];
  while (queue.length && runningIn(run) < places(queue[0].agent.official)) queue.shift().start();
  if (!queue.length) queues.delete(run);
}

/**
 * @param {object} details { name, role, run, sessionId, callId, official, paused }: `paused` holds it together with the main agent
 * @param {(how: {signal: AbortSignal, controls: object}) => Promise<{ok, text, meta}>} work
 * @param {AbortSignal} [outer] the signal of the reply
 */
export function startAgent(details, work, outer) {
  const agent = new Agent(details);
  agents.set(agent.id, agent);
  const signal = outer ? AbortSignal.any([outer, agent.abort.signal]) : agent.abort.signal;
  const start = () => {
    if (agent.over) return;
    agent.status = 'running';
    changed(agent);
    work({ signal, controls: { paused: agent.paused, takeMessages: () => agent.steering.splice(0) } })
      .then(result => agent.finish(signal.aborted ? 'stopped' : 'finished', result),
        error => agent.finish(signal.aborted ? 'stopped' : 'finished', { ok: false, text: `子代理「${agent.name}」运行失败：${error?.message || error}`, meta: { failure: { kind: 'child-failed' } } }))
      .finally(() => startNext(agent.run));
  };
  if (!queues.has(agent.run)) queues.set(agent.run, []);
  queues.get(agent.run).push({ agent, start });
  changed(agent);
  startNext(agent.run);
  return agent;
}

export const findAgent = (run, id) => { const agent = agents.get(String(id ?? '').trim()); return agent?.run === run ? agent : null; };
export const agentsOf = ofRun;
/** For the person: what works in a conversation right now. */
export const workingIn = sessionId => [...agents.values()].filter(agent => agent.sessionId === sessionId && !agent.over);
/** Still working, or with a result nobody has read. */
export const openAgents = run => ofRun(run).filter(agent => !agent.handedOver);

/** Waits until one of `list` is over, `ms` have passed, the signal fires or `wake()` says so. */
export async function waitForAgents(list, ms, { signal, all = false, wake } = {}) {
  const ready = () => signal?.aborted || (all ? list.every(agent => agent.over) : list.some(agent => agent.over)) || wake?.();
  if (!list.length || ready()) return;
  await new Promise(resolve => {
    const done = () => { clearTimeout(limit); clearInterval(poll); signal?.removeEventListener('abort', check); for (const agent of list) agent.waiting.delete(check); resolve(); };
    const check = () => { if (ready()) done(); };
    const limit = Number.isFinite(ms) ? setTimeout(done, ms) : null;
    const poll = wake ? setInterval(check, 250) : null;
    signal?.addEventListener('abort', check);
    for (const agent of list) agent.waiting.add(check);
  });
}

/** What the main agent reads: each result once. */
export function takeResult(agent) {
  agent.handedOver = agent.told = true;
  return agent.result ?? { ok: false, text: `子代理「${agent.name}」没有结果。` };
}

/** Results that arrived since the main agent last heard. */
export function takeFinished(run) {
  const news = ofRun(run).filter(agent => agent.over && !agent.told && !agent.handedOver);
  for (const agent of news) agent.told = true;
  return news;
}

export function steerAgent(agent, text) {
  agent.steering.push({ message: { role: 'user', harness_steer: true, content: text } });
}

/** The person stopped it. The main agent hears that, so it does not simply start the same again. */
export async function stopByPerson(agent) {
  if (agent.over) return;
  await stopAgent(agent);
  agent.result = { ok: false, text: `用户停止了子代理「${agent.name}」，它没有交回结果。不要重新派同样的任务，除非用户要求；需要时自己完成，或说明这部分没有做。`, meta: { failure: { kind: 'user-stopped' } } };
}

export async function stopAgent(agent) {
  if (agent.over) return;
  agent.abort.abort();
  if (agent.status === 'queued') return agent.finish('stopped', { ok: false, text: `子代理「${agent.name}」还没有开始，已取消。`, meta: { failure: { kind: 'aborted' } } });
  await waitForAgents([agent], 5000);
  agent.finish('stopped', { ok: false, text: `子代理「${agent.name}」已停止。`, meta: { failure: { kind: 'aborted' } } });
}

/** The reply is over. Nothing of it goes on, and nothing of it is kept. */
export async function endRunAgents(run) {
  const own = ofRun(run);
  if (!own.length) return;
  queues.delete(run);
  await Promise.all(own.map(stopAgent));
  for (const agent of own) agents.delete(agent.id);
}

const elapsed = agent => { const s = Math.round(((agent.endedAt ?? Date.now()) - agent.startedAt) / 1000); return s < 60 ? `${s} 秒` : `${Math.floor(s / 60)} 分 ${s % 60} 秒`; };
const STATUS = { queued: '排队中', running: '进行中', finished: '已有结果', stopped: '已停止' };
export const describeAgent = agent => `${agent.id}「${agent.name}」（${STATUS[agent.status]}，${elapsed(agent)}${agent.over && !agent.handedOver ? '，结果还没有取回' : ''}）`;
