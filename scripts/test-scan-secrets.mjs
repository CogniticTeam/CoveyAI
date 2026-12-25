// The secret scanner catches real-shaped keys, skips obvious fixtures and never prints a full value.
// Key-shaped values are generated at run time so this file itself stays clean for the scanner.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { findSecrets, isSecretFile, mask } from './scan-secrets.mjs';

const alnum = n => randomBytes(n * 2).toString('base64').replace(/[^A-Za-z0-9]/g, '').slice(0, n).padEnd(n, 'Q');
const hex = n => randomBytes(n).toString('hex').slice(0, n);

test('real-shaped provider keys are found', () => {
  const samples = {
    'DeepSeek / OpenAI-style key': 'sk-' + hex(32),
    'Resend API key': `re_${alnum(8)}_${alnum(24)}`,
    'Zhipu API key': `${hex(32)}.${alnum(16)}`,
    'AWS access key': 'AKIA' + alnum(16).toUpperCase(),
    'GitHub token': 'ghp_' + alnum(36),
  };
  for (const [rule, value] of Object.entries(samples)) {
    const hits = findSecrets(`const key = "${value}";`);
    assert.equal(hits.length, 1, rule);
    assert.equal(hits[0].rule, rule);
  }
  const pem = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ') + '\n' + randomBytes(64).toString('base64');
  assert.equal(findSecrets(pem)[0]?.rule, 'Private key block');
});

test('test fixtures are not reported', () => {
  for (const text of ['sk-abcdefghijklmnopqrstuvwxyz', "DEEPSEEK_API_KEY: 'official-direct-fixture-key'", 'sk-' + 'x'.repeat(30),
    '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----', 'sk-fixture' + hex(30)]) {
    assert.deepEqual(findSecrets(text), [], text.slice(0, 20));
  }
});

test('secret-only files are refused by name, examples are allowed', () => {
  for (const file of ['packages/auth-worker/.dev.vars', '.env', '.env.production', 'deploy/bindings.json', 'AuthKey_ABCDE12345.p8', 'x/bindings.before-services.json'])
    assert.equal(isSecretFile(file), true, file);
  for (const file of ['.env.example', 'scripts/rotate-binding/README.md', 'src/env.js'])
    assert.equal(isSecretFile(file), false, file);
});

test('masked output never contains the whole value', () => {
  const value = 'sk-' + hex(32);
  const shown = mask(value);
  assert.ok(!shown.includes(value.slice(4, -2)));
  assert.match(shown, /35 chars/);
});
