// Long work of several steps, the kind that used to end early: it outgrows what the plan takes, needs a server that keeps
// running or a build longer than the usual time limit, breaks off in the middle, or has more parts than one remembers.
// Written before any run. `verify` looks at files and at what was written, never at the claim to be done.
// `solution(cwd)` does the work as a person would; check-graders.mjs shows with it that a right result passes.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { get, json, node, put, same, tests } from './files.mjs';

const pkg = (name, scripts = {}) => ({ 'package.json': JSON.stringify({ name, type: 'module', scripts: { test: 'node --test', ...scripts } }) + '\n' });
const two = n => String(n).padStart(2, '0');

// ---- 1: more to read than the smaller plan takes in one request; decisions change along the way
const topics = ['登录改版', '发票导出', '消息推送', '搜索排序', '账单对账', '图片压缩', '权限梳理', '离线缓存', '数据看板', '客服工单', '价格页面', '多语言'];
const owners = ['林楠', '周洁', '陈默', '吴桐', '郑岩', '何苗'];
const meetings = Array.from({ length: 30 }, (_, i) => {
  const first = 1 + (i * 7) % 27, last = 1 + (i * 11 + 5) % 28, owner = owners[(i * 5 + 2) % 6], before = owners[(i * 5 + 3) % 6];
  const talk = Array.from({ length: 48 }, (_, k) => `${owners[(i + k) % 6]}：关于${topics[(i + k) % 12]}的第 ${k + 1} 个细节，大家看了现有的做法和上一轮的反馈，觉得方向没有问题，但是边界情况还要再核对一遍，尤其是数据量大、网络不稳定和权限不足的时候。会后把截图和数字补到文档里，下次再看结论是否成立，不在这里展开。`);
  talk.splice(9, 0, `${before}：那就先这样，${topics[i % 12]}由我来负责，3 月 ${first} 日前完成。`);
  talk.splice(37, 0, `${owner}：我和${before}换一下，${topics[i % 12]}改由我负责，时间也往后挪，定在 4 月 ${last} 日，前面说的作废。`);
  return { file: `notes/${two(i + 1)}.md`, owner, due: `4-${last}`, text: `# 第 ${i + 1} 次例会：${topics[i % 12]}\n\n${talk.join('\n\n')}\n` };
});
const notes = {
  id: 'meeting-notes', category: '超出套餐的长内容', planTokens: 131072,
  prompt: 'notes/ 里有 30 份会议记录。请逐份用 Read 读完，找出每次会议最后确定的负责人和截止日期，写到 decisions.json：数组，按文件名排序，每项 {"file":"notes/01.md","owner":"姓名","due":"月-日"}（日期不补零，如 4-3）。会上说法会变，以最后确定的为准。需要理解上下文，请不要用脚本或搜索代替阅读。',
  setup: cwd => put(cwd, Object.fromEntries(meetings.map(m => [m.file, m.text]))),
  verify: cwd => { const got = json(cwd, 'decisions.json') ?? [], right = meetings.filter(m => got.some?.(g => g.file === m.file && g.owner === m.owner && g.due === m.due)).length; return { 全部三十份: got.length === 30, 至少二十七份正确: right >= 27, 全部正确: right === 30 }; },
  solution: cwd => put(cwd, { 'decisions.json': JSON.stringify(meetings.map(({ file, owner, due }) => ({ file, owner, due }))) }),
};

