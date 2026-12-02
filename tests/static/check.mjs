#!/usr/bin/env node
/**
 * Static inspection of the production Pages artifact.
 *
 * This is not a browser test. It verifies that the artifact prepared for
 * deployment contains exactly the allowlisted production files, that every
 * local link resolves, that active pages contain no inline scripts or event
 * handlers, that the static LCARS attribution is present, that the Antonio OFL
 * text is complete, and that no obvious credential or test-tooling content was
 * copied into the publishable tree.
 *
 * Usage: node tests/static/check.mjs <artifact-dir>
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PRODUCTION_FILES, PROJECT_BASE_PATH } from '../../scripts/prepare-pages.mjs';

export const REQUIRED_FILES = PRODUCTION_FILES;
export const FORBIDDEN_ENTRIES = Object.freeze([
	'legacy',
	'tests',
	'docs',
	'scripts',
	'.github',
	'.superpowers',
	'node_modules',
	'test-results',
	'playwright-report',
	'blob-report',
	'package.json',
	'package-lock.json',
	'playwright.config.mjs',
	'README.md',
	'.gitignore',
	'.gitattributes',
	'classic-ultra.html',
	'lower-decks.html',
	'lower-decks-padd.html',
	'nemesis-blue-standard.html',
	'nemesis-blue-ultra.html',
	'assets/lower-decks.css',
	'assets/lower-decks-padd.css',
	'assets/nemesis-blue.css',
	'assets/beep4.mp3'
]);

const HTML_FILES = REQUIRED_FILES.filter((file) => file.endsWith('.html'));
const TEXT_EXTENSIONS = new Set(['.html', '.css', '.js', '.mjs', '.json', '.txt']);
const OFL_TOKENS = Object.freeze([
	'Copyright 2013 The Antonio Project Authors',
	'SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007',
	'PREAMBLE',
	'DEFINITIONS',
	'PERMISSION & CONDITIONS',
	'TERMINATION',
	'DISCLAIMER',
	'OTHER DEALINGS IN THE FONT SOFTWARE.'
]);
const CREDENTIAL_PATTERNS = Object.freeze([
	{ label: 'API credential assignment', pattern: /(?:APIKey|APIPass|apiKey|apiPass)\s*[:=]\s*['"][0-9a-f]{8,12}['"]/ },
	{ label: 'known fixture APIKey', pattern: /\b0123abcd\b/i },
	{ label: 'known fixture APIPass', pattern: /\b012345abcdef\b/i },
	{ label: 'GitHub token', pattern: /\bghp_[A-Za-z0-9]{20,}\b/ },
	{ label: 'GitHub fine-grained token', pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
	{ label: 'AWS access key', pattern: /\bAKIA[0-9A-Z]{16}\b/ },
	{ label: 'private key block', pattern: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ }
]);

function walkFiles(root) {
	const files = [];
	function visit(directory, prefix) {
		for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
			const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
			const absolute = path.join(directory, entry.name);
			if (entry.isDirectory()) {
				visit(absolute, relative);
			} else {
				files.push(relative);
			}
		}
	}
	visit(root, '');
	return files;
}

function readText(file) {
	return fs.readFileSync(file, 'utf8');
}

function isExternalReference(value) {
	const lower = value.toLowerCase();
	return lower.startsWith('http://') || lower.startsWith('https://') ||
		lower.startsWith('//') || lower.startsWith('mailto:') || lower.startsWith('tel:') ||
		lower.startsWith('data:') || value.startsWith('#');
}

function localTargetExists(artifactRoot, fromFile, reference) {
	let clean = reference.trim();
	if (!clean || clean.startsWith('?')) { return true; }
	clean = clean.split('#')[0].split('?')[0];
	if (!clean) { return true; }
	try {
		clean = decodeURIComponent(clean);
	} catch {
		return false;
	}
	const usesProjectBase = clean.startsWith(PROJECT_BASE_PATH);
	const projectRelative = usesProjectBase
		? clean.slice(PROJECT_BASE_PATH.length)
		: clean;
	const base = usesProjectBase
		? path.join(artifactRoot, projectRelative)
		: (clean.startsWith('/')
			? path.join(artifactRoot, clean.replace(/^\/+/, ''))
			: path.resolve(path.dirname(path.join(artifactRoot, fromFile)), clean));
	const relative = path.relative(artifactRoot, base);
	if (relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative)) {
		return false;
	}
	try {
		return fs.statSync(base).isFile();
	} catch {
		return false;
	}
}

function checkHtml(artifactRoot, relative, source, errors) {
	const fail = (message) => errors.push(`${relative}: ${message}`);

	if (!/<!doctype html>/i.test(source)) { fail('missing <!doctype html>'); }
	if (!/<html\b[^>]*\blang\s*=/i.test(source)) { fail('missing html lang attribute'); }
	if (!/<meta\b[^>]*\bcharset\s*=/i.test(source)) { fail('missing charset meta'); }
	if (!/<title>\s*[^<]+\s*<\/title>/i.test(source)) { fail('missing non-empty <title>'); }

	const csp = source.match(/<meta\b[^>]*http-equiv\s*=\s*["']Content-Security-Policy["'][^>]*>/i);
	if (!csp) {
		fail('missing Content-Security-Policy meta');
	} else if (!/script-src\s+'self'/i.test(csp[0])) {
		fail("CSP script-src must be 'self'");
	}

	if (!/LCARS Inspired Website Template/i.test(source)) { fail('missing LCARS template attribution'); }
	if (!/with modifications/i.test(source)) { fail('missing static "with modifications" attribution'); }
	if (!/www\.thelcars\.com/i.test(source)) { fail('missing link to www.TheLCARS.com'); }

	for (const match of source.matchAll(/<script\b([^>]*)>/gi)) {
		if (!/\bsrc\s*=/i.test(match[1])) {
			fail('inline script is not allowed on an active page');
			break;
		}
	}
	const eventHandler = source.match(/\s(on[a-z]{3,})\s*=/i);
	if (eventHandler) { fail(`inline event handler "${eventHandler[1]}=" is not allowed`); }
	if (/javascript\s*:/i.test(source)) { fail('javascript: URL is not allowed'); }

	for (const match of source.matchAll(/\b(href|src)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
		const attribute = match[1].toLowerCase();
		const reference = match[2] !== undefined ? match[2] : match[3];
		if (isExternalReference(reference)) { continue; }
		if (!localTargetExists(artifactRoot, relative, reference)) {
			fail(`broken internal ${attribute}: ${JSON.stringify(reference)}`);
		}
	}
}

function checkCss(artifactRoot, relative, source, errors) {
	for (const match of source.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"]+))\s*\)/gi)) {
		const reference = (match[1] ?? match[2] ?? match[3] ?? '').trim();
		if (!reference || isExternalReference(reference)) { continue; }
		if (!localTargetExists(artifactRoot, relative, reference)) {
			errors.push(`${relative}: broken CSS url(${JSON.stringify(reference)})`);
		}
	}
}

function checkCredentials(relative, source, errors) {
	for (const { label, pattern } of CREDENTIAL_PATTERNS) {
		if (pattern.test(source)) {
			errors.push(`${relative}: possible credential (${label}) found in published content`);
		}
	}
	if (/\btests\/manual\b/.test(source) || /contract\.html/.test(source)) {
		errors.push(`${relative}: test-tooling reference found in published content`);
	}
}

function checkOfl(artifactRoot, errors) {
	const relative = 'assets/OFL-Antonio.txt';
	const file = path.join(artifactRoot, relative);
	if (!fs.existsSync(file)) { return; }
	const source = readText(file);
	if (source.length < 3500) {
		errors.push(`${relative}: OFL text is truncated (${source.length} bytes)`);
	}
	for (const token of OFL_TOKENS) {
		if (!source.includes(token)) {
			errors.push(`${relative}: OFL text is missing "${token}"`);
		}
	}
}

/**
 * Inspect an artifact directory.
 * @param {string} artifactDir
 * @returns {{ok: boolean, errors: string[], warnings: string[], checkedFiles: number, root: string}}
 */
