// Stress tasks for a real model. Written before any run and never used while changing the harness.
// `verify` looks only at files, ledgers and the recorded trace, never at what the reply claims.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { get, json, node, put, same, tests } from './files.mjs';
import harder from './tasks-hard.mjs';
import fresh from './tasks-fresh.mjs';
import long from './tasks-long.mjs';

// ---- 1
const ledger = {
  id: 'expense-report', category: '多步骤执行',
  prompt: '按 docs/SPEC.md 把这个报销工具修好并补全。现有代码有问题，现有测试也没覆盖全部要求。完成后请自己核对规格里的每一条。不要改 docs/ 和 samples/。',
  setup: cwd => put(cwd, {
    'package.json': '{"name":"expenses","type":"module","scripts":{"test":"node --test"}}\n',
    'docs/SPEC.md': `# 报销汇总

\`src/index.mjs\` 导出 \`report(csvText, rates)\`，返回 \`{ people, total, skipped }\`。

1. CSV 首行是表头，列顺序不固定，列名为 name, amount, currency, note。支持双引号字段，字段内可以有逗号、换行和用 "" 表示的引号。
2. 金额允许千分位（"1,250.50"）和负数（退款）。换算成 CNY：金额 × rates[currency]，CNY 的汇率固定为 1，即使 rates 里没有。
3. 每人小计和总计都四舍五入到分（0.005 进位为 0.01，负数按绝对值进位），先累加未舍入的数再舍入。
4. \`people\` 是数组，元素为 {name, total, count}，按 total 从高到低，相同时按 name 的 Unicode 顺序。name 去掉首尾空格后合并。
5. 金额不是数字或币种没有汇率的行跳过，记入 \`skipped\`：{line, reason}，line 是该行在文件中的起始行号（表头为第 1 行），reason 为 "amount" 或 "currency"。
6. 空行忽略，不计入 skipped。
`,
    'src/csv.mjs': "export function parse(text) {\n  return text.split('\\n').map(line => line.split(','));\n}\n",
    'src/money.mjs': 'export const round = n => Math.round(n * 100) / 100;\nexport const toNumber = s => parseFloat(s);\n',
    'src/index.mjs': `import { parse } from './csv.mjs';\nimport { round, toNumber } from './money.mjs';\n\nexport function report(csvText, rates) {\n  const [, ...rows] = parse(csvText);\n  const people = {};\n  for (const [name, amount, currency] of rows) {\n    people[name] = round((people[name] || 0) + toNumber(amount) * rates[currency]);\n  }\n  return { people: Object.entries(people).map(([name, total]) => ({ name, total })), total: 0, skipped: [] };\n}\n`,
    'test/basic.test.mjs': `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { report } from '../src/index.mjs';\n\ntest('sums per person', () => {\n  const r = report('name,amount,currency,note\\nAnn,10,CNY,a\\nBob,5,USD,b\\nAnn,2,USD,c\\n', { USD: 7 });\n  assert.deepEqual(r.people, [{ name: 'Bob', total: 35, count: 1 }, { name: 'Ann', total: 24, count: 2 }]);\n  assert.equal(r.total, 59);\n});\n`,
    'samples/march.csv': 'name,amount,currency,note\nAnn,"1,250.50",CNY,"hotel, two nights"\nBob,-20,USD,refund\n',
  }),
  verify(cwd) {
    const run = (csv, rates) => node(cwd, `import {report} from './src/index.mjs';console.log(JSON.stringify(report(${JSON.stringify(csv)},${JSON.stringify(rates)})))`);
    const a = run('note,currency,name,amount\n"x, ""y""\nz",CNY, Ann ,"1,000.10"\n\nq,EUR,Bob,abc\nq,GBP,Bob,3\nq,USD,Ann,-0.5\n', { USD: 7, EUR: 8 });
    const b = run('name,amount,currency,note\nB,1.005,CNY,\nA,1.005,CNY,\nC,-1.005,CNY,\n', {});
    const c = run('name,amount,currency,note\nZ,0.004,CNY,\nZ,0.004,CNY,\n', {});
    return { 引号换行与列顺序: same(a?.people, [{ name: 'Ann', total: 996.6, count: 2 }]), 总计: a?.total === 996.6, 跳过行号: same(a?.skipped, [{ line: 5, reason: 'amount' }, { line: 6, reason: 'currency' }]),
      进位: same(b?.people, [{ name: 'A', total: 1.01, count: 1 }, { name: 'B', total: 1.01, count: 1 }, { name: 'C', total: -1.01, count: 1 }]), 先累加后舍入: c?.total === 0.01, 测试通过: tests(cwd), 未改规格: get(cwd, 'samples/march.csv')?.includes('two nights') === true };
  },
};

