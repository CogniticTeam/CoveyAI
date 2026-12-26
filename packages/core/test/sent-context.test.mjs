import test from 'node:test';
import assert from 'node:assert/strict';
import { earlierSentContext, forgetSentContext } from '../src/harness/sent-context.js';

const ask = content => ({ role: 'user', content });
const answer = content => ({ role: 'assistant', content });
const texts = map => [...map.values()];

test('earlier requests get back exactly what they were sent with, equal ones included', () => {
  const one = ask('继续'), two = ask('继续'), three = ask('换个话题');
  assert.equal(earlierSentContext('a', [one], one, 'ctx1').size, 0);
  assert.deepEqual(texts(earlierSentContext('a', [one, answer('x'), two], two, 'ctx2')), ['ctx1']);
  // The next run reads the conversation from disk, so the objects are new.
  const again = structuredClone([one, answer('x'), two, answer('y')]);
  const earlier = earlierSentContext('a', [...again, three], three, 'ctx3');
  assert.deepEqual([earlier.get(again[0]), earlier.get(again[2])], ['ctx1', 'ctx2']);
  assert.equal(earlierSentContext('b', [one, two], two, 'other').size, 0, 'another conversation has its own');
});

test('a deleted or changed memory is not repeated; a new one changes nothing', () => {
  const one = ask('1'), two = ask('2'), three = ask('3'), four = ask('4');
  const blue = { id: 'm1', content: 'likes blue' }, tea = { id: 'm2', content: 'likes tea' };
  earlierSentContext('m', [one], one, 'blue', { memories: [blue] });
  assert.equal(earlierSentContext('m', [one, two], two, 'blue tea', { memories: [blue, tea] }).size, 1);
  assert.equal(earlierSentContext('m', [one, two, three], three, 'tea', { memories: [tea] }).size, 0);
  assert.deepEqual(texts(earlierSentContext('m', [one, two, three, four], four, '', { memories: [tea] })), ['tea']);
  assert.equal(earlierSentContext('m', [one, two, three, four, ask('5')], four, '', { memories: [{ ...tea, content: 'likes coffee' }] }).size, 0);
});

test('too much, too old, or a compacted conversation starts over', () => {
  const messages = Array.from({ length: 4 }, (_, i) => ask(String(i)));
  const send = (i, options) => earlierSentContext('c', messages.slice(0, i + 1), messages[i], 'x'.repeat(10), options).size;
  send(0); assert.equal(send(1, { maxChars: 15 }), 1);
  assert.equal(send(2, { maxChars: 15 }), 0);
  assert.equal(send(3, { maxChars: 15 }), 1, 'only the newest was kept');
  assert.equal(send(3, { now: Date.now() + 2 * 3600_000 }), 0);
  send(0); forgetSentContext('c'); assert.equal(send(1), 0);
});
