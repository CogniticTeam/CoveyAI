#!/usr/bin/env node
// Runs before `npm start`: rebuilds the desktop frontend when its build is
// missing or older than the code it was built from, so a source checkout never
// opens a stale UI. Set COVEY_SKIP_UI_BUILD=1 to skip the check.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const frontend = join(root, 'packages', 'desktop', 'frontend');
const builtIndex = join(frontend, 'dist', 'index.html');

if (process.env.COVEY_SKIP_UI_BUILD === '1') process.exit(0);

/** Newest modification time under `path`, skipping build output and dependencies. */
function newest(path) {
	if (!existsSync(path)) return 0;
	const stat = statSync(path);
	if (!stat.isDirectory()) return stat.mtimeMs;
	let latest = 0;
	for (const entry of readdirSync(path, { withFileTypes: true })) {
		if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) continue;
		latest = Math.max(latest, newest(join(path, entry.name)));
	}
	return latest;
}

// The frontend also imports a few modules from packages/core/src.
const sources = ['src', 'public', 'index.html', 'vite.config.ts', 'package.json', 'tsconfig.json', 'tsconfig.app.json']
	.map(name => join(frontend, name))
	.concat(join(root, 'packages', 'core', 'src'));
const sourceTime = Math.max(...sources.map(newest));
const buildTime = existsSync(builtIndex) ? statSync(builtIndex).mtimeMs : 0;

if (buildTime >= sourceTime) process.exit(0);

const vite = join(frontend, 'node_modules', '.bin', process.platform === 'win32' ? 'vite.cmd' : 'vite');
if (!existsSync(vite)) {
	console.error('[covey] 前端依赖还没安装，无法构建界面。请先运行：npm install --prefix packages/desktop/frontend');
	process.exit(1);
}
console.log(buildTime ? '[covey] 界面代码有更新，正在重新构建前端…' : '[covey] 还没有前端构建，正在构建…');
const started = Date.now();
const result = spawnSync(vite, ['build', '--logLevel', 'warn'], { cwd: frontend, stdio: 'inherit', shell: process.platform === 'win32' });
if (result.status !== 0) {
	console.error('[covey] 前端构建失败，已停止启动，避免打开旧界面。');
	process.exit(result.status ?? 1);
}
console.log(`[covey] 前端已更新（${((Date.now() - started) / 1000).toFixed(1)} 秒）。`);