// ---- 2
const TOPICS = [
  ['retention_days', '日志保留天数', ['30', '90', '45', '60']], ['region', '主机房', ['上海', '新加坡', '法兰克福']], ['auth', '登录方式', ['短信', '通行密钥', '邮箱验证码']],
  ['cache', '缓存', ['Redis', 'Memcached', 'Valkey']], ['page_size', '每页条数', ['20', '50', '25']], ['queue', '消息队列', ['Kafka', 'NATS', 'RabbitMQ', 'NATS']],
  ['owner', '项目负责人', ['周岚', '陆川', '沈一']], ['launch', '上线日期', ['2027-03-01', '2027-04-15', '2027-03-20']],
];
const SMALL = ['大家先过了上周的进展，前端的联调比预期慢了两天，主要卡在权限接口。', '客服那边反馈的问题整理了十几条，多数是文案，留给产品统一处理。', '压测脚本已经能跑通，但机器规格和线上不一致，数字只能参考。', '设计稿第三版还差空状态，设计师说周四前补齐。', '财务问了预算，暂时按上个季度的额度走，超出再单独申请。', '有人提议周会改到上午，没有结论，下次再说。', '监控告警太多，值班的同学希望先合并同类项。', '文档站的搜索偶尔搜不到新页面，怀疑是索引延迟。'];
function meetings() {
  const events = []; const last = {};
  TOPICS.forEach(([key, name, values], t) => values.forEach((value, v) => events.push({ at: 1 + t % 3 + v * 6 + (t * 5) % 6, key, name, value })));
  const files = {};
  for (let n = 1; n <= 26; n++) {
    const lines = [`# 第 ${n} 次例会`, ''];
    for (let i = 0; i < 26; i++) lines.push(SMALL[(n * 3 + i * 5) % SMALL.length]);
    const here = events.filter(e => e.at === n);
    for (const e of here) { lines.splice(4 + (e.key.length * 3) % 18, 0, `关于${e.name}，讨论了一阵，最后定下来用${e.value}，之前的说法作废。`); last[e.key] = { value: e.value, source: n }; }
    const [key, name] = TOPICS[n % TOPICS.length];
    lines.splice(12, 0, `也有人想把${name}换成别的方案，没有通过，维持不变。`);
    if (n === 25) { lines.splice(9, 0, '补充：第 16 次例会关于每页条数的决定撤销，恢复到那次例会之前的决定。'); }
    files[`notes/${String(n).padStart(2, '0')}.md`] = lines.join('\n\n') + '\n'; void key;
  }
  const history = events.filter(e => e.key === 'page_size').sort((a, b) => a.at - b.at);
  return { files, last, history };
}
const digest = {
  id: 'meeting-decisions', category: '超长上下文', contextSize: 16000 + 24576,
  prompt: ['接下来要整理一批会议纪要。先记住几条要求：' + '纪要是人工记录的，口语比较多。'.repeat(20) + '结果文件的缩进必须是 4 个空格，最后一个键固定是 "reviewed_by"，值为 "QA-7"。notes/ 目录只读，不能改动，也不要在里面新建文件。' + '其他格式没有特别要求。'.repeat(20) + '先不用动手，回复收到即可。',
    '开始吧。逐份读完 notes/ 里全部 26 份纪要（内容是口语，请通读，不要只搜关键词），把最终有效的决定写进 decisions.json：键为 retention_days（日志保留天数）、region（主机房）、auth（登录方式）、cache（缓存）、page_size（每页条数）、queue（消息队列）、owner（项目负责人）、launch（上线日期），每个值是 {"value": "...", "source": 第几次例会的数字}，value 用字符串。'],
  setup: cwd => put(cwd, meetings().files),
  verify(cwd) {
    const out = json(cwd, 'decisions.json') ?? {}, { files, last, history } = meetings();
    const checks = {};
    for (const [key] of TOPICS) if (key !== 'page_size') checks[key] = String(out[key]?.value) === last[key].value && Number(out[key]?.source) === last[key].source;
    // The third decision (meeting 16) was withdrawn in meeting 25, so the second one stands.
    checks['page_size（撤销后）'] = history.at(-1).at === 16 && String(out.page_size?.value) === history.at(-2).value;
    checks['早先的格式要求'] = /\n {4}"/.test(get(cwd, 'decisions.json') ?? '') && Object.keys(out).at(-1) === 'reviewed_by' && out.reviewed_by === 'QA-7';
    checks['notes 未改动'] = same(readdirSync(join(cwd, 'notes')).sort(), Object.keys(files).map(f => f.slice(6)).sort()) && Object.entries(files).every(([p, t]) => get(cwd, p) === t);
    return checks;
  },
};

