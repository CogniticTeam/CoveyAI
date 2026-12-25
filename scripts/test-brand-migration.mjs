import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { test } from 'node:test';
import { join } from 'node:path';
import { applyDisplayIdentity, brandedUserAgent, desktopStorageName } from '../packages/desktop/brand-compat.js';
const code = readFileSync(new URL('../packages/desktop/frontend/public/brand-migration.js', import.meta.url), 'utf8');
function migrate(entries) {
  const values = new Map(entries);
  const storage = {
    get length() { return values.size; },
    key: index => [...values.keys()][index] ?? null,
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
  vm.runInNewContext(code, { localStorage: storage });
  return values;
}
test('迁移主题、登录与同意设置，不删除历史键', () => {
  const values = migrate([
    ['cocode.theme', 'dark'],
    ['cocode_token', 'fixture-token'],
    ['cocode:first-use-consent:v1', '{"accepted":true}'],
    ['cocode_auth_api', 'https://cocode.ohfun.online'],
    ['other-app.theme', 'light'],
  ]);
  assert.equal(values.get('tora.theme'), 'dark');
  assert.equal(values.get('tora_token'), 'fixture-token');
  assert.equal(values.get('tora:first-use-consent:v1'), '{"accepted":true}');
  assert.equal(values.get('tora_auth_api'), 'https://api.cogniticteam.com');
  assert.equal(values.get('cocode.theme'), 'dark');
  assert.equal(values.get('other-app.theme'), 'light');
});
test('重复迁移不覆盖 Tora 设置或用户自定义接口', () => {
  const values = migrate([
    ['cocode.theme', 'dark'], ['tora.theme', 'light'],
    ['cocode_auth_api', 'https://custom.example.test'],
  ]);
  assert.equal(values.get('tora.theme'), 'light');
  assert.equal(values.get('tora_auth_api'), 'https://custom.example.test');
});
test('已有 Tora 官方地址迁往新 API，保留旧存储键及自定义地址',()=>{
 for(const origin of ['https://tora.ohfun.online','https://cocode.ohfun.online/']){
  const values=migrate([['tora_auth_api',origin]]);assert.equal(values.get('tora_auth_api'),'https://api.cogniticteam.com');
 }
 for(const origin of ['https://private.example.test','https://tora.ohfun.online.evil.example'])assert.equal(migrate([['tora_auth_api',origin]]).get('tora_auth_api'),origin);
});
test('存储被限制时仍能启动', () => {
  assert.doesNotThrow(() => vm.runInNewContext(code, {
    localStorage: { get length() { throw new Error('disabled'); } },
  }));
});
test('新用户使用 Tora 存储身份，旧用户保留密钥链与 profile 身份', () => {
  assert.equal(desktopStorageName('/app-data', () => false), 'Tora');
  assert.equal(desktopStorageName('/app-data', path => path === join('/app-data', 'CoCode')), 'CoCode');
});

test('对外的 User-Agent 使用 Covey，不带内部存储名', () => {
  const ua = name => `Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) ${name}/1.1.8 Chrome/152.0.0.0 Electron/44.0.0 Safari/537.36`;
  for (const name of ['CoCode', 'Tora']) assert.equal(brandedUserAgent(ua(name), name), ua('Covey'));
  assert.equal(brandedUserAgent(ua('Covey'), 'CoCode'), ua('Covey'));
});
function fakeApp(overrides = {}) {
  const calls = [];
  return { calls, userAgentFallback: 'Mozilla/5.0 CoCode/1.1.8 Safari/537.36',
    getName: () => 'CoCode', getPath: () => '/home/u', setName: name => calls.push(['setName', name]),
    setPath: (...args) => calls.push(['setPath', ...args]), setAppLogsPath: path => calls.push(['logs', path]), ...overrides };
}
test('展示身份不碰钥匙串条目名和数据目录', () => {
  const mac = fakeApp();
  applyDisplayIdentity(mac, { platform: 'darwin' });
  assert.equal(mac.userAgentFallback, 'Mozilla/5.0 Covey/1.1.8 Safari/537.36');
  assert.deepEqual(mac.calls, [['logs', join('/home/u', 'Library', 'Logs', 'Covey')]]);
  const win = fakeApp();
  applyDisplayIdentity(win, { platform: 'win32' });
  assert.deepEqual(win.calls, []);
  const broken = fakeApp({ setAppLogsPath() { throw new Error('EACCES'); } });
  assert.doesNotThrow(() => applyDisplayIdentity(broken, { platform: 'darwin' }));
});
