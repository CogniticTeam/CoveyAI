import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const requireFrontend = createRequire(new URL('../packages/desktop/frontend/package.json', import.meta.url));
const ts = requireFrontend('typescript');
const helper = readFileSync(new URL('../packages/desktop/frontend/src/lib/updateDownload.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(helper, { compilerOptions: { module: ts.ModuleKind.ESNext } }).outputText;
const { formatDownloadSpeed, formatRemainingTime } = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'));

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

test('下载提示显示已下载和总大小', async () => {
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
