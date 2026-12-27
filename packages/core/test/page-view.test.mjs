import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, afterEach } from 'node:test';
import { deflateSync } from 'node:zlib';

const home = mkdtempSync(join(tmpdir(), 'covey-page-view-test-'));
process.env.TORA_HOME = home;
const { pageViewTool, setPageRenderer } = await import('../src/tools/page-view.js');
const { fitToolImage, setImageResizer, FIT_BYTES } = await import('../src/tools/image-fit.js');
const { createToolRegistry } = await import('../src/tools/registry.js');
const { createToolDiscovery } = await import('../src/tools/discovery.js');
const { builtinTools, canonicalToolName, toolCategory } = await import('../src/tools/builtin.js');
const { subagentTools } = await import('../src/tools/subagent.js');
const { pageRequestAllowed } = await import('../../desktop/page-view.js');
after(() => rmSync(home, { recursive: true, force: true }));
afterEach(() => { setPageRenderer(null); setImageResizer(null); });

const picture = size => ({ media_type: 'image/png', data_url: `data:image/png;base64,${Buffer.alloc(size, 7).toString('base64')}` });
const discovery = () => {
  const tools = [...builtinTools, ...subagentTools], registry = createToolRegistry(tools, canonicalToolName);
  const made = createToolDiscovery({ tools, registry, loadIntegrations: async () => [], context: { cwd: home }, isReact: () => false });
  return { ...made, search: async query => { const out = await registry.invoke({ function: { name: 'ToolSearch' } }, { query }, { cwd: home }); return out.ok ? out.result.split('\n').map(line => line.split(' — ')[0]) : []; } };
};

test('tools are found by several words, in any order and in Chinese without spaces', async () => {
  const { search } = discovery();
  for (const [query, tool] of [['Word docx', 'Word'], ['文档 生成 文件', 'Word'], ['生成Word文档', 'Word'], ['create excel spreadsheet', 'Excel'], ['PPT 演示文稿 幻灯片', 'PowerPoint'], ['创建演示文稿', 'PowerPoint'],
    ['task create list', 'TaskCreate'], ['sub agent parallel subagent', 'Subagent'], ['browser screenshot preview', 'Browser'], ['git commit diff', 'Git'], ['Word', 'Word'], ['task', 'TaskCreate']]) {
    const found = await search(query);
    assert.ok(found.includes(tool), `${query} → ${found}`);
  }
  assert.deepEqual(await search('Word'), ['Word'], 'an exact name stays alone');
  assert.deepEqual((await search('Word Excel')).sort(), ['Excel', 'Word']);
  assert.deepEqual(await search('zzqx blorp'), []);
  assert.deepEqual(await search('the tool for'), []);
});

test('the page view reports errors, overflow, the script value and the picture', async () => {
  writeFileSync(join(home, 'index.html'), '<title>x</title>');
  let asked;
  setPageRenderer(async request => { asked = request; return { title: '预约', errors: ['a is not defined', 'a is not defined'], contentWidth: 700, contentHeight: 1500, value: '3', image: picture(10) }; });
  const out = await pageViewTool.execute({ path: 'index.html', size: 'mobile', run: 'return 3' }, { cwd: home, vision: true });
  assert.match(out.text, /报错 1 条[^]*a is not defined[^]*内容宽 700，超出屏幕[^]*脚本结果：3/);
  assert.equal(asked.width, 390);
  assert.match(asked.url, /^http:\/\/127\.0\.0\.1:\d+\/index\.html$/);
  assert.ok(out.image);
  assert.equal((await pageViewTool.execute({}, { cwd: home, vision: false })).image, undefined);
  setPageRenderer(null);
  assert.equal((await pageViewTool.execute({}, { cwd: home }, { structuredErrors: true })).ok, false);
});

test('pages outside the workspace or the computer are not opened, and a script on a dev server counts as an action', async () => {
  setPageRenderer(async () => assert.fail('must not be drawn'));
  for (const args of [{ path: '/etc/hosts' }, { path: '../x.html' }, { url: 'https://example.com/' }, { url: 'http://192.168.1.1:80/' }]) assert.equal((await pageViewTool.execute(args, { cwd: home }, { structuredErrors: true })).ok, false, JSON.stringify(args));
  assert.equal(toolCategory('PageView', { path: 'a.html', run: 'x()' }), 'read');
  assert.equal(toolCategory('PageView', { url: 'http://127.0.0.1:5173/' }), 'read');
  assert.equal(toolCategory('PageView', { url: 'http://127.0.0.1:5173/', run: 'x()' }), 'execute');
});

test('a page reaches its own address and public files only, never another service on this computer', () => {
  const origin = 'http://127.0.0.1:5173', allowed = (url, type = 'xhr') => pageRequestAllowed(url, origin, type);
  assert.ok(allowed('http://127.0.0.1:5173/a.js') && allowed('ws://127.0.0.1:5173/hmr') && allowed('https://cdn.jsdelivr.net/npm/x', 'script') && allowed('https://images.example.com/a.png', 'image'));
  for (const url of ['http://127.0.0.1:3210/sessions', 'http://localhost:5173/', 'http://192.168.1.1/', 'https://evil.example/collect', 'file:///etc/passwd', 'ws://127.0.0.1:3210/']) assert.equal(allowed(url), false, url);
});

test('large pictures are made smaller, and refused when that is not possible', async () => {
  const small = picture(1000);
  assert.equal((await fitToolImage(small)).image, small);
  setImageResizer((_bytes, side) => Buffer.alloc(side > 1000 ? FIT_BYTES + 1 : 5000));
  const fitted = await fitToolImage(picture(2_500_000));
  assert.match(fitted.image.data_url, /^data:image\/jpeg/);
  assert.match(fitted.note, /1000 以内/);
  setImageResizer(() => null);
  assert.equal((await fitToolImage(picture(5_000_000))).image, null);
  assert.ok((await fitToolImage(picture(1_500_000))).image);
});

test('a large real picture goes through the registry; screenshots for computer control keep their size', async () => {
  const side = 1400, crc = bytes => { let c = ~0; for (const b of bytes) { c ^= b; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; } return ~c >>> 0; };
  const chunk = (name, data) => { const body = Buffer.concat([Buffer.from(name), data]), out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), body.length + 4); return out; };
  const header = Buffer.alloc(13); header.writeUInt32BE(side, 0); header.writeUInt32BE(side, 4); header.set([8, 2, 0, 0, 0], 8);
  let seed = 1; const noise = Buffer.from(Array.from({ length: side * (side * 3 + 1) }, (_, i) => i % (side * 3 + 1) === 0 ? 0 : (seed = seed * 48271 % 2147483647) >> 26 << 2));
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(noise)), chunk('IEND', Buffer.alloc(0))]);
  assert.ok(png.length > FIT_BYTES);
  const image = { media_type: 'image/png', data_url: `data:image/png;base64,${png.toString('base64')}` };
  const tools = ['Read', 'Computer'].map(name => ({ name, requiresWorkspace: false, parameters: { type: 'object' }, execute: () => ({ text: 'ok', image }) }));
  const registry = createToolRegistry(tools, canonicalToolName), get = name => registry.invoke({ function: { name } }, {}, {});
  assert.equal((await get('Computer')).image, image);
  const read = await get('Read');
  if (process.platform === 'darwin') assert.ok(read.image.data_url.length < image.data_url.length && /已缩小/.test(read.result));
});
