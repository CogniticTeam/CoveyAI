#!/usr/bin/env node
// Runs before packaging: the Chromium notices are copied from node_modules, so that Electron must be the version being shipped.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { root } from './licenses.mjs';

const pinned = JSON.parse(readFileSync(join(root, 'packages/desktop/package.json'), 'utf8')).devDependencies.electron;
let installed = 'nothing';
try { installed = readFileSync(join(root, 'node_modules/electron/dist/version'), 'utf8').trim(); } catch { /* reported below */ }
if (installed !== pinned) {
	console.error(`Electron ${pinned} is being packaged but ${installed} is installed, so its license notices would not match. Run npm install first.`);
	process.exit(1);
}
