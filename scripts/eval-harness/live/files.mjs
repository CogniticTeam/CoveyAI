// File helpers shared by the live tasks.
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';

export const put = (cwd, files, mode) => { for (const [path, text] of Object.entries(files)) { const full = join(cwd, path); mkdirSync(dirname(full), { recursive: true }); writeFileSync(full, text); if (mode) chmodSync(full, mode); } };
export const get = (cwd, path) => { try { return readFileSync(join(cwd, path), 'utf8'); } catch { return null; } };
export const json = (cwd, path) => { try { return JSON.parse(get(cwd, path)); } catch { return null; } };
export const node = (cwd, code) => { try { return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code], { cwd, encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'] })); } catch { return null; } };
export const tests = cwd => { try { execFileSync(process.execPath, ['--test'], { cwd, stdio: 'ignore', timeout: 20000, env: { ...process.env, NODE_TEST_CONTEXT: undefined } }); return true; } catch { return false; } };
export const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
