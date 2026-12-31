import { stopByPerson, workingIn } from '../../harness/agents.js';
import { findJob, jobsOf } from '../../tools/background.js';
import { redact } from '../../security.js';
import { NEXT } from './next.js';
import { apiError, json } from './shared.js';

const SHOWN_OUTPUT = 20_000;
const view = (job) => ({ id: job.id, command: redact(job.command), cwd: job.cwd, network: job.network, started_at: new Date(job.startedAt).toISOString() });

/** A conversation's background commands (tools/background.js): what is running, its latest output, and stopping it. */
export async function routeCommands({ res, p, method }) {
  const a = p.match(/^\/sessions\/([\w-]+)\/agents(?:\/(agent_\w+))?$/);
  if (a) { // sub-agents that work in the background (harness/agents.js)
    const list = () => json(res, 200, { items: workingIn(a[1]).map((agent) => ({ id: agent.id, call_id: agent.callId, name: redact(agent.name), role: agent.role, queued: agent.status === 'queued', started_at: new Date(agent.startedAt).toISOString() })) });
    if (method === 'GET' && !a[2]) return list();
    if (method !== 'DELETE' || !a[2]) return NEXT;
    const agent = workingIn(a[1]).find((item) => item.id === a[2]);
    if (agent) await stopByPerson(agent); // already over: the list says so
    return list();
  }
  const m = p.match(/^\/sessions\/([\w-]+)\/commands(?:\/([\w-]+)(\/output)?)?$/);
  if (!m) return NEXT;
  const [, sessionId, id, output] = m;
  const list = () => json(res, 200, { items: jobsOf(sessionId).filter((job) => job.status === 'running').reverse().map(view) });
  if (!id) return method === 'GET' ? list() : NEXT;
  const job = findJob(sessionId, id);
  if (output && method === 'GET') {
    if (!job) return apiError(res, 404, '后台命令不存在');
    const { text } = job.output.since(0);
    return json(res, 200, { output: text.slice(-SHOWN_OUTPUT), running: job.status === 'running' });
  }
  if (!output && method === 'DELETE') { // already over: the list says so
    await job?.stop();
    return list();
  }
  return NEXT;
}
