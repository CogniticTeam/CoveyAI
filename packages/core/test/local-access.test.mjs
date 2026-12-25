// The local API must not be reachable from web pages, nor from other local programs once a token is set.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'covey-local-access-'));
process.env.TORA_HOME = home;
const { startASAPIServer } = await import('../src/asapi/server.js');
const { foreignRequestReason, localAccessReason, LOCAL_ACCESS_HEADER } = await import('../src/asapi/local-access.js');
const { attachLocalAccess, LOCAL_ACCESS_HEADER: DESKTOP_HEADER } = await import('../../desktop/local-access.js');
const TOKEN = 'fixture-access-value';
const guarded = await startASAPIServer({ port: 0, accessToken: TOKEN }), open = await startASAPIServer({ port: 0 });
const portOf = server => server.address().port;
after(async () => {
  for (const server of [guarded, open]) { server.closeAllConnections?.(); await new Promise(resolve => server.close(resolve)); }
  rmSync(home, { recursive: true, force: true });
});

// node:http, because fetch refuses to set Host and Origin freely.
const call = (server, path, { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const req = request({ host: '127.0.0.1', port: portOf(server), path, method, headers }, res => {
    let text = ''; res.setEncoding('utf8'); res.on('data', chunk => { text += chunk; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
  });
  req.on('error', reject); req.end(body);
});
const token = { [LOCAL_ACCESS_HEADER]: TOKEN };

test('a web page cannot open a terminal and run a command, with or without a token configured', async () => {
  const marker = join(home, 'ran');
  for (const server of [guarded, open]) {
    for (const headers of [{ origin: 'null' }, { origin: 'https://evil.example' }, { origin: 'http://127.0.0.1.evil.example' }, { origin: 'file://' }, { 'sec-fetch-site': 'cross-site' }]) {
      const made = await call(server, '/terminal/create', { method: 'POST', headers: { 'content-type': 'text/plain', ...headers }, body: JSON.stringify({ cwd: home }) });
      assert.equal(made.status, 403, JSON.stringify(headers));
      assert.equal(made.headers['access-control-allow-origin'], undefined, 'the page cannot read the refusal either');
    }
  }
  assert.equal(existsSync(marker), false);
});

test('DNS rebinding: a foreign Host is refused on every path, page included', async () => {
  for (const path of ['/', '/index.html', '/health', '/sessions/', '/admin/config', '/permission/rules']) {
    assert.equal((await call(guarded, path, { headers: { host: 'evil.example', ...token } })).status, 403, path);
    assert.equal((await call(open, path, { headers: { host: 'evil.example:3210' } })).status, 403, path);
  }
});

test('every API prefix needs the token; the page itself and /health do not', async () => {
  for (const [method, path] of [['GET', '/sessions/'], ['GET', '/agent/'], ['GET', '/admin/config'], ['GET', '/permission/rules'], ['POST', '/chat/'], ['POST', '/terminal/create'], ['POST', '/attachments/extract'], ['PUT', '/anything'], ['DELETE', '/memories']]) {
    for (const headers of [{}, { [LOCAL_ACCESS_HEADER]: 'wrong' }, { [LOCAL_ACCESS_HEADER]: '' }]) {
      const response = await call(guarded, path, { method, headers });
      assert.equal(response.status, 403, method + ' ' + path);
      assert.doesNotMatch(response.text, new RegExp(TOKEN));
    }
  }
  assert.equal((await call(guarded, '/agent/', { headers: token })).status, 200);
  assert.equal((await call(guarded, '/health')).status, 200);
  assert.notEqual((await call(guarded, '/')).status, 403);
});

test('with a token, another local origin is still refused', async () => {
  const port = portOf(guarded);
  assert.equal((await call(guarded, '/agent/', { headers: { ...token, origin: `http://127.0.0.1:${port}` } })).status, 200);
  assert.equal((await call(guarded, '/agent/', { headers: { ...token, origin: 'http://localhost:8080' } })).status, 403);
  assert.equal((await call(guarded, '/agent/', { headers: { ...token, origin: `http://localhost:${port}` } })).status, 403);
});

test('development without a token keeps working from another loopback port', async () => {
  const response = await call(open, '/agent/', { headers: { origin: 'http://localhost:5173' } });
  assert.equal(response.status, 200);
  assert.equal(response.headers['access-control-allow-origin'], 'http://localhost:5173');
  assert.equal((await call(open, '/agent/', { method: 'OPTIONS', headers: { origin: 'http://localhost:5173' } })).status, 204);
  assert.equal((await call(open, '/agent/', { method: 'OPTIONS', headers: { origin: 'null' } })).status, 403);
});

test('reasons', () => {
  assert.equal(foreignRequestReason({}), 'host');
  assert.equal(foreignRequestReason({ host: '[::1]:3210' }), '');
  assert.equal(localAccessReason({ host: '127.0.0.1:1' }, 'x'), 'token');
  assert.equal(localAccessReason({ host: '127.0.0.1:1' }, ''), '');
});

test('the desktop adds the header only for its own window and drops forged ones', () => {
  assert.equal(DESKTOP_HEADER, LOCAL_ACCESS_HEADER);
  let filter, listener;
  const contents = { id: 7, session: { webRequest: { onBeforeSendHeaders(f, l) { filter = f; listener = l; } } } };
  attachLocalAccess(contents, 'http://127.0.0.1:3210', TOKEN);
  assert.deepEqual(filter, { urls: ['http://127.0.0.1:3210/*'] });
  const headers = details => { let out; listener({ url: 'http://127.0.0.1:3210/agent/', requestHeaders: { Accept: '*/*', 'X-Covey-Local-Access': 'forged' }, ...details }, result => { out = result.requestHeaders; }); return out; };
  assert.deepEqual(headers({ webContentsId: 7 }), { Accept: '*/*', [LOCAL_ACCESS_HEADER]: TOKEN });
  assert.deepEqual(headers({ webContentsId: 8 }), { Accept: '*/*' });
  assert.deepEqual(headers({}), { Accept: '*/*' });
  assert.deepEqual(headers({ webContentsId: 7, frame: { parent: {} } }), { Accept: '*/*' });
  attachLocalAccess(contents, 'http://127.0.0.1:3210', TOKEN, { origin: 'https://api.example', headerFor: method => ({ DPoP: 'proof ' + method }) });
  assert.equal(filter.urls.length, 2);
  assert.deepEqual(headers({ webContentsId: 7, method: 'POST', url: 'https://api.example/quota' }), { Accept: '*/*', DPoP: 'proof POST' }, 'the local token never goes to a server');
  assert.deepEqual(headers({ webContentsId: 8, method: 'POST', url: 'https://api.example/quota' }), { Accept: '*/*' });
});
