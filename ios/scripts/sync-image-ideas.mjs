// Writes the image page's own ideas for the iOS app from Desktop's list, so that both show the same ones in the same
// order. Run after a change to packages/desktop/frontend/src/lib/images/ideas.ts; `--check` only compares.
// The pictures are not copied: the app takes them from Desktop's folder (see Covey.xcodeproj, image-ideas).
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { IDEAS, ORDER } from '../../packages/desktop/frontend/src/lib/images/ideas.ts';

export const target = new URL('../Covey/Resources/ImageIdeas.json', import.meta.url);
export const expected = () => JSON.stringify({ order: ORDER, ideas: IDEAS.map(({ id, category, aspectRatio, title, prompt }) => ({ id, category, aspectRatio, title, prompt })) }, null, '\t') + '\n';

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	if (!process.argv.includes('--check')) writeFileSync(target, expected());
	else if (readFileSync(target, 'utf8') !== expected()) { console.error('ios/Covey/Resources/ImageIdeas.json is behind ideas.ts: run node ios/scripts/sync-image-ideas.mjs'); process.exit(1); }
}
