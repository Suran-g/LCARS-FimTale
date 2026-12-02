import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PRODUCTION_FILES, PROJECT_BASE_PATH, preparePages } from '../../scripts/prepare-pages.mjs';
import { REQUIRED_FILES, validateArtifact } from '../static/check.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CI_WORKFLOW = path.join(ROOT, '.github/workflows/ci.yml');
const PAGES_WORKFLOW = path.join(ROOT, '.github/workflows/pages.yml');

function tempRoot() {
	return fs.mkdtempSync(path.join(os.tmpdir(), 'lcars-artifact-'));
}

function buildArtifact() {
	const output = path.join(tempRoot(), 'dist');
	preparePages(output);
	return output;
}

function cloneArtifact() {
	const source = buildArtifact();
	const target = path.join(tempRoot(), 'dist');
	fs.cpSync(source, target, { recursive: true });
	return target;
}

function errorsFor(result) {
	return result.errors.join('\n');
}

function actionUses(source) {
	return [...source.matchAll(/^\s*uses:\s*([^\s#]+)(?:\s*#.*)?$/gm)].map((match) => match[1]);
}

test('the allowlist is explicit and excludes source-only or example-only files', () => {
	const expected = [
		'index.html', 'classic-standard.html', 'novel-reader.html', 'api-config.html',
		'apikey-login.html', 'about.html', '404.html', '.nojekyll',
		'assets/OFL-Antonio.txt', 'assets/classic.css',
		'assets/Antonio-Regular.woff', 'assets/Antonio-Bold.woff',
		'assets/lcars.js', 'assets/lcars-ui.js', 'assets/lcars-responsive.js',
		'assets/novel-security.js', 'assets/novel-store.js', 'assets/novel-api.js',
		'assets/novel-router.js', 'assets/novel-ui.js', 'assets/novel-progress.js',
		'assets/novel-reader.js', 'assets/page-home.js', 'assets/page-api-config.js',
		'assets/beep1.mp3', 'assets/beep2.mp3', 'assets/beep3.mp3'
	];
	assert.deepEqual([...PRODUCTION_FILES].sort(), expected.sort());
	assert.deepEqual([...REQUIRED_FILES].sort(), expected.sort());
	for (const forbidden of [
		'classic-ultra.html', 'lower-decks.html', 'lower-decks-padd.html',
		'nemesis-blue-standard.html', 'nemesis-blue-ultra.html',
		'assets/lower-decks.css', 'assets/lower-decks-padd.css',
		'assets/nemesis-blue.css', 'assets/beep4.mp3',
		'package.json', 'package-lock.json', 'playwright.config.mjs', 'README.md'
	]) {
		assert.equal(PRODUCTION_FILES.includes(forbidden), false, `${forbidden} must not be published`);
	}
});

test('preparePages refuses the repository root and its ancestors', () => {
	assert.throws(() => preparePages(ROOT), /Refusing/);
	assert.throws(() => preparePages(path.dirname(ROOT)), /Refusing/);
});

test('preparePages writes only the allowlist and produces a valid artifact', () => {
	const output = buildArtifact();
	for (const relative of PRODUCTION_FILES) {
		assert.equal(fs.statSync(path.join(output, relative)).isFile(), true, `${relative} should exist`);
	}
	for (const excluded of [
		'legacy', 'tests', 'docs', 'scripts', '.github', '.superpowers', 'node_modules',
		'test-results', 'classic-ultra.html', 'lower-decks.html', 'lower-decks-padd.html',
		'nemesis-blue-standard.html', 'nemesis-blue-ultra.html', 'package.json',
		'package-lock.json', 'playwright.config.mjs', 'README.md'
	]) {
		assert.equal(fs.existsSync(path.join(output, excluded)), false, `${excluded} must not be copied`);
	}
	const result = validateArtifact(output);
	assert.equal(result.ok, true, errorsFor(result));
	assert.equal(result.checkedFiles, PRODUCTION_FILES.length);
});

test('an empty directory fails with the missing production files named', () => {
	const empty = tempRoot();
	const result = validateArtifact(empty);
	assert.equal(result.ok, false);
	const text = errorsFor(result);
	for (const required of ['index.html', '404.html', '.nojekyll', 'assets/OFL-Antonio.txt', 'assets/classic.css']) {
		assert.match(text, new RegExp(required.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `missing ${required} should be reported`);
	}
});

test('validator rejects unexpected and forbidden production content', () => {
	const output = cloneArtifact();
	fs.mkdirSync(path.join(output, 'tests/manual'), { recursive: true });
	fs.writeFileSync(path.join(output, 'tests/manual/contract.html'), '<!doctype html><title>x</title>');
	fs.writeFileSync(path.join(output, 'classic-ultra.html'), '<!doctype html><title>x</title>');
	const result = validateArtifact(output);
	assert.equal(result.ok, false);
	const text = errorsFor(result);
	assert.match(text, /tests\/manual\/contract\.html/);
	assert.match(text, /classic-ultra\.html/);
	assert.match(text, /unexpected/i);
});

test('validator rejects inline scripts, event handlers and javascript: URLs', () => {
	const output = cloneArtifact();
	const page = path.join(output, '404.html');
	fs.writeFileSync(page, fs.readFileSync(page, 'utf8')
		.replace('</body>', '<script>alert(1)</script><a href="javascript:alert(1)" onclick="x()">x</a></body>'));
	const result = validateArtifact(output);
	assert.equal(result.ok, false);
	const text = errorsFor(result);
	assert.match(text, /inline script/i);
	assert.match(text, /event handler/i);
	assert.match(text, /javascript:/i);
});

test('validator rejects a page without the static LCARS attribution', () => {
	const output = cloneArtifact();
	const page = path.join(output, 'about.html');
	fs.writeFileSync(page, fs.readFileSync(page, 'utf8').replace(/with modifications/gi, ''));
	const result = validateArtifact(output);
	assert.equal(result.ok, false);
	assert.match(errorsFor(result), /attribution/i);
});

test('validator rejects a broken internal link', () => {
	const output = cloneArtifact();
	const page = path.join(output, '404.html');
	fs.writeFileSync(page, fs.readFileSync(page, 'utf8')
		.replace('classic-standard.html', 'missing-production-page.html'));
	const result = validateArtifact(output);
	assert.equal(result.ok, false);
	assert.match(errorsFor(result), /missing-production-page\.html/);
});

test('validator rejects fixture credentials in the artifact', () => {
	const output = cloneArtifact();
	fs.appendFileSync(path.join(output, 'assets/novel-api.js'), '\nvar fixtureApiKey = "0123abcd";\n');
	const result = validateArtifact(output);
	assert.equal(result.ok, false);
	assert.match(errorsFor(result), /credential/i);
});

test('validator requires the complete Antonio OFL text', () => {
	const output = cloneArtifact();
	fs.writeFileSync(path.join(output, 'assets/OFL-Antonio.txt'), 'SIL OPEN FONT LICENSE Version 1.1\n');
	const result = validateArtifact(output);
	assert.equal(result.ok, false);
	assert.match(errorsFor(result), /OFL/i);
});

test('404.html is static, styled and linked back into the site via the project base', () => {
	const source = fs.readFileSync(path.join(ROOT, '404.html'), 'utf8');
	assert.equal(PROJECT_BASE_PATH, '/LCARS-FimTale/');
	assert.match(source, new RegExp(PROJECT_BASE_PATH.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + 'assets/classic\.css'));
	assert.match(source, new RegExp(PROJECT_BASE_PATH + 'classic-standard\.html'));
	assert.match(source, new RegExp(PROJECT_BASE_PATH + 'novel-reader\.html'));
	assert.match(source, new RegExp(PROJECT_BASE_PATH + 'api-config\.html'));
	assert.doesNotMatch(source, /(?:href|src)="(?:assets\/|\.\.?\/)/, '404 local references must not be relative');
	assert.match(source, /www\.TheLCARS\.com/i);
	assert.match(source, /with modifications/i);
	assert.match(source, /Content-Security-Policy/);
	assert.doesNotMatch(source, /<script\b/i);
	assert.doesNotMatch(source, /\son[a-z]+\s*=/i);
	assert.equal(fs.existsSync(path.join(ROOT, '.nojekyll')), true);
});

test('CI workflow runs unit, static and browser tests without secrets', () => {
	const source = fs.readFileSync(CI_WORKFLOW, 'utf8');
	assert.match(source, /^name:/m);
	assert.match(source, /pull_request:/);
	assert.match(source, /push:/);
	assert.match(source, /npm run test:unit/);
	assert.match(source, /npm run test:static/);
	assert.match(source, /npm run test:browser/);
	assert.match(source, /contents: read/);
	assert.doesNotMatch(source, /secrets\./);
	assert.doesNotMatch(source, /write-all/);
	assert.match(source, /playwright install[^\n]*chromium[^\n]*firefox[^\n]*webkit/);
	const uses = actionUses(source);
	assert.ok(uses.length >= 2, 'CI must use pinned actions');
	for (const use of uses) {
		assert.match(use, /@[0-9a-f]{40}$/, `${use} must be pinned to a full commit SHA`);
	}
});

test('Pages workflow only deploys private main and keeps permissions minimal', () => {
	const source = fs.readFileSync(PAGES_WORKFLOW, 'utf8');
	assert.match(source, /branches:\s*\[\s*main\s*\]/);
	assert.match(source, /repository\.private\s*==\s*'?true'?/);
	assert.match(source, /concurrency:/);
	assert.match(source, /group:\s*github-pages/);
	assert.match(source, /contents:\s*read/);
	assert.match(source, /include-hidden-files:\s*true/);
	assert.match(source, /actions\/upload-pages-artifact@[0-9a-f]{40}/);
	assert.match(source, /actions\/deploy-pages@[0-9a-f]{40}/);
	assert.match(source, /deployment skipped/i);
	assert.match(source, /No public fallback/i);
	assert.doesNotMatch(source, /secrets\./);
	assert.doesNotMatch(source, /write-all/);

	const uncommented = source.split('\n').filter((line) => !line.trim().startsWith('#')).join('\n');
	const topLevel = uncommented.slice(0, uncommented.indexOf('\njobs:'));
	assert.match(topLevel, /permissions:\n  contents: read/);
	assert.doesNotMatch(topLevel, /pages:\s*write|id-token:\s*write/);

	assert.equal((uncommented.match(/pages:\s*write/g) || []).length, 1, 'pages: write belongs only to the deploy job');
	assert.equal((uncommented.match(/id-token:\s*write/g) || []).length, 1, 'id-token: write belongs only to the deploy job');
	const deployIndex = uncommented.indexOf('\n  deploy:');
	assert.ok(deployIndex > 0, 'deploy job must exist');
	const deployBlock = uncommented.slice(deployIndex);
	assert.match(deployBlock, /pages:\s*write/);
	assert.match(deployBlock, /id-token:\s*write/);
	assert.match(deployBlock, /contents:\s*read/);

	const uses = actionUses(source);
	assert.ok(uses.length >= 2, 'Pages workflow must use pinned actions');
	for (const use of uses) {
		assert.match(use, /@[0-9a-f]{40}$/, `${use} must be pinned to a full commit SHA`);
	}
});
