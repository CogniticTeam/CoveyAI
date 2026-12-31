// Stands in for broker.mjs with a scripted model, to try the long tasks' machinery without spending anything. It reads and
// answers perfectly, so a task that still fails was stopped by the app. It says nothing about a real model.
//   node fake-broker.mjs [port]     then     node run.mjs --tasks meeting-notes,continue-writing …
import { createServer } from 'node:http';

const facts = new Map(); // run → Map(file → decision), as somebody who takes notes
let serial = 0;
const textOf = m => typeof m?.content === 'string' ? m.content : (m?.content ?? []).map(p => p.text ?? '').join('\n');
const call = (name, args) => ({ tool_calls: [{ index: 0, id: `f${++serial}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
const sleep = ms => new Promise(done => setTimeout(done, ms));

function readNotes(run, messages) {
  const known = facts.get(run) ?? facts.set(run, new Map()).get(run), last = textOf(messages.at(-1));
  const title = /第 (\d+) 次例会/.exec(last), decided = [...last.matchAll(/(\p{Script=Han}+)：我和\p{Script=Han}+换一下[^\n]*4 月 (\d+) 日/gu)].at(-1);
  if (title && decided) known.set(`notes/${title[1].padStart(2, '0')}.md`, { owner: decided[1], due: `4-${decided[2]}` });
  if (/^已(?:创建|写入)/.test(last)) return { content: '已写好 decisions.json。' };
  for (let i = 1; i <= 30; i++) { const file = `notes/${String(i).padStart(2, '0')}.md`; if (!known.has(file)) return call('Read', { path: file }); }
  return call('Write', { path: 'decisions.json', content: JSON.stringify([...known].sort().map(([file, d]) => ({ file, ...d }))) });
}
const names = ['选址', '预算', '装修', '设备', '菜单', '招聘', '开业', '复盘'];
/** Goes on after the last chapter it can see in the conversation, like any model. */
const chaptersLeft = messages => { const seen = messages.filter(m => m.role === 'assistant').map(textOf).join('\n'); return names.map((name, i) => [i, `\n## 第${i + 1}章 ${name}\n${'正文'.repeat(80)}\n`]).filter(([i]) => !seen.includes(`## 第${i + 1}章`)).map(([, text]) => text); };

createServer(async (req, res) => {
  if (req.url === '/status') return res.end('{"signedIn":true}');
  const chunks = []; for await (const chunk of req) chunks.push(chunk);
  const { messages } = JSON.parse(Buffer.concat(chunks)), run = String(req.headers['x-eval-run']);
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
  if (run.includes('continue-writing')) for (const text of chaptersLeft(messages)) { send({ content: text }); await sleep(250); }
  else send(readNotes(run, messages));
  send({}, 'stop'); res.end('data: [DONE]\n\n');
}).listen(Number(process.argv[2] || 8791), '127.0.0.1');
