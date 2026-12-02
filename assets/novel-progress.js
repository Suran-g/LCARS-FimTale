/**
 * novel-progress.js — local reading progress
 * ==========================================
 * Part of the LCARS-FimTale project.
 *
 * Reading progress is personal, non-secret preference data. It never leaves
 * the browser: there is no remote write contract and the reader must not claim
 * cross-device sync. Only the work id, chapter id, a display title, the scroll
 * ratio and an update timestamp are stored.
 *
 * Public API:
 *   NovelProgress.save({mainId, chapterId, title, scrollRatio}) -> {ok, reason?}
 *   NovelProgress.get(mainId)   -> entry|null
 *   NovelProgress.list()        -> Array<entry>  newest first
 *   NovelProgress.remove(mainId) -> boolean
 *   NovelProgress.clear()       -> boolean
 *   NovelProgress.getStorageIssue() -> null|'read'|'write'|'unavailable'
 *
 * Storage: localStorage key `lcars_reading_progress_v1`, at most 50 works.
 * The payload is `{version: 1, entries: [...]}`; a bare array is also read for
 * forward/backward compatibility. Corrupt JSON and invalid entries are ignored
 * instead of breaking the reader, and every storage access is guarded because
 * private modes and blocked site data can make it throw.
 */
(function (root) {
	'use strict';

	var STORAGE_KEY = 'lcars_reading_progress_v1';
	var SCHEMA_VERSION = 1;
	var LIMIT = 50;
	var TITLE_MAX = 300;
	var ID_MAX = 128;
	var CONTROL_CHARS = /[\u0000-\u001F\u007F]/;

	var storageIssue = null;

	function setIssue(kind) {
		storageIssue = kind;
	}

	function getStorageIssue() {
		return storageIssue;
	}

	function storage() {
		try {
			return root.localStorage || null;
		} catch (e) {
			setIssue('unavailable');
			return null;
		}
	}

	/** Normalise a work/chapter id to a bounded non-empty string. */
	function validId(value) {
		if (typeof value === 'number') {
			return isFinite(value) && value > 0 ? String(value) : null;
		}
		if (typeof value !== 'string') { return null; }
		var text = value.trim();
		if (!text || text.length > ID_MAX || CONTROL_CHARS.test(text)) { return null; }
		return text;
	}

	/** Clamp a finite ratio into [0, 1]; non-finite values are invalid. */
	function normaliseRatio(value) {
		var number = typeof value === 'number' ? value : Number(value);
		if (!isFinite(number)) { return null; }
		if (number < 0) { return 0; }
		if (number > 1) { return 1; }
		return number;
	}

	function normaliseTitle(value) {
		if (value === null || value === undefined) { return ''; }
		var text = String(value).replace(CONTROL_CHARS, ' ').trim();
		return text.length > TITLE_MAX ? text.slice(0, TITLE_MAX) : text;
	}

	function normaliseEntry(raw) {
		if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { return null; }
		var mainId = validId(raw.mainId);
		var chapterId = validId(raw.chapterId);
		if (!mainId || !chapterId) { return null; }
		var ratio = normaliseRatio(raw.scrollRatio);
		if (ratio === null) { return null; }
		var updatedAt = raw.updatedAt;
		if (typeof updatedAt !== 'number' || !isFinite(updatedAt)) { return null; }
		return {
			mainId: mainId,
			chapterId: chapterId,
			title: normaliseTitle(raw.title),
			scrollRatio: ratio,
			updatedAt: updatedAt
		};
	}

	/**
	 * Read and validate every entry once. `readable` is false when the browser
	 * refused the read, so a later write cannot silently clobber existing data.
	 */
	function readState() {
		var store = storage();
		if (!store) { return { entries: [], readable: false }; }

		var raw;
		try {
			raw = store.getItem(STORAGE_KEY);
		} catch (e) {
			setIssue('read');
			return { entries: [], readable: false };
		}
		if (raw === null || raw === undefined || raw === '') {
			return { entries: [], readable: true };
		}

		var parsed;
		try {
			parsed = JSON.parse(raw);
		} catch (e) {
			// Corrupt JSON is ignored; the next successful save replaces it.
			return { entries: [], readable: true };
		}

		var source = Array.isArray(parsed)
			? parsed
			: (parsed && Array.isArray(parsed.entries) ? parsed.entries : []);
		var entries = [];
		var seen = Object.create(null);
		for (var i = 0; i < source.length; i++) {
			var entry = normaliseEntry(source[i]);
			if (!entry) { continue; }
			if (seen[entry.mainId]) { continue; }
			seen[entry.mainId] = true;
			entries.push(entry);
		}
		return { entries: entries, readable: true };
	}

	function writeEntries(entries) {
		var store = storage();
		if (!store) {
			setIssue('write');
			return false;
		}
		var payload = JSON.stringify({
			version: SCHEMA_VERSION,
			entries: entries.slice(0, LIMIT)
		});
		try {
			store.setItem(STORAGE_KEY, payload);
			storageIssue = null;
			return true;
		} catch (e) {
			setIssue('write');
			return false;
		}
	}

	function save(input) {
		if (!input || typeof input !== 'object') {
			return { ok: false, reason: 'invalid' };
		}
		var mainId = validId(input.mainId);
		var chapterId = validId(input.chapterId);
		var ratio = normaliseRatio(input.scrollRatio);
		if (!mainId || !chapterId || ratio === null) {
			return { ok: false, reason: 'invalid' };
		}

		var state = readState();
		if (!state.readable) {
			return { ok: false, reason: 'storage' };
		}

		var entry = {
			mainId: mainId,
			chapterId: chapterId,
			title: normaliseTitle(input.title),
			scrollRatio: ratio,
			updatedAt: Date.now()
		};
		var next = [entry];
		for (var i = 0; i < state.entries.length; i++) {
			if (state.entries[i].mainId !== mainId) { next.push(state.entries[i]); }
		}
		next = next.slice(0, LIMIT);

		if (!writeEntries(next)) {
			return { ok: false, reason: 'storage' };
		}
		return { ok: true, entry: entry };
	}

	function get(mainId) {
		var id = validId(mainId);
		if (!id) { return null; }
		var entries = readState().entries;
		for (var i = 0; i < entries.length; i++) {
			if (entries[i].mainId === id) { return entries[i]; }
		}
		return null;
	}

	function list() {
		return readState().entries;
	}

	function remove(mainId) {
		var id = validId(mainId);
		if (!id) { return false; }
		var state = readState();
		if (!state.readable) { return false; }

		var next = [];
		for (var i = 0; i < state.entries.length; i++) {
			if (state.entries[i].mainId !== id) { next.push(state.entries[i]); }
		}
		if (next.length === state.entries.length) { return false; }
		return writeEntries(next);
	}

	function clear() {
		var store = storage();
		if (!store) {
			setIssue('write');
			return false;
		}
		try {
			store.removeItem(STORAGE_KEY);
			storageIssue = null;
			return true;
		} catch (e) {
			setIssue('write');
			return false;
		}
	}

	root.NovelProgress = {
		STORAGE_KEY: STORAGE_KEY,
		LIMIT: LIMIT,
		save: save,
		get: get,
		list: list,
		remove: remove,
		clear: clear,
		getStorageIssue: getStorageIssue
	};
})(typeof window !== 'undefined' ? window : globalThis);
