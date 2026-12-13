// The desktop shell's sign-in/out hooks drive the real Codex store here, without Electron.
import { test, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'covey-codex-account-'));
process.env.TORA_HOME = home;
const auth = await import('../../core/src/codex-auth.js');
const { setModelFetcher } = await import('../../core/src/model-transport.js');
const { codexOwnerFor, createCodexAccountLink } = await import('../codex-account.js');

const jwt = value => `header.${Buffer.from(JSON.stringify(value)).toString('base64url')}.signature`;
const storage = { encrypt: text => Buffer.from(text).toString('base64'), decrypt: text => Buffer.from(text, 'base64').toString() };
const ORIGIN = 'https://covey.test';
function mockChatGPT() {
  setModelFetcher(async url => {
    if (url.endsWith('/usercode')) return Response.json({ device_auth_id: 'device', user_code: 'ABCD-EFGH', interval: 1, expires_in: 900 });
    if (url.endsWith('/deviceauth/token')) return Response.json({ authorization_code: 'code', code_verifier: 'verifier' });
    if (url.endsWith('/oauth/token')) return Response.json({ access_token: 'synthetic-access', refresh_token: 'synthetic-refresh', expires_in: 3600,
      id_token: jwt({ email: 'person@example.com', sub: 'user', 'https://api.openai.com/auth': { chatgpt_account_id: 'workspace' } }) });
    if (url.includes('/codex/models')) return Response.json({ models: [{ slug: 'fixture-codex', display_name: 'Fixture Codex', context_window: 200000 }] });
    throw Error(`unexpected request ${url}`);
  });
}
async function addModel() {
  const flow = await auth.startCodexLogin();
  await auth.pollCodexLogin(flow.flowId);
  await auth.fetchCodexModels();
  auth.saveCodexModels([{ model: 'fixture-codex', enabled: true }]);
}
/** One desktop launch: the shell's auth store (cache file) survives, process memory does not. */
function launch(cacheFile) {
  auth.setCodexStorage(storage);
  return createCodexAccountLink({
    setOwner: value => auth.setCodexOwner(value),
    readCache: () => JSON.parse(readFileSync(cacheFile, 'utf8')),
    writeCache: value => writeFileSync(cacheFile, JSON.stringify(value)),
  });
}
afterEach(() => { auth.setCodexOwner(undefined); auth.forgetAllCodexConnections(); auth.setCodexStorage(null); setModelFetcher(null); });
after(() => rmSync(home, { recursive: true, force: true }));

test('owner identity needs a service and an account id', () => {
  assert.equal(codexOwnerFor('https://covey.test/', 42), 'https://covey.test|account:42');
  assert.equal(codexOwnerFor('', 42), null);
  assert.equal(codexOwnerFor(ORIGIN, undefined), null);
  assert.equal(codexOwnerFor(ORIGIN, 'a/b'), null);
});

test('added ChatGPT models survive a restart, an ended Covey session and signing in again', async () => {
  const cache = join(home, 'auth-cache.json');
  let link = launch(cache);
  link.tokenChanged('covey-token-1');
  link.verified('covey-token-1', codexOwnerFor(ORIGIN, 1));
  await auth.codexOwnerReady();
  mockChatGPT(); await addModel();
  setModelFetcher(async () => { throw Error('offline'); });

  // Restart: the cached owner restores the connection before /auth/me answers (even offline).
  link = launch(cache);
  link.tokenChanged('covey-token-1');
  assert.equal(auth.codexStatus().connected, true);
  assert.deepEqual(auth.codexModelCards().map(card => card.name), ['fixture-codex']);
  link.unverified('covey-token-1');
  assert.equal(auth.codexStatus().connected, true);

  // The server ends the Covey session; the renderer clears the token.
  link.tokenChanged(null);
  assert.equal(auth.codexStatus().connected, false);

  // Signing in again to the same account brings the models back.
  link.tokenChanged('covey-token-2');
  assert.equal(auth.codexStatus().connected, false);
  link.verified('covey-token-2', codexOwnerFor(ORIGIN, 1));
  await auth.codexOwnerReady();
  assert.equal(auth.codexStatus().connected, true);
  assert.deepEqual(auth.codexStatus().models.map(model => model.model), ['fixture-codex']);
});

test('a different Covey account on the same device does not get the connection', async () => {
  const cache = join(home, 'auth-cache-2.json');
  const link = launch(cache);
  link.tokenChanged('covey-token-a');
  link.verified('covey-token-a', codexOwnerFor(ORIGIN, 1));
  await auth.codexOwnerReady();
  mockChatGPT(); await addModel();
  link.tokenChanged(null);
  link.tokenChanged('covey-token-b');
  link.verified('covey-token-b', codexOwnerFor(ORIGIN, 2));
  await auth.codexOwnerReady();
  assert.equal(auth.codexStatus().connected, false);
  assert.deepEqual(auth.codexModelCards(), []);
});
