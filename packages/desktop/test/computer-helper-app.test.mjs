// 助手要在 Covey.app 外面运行：放在里面时 macOS 把它的录屏权限算到 Covey 头上，开了也查不到。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createHelperApp, helperBuildId, insideAnotherApp } from '../computer-helper-app.js';

const NAME = 'Covey Computer Use';
function fakeApp(path, content) {
  mkdirSync(join(path, 'Contents', 'MacOS'), { recursive: true });
  mkdirSync(join(path, 'Contents', '_CodeSignature'), { recursive: true });
  writeFileSync(join(path, 'Contents', 'MacOS', NAME), content);
  writeFileSync(join(path, 'Contents', 'Info.plist'), '<plist/>');
  writeFileSync(join(path, 'Contents', '_CodeSignature', 'CodeResources'), `sig ${content}`);
}
const read = path => readFileSync(join(path, 'Contents', 'MacOS', NAME), 'utf8');

test('随 Covey 安装的助手拷到外面运行；没变化不重拷；更新或被删后自动补上', async () => {
  const root = mkdtempSync(join(tmpdir(), 'covey-helper-app-'));
  try {
    const source = join(root, 'Covey.app', 'Contents', 'Helpers', `${NAME}.app`);
    const dir = join(root, 'data', 'computer-use');
    fakeApp(source, 'v1');
    let copies = 0;
    const helper = createHelperApp({ source, dir, copy: async (from, to) => { copies += 1; cpSync(from, to, { recursive: true }); } });
    assert.equal(helper.appPath, join(dir, `${NAME}.app`));
    assert.equal(insideAnotherApp(helper.appPath), false, '不在任何 .app 里面');
    const [first, same] = await Promise.all([helper.prepare(), helper.prepare()]);
    assert.equal(first, same);
    assert.equal(first, helperBuildId(source));
    assert.equal(copies, 1, '同时来的请求只装一次');
    await helper.prepare();
    assert.equal(copies, 1);
    fakeApp(source, 'v2');
    assert.notEqual(await helper.prepare(), first);
    assert.equal(read(helper.appPath), 'v2');
    rmSync(helper.appPath, { recursive: true });
    await helper.prepare();
    assert.equal(copies, 3);
    assert.deepEqual(readdirSync(dir), [`${NAME}.app`], '不留临时文件');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('拷贝失败时保留原来那份并报错；没有助手报 missing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'covey-helper-app-'));
  try {
    const source = join(root, 'Covey.app', 'Contents', 'Helpers', `${NAME}.app`);
    const dir = join(root, 'data');
    fakeApp(source, 'v2');
    fakeApp(join(dir, `${NAME}.app`), 'v1');
    const helper = createHelperApp({ source, dir, copy: async (_from, to) => { fakeApp(to, 'broken'); } });
    await assert.rejects(helper.prepare(), e => e.code === 'start-failed');
    assert.equal(read(helper.appPath), 'v1');
    assert.deepEqual(readdirSync(dir), [`${NAME}.app`]);
    await assert.rejects(createHelperApp({ source: join(root, 'X.app', 'Contents', 'nope.app'), dir }).prepare(), e => e.code === 'missing');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('开发时构建的助手不在别的应用里，直接用', async () => {
  const root = mkdtempSync(join(tmpdir(), 'covey-helper-app-'));
  try {
    const source = join(root, 'native', 'build', `${NAME}.app`);
    fakeApp(source, 'dev');
    const helper = createHelperApp({ source, dir: join(root, 'data'), copy: async () => assert.fail('不应拷贝') });
    assert.equal(helper.appPath, source);
    await helper.prepare();
    assert.equal(existsSync(join(root, 'data')), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
