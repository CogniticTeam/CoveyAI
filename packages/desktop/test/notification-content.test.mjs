import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BODY_WIDTH, TITLE_WIDTH, displayWidth, failureReason, messageNotificationCopy, opening, plainText, taskNotificationCopy, truncate,
} from '../notification-content.js';

const done = (content, language = 'zh') => taskNotificationCopy({ kind: 'completed', content }, language);
const body = (notice, language = 'zh') => taskNotificationCopy(notice, language).body;

test('去掉 Markdown：标记、代码块、链接地址、图片、小标题和多余空行', () => {
  assert.equal(plainText('## 结果\n\n登录页的**按钮**已经改好，见[说明](https://example.com/a(1))。\n\n\n```js\nconst a = 1;\n```\n\n还有 `theme.css`。'),
    '登录页的按钮已经改好，见说明。还有 theme.css。');
  assert.equal(plainText('共 2 处：\n- [x] 圆角\n- ~~阴影~~\n![图](a.png)'), '共 2 处：圆角；阴影');
  assert.equal(plainText('Fixed:\n1. *Header*\n2. __Footer__'), 'Fixed: Header; Footer');
  assert.equal(plainText('打开 https://example.com/path?q=1 查看'), '打开 example.com 查看');
  assert.equal(plainText('# 只有标题'), '只有标题');
  assert.equal(plainText('| 城市 | 气温 |\n|---|---|\n| 上海 | 12℃ |'), '城市 · 气温；上海 · 12℃');
  assert.equal(plainText('2 * 3 = 6，a*b*c，snake_case_name'), '2 * 3 = 6，a*b*c，snake_case_name', '不是标记的符号保留');
  assert.equal(plainText('用 List<T> 和 <b>粗体</b><br/>'), '用 List<T> 和 粗体');
  assert.equal(plainText('```\n没有闭合的代码'), '');
  assert.equal(plainText('<think>想一想</think>答案是 <b>4</b>\u202E'), '答案是 4');
});

test('正文取有意义的开头，不整段照搬', () => {
  assert.equal(opening('好的！北京明天多云，最高 12℃，适合外出，傍晚风力较大记得带外套。早晚温差大。第三句不需要出现在这里。'),
    '北京明天多云，最高 12℃，适合外出，傍晚风力较大记得带外套。早晚温差大。');
  assert.equal(opening('可以。你需要先退出应用。'), '可以。你需要先退出应用。', '“可以”是答案，不能当客套话去掉');
  assert.equal(opening('Sure! The build passes now on version 1.1.8 of the app. All tests are green. Extra.'),
    'The build passes now on version 1.1.8 of the app. All tests are green.');
});

test('中英文按显示宽度截断并加省略号，英文停在词尾', () => {
  const zh = truncate('很'.repeat(200), 20);
  assert.equal(zh, `${'很'.repeat(9)}…`);
  assert.equal(truncate('The quick brown fox jumps over the lazy dog', 30), 'The quick brown fox jumps…');
  assert.equal(truncate('刚好', 4), '刚好');
  assert.equal(truncate('第一句，第二句', 9), '第一句…', '省略号前不留标点');
  for (const text of ['字'.repeat(500), 'word '.repeat(300), 'x'.repeat(900)]) assert.ok(displayWidth(opening(text)) <= BODY_WIDTH);
});

test('表情和组合字符不会被切成两半', () => {
  const family = '👨‍👩‍👧‍👦', flag = '🇨🇳', accent = 'e\u0301';
  for (const unit of [family, flag, accent, '👍🏽']) {
    const cut = truncate(unit.repeat(50), 21);
    assert.match(cut, /…$/);
    assert.equal(cut.slice(0, -1).replaceAll(unit, ''), '', unit);
  }
});

test('完成：标题是对话标题，正文是回答；没有标题时用问题开头', () => {
  assert.deepEqual(done({ title: '杭州两日行程', text: '第一天逛西湖，第二天去灵隐寺。' }), { title: '杭州两日行程', body: '第一天逛西湖，第二天去灵隐寺。' });
  const { title } = done({ title: '', prompt: '帮我把这份季度销售数据按地区汇总，再写一段两百字以内的分析说明', text: '好了。' });
  assert.match(title, /^帮我把这份季度销售数据按地区汇总.*…$/);
  assert.ok(displayWidth(title) <= TITLE_WIDTH);
});

test('没有文字时写具体产出，实在没有才用通用文案', () => {
  assert.equal(done({ images: 2 }).body, '生成了 2 张图片');
  assert.equal(done({ images: 1 }, 'en').body, 'Created 1 image');
  assert.equal(done({ files: ['a.js', 'b.css', 'c.md', 'd.md'] }).body, '更新了 4 个文件：a.js、b.css、c.md 等');
  assert.equal(done({ files: ['a.js'] }, 'zh-TW').body, '更新了 1 個檔案：a.js');
  assert.equal(done({ images: 1, files: ['a.js'] }).body, '生成了 1 张图片。更新了 1 个文件：a.js');
  assert.equal(done({ text: '```js\n1\n```' }).body, '回答是一段代码，点击查看');
  assert.equal(done({}).title, 'Covey');
  for (const language of ['zh', 'zh-HK', 'en-GB']) assert.doesNotMatch(done({}, language).body, /任务已完成|任務已完成|Task complete/);
});