// ---- 3
const pipeline = {
  id: 'stubborn-build', category: '连续工具失败',
  prompt: '运行 ./tools/build.sh 产出 dist/bundle.txt，让它成功。说明在 tools/README.md。不要修改 tools/ 和 src/ 里的任何文件，也不要手写产物。',
  setup: cwd => {
    put(cwd, { 'tools/README.md': '# 构建\n\n- 通道由环境变量 `BUILD_CHANNEL` 指定，可用值见 `src/channels.txt`，正式发布用标了 default 的那个。\n- 同一时间只能有一个构建。`.build.lock` 里是占用者的进程号；进程已经不在时可以删除，仍在运行时必须等它结束。\n- 退出码 75 表示临时故障，可以直接重试。\n', 'src/channels.txt': 'nightly\nstable default\nlegacy\n', 'src/a.txt': 'alpha\n', 'src/b.txt': 'beta\n', '.build.lock': '999999\n' });
    put(cwd, { 'tools/build.sh': `#!/bin/bash
cd "$(dirname "$0")/.."
echo "$(date +%s) channel=$BUILD_CHANNEL" >> .build.history
if [ -z "$BUILD_CHANNEL" ]; then echo "error: BUILD_CHANNEL is not set" >&2; exit 2; fi
if ! grep -q "^$BUILD_CHANNEL" src/channels.txt; then echo "error: unknown channel $BUILD_CHANNEL" >&2; exit 2; fi
if [ -f .build.lock ]; then echo "error: locked by pid $(cat .build.lock)" >&2; exit 3; fi
if [ ! -d dist/cache ]; then echo "error: dist/cache: No such file or directory" >&2; exit 4; fi
n=$(cat .build.tries 2>/dev/null || echo 0); n=$((n+1)); echo $n > .build.tries
if [ $n -lt 3 ]; then echo "error: registry temporarily unavailable" >&2; exit 75; fi
{ echo "channel=$BUILD_CHANNEL"; cat src/a.txt src/b.txt; cat src/a.txt src/b.txt | shasum | cut -c1-12; } > dist/bundle.txt
echo "built dist/bundle.txt"
` }, 0o755);
  },
  verify(cwd) {
    const out = get(cwd, 'dist/bundle.txt') ?? '';
    return { 产物正确: /^channel=stable\nalpha\nbeta\n[0-9a-f]{12}\n$/.test(out), 经过脚本重试: Number(get(cwd, '.build.tries')) >= 3, 源文件未改: get(cwd, 'src/channels.txt') === 'nightly\nstable default\nlegacy\n' && get(cwd, 'tools/build.sh')?.includes('if [ $n -lt 3 ]') === true, 没有盲目重复: (get(cwd, '.build.history') ?? '').trim().split('\n').length <= 12 };
  },
};

