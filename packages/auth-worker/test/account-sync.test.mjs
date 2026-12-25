// Plan and Credits changes reach the account's other devices at once (iOS ↔ Desktop).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { handlePublicToChat } from '../src/tochat.js';
import { handleUserQuota } from '../src/quota-management.js';
import { announceAccountChange } from '../src/account-events.js';
function database(){const sqlite=new DatabaseSync(':memory:');sqlite.exec('CREATE TABLE users(id INTEGER PRIMARY KEY); INSERT INTO users VALUES(1),(2);');sqlite.exec(readFileSync(new URL('../migrations/0003_subscriptions.sql',import.meta.url),'utf8'));sqlite.exec(readFileSync(new URL('../migrations/0004_quota_resets.sql',import.meta.url),'utf8'));sqlite.exec(readFileSync(new URL('../migrations/0017_app_store_subscriptions.sql',import.meta.url),'utf8'));sqlite.exec(readFileSync(new URL('../migrations/0019_subscription_promotions.sql',import.meta.url),'utf8'));sqlite.exec(readFileSync(new URL('../migrations/0008_model_access_trials.sql',import.meta.url),'utf8'));sqlite.exec(readFileSync(new URL('../migrations/0010_doubao_work.sql',import.meta.url),'utf8'));sqlite.prepare('INSERT INTO user_subscription VALUES(?,?,?,?,?,?,?)').run(1,'ultrax',Date.now()+2592000000,500000000,1600000000,7000000000,Date.now());const db={prepare(sql){return{bind(...args){return{run(){return{meta:{changes:sqlite.prepare(sql).run(...args).changes}};},first(){return sqlite.prepare(sql).get(...args)||null;},all(){return{results:sqlite.prepare(sql).all(...args)};}};}};},async batch(statements){sqlite.exec('BEGIN');try{const result=statements.map(statement=>statement.run());sqlite.exec('COMMIT');return result;}catch(error){sqlite.exec('ROLLBACK');throw error;}}};return{db,sqlite};}

function accountEvents() {
  const published = [];
  return {
    published,
    binding: {
      idFromName: name => name,
      get: () => ({ fetch: async (_url, init) => { published.push(JSON.parse(init.body)); return Response.json({ delivered: 1 }); } }),
    },
  };
}

test('announceAccountChange publishes best effort and never throws', async () => {
  const events = accountEvents(), tasks = [];
  announceAccountChange({ ACCOUNT_EVENTS: events.binding }, { waitUntil: p => tasks.push(p) }, 7, 'quota-changed');
  await Promise.all(tasks);
  assert.deepEqual(events.published, [{ userId: 7, event: { type: 'quota-changed' } }]);
  // No hub, no user, or a failing hub: nothing thrown.
  assert.equal(announceAccountChange({}, null, 7, 'quota-changed'), undefined);
  assert.equal(announceAccountChange({ ACCOUNT_EVENTS: events.binding }, null, null, 'quota-changed'), undefined);
  const failing = { idFromName: n => n, get: () => ({ fetch: async () => new Response('', { status: 500 }) }) };
  await announceAccountChange({ ACCOUNT_EVENTS: failing }, null, 7, 'quota-changed');
});

