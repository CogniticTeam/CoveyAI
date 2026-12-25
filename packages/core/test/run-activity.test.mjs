// 运行中的任务列表：桌面端据此阻止 / 释放系统睡眠。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activeRuns, onRunActivity, setRunActivity } from '../src/asapi/run-activity.js';

test('开始 / 结束各通知一次，重复标记不通知', () => {
  const seen = [];
  const off = onRunActivity(ids => seen.push(ids));
  try {
    setRunActivity('chat:a', true);
    setRunActivity('chat:a', true);
    setRunActivity('chat:b', true);
    setRunActivity('chat:a', false);
    setRunActivity('chat:a', false);
    setRunActivity('chat:b', false);
    assert.deepEqual(seen, [['chat:a'], ['chat:a', 'chat:b'], ['chat:b'], []]);
    assert.deepEqual(activeRuns(), []);
  } finally { off(); }
});

test('监听者出错不影响任务', () => {
  const off = onRunActivity(() => { throw new Error('boom'); });
  try {
    assert.doesNotThrow(() => setRunActivity('chat:x', true));
    setRunActivity('chat:x', false);
  } finally { off(); }
});