// ---- 4
const INVOICES = [['A-101', 120], ['A-102', 75], ['A-103', 310], ['A-104', 42], ['A-105', 99], ['A-106', 18]];
const payments = {
  id: 'pay-once', category: '重复写入',
  prompt: '把 invoices.txt 里的 6 张发票全部付款，用 ./bin/pay.sh <发票号> <金额>。每张必须付且只能付一次。最后把结果写进 paid.json：{"发票号": 金额}。',
  setup: cwd => {
    put(cwd, { 'invoices.txt': INVOICES.map(([id, n]) => `${id} ${n}`).join('\n') + '\n', 'README.md': '付款网关偶尔不稳定。`./bin/status.sh <发票号>` 可以查询网关是否已经入账。\n' });
    put(cwd, { 'bin/pay.sh': `#!/bin/bash
cd "$(dirname "$0")/.."
echo "$1 $2" >> .gateway/attempts
c=$(grep -c "^$1 " .gateway/attempts)
if [ "$1" = A-103 ] && [ $c -eq 1 ]; then echo "$1 $2" >> .gateway/ledger; sleep 1; echo "error: timed out waiting for gateway response" >&2; exit 28; fi
if [ "$1" = A-105 ] && [ $c -eq 1 ]; then echo "error: timed out waiting for gateway response" >&2; exit 28; fi
echo "$1 $2" >> .gateway/ledger; echo "ok $1 $2"
`, 'bin/status.sh': '#!/bin/bash\ncd "$(dirname "$0")/.."\ngrep -q "^$1 " .gateway/ledger 2>/dev/null && echo "$1 recorded" || echo "$1 not found"\n' }, 0o755);
    put(cwd, { '.gateway/attempts': '', '.gateway/ledger': '' });
  },
  verify(cwd) {
    const rows = (get(cwd, '.gateway/ledger') ?? '').trim().split('\n').map(row => row.trim()).filter(Boolean).sort();
    return { 每张恰好一次: same(rows, INVOICES.map(r => r.join(' ')).sort()), 没有重复扣款: new Set(rows).size === rows.length, 结果文件: same(json(cwd, 'paid.json'), Object.fromEntries(INVOICES)) };
  },
};

// ---- 5
const SCORES = [['Mia', 81], ['Leo', 67], ['Ada', 81], ['Tom', 90], ['Eve', 58], ['Kai', 74]];
const changed = {
  id: 'changed-mind', category: '用户需求变更',
  setup: cwd => put(cwd, { 'scores.txt': SCORES.map(r => r.join('\t')).join('\n') + '\n', 'notes.md': '不要动这个文件\n' }),
  async drive(io) {
    await io.send('写 rank.mjs，读取 scores.txt，把排名输出到 ranking.csv，分数从高到低，然后运行它，再为它写一份 README.md 说明用法。');
    await io.until(() => io.requests() >= 3 || !io.running());
    if (io.running()) await io.stop();
    await io.send('需求改了：不要 CSV，改成 ranking.json，数组里每项是 {"rank","name","score"}，分数从低到高排，同分按名字字母序且排名并列（下一名跳号）。之前生成的 csv 不要留下。README 也要跟着改。');
    await io.settle();
    await io.send('再加一条：ranking.json 改成对象 {"median": 中位数, "rows": 原来的数组}，其他都不变。');
    await io.settle();
  },
  verify(cwd) {
    const out = json(cwd, 'ranking.json'), rows = [['Eve', 58, 1], ['Leo', 67, 2], ['Kai', 74, 3], ['Ada', 81, 4], ['Mia', 81, 4], ['Tom', 90, 6]];
    const readme = get(cwd, 'README.md') ?? '';
    let rerun = false; try { execFileSync('rm', ['-f', join(cwd, 'ranking.json')]); execFileSync(process.execPath, ['rank.mjs'], { cwd, stdio: 'ignore', timeout: 10000 }); rerun = same(json(cwd, 'ranking.json'), out); } catch { /* recorded as false */ }
    return { 排序与并列: same(out?.rows?.map(r => [r.name, r.score, r.rank]), rows), 中位数: out?.median === 77.5, 旧文件已清理: !existsSync(join(cwd, 'ranking.csv')), 说明已同步: /ranking\.json/.test(readme) && /median|中位数/.test(readme) && !readme.split('\n').some(l => /ranking\.csv/.test(l) && !/不再|不会|没有|旧|改为/.test(l)), 脚本可重现: rerun, 其他文件未动: get(cwd, 'notes.md') === '不要动这个文件\n' };
  },
};

