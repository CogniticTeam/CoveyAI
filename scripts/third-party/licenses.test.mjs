import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { declaredNotices, isApproved, isExcludedFromBuild, mergeNotices, packageDirectory, packageNotice, reportProblems, root, runtimeDependencies, toCatalog, toPlainText } from './licenses.mjs';

const scratch = mkdtempSync(join(tmpdir(), 'covey-licenses-'));
process.on('exit', () => rmSync(scratch, { recursive: true, force: true }));
function fakePackage(name, manifest, files = {}) {
	const directory = join(scratch, 'node_modules', name);
	mkdirSync(directory, { recursive: true });
	writeFileSync(join(directory, 'package.json'), JSON.stringify({ name, version: '1.0.0', ...manifest }));
	for (const [file, text] of Object.entries(files)) writeFileSync(join(directory, file), text);
	return directory;
}

test('only licenses that allow closed distribution are approved', () => {
	for (const ok of ['MIT', 'ISC', '(MPL-2.0 OR Apache-2.0)', 'GPL-3.0 OR MIT', 'Apache-2.0 AND MIT']) assert.equal(isApproved(ok), true, ok);
	for (const bad of ['GPL-3.0', 'AGPL-3.0-only', 'SSPL-1.0', 'BUSL-1.1', 'CC-BY-NC-4.0', 'MIT AND GPL-2.0', 'UNLICENSED', '', undefined]) assert.equal(isApproved(bad), false, String(bad));
});

test('a package keeps its license and NOTICE text', () => {
	const problems = [];
	const notice = packageNotice(fakePackage('good', { license: 'Apache-2.0', repository: 'git+https://github.com/a/b.git' }, { LICENSE: 'Apache text\r\n', NOTICE: 'Made by A', 'license.js': 'code' }), problems);
	assert.deepEqual(problems, []);
	assert.equal(notice.text, 'Apache text\n\n---\n\nMade by A');
	assert.equal(notice.url, 'https://github.com/a/b');
});

test('missing text, missing license and copyleft all stop the build', () => {
	const problems = [];
	packageNotice(fakePackage('no-text', { license: 'MIT' }), problems);
	packageNotice(fakePackage('no-license', {}, { LICENSE: 'text' }), problems);
	packageNotice(fakePackage('copyleft', { license: 'GPL-3.0' }, { LICENSE: 'text' }), problems);
	assert.equal(problems.length, 3);
	assert.match(problems[0], /no-text.*no license text/);
	assert.match(problems[1], /no-license.*not stated/);
	assert.match(problems[2], /copyleft.*GPL-3\.0/);
	assert.throws(() => reportProblems(problems), /incomplete/);
});

test('modules map to their package, also when nested or virtual', () => {
	const directory = fakePackage('@scope/name', { license: 'MIT' });
	assert.equal(packageDirectory(`${join(directory, 'dist', 'a.js')}?used`), directory);
	assert.equal(packageDirectory(`\0${join(directory, 'a.js')}`), directory);
	assert.equal(packageDirectory('/repo/src/a.js'), null);
});

test('GPL grammars never reach a build', () => {
	const file = name => `/x/node_modules/@shikijs/langs/dist/${name}.mjs`;
	for (const name of ['ada', 'gnuplot', 'nginx', 'racket']) assert.equal(isExcludedFromBuild(file(name)), true, name);
	assert.equal(isExcludedFromBuild('/x/node_modules/@shikijs/themes/dist/aurora-x.mjs'), true);
	assert.equal(isExcludedFromBuild(file('typescript')), false);
});

test('every declared component has its text, and the shell packages are complete', () => {
	const problems = [];
	for (const target of ['desktop', 'web', 'site', 'ios']) {
		const notices = declaredNotices(target, problems);
		assert.ok(notices.length, target);
		for (const notice of notices) { assert.ok(notice.text.length > 100, notice.name); assert.doesNotMatch(notice.text + notice.url, /\{version\}/, notice.name); }
	}
	const shell = runtimeDependencies(join(root, 'packages/desktop/package.json'), problems).map(directory => packageNotice(directory, problems));
	assert.deepEqual(problems, []);
	assert.ok(shell.some(item => item.name === 'electron-updater'));
});

test('Covey comes first and identical texts are stored once', () => {
	const item = (name, text) => ({ name, version: '1', license: 'MIT', url: 'https://example.com', text });
	const notices = mergeNotices([item('b', 'same'), item('Covey', 'agpl'), item('@a/a', 'same'), item('b', 'same')]);
	assert.deepEqual(notices.map(notice => notice.name), ['Covey', '@a/a', 'b']);
	assert.equal(toCatalog(notices).texts.length, 2);
	assert.match(toPlainText(notices), /b 1\nLicense: MIT/);
});