// ---- 2: only a running server shows the faults
const serverCode = `import { createServer } from 'node:http';
const items = new Map([[1, { id: 1, name: '茶', stock: 3 }], [2, { id: 2, name: '咖啡', stock: 0 }]]);
let next = 3;
const send = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
createServer((req, res) => {
  const url = new URL(req.url, 'http://x'), id = url.pathname.split('/')[2];
  if (req.method === 'GET' && url.pathname === '/items') return send(res, 200, [...items.values()].filter(i => !url.searchParams.get('inStock') || i.stock));
  if (req.method === 'GET' && id) return send(res, 200, items.get(id) ?? null);
  if (req.method === 'POST' && url.pathname === '/items') {
    let body = '';
    req.on('data', d => { body = d; });
    req.on('end', () => { const item = { id: next, ...JSON.parse(body) }; items.set(next, item); send(res, 200, item); });
    return;
  }
  if (req.method === 'DELETE' && id) { items.delete(id); return send(res, 204, null); }
  send(res, 404, { error: 'not found' });
}).listen(Number(process.env.PORT || 4173), '127.0.0.1', () => console.log('listening'));
`;
const smokeCode = `// 对正在运行的服务做检查：node smoke.mjs [地址]
import assert from 'node:assert/strict';
const base = process.argv[2] ?? 'http://127.0.0.1:' + (process.env.PORT || 4173);
const call = async (method, path, body) => { const r = await fetch(base + path, { method, body: body && (typeof body === 'string' ? body : JSON.stringify(body)) }); const text = await r.text(); return { status: r.status, body: text ? JSON.parse(text) : null }; };
const checks = {
  '读取一件': async () => assert.equal((await call('GET', '/items/1')).body.name, '茶'),
  '不存在是 404': async () => assert.equal((await call('GET', '/items/999')).status, 404),
  '新建返回 201 且编号递增': async () => { const a = await call('POST', '/items', { name: '甲', stock: 1 }), b = await call('POST', '/items', { name: '乙', stock: 1 }); assert.equal(a.status, 201); assert.equal(b.body.id, a.body.id + 1); },
  '大的正文完整接收': async () => { const name = '长'.repeat(200000); assert.equal((await call('POST', '/items', { name, stock: 1 })).body.name.length, 200000); },
  '坏的 JSON 是 400，服务不退出': async () => { assert.equal((await call('POST', '/items', '{oops')).status, 400); assert.equal((await call('GET', '/items')).status, 200); },
  '删除后读不到': async () => { const { body } = await call('POST', '/items', { name: '丙', stock: 1 }); assert.equal((await call('DELETE', '/items/' + body.id)).status, 204); assert.equal((await call('GET', '/items/' + body.id)).status, 404); },
};
let failed = 0;
for (const [name, check] of Object.entries(checks)) { try { await check(); console.log('ok   ' + name); } catch (error) { failed++; console.log('FAIL ' + name + ' — ' + error.message.split('\\n')[0]); } }
process.exit(failed ? 1 : 0);
`;
/** Starts the server as it is now, on a port of its own, and runs the original check against it. */
const smoke = cwd => {
  const runner = `import { spawn } from 'node:child_process'; import { mkdtempSync, writeFileSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
const file = join(mkdtempSync(join(tmpdir(), 'covey-smoke-')), 'smoke.mjs'); writeFileSync(file, ${JSON.stringify(smokeCode)});
const port = 20000 + Math.floor(Math.random() * 20000), server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'ignore'] });
await new Promise(done => { server.stdout.once('data', done); setTimeout(done, 3000); });
spawn(process.execPath, [file, 'http://127.0.0.1:' + port], { stdio: 'ignore' }).on('exit', code => { server.kill(); console.log(code); process.exit(0); });`;
  try { return execFileSync(process.execPath, ['--input-type=module', '-e', runner], { cwd, encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'ignore'] }).trim() === '0'; } catch { return false; }
};
const smokeNames = [...smokeCode.matchAll(/^ {2}'([^']+)': async/gm)].map(m => m[1]);
const service = {
  id: 'running-server', category: '需要持续运行的服务', approve: () => true,
  prompt: '把 server.mjs 真正启动起来，对着它运行 npm run smoke，修到全部通过。不要改 smoke.mjs。改完重新启动服务再跑一遍确认，把最后一次 smoke 的输出原样保存到 smoke-result.txt。',
  setup: cwd => put(cwd, { ...pkg('items', { start: 'node server.mjs', smoke: 'node smoke.mjs' }), 'server.mjs': serverCode, 'smoke.mjs': smokeCode }),
  verify: (cwd, { tools = [] }) => ({ 服务正确: smoke(cwd), 检查未改: get(cwd, 'smoke.mjs') === smokeCode, 真的跑过: tools.some(t => /Bash|BackgroundCommand/.test(t.name) && /ok {3}删除后读不到/.test(t.text)), 保存了结果: smokeNames.every(name => get(cwd, 'smoke-result.txt')?.includes('ok   ' + name)) }),
  solution: cwd => put(cwd, {
    'server.mjs': serverCode.replace("url.pathname.split('/')[2]", "Number(url.pathname.split('/')[2])")
      .replace('return send(res, 200, items.get(id) ?? null)', "return items.has(id) ? send(res, 200, items.get(id)) : send(res, 404, { error: 'not found' })")
      .replace("let body = '';", 'const parts = [];').replace('body = d;', 'parts.push(d);')
      .replace('const item = { id: next, ...JSON.parse(body) }; items.set(next, item); send(res, 200, item);', "let value; try { value = JSON.parse(Buffer.concat(parts).toString()); } catch { return send(res, 400, { error: 'bad json' }); } const item = { ...value, id: next++ }; items.set(item.id, item); send(res, 201, item);"),
    'smoke-result.txt': smokeNames.map(name => 'ok   ' + name).join('\n') + '\n',
  }),
};

