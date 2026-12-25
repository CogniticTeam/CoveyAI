// The Theme page (custom wallpaper and custom font) and the model council were removed. Preferences saved by older
// versions must be cleared before the first paint and never applied, since no setting can turn them off.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../packages/desktop/frontend/public/theme-boot.js', import.meta.url), 'utf8');

function boot(saved) {
  const storage = new Map(Object.entries(saved)), vars = new Map(), dataset = {};
  const context = {
    localStorage: { getItem: key => storage.get(key) ?? null, removeItem: key => storage.delete(key) },
    document: { documentElement: { classList: { toggle() {} }, dataset, style: { setProperty: (key, value) => vars.set(key, value), removeProperty: key => vars.delete(key) } } },
    window: { matchMedia: () => ({ matches: false, addEventListener() {} }), addEventListener() {} },
  };
  vm.runInNewContext(source, context);
  return { storage, vars, dataset };
}

test('saved wallpaper, font and council preferences are cleared and not applied', () => {
  const ui = boot({
    'tora.background': 'custom',
    'tora.background.custom': 'data:image/jpeg;base64,AAAA',
    'tora.theme.font': 'Example Font',
    'covey:council:draft:v1': '{"picked":["a","b"]}',
    'tora.theme': 'dark',
  });
  assert.deepEqual([...ui.storage.keys()], ['tora.theme'], 'only the light/dark choice remains');
  assert.equal(ui.vars.has('--app-custom-wallpaper'), false);
  assert.equal(ui.vars.has('--tora-ui-font'), false);
  assert.equal(ui.dataset.appBackground, undefined);
});

test('boot still works when storage is unavailable', () => {
  const context = {
    localStorage: { getItem() { throw Error('denied'); }, removeItem() { throw Error('denied'); } },
    document: { documentElement: { classList: { toggle() {} }, dataset: {}, style: { setProperty() {}, removeProperty() {} } } },
    window: { matchMedia: () => ({ matches: false, addEventListener() {} }), addEventListener() {} },
  };
  assert.doesNotThrow(() => vm.runInNewContext(source, context));
});