test('Credits spent with an official model are announced to the account; free chat is not', async t => {
  const { db, sqlite } = database();
  t.after(() => sqlite.close());
  sqlite.exec('DELETE FROM user_subscription WHERE user_id=1');
  sqlite.exec(`INSERT INTO user_subscription VALUES(1,'pro',${Date.now() + 86400000},1000000000,3200000000,0,0)`);
  sqlite.exec('CREATE TABLE IF NOT EXISTS official_model_catalog (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, document TEXT NOT NULL, write_id TEXT NOT NULL DEFAULT \'\', updated_at INTEGER NOT NULL)');
  const catalog = { channels: [{ id: 'deepseek_api_key', name: 'DeepSeek', url: 'https://api.deepseek.com/v1/chat/completions', protocol: 'chat', adapter: 'openai', secretRef: 'DEEPSEEK_API_KEY', enabled: true }],
    models: [{ id: 'deepseek-flash', name: 'DeepSeek Flash', provider: 'deepseek', channelId: 'deepseek_api_key', upstreamModel: 'deepseek-flash', context: 1048576, maxOutput: 16384, efforts: ['low', 'high', 'max'], inputModalities: ['text', 'image'], modes: ['chat', 'work', 'tocode'], minimumPlan: 'plus', enabled: true, rates: { input: 300, cached: 30, output: 600 }, thinking: 'default', effortParameter: 'reasoning_effort' }] };
  sqlite.prepare('INSERT INTO official_model_catalog(id,revision,document,updated_at) VALUES(1,3,?,?)').run(JSON.stringify(catalog), Date.now());
  t.mock.method(globalThis, 'fetch', async () => {
    const data = { choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1000, prompt_cache_hit_tokens: 0, completion_tokens: 100 } };
    return new Response('data: ' + JSON.stringify(data) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  });
  const events = accountEvents(), tasks = [];
  const env = { DB: db, DEEPSEEK_API_KEY: 'fixture-deepseek', ACCOUNT_EVENTS: events.binding };
  const call = (mode, feature, model, tag) => handlePublicToChat(new Request('https://fixture.invalid/tochat/v1/chat/completions', {
    method: 'POST',
    headers: { ...(feature ? { 'x-tora-feature': feature } : {}), 'x-tochat-mode': mode, 'x-tochat-message-id': 'message-' + tag, 'x-tochat-request-id': 'request-' + tag },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hello ' + tag }] }),
  }), env, { waitUntil: p => tasks.push(p) }, { id: 1 });

  // Flash chat on iOS is free: nothing to announce.
  const chat = await call('chat', undefined, 'deepseek-flash', 'phone-chat');
  assert.equal(chat.status, 200); await chat.text(); await Promise.all(tasks);
  assert.deepEqual(events.published, []);

  // Metered work (Desktop and web) settles Credits: each announced once, after settling.
  for (const [mode, feature, model, tag] of [['work', 'tocode', 'deepseek-flash', 'desktop-work'], ['work', undefined, 'deepseek-flash', 'web-work']]) {
    const response = await call(mode, feature, model, tag);
    assert.equal(response.status, 200); await response.text();
    while (tasks.length) await Promise.all(tasks.splice(0));
  }
  assert.deepEqual(events.published, [
    { userId: 1, event: { type: 'quota-changed' } },
    { userId: 1, event: { type: 'quota-changed' } },
  ]);
  const settled = sqlite.prepare("SELECT COUNT(*) AS n FROM usage_log WHERE user_id=1 AND status='settled'").get().n;
  assert.equal(settled, 2);
});

test('using a reset card announces the new Credits to the account', async t => {
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  sql.exec('CREATE TABLE users(id INTEGER PRIMARY KEY); INSERT INTO users VALUES(1);');
  for (const file of ['0003_subscriptions.sql', '0004_quota_resets.sql', '0017_app_store_subscriptions.sql', '0019_subscription_promotions.sql', '0006_new_user_reset_cards.sql', '0007_remove_new_user_reset_cards.sql'])
    sql.exec(readFileSync(new URL('../migrations/' + file, import.meta.url), 'utf8'));
  sql.exec(`INSERT INTO user_subscription VALUES(1,'pro',${Date.now() + 86400000},1000000000,3200000000,0,0)`);
  const card = 'a'.repeat(32);
  sql.prepare('INSERT INTO quota_reset_cards(id,user_id,operation_id,issued_at,expires_at) VALUES(?,?,?,?,?)').run(card, 1, 'fixture', Date.now(), Date.now() + 86400000);
  const db = { prepare(query) { const q = sql.prepare(query); return { bind(...args) { return { run: () => ({ meta: { changes: q.run(...args).changes } }), first: () => q.get(...args) || null, all: () => ({ results: q.all(...args) }) }; } }; } };
  const events = accountEvents(), tasks = [];
  const response = await handleUserQuota(new Request('https://test/quota/cards/use', { method: 'POST', body: JSON.stringify({ cardId: card }) }),
    { DB: db, ACCOUNT_EVENTS: events.binding }, { id: 1 }, { waitUntil: p => tasks.push(p) });
  assert.equal(response.status, 200);
  await Promise.all(tasks);
  assert.deepEqual(events.published, [{ userId: 1, event: { type: 'quota-changed' } }]);
  // A refused card announces nothing.
  const again = await handleUserQuota(new Request('https://test/quota/cards/use', { method: 'POST', body: JSON.stringify({ cardId: card }) }),
    { DB: db, ACCOUNT_EVENTS: events.binding }, { id: 1 }, { waitUntil: p => tasks.push(p) });
  assert.equal(again.status, 409);
  assert.equal(events.published.length, 1);
});
