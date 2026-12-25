// Loads a frontend TypeScript module in Node for unit tests: transpiles it (and
// any '@/…' or relative .ts imports it has) into a temp folder, pointing plain
// .js imports at the real files. Type-only imports are dropped by TypeScript.
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const src = join(root, 'packages/desktop/frontend/src');
const require = createRequire(join(root, 'packages/desktop/frontend/package.json'));
const ts = require('typescript');
const out = mkdtempSync(join(tmpdir(), 'covey-ts-'));
const done = new Map();

function resolveSpecifier(specifier, from) {
	const base = specifier.startsWith('@/') ? join(src, specifier.slice(2)) : resolve(dirname(from), specifier);
	for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts')]) {
		if (existsSync(candidate) && !candidate.endsWith('/')) {
			try { if (readFileSync(candidate)) return candidate; } catch { /* directory */ }
		}
	}
	return null;
}

function build(file) {
	if (done.has(file)) return done.get(file);
	const target = join(out, relative(root, file)).replace(/\.tsx?$/, '.mjs');
	done.set(file, target);
	const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } });
	// Vite constants: the app is served from the root.
	const code = outputText.replaceAll('import.meta.env.BASE_URL', '"/"').replace(/(from\s+|import\s*\(\s*|import\s+)(['"])([^'"]+)\2/g, (match, lead, quote, specifier) => {
		if (!specifier.startsWith('.') && !specifier.startsWith('@/')) return match;
		const path = resolveSpecifier(specifier, file);
		if (!path) return match;
		const url = /\.tsx?$/.test(path) ? pathToFileURL(build(path)).href : pathToFileURL(path).href;
		return `${lead}${quote}${url}${quote}`;
	});
	mkdirSync(dirname(target), { recursive: true });
	writeFileSync(target, code);
	return target;
}

/** Imports `path` (absolute, or relative to the repository root). */
export function loadTs(path) {
	const file = path.startsWith('/') ? path : join(root, path);
	return import(pathToFileURL(build(file)).href);
}
