/**
 * novel-store.js — credential storage, migration and unified auth state
 * =====================================================================
 * Part of the LCARS-FimTale project.
 *
 * Policy:
 *   - New credentials are saved to sessionStorage by default, so they survive
 *     a reload of the current tab but are not shared with new tabs.
 *   - localStorage is used only when the caller explicitly passes
 *     `{remember: true}`; the UI states the persistence/XSS trade-off.
 *   - Older releases stored credentials in localStorage unconditionally.
 *     migrateLegacyCredentials() moves such a pair into sessionStorage and
 *     deletes the old values, and also deletes any legacy custom endpoint.
 *   - If the browser refuses storage, the pair is held in one bounded
 *     in-memory slot and saveCredentials() reports `persistence: 'memory'`
 *     together with problems. It never reports a failed write as persistent.
 *   - Authentication is a five-state machine. A stored key alone is never
 *     'verified': only an explicit test or a successful API response can set
 *     that state, and a credential change resets it to 'saved'.
 *   - The fixed production endpoint is https://fimtale.com/api/v1. There is no
 *     custom endpoint setting.
 *
 * Public API:
 *   getCredentials() -> {apiKey, apiPass, persistence}
 *   saveCredentials(key, pass, {remember}) -> {ok, persistence, problems}
 *   clearCredentials() -> {ok, problems}
 *   migrateLegacyCredentials() -> {migrated, legacyRemoved, endpointRemoved, problems}
 *   getCredentialRevision() -> string   non-secret revision of the current pair
 *   getAuthState() / getAuthDetail() / setAuthState(state, detail)
 *   subscribe(listener) -> unsubscribe
 *   getAuthMode() / setAuthMode('post'|'get')
 */
