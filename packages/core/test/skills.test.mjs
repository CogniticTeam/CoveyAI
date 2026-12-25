import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const testHome = mkdtempSync(join(tmpdir(), 'covey-skills-test-'));
process.env.TORA_HOME = testHome;
after(() => rmSync(testHome, { recursive: true, force: true }));

const { createSkillTool, renderSkillCatalog, stripFrontmatter } = await import('../src/skills.js');
const { runAgent, decidePermission } = await import('../src/agent.js');
const { setModelFetcher } = await import('../src/model-transport.js');
const { createDesktopPluginRegistry } = await import('../src/asapi/desktop-plugins.js');

const pdf = {
  id: 'skill-pdf', name: '@acme/docs/pdf', display_name: 'pdf',
  description: 'Extract text and tables from PDF files.',
  load: () => '---\nname: pdf\ndescription: x\n---\n# PDF\nUse pdftotext first.',
};
const tone = { id: 'skill-tone', name: 'tone', description: 'Rewrite text in a friendly tone.', load: () => 'Be warm.', selected: true };

test('catalog lists names and descriptions only, and marks attached skills', () => {
  const catalog = renderSkillCatalog([pdf, tone]);
  assert.match(catalog, /^# Skills/);
  assert.match(catalog, /- @acme\/docs\/pdf \(pdf\): Extract text and tables from PDF files\./);
  assert.match(catalog, /- tone: Rewrite text in a friendly tone\. \[already attached/);
  assert.doesNotMatch(catalog, /pdftotext/);
  assert.equal(renderSkillCatalog([]), '');
  assert.equal(createSkillTool([]), null);
});

test('Skill tool loads the body by full or short name and strips frontmatter', async () => {
  const tool = createSkillTool([pdf, tone]);
  const full = await tool.execute({ name: '@acme/docs/pdf' });
  assert.match(full, /<skill name="@acme\/docs\/pdf">\n# PDF\nUse pdftotext first\./);
  assert.doesNotMatch(full, /description: x/);
  assert.match(await tool.execute({ name: '/pdf' }), /pdftotext/);
  const missing = await tool.execute({ name: 'nope' });
  assert.equal(missing.ok, false);
  assert.match(missing.text, /Available skills: @acme\/docs\/pdf, tone/);
  assert.equal(stripFrontmatter('plain'), 'plain');
});

test('loading a skill is a read, so it never asks for approval', () => {
  for (const mode of ['default', 'explore', 'dont_ask', 'accept_edits']) {
    assert.equal(decidePermission(mode, 'Skill', { name: 'pdf' }, [], { desktopApprovals: true }).behavior, 'allow');
  }
});

test('plugin skills are offered with their instructions', () => {
  const registry = createDesktopPluginRegistry();
  const entries = registry.skillEntries();
  assert.ok(Array.isArray(entries));
  for (const entry of entries) {
    assert.equal(typeof entry.name, 'string');
    assert.equal(typeof entry.load, 'function');
  }
});

const completion = message => Response.json({ choices: [{ message: { role: 'assistant', ...message } }], usage: { prompt_tokens: 8, completion_tokens: 3 } });

async function run(t, respond, extra = {}) {
  const requests = [];
  setModelFetcher(async (_url, init) => {
    const body = JSON.parse(init.body);
    requests.push(body);
    return completion(await respond(body, requests.length));
  });
  t.after(() => setModelFetcher(null));
  const cfg = { baseURL: 'https://skills.invalid/v1', apiKey: 'fixture', model: t.name, thinking: false,
    hooksEnabled: false, injectProjectContext: false, repoMapInject: false, checkpointEnabled: false, mcpServers: {},
    maxTurns: 6, maxTokensBudget: 24000, ...extra.cfg };
  const events = [];
  for await (const event of runAgent({ cwd: testHome, permissionMode: 'default', ...extra, cfg, messages: [{ role: 'user', content: 'Summarize report.pdf' }] })) events.push(event);
  return { requests, events };
}

test('the agent sees the catalog, loads the matching skill and gets its body back', async t => {
  const { requests } = await run(t, (body, n) => n === 1
    ? { content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'Skill', arguments: JSON.stringify({ name: 'pdf' }) } }] }
    : { content: 'Done' }, { skills: [pdf] });
  const system = requests[0].messages[0].content;
  assert.match(system, /# Skills/);
  assert.match(system, /@acme\/docs\/pdf/);
  assert.ok(requests[0].tools.some(tool => tool.function.name === 'Skill'));
  const toolMessage = requests[1].messages.find(message => message.role === 'tool');
  assert.match(String(toolMessage.content), /pdftotext/);
});

test('chat-only mode can still use skills', async t => {
  const { requests } = await run(t, () => ({ content: 'Hi' }), { skills: [pdf], cfg: { appMode: 'tochat', tochatMode: 'chat' } });
  assert.ok(requests[0].tools.some(tool => tool.function.name === 'Skill'));
  assert.match(requests[0].messages[0].content, /# Skills/);
});

test('without skills nothing is added to the prompt or tools', async t => {
  const { requests } = await run(t, () => ({ content: 'Hi' }));
  assert.doesNotMatch(requests[0].messages[0].content, /# Skills/);
  assert.ok(!requests[0].tools.some(tool => tool.function.name === 'Skill'));
});
