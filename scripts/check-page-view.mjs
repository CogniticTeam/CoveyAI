// electron scripts/check-page-view.mjs — draws test pages with the app's real renderer. No window is ever shown, the
// process cannot come to the front, and it ends by itself.
import { app, BrowserWindow, session } from 'electron';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPageRenderer } from '../packages/desktop/page-view.js';

const folder = mkdtempSync(join(tmpdir(), 'covey-page-view-'));
app.setPath('userData', folder);
app.commandLine.appendSwitch('use-mock-keychain');
app.setActivationPolicy?.('prohibited');
setTimeout(() => { console.error('too long'); app.exit(2); }, 25_000);
app.on('window-all-closed', () => {});
let shown = 0; app.on('browser-window-focus', () => shown++);
const PAGE = `<!doctype html><title>测试页</title><body style="margin:0;background:#0a7"><h1>你好</h1><button onclick="document.title='点过了';document.body.style.background='#c30'">按</button><div style="width:700px;height:20px"></div>
<script>console.error('页面自己的报错');fetch('http://127.0.0.1:'+SECRET+'/secret').then(()=>{window.leak=1}).catch(()=>{});window.open('https://example.com');setTimeout(()=>{undefinedThing()},50);alert('x')</script>`;
app.whenReady().then(async () => { // no top-level await: Electron is only ready once this file has loaded
let touched = 0;
const secret = createServer((_q, s) => { touched++; s.end('secret'); }); await new Promise(done => secret.listen(0, '127.0.0.1', done));
const site = createServer((_q, s) => { s.setHeader('content-type', 'text/html; charset=utf-8'); s.end(PAGE.replace('SECRET', secret.address().port)); }); await new Promise(done => site.listen(0, '127.0.0.1', done));
const render = createPageRenderer({ BrowserWindow, session }), url = `http://127.0.0.1:${site.address().port}/`;
const [wide, phone] = await Promise.all([render({ url, width: 1280, height: 800, run: '' }), render({ url, width: 390, height: 844, run: "document.querySelector('button').click(); return {title: document.title, leak: window.leak ?? 0}" })]);
const failed = await render({ url: 'http://127.0.0.1:1/', width: 390, height: 844, run: '' }).then(() => 'no error', error => error.message);
const stuck = await render({ url, width: 390, height: 844, run: 'await new Promise(() => {})' });
for (const [name, page] of Object.entries({ wide, phone })) if (process.argv.at(-1).startsWith('/')) writeFileSync(join(process.argv.at(-1), `page-view-${name}.jpg`), Buffer.from(page.image.data_url.split(',')[1], 'base64'));
const say = ({ image, ...rest }) => ({ ...rest, image: image?.data_url.length });
console.log(JSON.stringify({ wide: say(wide), phone: say(phone), failed, stuck: stuck.errors.at(-1), otherServiceTouched: touched, windowsLeft: BrowserWindow.getAllWindows().length, focused: shown }, null, 1));
app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
