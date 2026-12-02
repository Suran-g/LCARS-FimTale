#!/usr/bin/env node
/**
 * Build the GitHub Pages production artifact from an explicit allowlist.
 *
 * The site has no application build step. This script only copies the files
 * that production pages actually load; tests, fixtures, documentation, legacy
 * pages, repository configuration and unlinked LCARS theme examples are never
 * considered. Nothing from the user's local browser storage is involved.
 *
 * Usage: node scripts/prepare-pages.mjs <output-dir>
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Every file published to GitHub Pages. Keep this list explicit: adding a file
 * to the repository must never publish it by accident.
 *
 * Excluded on purpose:
 *   - tests/, legacy/, docs/, scripts/, .github/, .superpowers/
 *   - fixtures, screenshots, test results and contract tooling
 *   - package.json, package-lock.json, playwright.config.mjs, README and repo
 *     configuration
 *   - unused LCARS theme example pages/stylesheets/audio (those sources were
 *     removed from the repository; keep them out of the artifact if reintroduced)
 */
/**
 * Known GitHub Pages project path. GitHub serves 404.html for missing paths at
 * any depth, so its local links must be absolute. Change this value (and the
 * copy in 404.html plus tests/browser/not-found.spec.mjs) when moving to a
 * custom domain or a user/root Pages site, where the base becomes '/'.
 */
export const PROJECT_BASE_PATH = '/LCARS-FimTale/';

export const PRODUCTION_FILES = Object.freeze([
	'index.html',
	'classic-standard.html',
	'novel-reader.html',
	'api-config.html',
	'apikey-login.html',
	'about.html',
	'404.html',
	'.nojekyll',
	'assets/OFL-Antonio.txt',
	'assets/classic.css',
	'assets/Antonio-Regular.woff',
	'assets/Antonio-Bold.woff',
	'assets/lcars.js',
	'assets/lcars-ui.js',
	'assets/lcars-responsive.js',
	'assets/novel-security.js',
	'assets/novel-store.js',
	'assets/novel-api.js',
	'assets/novel-router.js',
	'assets/novel-ui.js',
	'assets/novel-progress.js',
	'assets/novel-reader.js',
	'assets/page-home.js',
	'assets/page-api-config.js',
	'assets/beep1.mp3',
	'assets/beep2.mp3',
	'assets/beep3.mp3'
]);

function isInside(parent, child) {
	return child === parent || child.startsWith(parent + path.sep);
}

function prepareOutputDirectory(outputDir, root) {
	const resolved = path.resolve(outputDir);

	if (resolved === root) {
		throw new Error('Refusing to use the repository root as the artifact output directory.');
	}
	if (isInside(resolved, root)) {
		throw new Error(`Refusing to use an ancestor of the repository as the artifact output directory: ${resolved}`);
	}
	const gitDir = path.join(root, '.git');
	if (isInside(gitDir, resolved)) {
		throw new Error('Refusing to write the artifact inside .git.');
	}

	if (fs.existsSync(resolved)) {
		const stat = fs.lstatSync(resolved);
		if (!stat.isDirectory()) {
			throw new Error(`Artifact output path exists and is not a directory: ${resolved}`);
		}
		if (fs.readdirSync(resolved).length > 0) {
			const tempRoot = path.resolve(os.tmpdir());
			const allowed = path.basename(resolved) === '.pages-dist' ||
				(resolved !== tempRoot && isInside(tempRoot, resolved));
			if (!allowed) {
				throw new Error(
					`Refusing to delete a non-empty directory that is not a temporary build directory: ${resolved}. ` +
					'Use .pages-dist or a directory under the OS temp directory.'
				);
			}
		}
		fs.rmSync(resolved, { recursive: true, force: true });
	}

	fs.mkdirSync(resolved, { recursive: true });
	return resolved;
}

/**
 * Copy the explicit allowlist into outputDir.
 * @param {string} outputDir
 * @param {{root?: string}=} options
 * @returns {{outputDir: string, files: string[]}}
 */
export function preparePages(outputDir, options = {}) {
	const root = path.resolve(options.root || ROOT);
	if (!outputDir) {
		throw new Error('An output directory is required: node scripts/prepare-pages.mjs <output-dir>');
	}
	const resolved = prepareOutputDirectory(outputDir, root);
	const files = [];

	for (const relative of PRODUCTION_FILES) {
		const source = path.join(root, relative);
		if (!fs.existsSync(source) || !fs.statSync(source).isFile()) {
			throw new Error(`Allowlisted production file is missing: ${relative}`);
		}
		const destination = path.join(resolved, relative);
		fs.mkdirSync(path.dirname(destination), { recursive: true });
		fs.copyFileSync(source, destination);
		files.push(relative);
	}

	return { outputDir: resolved, files };
}

function isMainModule() {
	return Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
}

if (isMainModule()) {
	const outputDir = process.argv[2];
	if (!outputDir) {
		console.error('Usage: node scripts/prepare-pages.mjs <output-dir>');
		process.exit(2);
	}
	try {
		const result = preparePages(outputDir);
		console.log(`Prepared ${result.files.length} production files in ${path.relative(process.cwd(), result.outputDir) || '.'}`);
	} catch (error) {
		console.error(`Artifact preparation failed: ${error.message}`);
		process.exit(1);
	}
}
