import { createUpdateController } from '../packages/desktop/update-controller.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import vm from 'node:vm';

const requireFrontend = createRequire(new URL('../packages/desktop/frontend/package.json', import.meta.url));
const ts = requireFrontend('typescript');
const helper = readFileSync(new URL('../packages/desktop/frontend/src/lib/updateDownload.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(helper, { compilerOptions: { module: ts.ModuleKind.ESNext } }).outputText;
const { downloadMetrics, formatDownloadSpeed, formatRemainingTime } = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'));

test('下载速度与预计时间使用真实剩余字节，缺失或无效数据不制造估计', () => {
  assert.deepEqual(downloadMetrics({ bytesPerSecond: 2_000_000, totalBytes: 200_000_000, transferredBytes: 50_000_000, progressAt: 1000 }, 1000), { speed: 2_000_000, seconds: 75 });
  for (const progress of [{}, { bytesPerSecond: 0 }, { bytesPerSecond: NaN }, { bytesPerSecond: -1 },
    { bytesPerSecond: 10, totalBytes: 0, transferredBytes: 0 },
    { bytesPerSecond: 10, totalBytes: 100, transferredBytes: 101 },
    { bytesPerSecond: 10, totalBytes: Infinity, transferredBytes: 0 },
    { bytesPerSecond: 10, totalBytes: 100 }]) {
    assert.equal(downloadMetrics(progress, 1000).seconds, null);
  }
  assert.deepEqual(downloadMetrics({ bytesPerSecond: 100, totalBytes: 100, transferredBytes: 100 }, 1000), { speed: 100, seconds: 0 });
});

test('超过五秒没有进度时归零速度，恢复进度后重新估算', () => {
  const progress = { bytesPerSecond: 100, totalBytes: 1000, transferredBytes: 200, progressAt: 1000 };
  assert.equal(downloadMetrics(progress, 5999).seconds, 8);
  assert.deepEqual(downloadMetrics(progress, 6000), { speed: 0, seconds: null });
  assert.deepEqual(downloadMetrics({ ...progress, transferredBytes: 300, progressAt: 7000 }, 7000), { speed: 100, seconds: 7 });
});

test('速度和时长适配秒、分、小时及本地化数字，不显示无穷大', () => {
  assert.equal(formatDownloadSpeed(null, 'zh'), '—');
  assert.equal(formatDownloadSpeed(0, 'en'), '0 B/s');
  assert.equal(formatDownloadSpeed(1_500_000, 'en'), '1.5 MB/s');
  assert.equal(formatDownloadSpeed(1_500_000, 'de'), '1,5 MB/s');
  assert.match(formatRemainingTime(75, 'zh'), /1分钟 15秒/);
  assert.match(formatRemainingTime(3601, 'en'), /1 hr 1 min/);
  for (const language of ['en', 'zh', 'zh-HK', 'ja-Neko', 'zh-Neko', 'lzh', 'ar', 'invalid_locale']) {
    assert.doesNotThrow(() => formatRemainingTime(75, language));
    assert.doesNotMatch(formatDownloadSpeed(2000, language), /NaN|Infinity/);
  }
});

test('主进程进度事件传递下载指标，新版本、重试和完成均清除旧指标', async () => {
  const updater = new EventEmitter();
  updater.checkForUpdates = async () => ({ isUpdateAvailable: true, updateInfo: { version: '1.1.2' } });
  const updates = createUpdateController({ platform: 'darwin', currentVersion: () => '1.1.1', downloadUrl: '', updater, warn() {},
    setTimer: () => 1, clearTimer() {} });
  await updates.check();
  const progress = () => updater.emit('download-progress', { percent: 25, bytesPerSecond: 2_000_000, total: 200_000_000, transferred: 50_000_000 });
  const cleared = status => {
    assert.equal(updates.getState().status, status);
    assert.equal(updates.getState().bytesPerSecond, null);
    assert.equal(updates.getState().progressAt, null);
  };
  updater.emit('update-available', { version: '1.1.2' });
  progress();
  const state = updates.getState();
  assert.equal(state.bytesPerSecond, 2_000_000);
  assert.equal(state.totalBytes, 200_000_000);
  assert.equal(state.transferredBytes, 50_000_000);
  assert.ok(state.progressAt > 0);
  assert.equal(downloadMetrics(state, state.progressAt).seconds, 75);
  updater.emit('error', Error('network')); cleared('error');
  await updates.retry(); cleared('downloading');
  progress(); updater.emit('update-available', { version: '1.1.3' }); cleared('downloading');
  progress(); updater.emit('update-downloaded', { version: '1.1.3' }); cleared('ready');
});

test('更新页显示已下载和总大小', async () => {
  const { formatBytes } = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'));
  assert.equal(formatBytes(null, 'en'), null);
  assert.equal(formatBytes(81_300_000, 'en'), '81.3 MB');
  assert.equal(formatBytes(512, 'zh'), '512 B');
  assert.equal(formatBytes(214_000_000, 'de'), '214 MB');
});

test('更新说明只显示界面语言对应的部分', () => {
  const source = readFileSync(new URL('../packages/desktop/frontend/src/lib/releaseNotes.ts', import.meta.url), 'utf8');
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext } }).outputText;
  const context = vm.createContext({});
  vm.runInContext(js.replace(/^export /gm, ''), context);
  const notes = '[简体中文](#v) · [English](#english)\n\n# Covey Desktop v1.1.4\n\n- 新功能\n\n## English\n\n- New feature';
  assert.equal(context.localizeReleaseNotes(notes, 'zh-CN'), '- 新功能');
  assert.equal(context.localizeReleaseNotes(notes, 'zh-HK'), '- 新功能');
  assert.equal(context.localizeReleaseNotes(notes, 'en'), '- New feature');
  assert.equal(context.localizeReleaseNotes('- only one', 'en'), '- only one');
});