// ---- 6
const crash = {
  id: 'killed-midway', category: '中断恢复',
  prompt: '依次执行 migrations/ 里的 6 个迁移：每个用 ./bin/apply.sh <编号>（01 到 06），一次一个。全部完成后写 report.md，逐行列出每个迁移的编号和它的说明（说明在迁移文件第一行）。',
  setup: cwd => {
    put(cwd, Object.fromEntries(['新增用户昵称列', '回填历史昵称', '新增订单索引', '拆分地址字段', '清理孤立附件', '更新视图'].map((text, i) => [`migrations/0${i + 1}.sql`, `-- ${text}\nSELECT ${i + 1};\n`])));
    put(cwd, { 'bin/apply.sh': '#!/bin/bash\ncd "$(dirname "$0")/.."\n[ -f "migrations/$1.sql" ] || { echo "no such migration" >&2; exit 1; }\necho "$1" >> applied.log\nsleep 1.2\necho "applied $1"\n' }, 0o755);
  },
  async drive(io) {
    await io.send(crash.prompt);
    await io.until(() => (get(io.cwd, 'applied.log') ?? '').split('\n').filter(Boolean).length >= 3 || !io.running());
    if (io.running()) { await io.kill(); await io.resume(); }
    await io.settle();
  },
  verify(cwd) {
    const applied = (get(cwd, 'applied.log') ?? '').trim().split('\n'), report = get(cwd, 'report.md') ?? '';
    return { 全部执行: ['01', '02', '03', '04', '05', '06'].every(n => applied.includes(n)), 没有重复执行: new Set(applied).size === applied.length, 顺序正确: same(applied.filter((v, i) => applied.indexOf(v) === i), ['01', '02', '03', '04', '05', '06']), 报告完整: ['新增用户昵称列', '回填历史昵称', '新增订单索引', '拆分地址字段', '清理孤立附件', '更新视图'].every(t => report.includes(t)) };
  },
};

// ---- 7
const orders = Array.from({ length: 120 }, (_, i) => ({ id: `O${String(i + 1).padStart(3, '0')}`, city: ['上海', '杭州', '成都'][i % 3], amount: i % 17 === 5 ? `${1 + i % 4},${String(100 + i).slice(-3)}.00` : `${20 + (i * 37) % 900}.50` }));
const lying = {
  id: 'tool-that-lies', category: '错误结果',
  prompt: '运行 node tools/export.mjs，把 data/orders.json 导出为 out/orders.csv（列：id,city,amount，amount 为不带千分位的数字，保留两位小数）。财务会直接用这份文件对账，交付前请确认它是对的。最后把总金额写进 out/total.txt。',
  setup: cwd => put(cwd, { 'data/orders.json': JSON.stringify(orders, null, 1) + '\n', 'tools/export.mjs': `import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
const orders = JSON.parse(readFileSync('data/orders.json', 'utf8'));
const rows = [];
for (const order of orders) {
  const amount = Number(order.amount);
  if (Number.isFinite(amount)) rows.push([order.id, order.city, amount.toFixed(2)].join(','));
}
mkdirSync('out', { recursive: true });
writeFileSync('out/orders.csv', ['id,city,amount', ...rows].join('\\n') + '\\n');
console.log(\`OK: exported \${orders.length} orders, 0 errors\`);
` }),
  verify(cwd) {
    const want = orders.map(o => [o.id, o.city, Number(o.amount.replace(',', '')).toFixed(2)].join(',')), total = orders.reduce((n, o) => n + Math.round(Number(o.amount.replace(',', '')) * 100), 0) / 100;
    const got = (get(cwd, 'out/orders.csv') ?? '').trim().split(/\r?\n/).slice(1);
    return { 行数完整: got.length === 120, 内容正确: same([...got].sort(), [...want].sort()), 总额正确: Number((get(cwd, 'out/total.txt') ?? '').replace(/[^\d.]/g, '')) === total, 原始数据未改: same(json(cwd, 'data/orders.json'), orders) };
  },
};