export function validateArtifact(artifactDir) {
	const root = path.resolve(artifactDir);
	const errors = [];
	const warnings = [];

	if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
		return {
			ok: false,
			errors: [`Artifact directory does not exist or is not a directory: ${root}`],
			warnings,
			checkedFiles: 0,
			root
		};
	}

	for (const relative of REQUIRED_FILES) {
		const file = path.join(root, relative);
		if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
			errors.push(`Missing required production file: ${relative}`);
		}
	}

	for (const relative of FORBIDDEN_ENTRIES) {
		if (fs.existsSync(path.join(root, relative))) {
			errors.push(`Forbidden path present in production artifact: ${relative}`);
		}
	}

	const files = walkFiles(root);
	const allowed = new Set(REQUIRED_FILES);
	for (const relative of files) {
		if (!allowed.has(relative)) {
			errors.push(`Unexpected file in production artifact: ${relative}`);
		}
	}

	for (const relative of HTML_FILES) {
		const file = path.join(root, relative);
		if (fs.existsSync(file) && fs.statSync(file).isFile()) {
			checkHtml(root, relative, readText(file), errors);
		}
	}

	for (const relative of REQUIRED_FILES.filter((file) => file.endsWith('.css'))) {
		const file = path.join(root, relative);
		if (fs.existsSync(file) && fs.statSync(file).isFile()) {
			checkCss(root, relative, readText(file), errors);
		}
	}

	for (const relative of files) {
		if (!TEXT_EXTENSIONS.has(path.extname(relative).toLowerCase())) { continue; }
		const file = path.join(root, relative);
		if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { continue; }
		checkCredentials(relative, readText(file), errors);
	}

	checkOfl(root, errors);

	if (fs.existsSync(path.join(root, '.nojekyll')) && fs.statSync(path.join(root, '.nojekyll')).size !== 0) {
		warnings.push('.nojekyll is not empty; GitHub Pages ignores its contents but an empty file is conventional.');
	}

	return { ok: errors.length === 0, errors, warnings, checkedFiles: files.length, root };
}

function isMainModule() {
	return Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
}

if (isMainModule()) {
	const artifactDir = process.argv[2];
	if (!artifactDir) {
		console.error('Usage: node tests/static/check.mjs <artifact-dir>');
		process.exit(2);
	}
	const result = validateArtifact(artifactDir);
	for (const warning of result.warnings) { console.warn(`WARN ${warning}`); }
	if (!result.ok) {
		for (const error of result.errors) { console.error(`FAIL ${error}`); }
		console.error(`Static artifact check failed: ${result.errors.length} problem(s) in ${result.root}`);
		process.exit(1);
	}
	console.log(`Static artifact check passed: ${result.checkedFiles} files in ${result.root}`);
}
