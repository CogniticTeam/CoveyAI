// The still pictures beside the sign-in form for machines without WebGL 2, drawn by the same code as the live flock.
// Needs a graphics card. Usage: node scripts/login/render-fallback.mjs
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire, stripTypeScriptTypes } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright-core');
const src = new URL('../../packages/desktop/frontend/src/', import.meta.url), files = {};
for (const name of ['engine', 'shapes', 'palettes']) files[name] = stripTypeScriptTypes(await readFile(new URL(`components/auth/flock/${name}.ts`, src), 'utf8'), { mode: 'transform' }).replace(/from '\.\/(\w+)'/g, "from './$1.js'");
const html = `<!doctype html><style>body{margin:0}canvas{width:720px;height:880px}</style><canvas></canvas><script type="module">
import { createFlock } from './engine.js';
for (const day of [false, true]) { const canvas = document.createElement('canvas'); document.body.append(canvas); const flock = createFlock(canvas, 8000, false); flock.day = day; flock.pose({ at: 0, path: ['rise'], zoom: 1.12, colours: ['blue', 'blue', 0] }); for (let i = 0; i < 90; i++) flock.frame(1 + i * 33); (window.made ??= []).push(canvas.toDataURL('image/webp', .72)); }
document.body.dataset.ready = '';</script>`;
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', args: ['--no-sandbox', '--enable-gpu', '--use-angle=metal', '--ignore-gpu-blocklist'] });
const page = await browser.newPage();
await page.route('**/*', route => { const script = /(\w+)\.js/.exec(route.request().url())?.[1]; return route.fulfill(script ? { contentType: 'text/javascript', body: files[script] } : { contentType: 'text/html', body: html }); });
await page.goto('http://login.test/'); await page.waitForSelector('[data-ready]', { state: 'attached', timeout: 30000 });
const made = await page.evaluate(() => window.made);
for (const [i, name] of ['night', 'day'].entries()) await writeFile(new URL(`assets/images/sign-in-flock-${name}.webp`, src), Buffer.from(made[i].split(',')[1], 'base64'));
process.exit(0);
