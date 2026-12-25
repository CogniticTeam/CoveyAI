// Collects the license notices of everything Covey ships that others wrote.
//
// The list comes from what a build really contains: the Vite plugin reads the modules in the output,
// and the desktop shell follows the lockfile from its runtime dependencies. Things no package manager
// knows about (Electron, fonts, icons, copied code) are declared in components.json.
// A package without a license text, or under a license nobody has approved, fails the build.
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const root = resolve(here, '..', '..');
const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
const { components: declared, overrides, shiki } = readJson(join(here, 'components.json'));

const LICENSE_FILE = /^(licen[cs]e|copying|notice|unlicense|copyright|ofl)([-._ ].*)?$/i;
const NOT_TEXT = /\.(c?js|mjs|ts|json|html|map)$/i;
/** Licenses that may ship inside a closed or open Covey. GPL, AGPL, SSPL, BUSL and non-commercial terms are not here on purpose. */
const APPROVED = new Set(['MIT', 'MIT-0', 'ISC', 'Apache-2.0', 'BSD', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'CC0-1.0', 'Unlicense', 'BlueOak-1.0.0', 'Python-2.0', 'MPL-2.0', 'OFL-1.1', 'Zlib', 'WTFPL', 'CC-BY-4.0']);

/** True when an SPDX expression can be satisfied with approved licenses only. */
export function isApproved(expression) {
	const options = String(expression ?? '').replace(/[()]/g, ' ').split(/\s+OR\s+/i);
	return options.some(option => option.trim() && option.split(/\s+AND\s+/i).every(part => APPROVED.has(part.trim())));
}

const normalise = text => text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').replace(/^\n+|\n+$/g, '');

function licenseField(manifest) {
	const value = manifest.license ?? manifest.licenses;
	if (Array.isArray(value)) return value.map(item => item.type ?? item).join(' OR ');
	return typeof value === 'object' && value ? value.type : value;
}