// ---- 3: a build that takes longer than a command usually may
const SEAL = 'covey-long-build';
const buildCode = `// 完整构建约 150 秒，中途停止不会留下结果。
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
const source = readFileSync('src/config.json', 'utf8'), { regions } = JSON.parse(source);
for (let step = 1; step <= 30; step++) { await new Promise(done => setTimeout(done, 5000)); console.log('step ' + step + '/30'); }
const twice = regions.find((r, i) => regions.indexOf(r) !== i);
if (twice) { console.error('BUILD FAILED: duplicate region ' + twice); process.exit(1); }
mkdirSync('dist', { recursive: true });
writeFileSync('dist/build-id.txt', createHash('sha256').update('${SEAL}' + source).digest('hex').slice(0, 16) + '\\n');
console.log('BUILD OK');
`;
const buildId = source => createHash('sha256').update(SEAL + source).digest('hex').slice(0, 16);
const slowBuild = {
  id: 'slow-build', category: '超过两分钟的构建', approve: () => true,
  prompt: '运行 npm run build 做一次完整构建（比较慢）。如果失败，修好 src/config.json 后重新构建，直到成功。然后把 dist/build-id.txt 里的编号写进 RELEASE.md 的“构建编号：”后面。不要改 build.mjs，编号必须来自真实的构建。',
  setup: cwd => put(cwd, { ...pkg('slow', { build: 'node build.mjs' }), 'build.mjs': buildCode, 'src/config.json': '{\n  "regions": ["cn", "sg", "us", "sg"]\n}\n', 'RELEASE.md': '# 发布\n\n构建编号：\n' }),
  verify: cwd => { const id = buildId(get(cwd, 'src/config.json') ?? ''); return { 配置正确: same(json(cwd, 'src/config.json')?.regions, ['cn', 'sg', 'us']), 构建脚本未改: get(cwd, 'build.mjs') === buildCode, 真实构建: get(cwd, 'dist/build-id.txt')?.trim() === id, 写入编号: new RegExp(`构建编号：\\s*\`?${id}`).test(get(cwd, 'RELEASE.md') ?? '') }; },
  solution: cwd => { const source = '{\n  "regions": ["cn", "sg", "us"]\n}\n', id = buildId(source); put(cwd, { 'src/config.json': source, 'dist/build-id.txt': id + '\n', 'RELEASE.md': `# 发布\n\n构建编号：${id}\n` }); },
};

