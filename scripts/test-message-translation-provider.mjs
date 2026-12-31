// 只把两条固定测试短句发送给 DeepSeek；密钥从标准输入读取，不保存到磁盘。
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { translateAccountMessage } from '../packages/auth-worker/src/message-translation.js';
if (process.env.TORA_TRANSLATION_LIVE_TEST !== '1') throw Error('请显式启用 TORA_TRANSLATION_LIVE_TEST=1');
const input = createInterface({ input: process.stdin, terminal: false });
process.stdout.write('DeepSeek API Key (stdin): ');
const key = await new Promise(resolve => input.once('line', line => { input.close(); resolve(line.trim()); }));
const sqlite = new DatabaseSync(':memory:');
sqlite.exec(`CREATE TABLE account_messages (id TEXT PRIMARY KEY, user_id INTEGER, title TEXT, body TEXT, recalled_at TEXT);
  CREATE TABLE message_translations (message_id TEXT, target_language TEXT, title TEXT, body TEXT, PRIMARY KEY(message_id,target_language));
  CREATE TABLE message_translation_limits (user_id INTEGER PRIMARY KEY, window INTEGER, total INTEGER);
  INSERT INTO account_messages VALUES ('zh',1,'更新通知','请重新打开应用。',NULL), ('en',1,'Update available','Please restart the app.',NULL);`);
const DB = { prepare(sql) { return { bind(...args) { return { first: async () => sqlite.prepare(sql).get(...args) || null, run: async () => ({ meta: sqlite.prepare(sql).run(...args) }) }; } }; } };
for (const [id, targetLanguage] of [['zh', 'en'], ['en', 'zh']]) {
  const result = await translateAccountMessage({ DB, DEEPSEEK_API_KEY: key }, 1, { id, targetLanguage });
  assert.equal(result.status, 200, JSON.stringify(result));
  assert.equal(result.data.translated, true);
  assert.equal(result.data.targetLanguage, targetLanguage);
  console.log(JSON.stringify({ targetLanguage, model: result.data.model, title: result.data.title, body: result.data.body }));
}
sqlite.close();