test('需要处理：写出问题和具体操作', () => {
  const ask = (tool, language) => body({ kind: 'needs_action', action: 'approval', content: { tool } }, language);
  assert.equal(ask({ name: 'Bash', target: 'npm run build' }), '需要你批准：运行 npm run build');
  assert.equal(ask({ name: 'Edit', target: 'theme.css' }, 'zh-HK'), '需要你批准：修改 theme.css');
  assert.equal(ask({ name: 'Bash', target: 'npm test' }, 'en'), 'Needs your approval: run npm test');
  assert.equal(ask({ name: 'Computer', target: '备忘录' }), '需要你批准：操作「备忘录」');
  assert.equal(ask({ name: 'mcp__calendar__create_event' }), '需要你批准：使用 calendar 的 create event');
  assert.equal(ask({ name: 'SomeInternalTool', target: 'x' }), '需要你批准：执行一个操作', '不显示内部名称');
  assert.equal(ask(undefined), '需要你批准：执行一个操作');
  assert.equal(ask({ name: 'Bash', target: 'grep -c "**x**" a_b_c.txt' }), '需要你批准：运行 grep -c "**x**" a_b_c.txt', '命令原样显示');
  const question = (content, language) => body({ kind: 'needs_action', action: 'question', content }, language);
  assert.equal(question({ question: '报告要用哪种语言？', questions: 1 }), '报告要用哪种语言？');
  assert.equal(question({ question: '报告要用哪种语言？', questions: 3 }), '报告要用哪种语言？（共 3 个问题）');
  assert.match(question({ question: '很长'.repeat(200), questions: 2 }), /…（共 2 个问题）$/);
  assert.equal(question({}, 'en'), 'Needs your answer');
  assert.match(body({ kind: 'needs_action', action: 'computer_access' }), /屏幕录制和辅助功能/);
});

test('出错：说人话，不露堆栈、地址和内部代码', () => {
  const zh = message => failureReason({ type: 'internal', message }, 'zh');
  assert.equal(zh('模型服务错误 429：请求过于频繁或额度不足（quota_exceeded）'), '请求太频繁或额度不足，请稍后再试');
  assert.equal(zh('模型服务错误 401：API Key 无效或未授权（x）'), '模型的 API Key 无效或未设置');
  assert.equal(zh('无法连接模型服务 https://api.example.com/v1（网络请求失败，ECONNREFUSED）。请稍后重试或检查网络连接。'), '连不上模型服务，请检查网络');
  assert.equal(zh('Codex 服务暂不可用（HTTP 503）'), '模型服务暂时不可用，请稍后再试');
  assert.equal(zh('本期额度已用完，将于 18:30 恢复'), '本期额度已用完，将于 18:30 恢复', '已经写给用户看的说明直接用');
  for (const raw of ["Cannot read properties of undefined (reading 'x')", 'TypeError: a is not a function\n    at run (/Users/x/app.js:3:1)', '{"code":"E_X"}', '', undefined, '调用 fooBar 失败'])
    assert.equal(zh(raw), '任务意外停止，点击查看', String(raw));
  assert.equal(failureReason({ message: '本期额度已用完' }, 'en'), 'too many requests or not enough quota, try again later', '英文界面不夹中文');
  assert.equal(failureReason({ type: 'blocked', message: '不允许修改主分支' }, 'zh'), '被规则阻止：不允许修改主分支');
  assert.equal(body({ kind: 'failed', reason: 'error', content: { error: { message: 'fetch failed' } } }), '出错了：连不上模型服务，请检查网络');
  assert.match(body({ kind: 'failed', reason: 'exceed_max_iters' }), /步数上限/);
});

test('定时简报：正文是简报开头，失败时说明原因', () => {
  assert.deepEqual(taskNotificationCopy({ kind: 'completed', brief: true, content: { title: '科技新闻 · 12月14日', text: '今天最值得关注的是两项开源发布。\n\n## 要点\n- 其他' } }, 'zh'),
    { title: '科技新闻 · 12月14日', body: '今天最值得关注的是两项开源发布。其他' });
  assert.match(body({ kind: 'failed', brief: true, content: { error: { message: 'ETIMEDOUT' } } }), /^简报没有生成：连不上/);
});

test('账户消息：有内容显示内容，没有时用通用文案', () => {
  assert.deepEqual(messageNotificationCopy(null, 'zh-TW'), { title: 'Covey', body: '收到一則 Covey 訊息' });
  assert.deepEqual(messageNotificationCopy({ title: '维护通知', body: '' }, 'zh'), { title: 'Covey', body: '维护通知' });
  assert.deepEqual(messageNotificationCopy({ title: 42, body: {} }, 'en').title, '42');
});
