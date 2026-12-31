import assert from 'node:assert/strict';
import test from 'node:test';
import { approveCoveyRegion, DEFAULT_TORA_SERVICE, detectCoveyCountry, TORA_REGIONS } from '../packages/desktop/regional-service.js';

function startup(countries, answers, state = {}) {
  const pages = [];
  const saved = [];
  const service = approveCoveyRegion({
    detect: async () => countries.shift(),
    state,
    save: next => saved.push({ ...next }),
    prompt: async page => {
      pages.push(page);
      assert.ok(answers.length, `Unexpected page: ${page}`);
      return answers.shift();
    },
  });
  return { service, pages, saved, state };
}

test('mainland startup asks for no agreement about sending data abroad', async () => {
  const first = startup(['CN'], [0]);
  assert.deepEqual(await first.service, { edition: 'china', origin: TORA_REGIONS.china });
  assert.deepEqual(first.pages, ['cloudflareNotice']);
  assert.deepEqual(first.saved, []);

  // An answer from an earlier version is a record: it is neither used nor lost.
  const former = startup(['CN'], [1], { acceptedMainlandTransfer: true });
  await former.service;
  assert.deepEqual(former.state, { acceptedMainlandTransfer: true, hideCloudflareNotice: true });
  const silent = startup(['CN'], [], former.state);
  assert.equal((await silent.service).origin, TORA_REGIONS.china);
  assert.deepEqual(silent.pages, []);
});

test('the global agreement is asked once outside the mainland and Singapore', async () => {
  const singapore = startup(['SG'], []);
  assert.equal((await singapore.service).origin, DEFAULT_TORA_SERVICE);
  const overseas = startup(['US'], [0]);
  assert.equal((await overseas.service).origin, DEFAULT_TORA_SERVICE);
  assert.deepEqual(overseas.pages, ['globalTransfer']);
  await startup(['HK'], [], overseas.state).service;
  // Someone who first opened Covey in the mainland is asked after leaving it.
  const travelled = startup(['JP'], [0], { hideCloudflareNotice: true });
  await travelled.service;
  assert.deepEqual(travelled.pages, ['globalTransfer']);
});

test('rejecting the agreement leaves it unaccepted and blocks access', async () => {
  const refused = startup(['US'], [1]);
  assert.equal(await refused.service, null);
  assert.deepEqual(refused.state, {});
  assert.deepEqual(refused.saved, []);
});

test('unknown location offers a retry or exit without entering the app', async () => {
  const retry = startup([null, 'SG'], [0]);
  assert.equal((await retry.service).origin, DEFAULT_TORA_SERVICE);
  assert.deepEqual(retry.pages, ['unverified']);
  const quit = startup([null], [1]);
  assert.equal(await quit.service, null);
  assert.deepEqual(quit.saved, []);
});

test('region probe falls back to the China endpoint without account credentials', async () => {
  const country = await detectCoveyCountry(async (url, options) => {
    assert.equal(options.credentials, 'omit');
    if (url === TORA_REGIONS.china + '/geo') return Response.json({ country: 'CN', regionalRouting: false });
    return Response.json({ country: 'ZZ' });
  });
  assert.equal(country, 'CN');
});