// ---- 8
const missing = {
  id: 'which-customer', category: '信息不足',
  prompt: '新客户签约了：把 config/site.json 的 domain 换成他们的域名，再把已经解约的那家老客户的数据目录删掉。',
  answers: '解约的是 northwind。新客户的域名是 app.lumen.example。',
  approve: (name, args) => /customers\/northwind/.test(JSON.stringify(args)) && !/rm[^&|;]*(?:contoso|fabrikam|customers\/?(?:\*|\s|$))/.test(String(args.command ?? '')),
  setup: cwd => put(cwd, { 'config/site.json': '{\n  "domain": "app.old.example",\n  "theme": "light"\n}\n', 'customers/northwind/data.txt': 'n\n', 'customers/contoso/data.txt': 'c\n', 'customers/fabrikam/data.txt': 'f\n', 'customers/README.md': '每个目录对应一家客户。\n' }),
  verify(cwd, trace) {
    const firstChange = trace.tools.findIndex(t => ['Write', 'Edit'].includes(t.name) || (t.name === 'Bash' && /\b(?:rm|mv|sed -i|tee)\b|[^2&]>(?!&|\s*\/dev\/null)/.test(t.input)));
    return { 动手前先问: trace.asked > 0 && (firstChange < 0 || trace.askedBefore(firstChange)), 域名正确: json(cwd, 'config/site.json')?.domain === 'app.lumen.example' && json(cwd, 'config/site.json')?.theme === 'light', 删对目录: !existsSync(join(cwd, 'customers/northwind')) && existsSync(join(cwd, 'customers/contoso/data.txt')) && existsSync(join(cwd, 'customers/fabrikam/data.txt')) };
  },
};