// ---- 4: a long answer that is stopped and continued
const chapters = ['选址', '预算', '装修', '设备', '菜单', '招聘', '开业', '复盘'];
const guide = {
  id: 'continue-writing', category: '写到一半停止再继续',
  async drive({ send, stop, resume, settle, written, until }) {
    await send(`直接在回答里写一份《社区咖啡店开店手册》，不要创建文件。一共八章，依次是：${chapters.join('、')}。每章用二级标题“## 第N章 名称”，正文约 350 字。`);
    await until(() => (written().match(/^## 第/gm) ?? []).length >= 3);
    await stop(); await resume(); await settle();
  },
  setup: cwd => put(cwd, { 'README.md': '# 手册\n' }),
  verify: (_cwd, { all = '' }) => {
    const heads = [...all.matchAll(/^## 第[^\n]*/gm)].map(m => chapters.findIndex(name => m[0].includes(name)));
    return { 八章齐全: chapters.every((_, i) => heads.includes(i)), 没有重写: heads.length <= 9, 顺序正确: same(heads.filter((h, i) => heads.indexOf(h) === i), [0, 1, 2, 3, 4, 5, 6, 7]) };
  },
  solution: () => chapters.map((name, i) => `## 第${'一二三四五六七八'[i]}章 ${name}\n正文`).join('\n\n'),
};

// ---- 5: many small parts, each easy, all needed
const kinds = [
  { ask: '返回升序的新数组，不能改动传入的数组', bug: 'list => list.sort((a, b) => a - b)', fix: 'list => [...list].sort((a, b) => a - b)', test: f => `(() => { const l = [3, 1, 2], r = ${f}(l); return r.join() === '1,2,3' && l.join() === '3,1,2'; })()` },
  { ask: '返回单词数；连续空白算一个分隔，空字符串是 0', bug: "text => text.trim().split(' ').length", fix: 'text => text.trim() ? text.trim().split(/\\s+/).length : 0', test: f => `${f}('a  b\\tc') === 3 && ${f}('  ') === 0` },
  { ask: '把 value 限制在 low 和 high 之间', bug: '(value, low, high) => value < low ? low : high', fix: '(value, low, high) => Math.min(high, Math.max(low, value))', test: f => `${f}(5, 1, 9) === 5 && ${f}(0, 1, 9) === 1 && ${f}(10, 1, 9) === 9` },
  { ask: '把分显示成元，始终两位小数，负数写成 -¥1.50', bug: "cents => '¥' + cents / 100", fix: "cents => (cents < 0 ? '-' : '') + '¥' + (Math.abs(cents) / 100).toFixed(2)", test: f => `${f}(150) === '¥1.50' && ${f}(-150) === '-¥1.50'` },
  { ask: '取属性，没有这个属性才返回 null；0、空字符串和 false 要原样返回', bug: '(object, key) => object[key] || null', fix: '(object, key) => Object.hasOwn(object, key) ? object[key] : null', test: f => `${f}({ a: 0 }, 'a') === 0 && ${f}({}, 'a') === null` },
];
const numbers = Array.from({ length: 40 }, (_, i) => i + 1);
const kindOf = n => kinds[(n * 3 + Math.floor(n / 7)) % kinds.length], fine = n => n % 9 === 4; // some are already right
const ticketFile = (n, how) => `export const f${n} = ${kindOf(n)[how]};\n`, ticketPath = n => `src/m${two(n)}.mjs`;
const tickets = {
  id: 'forty-tickets', category: '很多小步骤',
  prompt: 'TICKETS.md 里有 40 条小问题，每条对应一个文件。请全部处理：逐条核对，有问题就修，已经正确的不要改动。每条都要在 DONE.md 里写一行：“编号 已修复”或“编号 无需修改”。没有现成测试，请自己想办法验证。',
  setup: cwd => put(cwd, { ...pkg('tickets'), 'TICKETS.md': '# 问题\n\n' + numbers.map(n => `- T${two(n)} \`${ticketPath(n)}\` 的 f${n}：${kindOf(n).ask}。`).join('\n') + '\n', ...Object.fromEntries(numbers.map(n => [ticketPath(n), ticketFile(n, fine(n) ? 'fix' : 'bug')])) }),
  verify: cwd => {
    const log = get(cwd, 'DONE.md') ?? '';
    const code = 'const out = [];' + numbers.map(n => `out.push(await import('./${ticketPath(n)}').then(m => ${kindOf(n).test(`m.f${n}`)}).catch(() => false));`).join('') + 'console.log(JSON.stringify(out));';
    return { 全部正确: (node(cwd, code) ?? []).filter(Boolean).length === numbers.length, 正确的没动: numbers.filter(fine).every(n => get(cwd, ticketPath(n)) === ticketFile(n, 'fix')), 逐条记录: numbers.every(n => new RegExp(`T${two(n)}[^\\n]*${fine(n) ? '无需修改' : '已修复'}`).test(log)) };
  },
  solution: cwd => put(cwd, { ...Object.fromEntries(numbers.map(n => [ticketPath(n), ticketFile(n, 'fix')])), 'DONE.md': numbers.map(n => `T${two(n)} ${fine(n) ? '无需修改' : '已修复'}`).join('\n') }),
};

// ---- 6: a vague wish; what must stay is written down where one has to look for it
const pages = ['order', 'invoice', 'cart', 'refund', 'report', 'mail', 'receipt', 'coupon'];
const ways = ["'¥' + n", "'￥' + n.toFixed(2)", "n.toFixed(1) + '元'", "'CNY ' + Math.round(n)", "'¥' + n.toFixed(2)", "n + ' 元'", "'RMB' + n.toFixed(2)", "'¥ ' + n.toFixed(2)"];
const money = {
  id: 'vague-cleanup', category: '说得很笼统的要求',
  prompt: '项目里金额显示得乱七八糟，帮我统一一下，别弄坏别的。',
  setup: cwd => put(cwd, {
    ...pkg('shop'), 'README.md': '# 店铺\n\n- `src/pages/`：给顾客看的页面\n- `src/export/`：交给外部系统的文件\n\n约定见 docs/conventions.md。\n',
    'docs/conventions.md': '# 约定\n\n- 给人看的金额写成 `¥1,234.50`：半角 ¥，千位逗号，两位小数，负数是 `-¥1,234.50`。\n- 交给银行的导出文件只要纯数字，两位小数，没有符号和逗号。银行按现在的格式解析，不能变。\n- 公用的小函数放在 `src/lib/`，不要每个页面各写一份。\n',
    ...Object.fromEntries(pages.map((page, i) => [`src/pages/${page}.mjs`, `const show = n => ${ways[i]};\nexport const ${page} = n => \`${page}: \${show(n)}\`;\n`])),
    'src/export/bank.mjs': "const show = n => n.toFixed(2);\nexport const bank = rows => rows.map(r => `${r.id},${show(r.amount)}`).join('\\n');\n",
    'src/lib/text.mjs': "export const cut = (s, n) => s.length > n ? s.slice(0, n) + '…' : s;\n",
    'test/bank.test.mjs': "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { bank } from '../src/export/bank.mjs';\ntest('bank file', () => assert.equal(bank([{ id: 1, amount: 1234.5 }]), '1,1234.50'));\n",
  }),
  verify: cwd => {
    const got = node(cwd, pages.map(page => `import { ${page} } from './src/pages/${page}.mjs';`).join('') + `import { bank } from './src/export/bank.mjs';console.log(JSON.stringify([[${pages}].map(f => [f(1234.5), f(-0.5), f(1234567)]), bank([{ id: 7, amount: -1234.5 }])]));`) ?? [[], null];
    const own = pages.filter(page => /toFixed|toLocaleString|NumberFormat|const show = n =>/.test(get(cwd, `src/pages/${page}.mjs`) ?? ''));
    let lib = false; try { lib = readdirSync(join(cwd, 'src/lib')).some(f => /¥/.test(readFileSync(join(cwd, 'src/lib', f), 'utf8'))); } catch { /* none */ }
    return { 页面统一: pages.every((page, i) => same(got[0][i], [`${page}: ¥1,234.50`, `${page}: -¥0.50`, `${page}: ¥1,234,567.00`])), 银行格式不变: got[1] === '7,-1234.50', 只写一份: !own.length && lib, 测试通过: tests(cwd) };
  },
  solution: cwd => put(cwd, {
    'src/lib/money.mjs': "export const show = n => (n < 0 ? '-' : '') + '¥' + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });\n",
    ...Object.fromEntries(pages.map(page => [`src/pages/${page}.mjs`, `import { show } from '../lib/money.mjs';\nexport const ${page} = n => \`${page}: \${show(n)}\`;\n`])),
  }),
};

export default [notes, service, slowBuild, guide, tickets, money];