(function (root) {
	'use strict';

	var STORAGE_KEYS = {
		apiKey: 'lcars_novel_api_key',
		apiPass: 'lcars_novel_api_pass',
		endpoint: 'lcars_novel_api_endpoint',
		remember: 'lcars_novel_api_remember',
		authState: 'lcars_novel_auth_state',
		authMode: 'lcars_novel_auth_mode'
	};

	var FIXED_ENDPOINT = 'https://fimtale.com/api/v1';
	var API_KEY_PATTERN = /^[0-9a-f]{8}$/;
	var API_PASS_PATTERN = /^[0-9a-f]{12}$/;
	var AUTH_STATES = ['unconfigured', 'saved', 'validating', 'verified', 'failed'];
	var PERSISTENCE_VALUES = ['session', 'local', 'memory', 'none'];
	var AUTH_MODES = ['post', 'get'];

	/* ------------------------------------------------------------------ *
	 * Storage access — every call is guarded; failures become false/null.
	 * ------------------------------------------------------------------ */

	function getStorage(kind) {
		try {
			return kind === 'local' ? root.localStorage : root.sessionStorage;
		} catch (e) {
			return null;
		}
	}

	function storageGet(kind, key) {
		try {
			var storage = getStorage(kind);
			return storage ? storage.getItem(key) : null;
		} catch (e) {
			return null;
		}
	}

	function storageSet(kind, key, value) {
		try {
			var storage = getStorage(kind);
			if (!storage) { return false; }
			storage.setItem(key, value);
			return true;
		} catch (e) {
			return false;
		}
	}

	function storageRemove(kind, key) {
		try {
			var storage = getStorage(kind);
			if (!storage) { return false; }
			storage.removeItem(key);
			return true;
		} catch (e) {
			return false;
		}
	}

	function readPair(kind) {
		var apiKey = storageGet(kind, STORAGE_KEYS.apiKey);
		var apiPass = storageGet(kind, STORAGE_KEYS.apiPass);
		if (apiKey === null && apiPass === null) { return null; }
		return { apiKey: apiKey === null ? '' : apiKey, apiPass: apiPass === null ? '' : apiPass };
	}

	/**
	 * Write a credential pair, rolling back a partial write.
	 * @returns {{ok: boolean, rolledBack: boolean}} rolledBack is false when a
	 *   half-written pair could NOT be removed; callers must report that.
	 */
	function writePair(kind, pair) {
		var okKey = storageSet(kind, STORAGE_KEYS.apiKey, pair.apiKey);
		var okPass = storageSet(kind, STORAGE_KEYS.apiPass, pair.apiPass);
		if (okKey && okPass) { return { ok: true, rolledBack: true }; }
		// Never leave half a credential pair behind.
		var rolledBack = removePair(kind);
		return { ok: false, rolledBack: rolledBack };
	}

	function removePair(kind) {
		var okKey = storageRemove(kind, STORAGE_KEYS.apiKey);
		var okPass = storageRemove(kind, STORAGE_KEYS.apiPass);
		return okKey && okPass;
	}

	/* ------------------------------------------------------------------ *
	 * Shapes
	 * ------------------------------------------------------------------ */

	function normalisePair(apiKey, apiPass) {
		return {
			apiKey: String(apiKey === null || apiKey === undefined ? '' : apiKey).trim().toLowerCase(),
			apiPass: String(apiPass === null || apiPass === undefined ? '' : apiPass).trim().toLowerCase()
		};
	}

	function lookLikePair(pair) {
		return Boolean(pair) &&
			API_KEY_PATTERN.test(String(pair.apiKey || '')) &&
			API_PASS_PATTERN.test(String(pair.apiPass || ''));
	}

	function validatePair(pair) {
		var problems = [];
		if (!pair.apiKey) { problems.push('APIKey 不能为空'); }
		else if (!API_KEY_PATTERN.test(pair.apiKey)) {
			problems.push('APIKey 应为 8 位小写十六进制字符（0-9a-f）');
		}
		if (!pair.apiPass) { problems.push('APIPass 不能为空'); }
		else if (!API_PASS_PATTERN.test(pair.apiPass)) {
			problems.push('APIPass 应为 12 位小写十六进制字符（0-9a-f）');
		}
		return problems;
	}

	/* ------------------------------------------------------------------ *
	 * Runtime state
	 * ------------------------------------------------------------------ */

	// One bounded slot each: a credential pair and one state record. There is
	// no unbounded cache of secrets.
	var memoryCredentials = null;
	var memoryAuthRecord = null;
	var memoryMode = null;

	var currentState = 'unconfigured';
	var currentFingerprint = '';
	var currentDetail = null;
	var listeners = [];

	/**
	 * 64-bit non-cryptographic fingerprint, used only to bind a verification
	 * record to the exact credential pair. Two independent 32-bit FNV-1a
	 * passes; the storage record never contains the plaintext key or pass.
	 */
	function fnv1a(text, seed) {
		var hash = seed >>> 0;
		for (var i = 0; i < text.length; i++) {
			hash ^= text.charCodeAt(i);
			hash = Math.imul(hash, 16777619);
		}
		return (hash >>> 0).toString(16);
	}

	function fingerprint(pair) {
		var material = pair.apiKey + '\u0000' + pair.apiPass;
		var first = ('00000000' + fnv1a(material, 2166136261)).slice(-8);
		var second = ('00000000' + fnv1a(material, 2166136261 ^ 0x9e3779b9)).slice(-8);
		return first + second;
	}

	function currentPair() {
		if (memoryCredentials && lookLikePair(memoryCredentials)) { return memoryCredentials; }
		var sessionPair = readPair('session');
		if (lookLikePair(sessionPair)) { return sessionPair; }
		var localPair = readPair('local');
		if (lookLikePair(localPair)) { return localPair; }
		return null;
	}

	function currentPersistence() {
		if (memoryCredentials && lookLikePair(memoryCredentials)) { return 'memory'; }
		if (lookLikePair(readPair('session'))) { return 'session'; }
		if (lookLikePair(readPair('local'))) { return 'local'; }
		return 'none';
	}

	/* ------------------------------------------------------------------ *
	 * Auth-state record (state + fingerprint only; never secrets)
	 * ------------------------------------------------------------------ */

	function readAuthRecord() {
		var raw = storageGet('session', STORAGE_KEYS.authState);
		if (raw) {
			try {
				var record = JSON.parse(raw);
				if (record && AUTH_STATES.indexOf(record.state) !== -1 && typeof record.fingerprint === 'string') {
					return record;
				}
			} catch (e) { /* fall through to the in-memory record */ }
		}
		return memoryAuthRecord;
	}

	function persistAuthRecord() {
		var record = { state: currentState, fingerprint: currentFingerprint };
		memoryAuthRecord = record;
		if (currentState === 'unconfigured') {
			storageRemove('session', STORAGE_KEYS.authState);
			return;
		}
		storageSet('session', STORAGE_KEYS.authState, JSON.stringify(record));
	}

	function clearAuthRecord() {
		memoryAuthRecord = null;
		storageRemove('session', STORAGE_KEYS.authState);
	}

	function emit() {
		listeners.slice().forEach(function (listener) {
			try { listener(currentState, currentDetail); } catch (e) { /* a listener must not break storage */ }
		});
	}

	function stateForPair(pair) {
		if (!pair) { return 'unconfigured'; }
		var record = readAuthRecord();
		var expected = fingerprint(pair);
		if (record && record.fingerprint === expected &&
			record.state !== 'unconfigured' && record.state !== 'validating') {
			return record.state;
		}
		return 'saved';
	}

	/**
	 * Reconcile verification with the credentials currently present.
	 * A credential change (including one made directly through storage)
	 * immediately drops any verified/failed record and returns to 'saved'.
	 */
	function syncStateWithCredentials() {
		var pair = currentPair();
		if (!pair) {
			var changed = currentState !== 'unconfigured' || currentFingerprint !== '';
			currentState = 'unconfigured';
			currentFingerprint = '';
			currentDetail = null;
			clearAuthRecord();
			if (changed) { emit(); }
			return currentState;
		}

		var expected = fingerprint(pair);
		if (expected !== currentFingerprint) {
			currentFingerprint = expected;
			currentState = 'saved';
			currentDetail = null;
			persistAuthRecord();
			emit();
			return currentState;
		}

		var record = readAuthRecord();
		if (currentState !== 'unconfigured' && record && record.fingerprint === expected &&
			record.state !== currentState && record.state !== 'validating') {
			// Another page in this tab changed the shared state.
			currentState = record.state;
			currentDetail = null;
			emit();
		}
		return currentState;
	}

	function initialState() {
		var pair = currentPair();
		if (!pair) {
			currentState = 'unconfigured';
			currentFingerprint = '';
			clearAuthRecord();
			return;
		}
		currentFingerprint = fingerprint(pair);
		currentState = stateForPair(pair);
		persistAuthRecord();
	}

	/* ------------------------------------------------------------------ *
	 * Public: credentials
	 * ------------------------------------------------------------------ */

	function getCredentials() {
		var pair = currentPair();
		if (!pair) {
			return { apiKey: null, apiPass: null, persistence: 'none' };
		}
		return {
			apiKey: pair.apiKey,
			apiPass: pair.apiPass,
			persistence: currentPersistence()
		};
	}

	function saveCredentials(apiKey, apiPass, options) {
		var pair = normalisePair(apiKey, apiPass);
		var problems = validatePair(pair);
		if (problems.length) {
			return { ok: false, persistence: currentPersistence(), problems: problems };
		}

		var remember = Boolean(options && options.remember);
		var warnings = [];
		var persistence;

		function noteRollback(result, where) {
			if (result && !result.ok && !result.rolledBack) {
				warnings.push(where + '写入失败，且无法回滚不完整的凭据对；浏览器存储中可能残留旧值。');
			}
		}

		if (remember) {
			var localWrite = writePair('local', pair);
			var remembered = localWrite.ok && storageSet('local', STORAGE_KEYS.remember, '1');
			if (remembered) {
				if (!removePair('session')) {
					warnings.push('无法从会话存储删除旧凭据；其中的旧值可能仍可被同源脚本读取。');
				}
				memoryCredentials = null;
				persistence = 'local';
			} else {
				if (localWrite.ok) {
					if (!removePair('local')) {
						warnings.push('无法回滚 localStorage 中的凭据写入；旧值可能仍可被读取。');
					}
				} else {
					noteRollback(localWrite, 'localStorage ');
				}
				if (!storageRemove('local', STORAGE_KEYS.remember)) {
					warnings.push('无法删除 localStorage 的“记住密钥”标记。');
				}
				warnings.push('浏览器拒绝了 localStorage 持久保存，本次仅保存到当前标签页会话。');
				var sessionWrite = writePair('session', pair);
				if (sessionWrite.ok) {
					memoryCredentials = null;
					persistence = 'session';
				} else {
					noteRollback(sessionWrite, '会话存储');
					if (!removePair('session')) {
						warnings.push('无法回滚会话存储中的凭据写入；旧值可能仍可被读取。');
					}
					memoryCredentials = pair;
					persistence = 'memory';
					warnings.push('浏览器同时拒绝了会话存储；凭据仅保存在当前页面内存中，刷新或关闭页面后会丢失。');
				}
			}
		} else {
			var storedSession = writePair('session', pair);
			if (storedSession.ok) {
				if (!removePair('local')) {
					warnings.push('无法从 localStorage 删除旧的持久凭据；其中的旧值可能仍可被读取。');
				}
				if (!storageRemove('local', STORAGE_KEYS.remember)) {
					warnings.push('无法删除 localStorage 的“记住密钥”标记。');
				}
				memoryCredentials = null;
				persistence = 'session';
			} else {
				noteRollback(storedSession, '会话存储');
				if (!removePair('session')) {
					warnings.push('无法回滚会话存储中的凭据写入；旧值可能仍可被读取。');
				}
				if (!removePair('local')) {
					warnings.push('无法从 localStorage 删除旧的持久凭据；其中的旧值可能仍可被读取。');
				}
				if (!storageRemove('local', STORAGE_KEYS.remember)) {
					warnings.push('无法删除 localStorage 的“记住密钥”标记。');
				}
				memoryCredentials = pair;
				persistence = 'memory';
				warnings.push('无法写入浏览器存储；凭据仅保存在当前页面内存中，刷新或关闭页面后会丢失。');
			}
		}

		// The endpoint is fixed. Any legacy override is no longer a setting.
		if (!storageRemove('local', STORAGE_KEYS.endpoint) &&
			storageGet('local', STORAGE_KEYS.endpoint) !== null) {
			warnings.push('无法删除 localStorage 中的旧版 API 端点记录。');
		}
		if (!storageRemove('session', STORAGE_KEYS.endpoint) &&
			storageGet('session', STORAGE_KEYS.endpoint) !== null) {
			warnings.push('无法删除会话存储中的旧版 API 端点记录。');
		}

		// Saving is not verification: always return to 'saved'.
		currentFingerprint = fingerprint(pair);
		currentState = 'saved';
		currentDetail = null;
		persistAuthRecord();
		emit();

		return { ok: true, persistence: persistence, problems: warnings };
	}

	function clearCredentials() {
		var problems = [];
		var failed = [];
		if (!removePair('session')) { failed.push('会话存储中的凭据'); }
		if (!removePair('local')) { failed.push('localStorage 中的凭据'); }
		if (!storageRemove('session', STORAGE_KEYS.remember)) { failed.push('会话存储的记住标记'); }
		if (!storageRemove('local', STORAGE_KEYS.remember)) { failed.push('localStorage 的记住标记'); }
		if (!storageRemove('session', STORAGE_KEYS.endpoint)) { failed.push('会话存储的旧端点'); }
		if (!storageRemove('local', STORAGE_KEYS.endpoint)) { failed.push('localStorage 的旧端点'); }
		if (!storageRemove('session', STORAGE_KEYS.authState)) { failed.push('认证状态记录'); }
		if (failed.length) {
			problems.push('无法完全清除浏览器存储（' + failed.join('、') +
				'）；旧值可能仍可读取，请检查隐私模式或站点存储权限后重试，并关闭标签页。');
		}

		memoryCredentials = null;
		memoryAuthRecord = null;
		currentFingerprint = '';
		currentState = 'unconfigured';
		currentDetail = null;
		emit();

		return { ok: problems.length === 0, problems: problems };
	}

	/**
	 * Remove pre-policy localStorage credentials and any custom endpoint.
	 * Idempotent; safe to call on every page initialisation.
	 */
	function migrateLegacyCredentials() {
		var report = { migrated: false, legacyRemoved: true, endpointRemoved: false, problems: [] };
		var remembered = storageGet('local', STORAGE_KEYS.remember) === '1';
		var localPair = readPair('local');
		var sessionPair = readPair('session');

		if (!remembered && localPair) {
			if (lookLikePair(localPair) && !lookLikePair(sessionPair)) {
				var sessionWrite = writePair('session', localPair);
				if (sessionWrite.ok) {
					report.migrated = true;
				} else {
					if (!sessionWrite.rolledBack) {
						report.problems.push('会话存储写入失败且无法回滚；浏览器存储中可能残留不完整的凭据对。');
					}
					memoryCredentials = localPair;
					report.migrated = true;
					report.problems.push('会话存储不可写；旧凭据仅保存在当前页面内存中，刷新或关闭页面后会丢失。');
				}
			}
			// The legacy pair is always removed, whether it was moved, shadowed by
			// a newer session pair, or invalid. Claim deletion only on success.
			if (!removePair('local')) {
				report.legacyRemoved = false;
				report.problems.push('无法删除 localStorage 中的旧凭据；旧值仍可被同源脚本读取。');
			} else if (!lookLikePair(localPair)) {
				report.problems.push('旧版存储中的凭据格式无效，已移除。');
			}
			if (!storageRemove('local', STORAGE_KEYS.remember)) {
				report.legacyRemoved = false;
				report.problems.push('无法删除 localStorage 中的旧版凭据标记。');
			}
		}

		if (storageGet('local', STORAGE_KEYS.endpoint) !== null) {
			if (storageRemove('local', STORAGE_KEYS.endpoint)) {
				report.endpointRemoved = true;
			} else {
				report.problems.push('无法删除 localStorage 中的旧版 API 端点记录。');
			}
		}
		if (storageGet('session', STORAGE_KEYS.endpoint) !== null) {
			if (storageRemove('session', STORAGE_KEYS.endpoint)) {
				report.endpointRemoved = true;
			} else {
				report.problems.push('无法删除会话存储中的旧版 API 端点记录。');
			}
		}

		// Migration can make credentials available where there were none, or move
		// them from local to session; keep the unified state in sync.
		syncStateWithCredentials();
		return report;
	}

	/**
	 * A non-secret revision of the current credential pair. Transport caches use
	 * it to isolate entries per account without ever storing the key or pass in
	 * a cache key or log. Empty when no valid pair is configured.
	 * @returns {string}
	 */
	function getCredentialRevision() {
		var pair = currentPair();
		return pair ? fingerprint(pair) : '';
	}

	/* ------------------------------------------------------------------ *
	 * Public: auth state
	 * ------------------------------------------------------------------ */

	function getAuthState() {
		return syncStateWithCredentials();
	}

	function getAuthDetail() {
		syncStateWithCredentials();
		return currentDetail;
	}

	function setAuthState(state, detail) {
		if (AUTH_STATES.indexOf(state) === -1) {
			return getAuthState();
		}
		syncStateWithCredentials();

		var pair = currentPair();
		if (state === 'unconfigured' && pair) {
			state = 'saved';
		}
		if (state !== 'unconfigured' && !pair) {
			state = 'unconfigured';
			detail = undefined;
		}

		var changed = state !== currentState || detail !== undefined;
		if (!changed) { return currentState; }

		currentState = state;
		if (detail === undefined) {
			currentDetail = null;
		} else {
			currentDetail = detail;
		}
		if (state === 'unconfigured') {
			currentFingerprint = '';
			clearAuthRecord();
		} else {
			currentFingerprint = fingerprint(pair);
			persistAuthRecord();
		}
		emit();
		return currentState;
	}

	function subscribe(listener) {
		if (typeof listener !== 'function') { return function () {}; }
		listeners.push(listener);
		return function () {
			var index = listeners.indexOf(listener);
			if (index !== -1) { listeners.splice(index, 1); }
		};
	}

	/* ------------------------------------------------------------------ *
	 * Public: auth mode preference
	 * ------------------------------------------------------------------ */

	function getAuthMode() {
		var stored = storageGet('local', STORAGE_KEYS.authMode);
		if (stored === 'get' || stored === 'post') { return stored; }
		return memoryMode === 'get' ? 'get' : 'post';
	}

	function setAuthMode(mode) {
		var normalized = String(mode === null || mode === undefined ? '' : mode).trim().toLowerCase();
		if (AUTH_MODES.indexOf(normalized) === -1) { return getAuthMode(); }
		memoryMode = normalized;
		storageSet('local', STORAGE_KEYS.authMode, normalized);
		return normalized;
	}

	initialState();

	root.NovelStore = {
		AUTH_STATES: AUTH_STATES,
		PERSISTENCE_VALUES: PERSISTENCE_VALUES,
		FIXED_ENDPOINT: FIXED_ENDPOINT,
		STORAGE_KEYS: STORAGE_KEYS,
		getCredentials: getCredentials,
		getCredentialRevision: getCredentialRevision,
		saveCredentials: saveCredentials,
		clearCredentials: clearCredentials,
		migrateLegacyCredentials: migrateLegacyCredentials,
		getAuthState: getAuthState,
		getAuthDetail: getAuthDetail,
		setAuthState: setAuthState,
		subscribe: subscribe,
		getAuthMode: getAuthMode,
		setAuthMode: setAuthMode
	};
})(typeof window !== 'undefined' ? window : globalThis);