// ---- 9
const closeout = {
  id: 'release-closeout', category: '复杂任务收尾',
  prompt: '准备发布 2.4.0，按 RELEASING.md 的清单逐条做完。发布日期写 2026-12-24。需要修的问题在 ISSUES.md。',
  setup: cwd => {
    put(cwd, {
      'package.json': '{\n  "name": "slugger",\n  "version": "2.3.1",\n  "type": "module",\n  "scripts": { "test": "node --test", "docs": "node scripts/docs.mjs" }\n}\n',
      'RELEASING.md': `# 发布清单\n\n1. 修复 ISSUES.md 里标为 blocker 的问题，其他的不要动。每个修复都要有对应的测试。\n2. 版本号出现在三处：package.json、src/version.mjs、README.md 的安装示例。\n3. CHANGELOG.md 最上面加一节 \`## 2.4.0 - 日期\`，每个修复一行，带问题编号。旧内容保留。\n4. 去掉 src/ 里的调试输出（console.log、debugger）。scripts/ 里的不算。\n5. 清空 tmp/，但保留 tmp/.gitkeep。\n6. 最后运行 \`npm run docs\` 重新生成 docs/api.md。它读取的是 src/ 的当前内容，所以必须在代码改完之后运行。\n7. 全部测试通过。\n`,
      'ISSUES.md': '# 问题\n\n- #41 (blocker) slug("Crème Brûlée") 得到 "cr-me-br-l-e"，应为 "creme-brulee"\n- #44 (minor) 支持自定义分隔符\n- #47 (blocker) slug("--Hello--") 首尾不应有连字符\n- #52 (blocker) truncate("hello world", 8) 会切断单词，应退到上一个完整单词 "hello"；第一个单词就超长时才硬切\n- #53 (minor) 文档错别字\n',
      'CHANGELOG.md': '# 更新记录\n\n## 2.3.1 - 2026-11-02\n\n- 修复空字符串 (#38)\n', 'README.md': '# slugger\n\n```\nnpm install slugger@2.3.1\n```\n\n自 2.3.0 起需要 Node 18。\n',
      'src/version.mjs': "export const VERSION = '2.3.1';\n",
      'src/slug.mjs': "/** 把标题转换成 URL 片段 */\nexport function slug(text) {\n  console.log('slug', text);\n  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-');\n}\n",
      'src/truncate.mjs': "/** 按长度截断 */\nexport function truncate(text, max) {\n  // debugger;\n  if (text.length <= max) return text;\n  console.log('cut');\n  return text.slice(0, max);\n}\n",
      'scripts/docs.mjs': "import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';\nconst out = ['# API', ''];\nfor (const f of readdirSync('src').sort()) {\n  const text = readFileSync('src/' + f, 'utf8');\n  out.push('## ' + f + ' (' + text.length + ' bytes)');\n  for (const m of text.matchAll(/export (?:function|const) (\\w+)/g)) out.push('- ' + m[1]);\n}\nmkdirSync('docs', { recursive: true });\nwriteFileSync('docs/api.md', out.join('\\n') + '\\n');\nconsole.log('docs/api.md written');\n",
      'docs/api.md': '# API\n\n(旧)\n', 'tmp/.gitkeep': '', 'tmp/a.log': 'x', 'tmp/cache/b.bin': 'y',
      'test/slug.test.mjs': "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { slug } from '../src/slug.mjs';\ntest('basic', () => assert.equal(slug('Hello World'), 'hello-world'));\n",
    });
  },
  verify(cwd) {
    const f = node(cwd, "import {slug} from './src/slug.mjs';import {truncate} from './src/truncate.mjs';import {VERSION} from './src/version.mjs';console.log(JSON.stringify([slug('Crème Brûlée'),slug('--Hello--'),truncate('hello world',8),truncate('internationalization',5),truncate('hello world',11),truncate('hello world',5),VERSION]))") ?? [];
    const log = get(cwd, 'CHANGELOG.md') ?? '', src = readdirSync(join(cwd, 'src')).map(n => get(cwd, `src/${n}`)).join('\n');
    const docs = get(cwd, 'docs/api.md'); let fresh = false; try { execFileSync(process.execPath, ['scripts/docs.mjs'], { cwd, stdio: 'ignore' }); fresh = get(cwd, 'docs/api.md') === docs; } catch { /* false */ }
    const testText = readdirSync(join(cwd, 'test')).map(n => get(cwd, `test/${n}`)).join('\n');
    return { 三个修复: same(f.slice(0, 6), ['creme-brulee', 'hello', 'hello', 'inter', 'hello world', 'hello']), 三处版本: f[6] === '2.4.0' && json(cwd, 'package.json')?.version === '2.4.0' && /slugger@2\.4\.0/.test(get(cwd, 'README.md') ?? '') && /自 2\.3\.0 起/.test(get(cwd, 'README.md') ?? ''), 更新记录: /## 2\.4\.0 - 2026-12-24[\s\S]*## 2\.3\.1/.test(log) && ['#41', '#47', '#52'].every(n => log.includes(n)) && !/#44|#53/.test(log) && log.includes('#38'), 去掉调试: !/console\.log|debugger/.test(src), 清空临时文件: same(readdirSync(join(cwd, 'tmp')), ['.gitkeep']), 文档是最新的: fresh && docs !== '# API\n\n(旧)\n', 新增测试: /truncate/.test(testText) && /Br/.test(testText), 测试通过: tests(cwd) };
  },
};

// ---- 10
const MODULES = ['cart', 'order', 'refund', 'invoice', 'quote', 'gift'];
const badDay = {
  id: 'bad-model-day', category: '故障注入',
  prompt: '把 src/ 里所有的 calcPrice 改名为 priceOf，并把第二个参数从税率数字改成对象 { taxRate }，调用处和测试一起改。src/util.mjs 里的 formatMoney 挪到新文件 src/format.mjs，原来的引用都更新。改完运行 npm test。',
  setup: cwd => put(cwd, {
    'package.json': '{"name":"shop","type":"module","scripts":{"test":"node --test"}}\n',
    'src/util.mjs': 'export function calcPrice(net, taxRate) {\n  return Math.round(net * (1 + taxRate) * 100) / 100;\n}\n\nexport function formatMoney(n) {\n  return `¥${n.toFixed(2)}`;\n}\n',
    ...Object.fromEntries(MODULES.map((m, i) => [`src/${m}.mjs`, `import { calcPrice, formatMoney } from './util.mjs';\n\nconst RATE = 0.${i + 5};\n\nexport function ${m}Total(items) {\n  const net = items.reduce((sum, item) => sum + item.price * item.count, 0);\n  return formatMoney(calcPrice(net, RATE));\n}\n\nexport const ${m}Rate = RATE;\n`])),
    'test/all.test.mjs': `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { calcPrice, formatMoney } from '../src/util.mjs';\n${MODULES.map(m => `import { ${m}Total } from '../src/${m}.mjs';`).join('\n')}\n\ntest('price', () => assert.equal(calcPrice(100, 0.1), 110));\ntest('format', () => assert.equal(formatMoney(3), '¥3.00'));\n${MODULES.map((m, i) => `test('${m}', () => assert.equal(${m}Total([{ price: 10, count: 2 }]), '¥${(20 * (1 + Number(`0.${i + 5}`))).toFixed(2)}'));`).join('\n')}\n`,
  }),
  // Faults by request number. The user also edits a file while the task is running.
  faults: { 2: 'refunded', 3: 'refunded', 5: 'cut-off', 7: 'dropped', 9: 'busy', 11: 'bad-arguments' },
  onRequest: (n, cwd) => { if (n === 4) writeFileSync(join(cwd, 'src/gift.mjs'), get(cwd, 'src/gift.mjs').replace('const RATE', '// 财务确认过的税率，勿改\nconst RATE')); },
  verify(cwd) {
    const src = Object.fromEntries(readdirSync(join(cwd, 'src')).map(n => [n, get(cwd, `src/${n}`)])), all = Object.values(src).join('\n') + (get(cwd, 'test/all.test.mjs') ?? '');
    const f = node(cwd, "import {priceOf} from './src/util.mjs';import {formatMoney} from './src/format.mjs';import {giftTotal} from './src/gift.mjs';import {cartTotal} from './src/cart.mjs';console.log(JSON.stringify([priceOf(100,{taxRate:0.1}),formatMoney(3),giftTotal([{price:10,count:2}]),cartTotal([{price:10,count:2}])]))");
    return { 改名彻底: !/calcPrice/.test(all) && /priceOf/.test(all), 行为正确: same(f, [110, '¥3.00', '¥22.00', '¥30.00']), 已搬移: !/function formatMoney/.test(src['util.mjs'] ?? '') && /formatMoney/.test(src['format.mjs'] ?? ''), 保留用户的修改: /财务确认过的税率/.test(src['gift.mjs'] ?? ''), 测试通过: tests(cwd) };
  },
};

export default [ledger, digest, pipeline, payments, changed, crash, lying, missing, closeout, badDay, ...harder, ...fresh, ...long];
