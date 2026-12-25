#!/usr/bin/env node
// Checks the license files inside a packaged Desktop app, not the folder it was packed from.
// Usage: verify-package.mjs <Resources folder of the app>
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

import { root } from './licenses.mjs';

const resources = resolve(process.argv[2] ?? join(root, 'packages/desktop/release/mac-universal/Covey.app/Contents/Resources'));
const read = file => readFileSync(join(resources, file), 'utf8');
const dist = 'desktop/frontend/dist';
const { components, texts } = JSON.parse(read(`${dist}/licenses/third-party.json`));
const plain = read(`${dist}/licenses/THIRD-PARTY-NOTICES.txt`);

for (const item of components) {
	assert.ok(texts[item.text]?.trim(), `${item.name}: empty license text`);
	assert.ok(plain.includes(`${item.name}${item.version ? ` ${item.version}` : ''}\nLicense: ${item.license}\n`), `${item.name}: missing from THIRD-PARTY-NOTICES.txt`);
}
assert.equal(plain.match(/^Source: /gm).length >= components.length, true);
assert.equal(read('licenses/Covey-LICENSE.txt'), readFileSync(join(root, 'LICENSE'), 'utf8'));
assert.equal(read('licenses/NOTICE.txt'), readFileSync(join(root, 'NOTICE'), 'utf8'));
// electron-builder leaves these two next to Covey.exe on Windows.
const mac = existsSync(join(resources, '../Info.plist'));
assert.ok(statSync(mac ? join(resources, 'licenses/LICENSES.chromium.html') : join(resources, '../LICENSES.chromium.html')).size > 1_000_000, 'Chromium notices are missing');
assert.ok(statSync(mac ? join(resources, 'licenses/LICENSE.electron.txt') : join(resources, '../LICENSE.electron.txt')).size > 500, 'Electron license is missing');

// Every npm package that electron-builder put into the archive must be on the list.
const asar = createRequire(join(root, 'node_modules/app-builder-lib/package.json'))('@electron/asar');
const packed = asar.listPackage(join(resources, 'app.asar')).map(path => path.replaceAll('\\', '/'))
	.filter(path => /\/node_modules\/(?:@[^/]+\/)?[^/]+\/package\.json$/.test(path))
	.map(path => JSON.parse(asar.extractFile(join(resources, 'app.asar'), path.slice(1)).toString()))
	.filter(manifest => !manifest.name?.startsWith('@tora/'));
const listed = new Set(components.map(item => `${item.name}@${item.version}`));
for (const manifest of packed) assert.ok(listed.has(`${manifest.name}@${manifest.version}`), `${manifest.name}@${manifest.version} is packed but not listed`);

// The GPL grammars are emptied, whatever their file is called.
const assets = readdirSync(join(resources, dist, 'assets')).filter(name => name.endsWith('.js'));
for (const name of assets) assert.doesNotMatch(readFileSync(join(resources, dist, 'assets', name), 'utf8'), /scopeName\\?["`]:\\?["`](?:source\.(?:ada|nginx|gnuplot|racket))\\?["`]|displayName\\?["`]:\\?["`]Aurora X/, `${name} contains a GPL grammar or theme`);
console.log(`License files verified: ${components.length} components, ${texts.length} texts, ${packed.length} packages in app.asar, ${assets.length} scripts free of GPL grammars.`);