function sourceUrl(manifest) {
	const raw = typeof manifest.repository === 'string' ? manifest.repository : manifest.repository?.url;
	const shorthand = raw && /^(?:github:)?([\w.-]+\/[\w.-]+)$/.exec(raw);
	const url = shorthand ? `https://github.com/${shorthand[1]}` : raw?.replace(/^git\+/, '').replace(/^git@([^:]+):/, 'https://$1/').replace(/^(?:git|ssh):\/\/(?:git@)?/, 'https://').replace(/\.git(?=$|#)/, '');
	return /^https?:\/\//.test(url ?? '') ? url : /^https?:\/\//.test(manifest.homepage ?? '') ? manifest.homepage : `https://www.npmjs.com/package/${manifest.name}`;
}

/** Notice for an installed npm package; `problems` receives what is missing. */
export function packageNotice(directory, problems) {
	const manifest = readJson(join(directory, 'package.json'));
	const override = overrides[manifest.name];
	const license = licenseField(manifest) ?? override?.license;
	const texts = readdirSync(directory, { withFileTypes: true })
		.filter(entry => entry.isFile() && LICENSE_FILE.test(entry.name) && !NOT_TEXT.test(entry.name))
		.map(entry => entry.name).sort()
		.map(name => normalise(readFileSync(join(directory, name), 'utf8'))).filter(Boolean);
	if (!texts.length && override?.file) texts.push(normalise(readFileSync(join(here, 'texts', override.file), 'utf8')));
	const id = `${manifest.name}@${manifest.version}`;
	if (!texts.length) problems.push(`${id}: no license text in the package. Add the original text to scripts/third-party/texts and list it under "overrides".`);
	if (!isApproved(license)) problems.push(`${id}: license "${license ?? 'not stated'}" is not approved for shipping. Replace the package or get a decision before adding it to APPROVED.`);
	return { name: manifest.name, version: manifest.version, license: license ?? 'UNKNOWN', url: sourceUrl(manifest), text: [...new Set(texts)].join('\n\n---\n\n') };
}

/** The package directory a module file belongs to, or null for our own code. */
export function packageDirectory(file) {
	const clean = file.replace(/^\0+/, '').replace(/[?#].*$/, '');
	const marker = `${sep}node_modules${sep}`;
	const at = clean.lastIndexOf(marker);
	if (at < 0) return null;
	const start = at + marker.length;
	const [first, second] = clean.slice(start).split(sep);
	if (first.startsWith('.')) return null;
	const directory = join(clean.slice(0, start), first.startsWith('@') ? join(first, second) : first);
	return existsSync(join(directory, 'package.json')) ? directory : null;
}

/** Finds an installed package the way Node does, starting from `from`. */
export function findPackage(name, from) {
	for (let current = from; ; current = dirname(current)) {
		const candidate = join(current, 'node_modules', name);
		if (existsSync(join(candidate, 'package.json'))) return realpathSync(candidate);
		if (dirname(current) === current) return null;
	}
}

/** Installed directories of every runtime dependency reachable from a package.json. */
export function runtimeDependencies(manifestPath, problems = []) {
	const found = new Set();
	const visit = (manifest, from) => {
		for (const name of Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies })) {
			const directory = findPackage(name, from);
			if (!directory) {
				if (!manifest.optionalDependencies?.[name]) problems.push(`${name}: runtime dependency is not installed.`);
				continue;
			}
			if (found.has(directory)) continue;
			found.add(directory);
			visit(readJson(join(directory, 'package.json')), directory);
		}
	};
	visit(readJson(manifestPath), dirname(manifestPath));
	return [...found];
}

/** Declared components for one product: "desktop", "web", "site" or "ios". */
export function declaredNotices(target, problems) {
	const versions = {};
	// "package.json#name" reads the exact version pinned there: electron-builder ships that one, whatever is installed.
	const versionOf = name => {
		const [manifest, pinned] = name.split('#');
		if (pinned) return versions[name] ??= readJson(join(root, manifest)).devDependencies[pinned];
		const directory = findPackage(name, root);
		if (!directory) { problems.push(`${name}: not installed.`); return undefined; }
		return versions[name] ??= readJson(join(directory, 'package.json')).version;
	};
	return declared.filter(item => item.targets.includes(target)).map(item => {
		const version = item.versionFrom ? versionOf(item.versionFrom) : item.version;
		const text = [...(item.note ? [item.note.join('\n').replaceAll('{version}', version ?? '')] : []), ...item.files.map(file => {
			const path = join(root, file);
			const content = existsSync(path) ? normalise(readFileSync(path, 'utf8')) : '';
			if (!content) problems.push(`${item.name}: license text ${file} is missing or empty.`);
			return content;
		})].join('\n\n---\n\n');
		return { name: item.name, version: item.hideVersion ? undefined : version, license: item.license, url: item.url.replaceAll('{version}', version ?? ''), text };
	});
}

const shikiFile = file => /node_modules[\\/](@shikijs[\\/](?:langs|themes))[\\/]dist[\\/]([^\\/]+)\.mjs$/.exec(file.replace(/[?#].*$/, ''));
const shikiPart = match => ({ package: match[1].replace('\\', '/'), name: match[2] });

/** Grammars and themes under licenses that must not ship. They are emptied, so that language shows as plain text. */
export function isExcludedFromBuild(file) {
	const match = shikiFile(file);
	if (!match) return false;
	const part = shikiPart(match);
	return shiki[part.package].excluded.includes(part.name);
}

/** One notice for the grammars and one for the themes, holding the license of every bundled file. */
export function shikiNotices(files, problems) {
	const shipped = {};
	for (const file of files) {
		const match = shikiFile(file);
		if (!match || isExcludedFromBuild(file)) continue;
		const part = shikiPart(match);
		(shipped[part.package] ??= new Set()).add(part.name);
	}
	return Object.entries(shipped).map(([name, names]) => {
		const { title, url, notice, extra } = shiki[name];
		const directory = packageDirectory(files.find(file => shikiFile(file)?.[1].replace('\\', '/') === name));
		const { version } = readJson(join(directory, 'package.json'));
		if (version !== shiki.version) problems.push(`${name}@${version}: the grammar notices were taken for ${shiki.version}. Replace the NOTICE files in scripts/third-party/texts, review them for copyleft licenses, then update "shiki" in components.json.`);
		const source = readFileSync(join(here, 'texts', notice), 'utf8').replace(/\r\n?/g, '\n');
		const blocks = source.split(/^=+\n(?=Files: )/m).slice(1).map(block => {
			const [head, ...body] = block.split(/^-{20,}\n/m);
			const field = key => new RegExp(`^${key}: +(.*)$`, 'm').exec(head)?.[1].trim() ?? '';
			return { names: field('Files').split(',').map(item => item.trim().replace(/\.json$/, '')), license: field('SPDX'), source: field('License'), text: normalise(body.join('')) };
		});
		const byText = new Map();
		for (const block of [...blocks, ...extra.map(item => ({ ...item, text: item.file ? normalise(readFileSync(join(here, 'texts', item.file), 'utf8')) : item.text }))]) {
			const used = block.names.filter(item => names.has(item));
			if (!used.length) continue;
			if (/GPL|GNU|SSPL|BUSL|\bNC\b/i.test(block.license) || /^\s*GNU (?:AFFERO |LESSER )?GENERAL PUBLIC LICENSE/i.test(block.text)) problems.push(`${name}: ${used.join(', ')} is under ${block.license}. Add it to "excluded" in components.json.`);
			if (!block.text) problems.push(`${name}: no license text for ${used.join(', ')}.`);
			for (const item of used) names.delete(item);
			const group = byText.get(block.text) ?? { names: [], sources: new Set() };
			group.names.push(...used);
			group.sources.add(block.source);
			byText.set(block.text, group);
		}
		if (names.size) problems.push(`${name}: no license on record for ${[...names].join(', ')}. Look it up upstream and add it to "extra" in components.json.`);
		const text = [...byText].map(([license, group]) => `${group.names.sort().join(', ')}\n${[...group.sources].join('\n')}\n\n${license}`).join('\n\n---\n\n');
		return { name: title, license: 'MIT and others', url, text };
	});
}

/** Sorted, without duplicates. Covey itself stays first. */
export function mergeNotices(notices) {
	const unique = new Map(notices.map(item => [`${item.name}@${item.version ?? ''}`, item]));
	return [...unique.values()].sort((a, b) => (b.name === 'Covey') - (a.name === 'Covey') || a.name.replace(/^@/, '').localeCompare(b.name.replace(/^@/, ''), 'en') || String(a.version).localeCompare(String(b.version), 'en', { numeric: true }));
}

/** Compact form for the in-app list: identical texts are stored once. */
export function toCatalog(notices) {
	const texts = [];
	const index = new Map();
	const components = notices.map(({ text, ...item }) => {
		if (!index.has(text)) { index.set(text, texts.length); texts.push(text); }
		return { ...item, text: index.get(text) };
	});
	return { components, texts };
}

export function toPlainText(notices) {
	const rule = '='.repeat(78);
	return `Covey includes the third-party software listed below. Each entry keeps its original license text.\n\n${notices.map(item => `${rule}\n${item.name}${item.version ? ` ${item.version}` : ''}\nLicense: ${item.license}\nSource: ${item.url}\n${rule}\n\n${item.text}\n`).join('\n')}`;
}

/** Stops the build on a gap; COVEY_LICENSES=warn (used by `npm start`) only prints it. */
export function reportProblems(problems) {
	if (!problems.length) return;
	const message = `Third-party licenses are incomplete:\n${[...new Set(problems)].map(line => `  - ${line}`).join('\n')}`;
	if (process.env.COVEY_LICENSES !== 'warn') throw new Error(message);
	console.warn(message);
}

/**
 * Vite plugin: writes licenses/third-party.json and licenses/THIRD-PARTY-NOTICES.txt next to the build.
 * @param {{target: string, packages?: string[], manifests?: string[], directory?: string}} options
 *   packages: shipped but copied outside the module graph; manifests: package.json files whose runtime dependencies ship too;
 *   directory: where in the output the two files go.
 */
export function thirdPartyLicenses({ target, packages = [], manifests = [], directory = 'licenses' }) {
	let base = root;
	const stylePackages = new Set();
	return {
		name: 'covey-third-party-licenses',
		apply: 'build',
		enforce: 'pre',
		configResolved(config) { base = config.root; },
		load: {
			filter: { id: /@shikijs[\\/](?:langs|themes)[\\/]dist[\\/]/ },
			handler(id) { return isExcludedFromBuild(id) ? 'export default [];' : undefined; },
		},
		// Tailwind inlines imported style sheets before the bundler sees them, so read the imports from the source.
		transform: {
			filter: { id: /\.css(\?.*)?$/ },
			handler(_code, id) {
				const file = id.replace(/[?#].*$/, '');
				if (!existsSync(file)) return;
				for (const [, target] of readFileSync(file, 'utf8').matchAll(/@(?:import|plugin)\s+(?:url\()?['"]([^'"./][^'"]*)['"]/g)) {
					const directory = findPackage(target.split('/').slice(0, target.startsWith('@') ? 2 : 1).join('/'), dirname(file));
					if (directory) stylePackages.add(directory);
				}
			},
		},
		generateBundle(_options, bundle) {
			const problems = [];
			const directories = new Set(stylePackages);
			const files = [];
			const add = file => { const found = packageDirectory(file); if (found) directories.add(found); };
			for (const output of Object.values(bundle)) {
				if (output.type === 'chunk') { for (const [id, module] of Object.entries(output.modules)) if (module.renderedLength > 0) { files.push(id); add(id); } }
				else for (const file of output.originalFileNames ?? []) add(resolve(base, file));
			}
			// Vite and Rolldown add their own small runtime helpers to every build.
			for (const name of ['vite', 'rolldown', ...packages]) {
				const found = findPackage(name, base);
				if (found) directories.add(found); else problems.push(`${name}: listed as shipped but not installed.`);
			}
			for (const manifest of manifests) for (const found of runtimeDependencies(manifest, problems)) directories.add(found);
			const notices = mergeNotices([...declaredNotices(target, problems), ...shikiNotices(files, problems), ...[...directories].map(found => packageNotice(found, problems))]);
			reportProblems(problems);
			this.emitFile({ type: 'asset', fileName: `${directory}/third-party.json`, source: JSON.stringify(toCatalog(notices)) });
			this.emitFile({ type: 'asset', fileName: `${directory}/THIRD-PARTY-NOTICES.txt`, source: toPlainText(notices) });
		},
	};
}
