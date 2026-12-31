// Headless check of projects: the empty page, a new project, the chat that opens threads, a permission request beside the chat,
// the changes a thread hands over, context, settings, and the languages. The local service and the interface are real, the model is scripted.
// No window, nothing leaves this computer. Needs local ports. Build the frontend first.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startHarness } from './lib/desktop-ui-harness.mjs';

const h = await startHarness('projects', { desktopHarness: true });
const { saveConfig } = await import('../packages/core/src/config.js');
const { setModelFetcher } = await import('../packages/core/src/model-transport.js');
saveConfig({ hooksEnabled: false, injectProjectContext: false, mcpServers: {}, permissionRules: [], persistentShell: false });
const post = async (path, body) => (await fetch(h.base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
const made = await post('/credential/', { data: { type: 'openai_compatible', name: 'Fixture', base_url: 'https://model.invalid/v1', api_key: 'fixture-key' } });
const model = { credential_id: made.credential_id ?? made.id, type: 'openai_compatible', model: 'my-model' };
const work = join(realpathSync(mkdtempSync(join(tmpdir(), 'covey-ui-projects-'))));
writeFileSync(join(work, 'index.html'), '<h1>旧标题</h1>\n<p>介绍</p>\n');
writeFileSync(join(work, 'about.md'), '# 关于\n\n待补充\n');
const textOf = m => typeof m?.content === 'string' ? m.content : JSON.stringify(m?.content ?? '');
let serial = 0, holdPrices, holdChat = null;
const prices = new Promise(go => { holdPrices = go; });
const use = (...calls) => ({ tool_calls: calls.map(([name, args]) => ({ id: `p${++serial}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })) });
const steps = new Map();
let viewId = '';
let ids = {}; // the coordinator reads them in the state of its threads
const mention = title => `[${title}](#thread-${ids[title]})`;
setModelFetcher(async (_url, init) => {
	const body = JSON.parse(init.body), system = textOf(body.messages[0]);
	const who = /# 你的职责/.test(system) ? 'chat' : /线程「([^」]+)」里工作/.exec(system)?.[1];
	const reply = message => Response.json({ choices: [{ message: { role: 'assistant', content: '', ...message } }], usage: { prompt_tokens: 1840, completion_tokens: 90 } });
	if (!who) return reply({ content: '[]' });
	for (const [, key, title] of JSON.stringify(body.messages).matchAll(/([\w-]{8,64})「([^」]+)」：/g)) ids[title] = key;
	const n = (steps.get(who) ?? 0) + 1; steps.set(who, n);
	const gone = new Promise((_, no) => init.signal.addEventListener('abort', () => no(new Error('gone')), { once: true })); gone.catch(() => {});
	if (who === 'chat') {
		if (n === 1) return reply(use(
			['StartThread', { title: '改写首页标题', brief: '背景：官网首页的标题还是旧的。\n目标：把 index.html 的标题改成「Covey，把事情做完」，保留其余内容。\n验收：页面能正常打开，标题只有一个。\n用户原话：“首页标题换掉，关于页也补上，再看看别家怎么定价。”' }],
			['StartThread', { title: '补写关于页', brief: '补写 about.md。' }], ['StartThread', { title: '调研同类产品定价', brief: '查三家同类产品的价格。', access: 'read' }],
			['ProjectMemory', { action: 'save', content: '官网标题统一用「Covey，把事情做完」' }]));
		if (n === 2) return reply({ content: '开了三个线程：改写首页标题、补写关于页、调研同类产品定价。有结果我会在这里汇报。' });
		if (n > 2 && /视图「/.test(textOf(body.messages.findLast(m => m.role === 'user')))) return reply(/已更新视图/.test(textOf(body.messages.at(-1))) ? { content: '进度清单放在视图里了。' }
			: use(['ProjectView', { action: 'save', id: viewId, content: '## 新官网进度\n\n- [x] 首页标题\n- [x] 关于页\n- [ ] 定价调研\n\n| 部分 | 状态 |\n|---|---|\n| 首页 | 已完成 |\n| 定价 | 进行中 |' }]));
		if (holdChat) await Promise.race([holdChat, gone]);
		return reply({ content: `关于页写好了（${mention('补写关于页')}），改动还在副本里，**需要你决定是否放进文件夹**。\n\n${mention('调研同类产品定价')} 还在进行。` });
	}
	if (who === '改写首页标题') return reply(n === 1 ? use(['Read', { path: 'index.html' }]) : n === 2 ? use(['Edit', { path: 'index.html', old_string: '旧标题', new_string: 'Covey，把事情做完' }]) : n === 3 ? use(['DeliverChanges', {}]) : { content: '标题已改好并放进文件夹，页面只有一个一级标题。' });
	if (who === '补写关于页') return reply(n === 1 ? use(['Read', { path: 'about.md' }]) : n === 2 ? use(['Write', { path: 'about.md', content: '# 关于\n\nCovey 是一款 AI 助手。\n它能把一件大事拆成几件同时做。\n' }], ['Write', { path: 'team.md', content: '# 团队\n\nCogniticTeam\n' }]) : { content: '关于页写好了，另加了团队页。没有放进文件夹，等你看过再决定。' });
	if (n === 1) return reply(use(['TaskCreate', { tasks: ['找到三家同类产品的价格页', '记下每档价格和包含的内容', '整理成表格'].map(subject => ({ subject })) }]));
	if (n === 2) return reply(use(['TaskUpdate', { updates: [{ taskId: 'T1', state: 'completed' }, { taskId: 'T2', state: 'in_progress' }] }]));
	await Promise.race([prices, gone]);
	return reply({ content: '三家的价格都在每月 20 美元上下。没有核实企业版。' });
});
const storage = { 'tora-last-model:code-model': JSON.stringify(model), 'covey:workspace-mode:v1': 'corvo' };
const bridge = { toString: () => `() => ({ openFolderDialog: async () => ${JSON.stringify(work)} })` };
let page = null, errors;
const shot = name => h.shot(page, `${name}.png`);
const settled = () => page.waitForTimeout(450);
try {
	({ page, errors } = await h.openPage({ storage, bridge }));
	page.setDefaultTimeout(6000);
	await page.getByTestId('projects-nav').click();
	await page.getByTestId('new-project').waitFor(); await settled(); await shot('01-empty');
	assert.equal(await page.getByTestId('sidebar-projects').count(), 0, 'no project: no section');
	await page.getByTestId('new-project').click();
	await page.locator('#project-name').fill('新官网');
	await page.locator('#project-goal').fill('一月底前上线新版官网');
	await page.locator('#tour-workspace-picker').click(); await page.getByText('选择文件夹', { exact: true }).last().click();
	await page.getByText(work, { exact: true }).waitFor();
	await page.getByTestId('project-files').setInputFiles({ name: '品牌说明.md', mimeType: 'text/markdown', buffer: Buffer.from('# 品牌\n\n语气平实。') }); await settled(); await shot('02-form');
	await page.getByTestId('create-project').click();
	await page.getByTestId('project-page').waitFor(); await page.getByTestId('project-overview').waitFor(); await settled(); await shot('03-new-project');
	await page.getByTestId('sidebar-project').getByText('新官网').waitFor();
	const id = new URL(page.url()).pathname.split('/')[2];
	const box = page.locator('#tour-chat-textarea');
	await box.fill('首页标题换掉，关于页也补上，再看看别家怎么定价。'); await page.locator('#tour-send-button').click();
	// Two results come together: the coordinator reports once.
	const row = title => page.getByTestId('project-thread').filter({ hasText: title });
	await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="project-thread"]')].some(item => item.dataset.group === 'needs_you'));
	await page.getByText('有结果我会在这里汇报').waitFor();
	await page.getByText('需要你决定是否放进文件夹').waitFor(); await settled(); await shot('04-chat-needs-you');
	assert.equal(await page.getByTestId('session-list-skeleton').count(), 0);
	assert.equal(await page.locator('[data-session-delete]').count(), 0, 'not among the ordinary conversations');
	assert.equal(readFileSync(join(work, 'index.html'), 'utf8').includes('旧标题'), true);

	assert.equal(await page.getByTestId('thread-mention').count(), 2, 'threads named in the reply');
	const pane = page.getByTestId('project-overview'), url = part => page.waitForFunction(text => location.search.includes(text), part);
	await page.getByTestId('project-notices').getByRole('button', { name: '打开' }).click(); await url('thread=');
	await pane.getByTestId('project-task').waitFor(); await pane.getByTestId('thread-title').getByText('等你确认').waitFor(); await pane.locator('[data-confirm-card]').getByText('index.html +1 -1').waitFor(); await settled(); await shot('05-thread-permission');
	await pane.getByText('允许', { exact: true }).click();
	await pane.getByText('标题已改好并放进文件夹').first().waitFor(); await settled(); await shot('06-thread-done');
	assert.match(readFileSync(join(work, 'index.html'), 'utf8'), /把事情做完/);
	// Two composers: what is typed beside stays there.
	const steer = pane.locator('[data-composer-input]'); assert.equal(await steer.getAttribute('placeholder'), '引导这个线程…');
	await steer.fill('标题再短一点'); assert.equal(await box.inputValue(), ''); await steer.fill('');

	await page.getByTestId('thread-back').click(); await row('补写关于页').waitFor(); await settled(); await shot('07-threads');
	assert.equal(await row('补写关于页').getAttribute('data-group'), 'review');
	await page.getByTestId('thread-mention').filter({ hasText: '补写关于页' }).first().click();
	await page.getByTestId('open-thread-changes').click(); await page.getByTestId('thread-changes').getByText('team.md').waitFor();
	await page.getByTestId('thread-changes').getByText('about.md').click(); await settled(); await shot('08-changes');
	await page.getByRole('button', { name: '放进文件夹' }).click(); await page.getByTestId('thread-changes').waitFor({ state: 'detached' });
	assert.match(readFileSync(join(work, 'about.md'), 'utf8'), /AI 助手/); assert.match(readFileSync(join(work, 'team.md'), 'utf8'), /Cognitic/);
	const threadId = new URL(page.url()).searchParams.get('thread'), agent = (await (await fetch(`${h.base}/projects/${id}`)).json()).agent_id;

	await page.getByTestId('thread-back').click(); await row('改写首页标题').hover(); await row('改写首页标题').getByRole('button', { name: '更多' }).click(); await page.getByRole('menuitem', { name: '置顶' }).click();
	await pane.getByText('已置顶').waitFor(); await page.mouse.move(5, 5); await settled(); await shot('07b-threads-pinned');
	await page.getByTestId('thread-search').fill('定价'); await page.waitForFunction(() => document.querySelectorAll('[data-testid="project-thread"]').length === 1); await page.getByTestId('thread-search').fill('');
	await page.getByTestId('thread-filter').click(); await page.getByRole('menuitemcheckbox', { name: '进行中' }).click(); await settled(); await shot('07c-filter'); assert.equal(await page.getByTestId('project-thread').count(), 1);
	await page.getByRole('menuitem', { name: '清除筛选' }).click(); await page.waitForFunction(() => document.querySelectorAll('[data-testid="project-thread"]').length === 3);
	await row('调研同类产品定价').locator('button').first().click(); await page.getByTestId('thread-plan').getByText('记下每档价格').waitFor(); await settled(); await shot('07d-thread-steps'); await page.getByTestId('thread-back').click();
	await pane.getByRole('tab', { name: '资料' }).click(); await pane.getByText('品牌说明.md').waitFor(); await settled(); await shot('09-context');
	await page.getByTestId('overview-toggle').click(); await pane.waitFor({ state: 'detached' }); await settled(); await shot('10-overview-closed');
	await page.getByTestId('overview-toggle').click(); await pane.waitFor();

	await page.getByTestId('add-view').click(); await pane.getByText('还没有内容').waitFor(); await settled(); await shot('10b-view-empty');
	viewId = (await (await fetch(`${h.base}/projects/${id}`)).json()).views[0].id;
	await page.getByTestId('view-ask').click(); assert.equal(await box.inputValue(), '在视图「自定义视图」里做一份'); await box.pressSequentially('进度清单'); await page.locator('#tour-send-button').click();
	await page.getByTestId('project-view').getByText('定价调研').waitFor(); await page.getByText('进度清单放在视图里了').waitFor(); await settled(); await shot('10c-view');
	await page.getByTestId('overview-whole').click(); await settled(); await shot('10d-view-whole'); await page.getByTestId('overview-whole').click();

	const settings = page.getByTestId('project-settings');
	await page.getByTestId('project-settings-button').click(); await settings.waitFor();
	await settings.locator('#project-setting-instructions').fill('文案用简体中文，不用感叹号。'); await settled(); await shot('11-settings-general');
	await settings.getByRole('button', { name: '保存更改' }).click(); await settings.getByRole('button', { name: '保存更改' }).waitFor({ state: 'detached' });
	assert.equal((await (await fetch(`${h.base}/projects/${id}`)).json()).instructions, '文案用简体中文，不用感叹号。');
	await settings.getByTestId('project-icon').click(); await page.getByRole('button', { name: 'rocket' }).click(); await page.waitForFunction(() => document.querySelector('[data-testid="sidebar-project"] .lucide-rocket')); await settled();
	await settings.getByText('危险区域').scrollIntoViewIfNeeded(); await settled(); await shot('11b-settings-general-end');
	await settings.getByRole('button', { name: '通知' }).click(); await settled(); await shot('11c-settings-notifications');
	await settings.getByRole('switch', { name: '协调者' }).click(); await page.waitForFunction(async path => !(await (await fetch(path)).json()).notify.coordinator, `${h.base}/projects/${id}`);
	await settings.getByRole('button', { name: '环境' }).click(); await settings.getByTestId('environment-folder').getByRole('button', { name: '更多' }).click(); await page.getByText('放入改动时无需询问').click(); await settings.getByText('无需询问').first().waitFor(); await settled(); await shot('12-settings-environment');
	await settings.getByRole('button', { name: '记忆', exact: true }).click(); await settings.getByRole('button', { name: '添加' }).click(); await page.getByTestId('project-memory').locator('textarea').fill('上线日期是 1 月 28 日'); await page.getByTestId('project-memory').getByRole('button', { name: '保存', exact: true }).click();
	await settings.getByText('上线日期是 1 月 28 日').waitFor(); await settled(); await shot('13-settings-memory');
	await settings.getByRole('button', { name: '用量' }).click(); await settled(); await shot('14-settings-usage');
	await settings.getByRole('button', { name: '高级' }).click(); await settled(); await shot('15-settings-advanced');
	await settings.getByRole('button', { name: '暂停', exact: true }).click(); await settings.getByRole('button', { name: '恢复', exact: true }).waitFor(); await page.keyboard.press('Escape');
	await page.getByTestId('project-paused').waitFor(); await settled(); await shot('16-paused'); assert.equal(await box.count(), 0, 'paused: no composer');
	await page.getByTestId('project-continue').click(); await page.getByTestId('project-paused').waitFor({ state: 'detached' });
	// A notification names the conversation only: it opens beside the chat; the whole page is asked for.
	await page.goto(`${h.base}/chat/${agent}/${threadId}`); await url('thread='); await pane.getByTestId('project-task').waitFor();
	await pane.getByRole('button', { name: '更多' }).first().click(); await page.getByText('整页打开').click(); await page.waitForFunction(() => location.pathname.startsWith('/chat/')); await page.getByTestId('project-task').waitFor(); await settled(); await shot('17-whole-page');

	// Dark, narrow and long; then paused.
	// Archived: out of the sidebar, section and all, and back.
	await page.goto(`${h.base}/projects/${id}`); await page.getByTestId('project-menu').click(); await settled(); await shot('18-project-menu'); await page.getByRole('menuitem', { name: '归档项目' }).click();
	await page.getByTestId('project-archived').waitFor(); await page.getByTestId('sidebar-projects').waitFor({ state: 'detached' }); await settled(); await shot('19-archived');
	await page.getByTestId('project-continue').click(); await page.getByTestId('sidebar-projects').waitFor();
	await post(`/projects/${id}/continue`, {});
	const narrow = { width: 820, height: 640 }, beside = `?thread=${threadId}`;
	for (const [name, options, view] of [
		['20-dark-chat', { theme: 'dark' }, ''], ['21-dark-thread', { theme: 'dark' }, beside], ['22-dark-settings', { theme: 'dark' }, '?settings=general'],
		['23-narrow-chat', { viewport: narrow }, ''], ['24-narrow-thread', { viewport: narrow }, beside], ['25-narrow-settings', { viewport: narrow }, '?settings=memory'], ['26-dark-threads', { theme: 'dark' }, ''],
		...['en', 'zh-TW', 'es', 'fr', 'ru', 'ar'].flatMap((language, i) => [[`${60 + i}-${language}-environment`, { storage: { ...storage, tora_language_preference: language } }, '?settings=environment'], [`${30 + i}-${language}-chat`, { storage: { ...storage, tora_language_preference: language } }, ''], [`${40 + i}-${language}-settings`, { storage: { ...storage, tora_language_preference: language } }, '?settings=general']]),
		['36-ar-thread', { storage: { ...storage, tora_language_preference: 'ar' } }, beside],
	]) {
		await page.close(); ({ page, errors } = await h.openPage({ storage, ...options })); page.setDefaultTimeout(6000);
		await page.goto(`${h.base}/projects/${id}${view}`); await page.getByTestId('project-page').waitFor(); await page.waitForTimeout(900); await shot(name);
		const wide = await page.evaluate(() => [...document.querySelectorAll('[data-testid="project-page"] *')].filter(el => el.scrollWidth > el.clientWidth + 2 && getComputedStyle(el).overflowX === 'visible' && el.clientWidth > 0 && el.getBoundingClientRect().right > innerWidth + 1).length);
		assert.equal(wide, 0, `${name}: something is wider than the window`);
		assert.deepEqual(errors, [], name);
	}
	await page.close(); ({ page, errors } = await h.openPage({ storage })); page.setDefaultTimeout(6000);
	await page.goto(`${h.base}/projects`); await page.getByTestId('project-row').waitFor(); await settled(); await shot('50-list');
	holdPrices();
	assert.deepEqual(errors, []);
	console.log('projects: ok');
} catch (error) { console.error(error); if (page) await shot('failed')?.catch(() => {}); process.exitCode = 1; }
finally { await h.close(); }
