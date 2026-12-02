/**
 * novel-api.js — FimTale API (v1) client
 * ======================================
 * Part of the LCARS-FimTale project (non-commercial fan project).
 *
 * Implemented against the official specification:
 *   FimTale API（第一版）说明文档 — https://fimtale.com/t/18405
 *
 * SPEC NOTES THAT DRIVE THIS FILE'S DESIGN
 * ----------------------------------------
 * 1. An API key is ALWAYS a pair: `APIKey` (8 lowercase hex chars) and `APIPass`
 *    (12 lowercase hex chars). The shape is verified before spending a request.
 * 2. The key pair *is* the identity. `/api/v1` ignores browser site cookies and
 *    the key's account wins, so requests must NOT carry credentials:
 *    `credentials: 'omit'`.
 * 3. Failure is signalled two ways: an HTTP error status (403 for a bad or
 *    missing key) AND a JSON body with `Status: 0` plus `ErrorCode` /
 *    `ErrorMessage`. Both are treated as failure — a 200 with `Status: 0` is
 *    still a failure.
 * 4. `Content-Type: application/json; charset=utf-8` and
 *    `Access-Control-Allow-Origin: *` are sent, so a static host can call the API
 *    directly from the browser.
 * 5. Content bodies (`Content`, `Intro`) are HTML by default; `format=md` asks for
 *    Markdown instead. This client keeps HTML, and the reader sanitises it.
 * 6. List endpoints return `Page` / `TotalPage` for pagination.
 * 7. The site asks that the API not be hammered. `RequestGate` below serialises
 *    requests with a minimum gap, and collapses identical concurrent requests.
 * 8. Mutations (`/settings` with an `Action`) are POST. A browser cannot send a
 *    JSON POST cross-origin here: the API answers the CORS preflight (OPTIONS)
 *    with 403 and no `Access-Control-Allow-Methods`, so anything needing a
 *    preflight is blocked. `formPost()` therefore sends
 *    `application/x-www-form-urlencoded`, a CORS "simple request" needing no
 *    preflight; the server reads `$_REQUEST`, so the two are equivalent.
 * 9. Endpoint adapters own their parameter whitelists. `/topics` accepts only
 *    `q`, `page` and a candidate `sortby`; tag and update filters are encoded
 *    path segments, not numeric IDs or `?tag=`. Fixture tests and main-site
 *    observations are not real `/api/v1` contract evidence.
 * 10. The read method is an endpoint-level policy, not one global mode. [real]
 *    The user's dedicated-key six-way comparison on 2026-11-30 confirmed POST
 *    and GET both work for `/`, but POST `/topics` and POST `/t/{id}` fail
 *    with `ERR_NETWORK` while GET succeeds. `/` therefore follows the stored
 *    post/get preference, `/topics` and `/t/{id}` are fixed to GET, and every
 *    other not-yet-method-verified read uses GET conservatively. There is no
 *    runtime method fallback: a failed read is reported under its own method.
 */
var NovelAPI = (function () {
	'use strict';

	/* ------------------------------------------------------------------ *
	 * Constants
	 * ------------------------------------------------------------------ */

	var DEFAULT_ENDPOINT = 'https://fimtale.com/api/v1';
	var REQUEST_TIMEOUT_MS = 30000;
	var MAX_ATTEMPTS = 3;
	var MIN_REQUEST_GAP_MS = 350;

	// Read-only responses that cannot identify an account and do not change
	// while the user reads are safe to reuse briefly. Chapter reads are NOT in
	// this group: the reader must never serve stale body/chapter state.
	var READ_CACHE_TTL_MS = 300000;
	// Bounded so a long session cannot retain an unbounded set of full
	// responses. Entries are also swept on every lookup/set.
	var READ_CACHE_MAX_ENTRIES = 64;

	// Documented credential shapes (spec section "认证").
	var API_KEY_PATTERN = /^[0-9a-f]{8}$/;
	var API_PASS_PATTERN = /^[0-9a-f]{12}$/;

	// Candidate `/topics` sort values. [site] Main-site lists respond to these
	// names, but none is [real] verified through `/api/v1`. Only this exact list
	// may reach the adapter; production UI must not advertise one as supported
	// until the local topics contract check confirms it.
	var TOPIC_SORTBY_VALUES = Object.freeze([
		'default', 'publish', 'update', 'lasttime',
		'wordcount', 'replies', 'views', 'rating'
	]);

	// Whether keyword search through `/topics` has real contract evidence.
	// 'unverified' keeps the adapter usable while never calling the result a
	// verified search; 'unsupported' is set only after local evidence shows `q`
	// is ignored, so callers get ERR_UNSUPPORTED_SEARCH instead of an
	// unfiltered list masquerading as search results.
	//
	// [real] 2026-12-01: with a dedicated key pair, GET /topics?page=1 and
	// page=2 each returned 20 TopicArray items, and a q that matched nothing
	// returned 0. That verifies q filtering and parameter acceptance only; it
	// does NOT establish sort direction or exact ordering, so the UI must not
	// claim either. The default is therefore 'supported'.
	var SEARCH_SUPPORT_STATES = Object.freeze(['unverified', 'supported', 'unsupported']);
	var searchSupportState = SEARCH_SUPPORT_STATES[1];

	/* ------------------------------------------------------------------ *
	 * Endpoint
	 * ------------------------------------------------------------------ */

	/**
	 * Production endpoint. It is intentionally not configurable: a static page
	 * that accepted an arbitrary endpoint could be pointed at a host that
	 * collects credentials. Only FimTale is allowed by the page CSP; tests mock
	 * this fixed origin through request interception.
	 *
	 * @returns {string}
	 */
	function getAPIEndpoint() {
		return DEFAULT_ENDPOINT;
	}

	/* ------------------------------------------------------------------ *
	 * Credentials — delegated to NovelStore
	 * ------------------------------------------------------------------ */

	/**
	 * These wrappers exist only for compatibility while callers move to
	 * NovelStore. Keeping one implementation avoids a split where one page reads
	 * sessionStorage and another still reads localStorage.
	 */
	function credentialStore() {
		try { return window.NovelStore || null; } catch (e) { return null; }
	}

	/**
	 * @returns {{apiKey: (string|null), apiPass: (string|null)}}
	 */
	function getStoredCredentials() {
		var store = credentialStore();
		if (!store || typeof store.getCredentials !== 'function') {
			return { apiKey: null, apiPass: null };
		}
		var credentials = store.getCredentials();
		return {
			apiKey: credentials.apiKey === undefined ? null : credentials.apiKey,
			apiPass: credentials.apiPass === undefined ? null : credentials.apiPass
		};
	}

	/**
	 * Validate the documented key/pass shape.
	 * @param {?string} apiKey
	 * @param {?string} apiPass
	 * @returns {{ok: boolean, problems: Array<string>}}
	 */
	function validateCredentials(apiKey, apiPass) {
		var problems = [];
		var key = String(apiKey || '').trim();
		var pass = String(apiPass || '').trim();

		if (!key) { problems.push('APIKey 不能为空'); }
		else if (!API_KEY_PATTERN.test(key)) { problems.push('APIKey 应为 8 位小写十六进制字符（0-9a-f）'); }

		if (!pass) { problems.push('APIPass 不能为空'); }
		else if (!API_PASS_PATTERN.test(pass)) { problems.push('APIPass 应为 12 位小写十六进制字符（0-9a-f）'); }

		return { ok: problems.length === 0, problems: problems };
	}

	/**
	 * @returns {boolean}
	 */
	function hasCredentials() {
		var creds = getStoredCredentials();
		return Boolean(creds.apiKey && creds.apiPass);
	}

	/**
	 * Compatibility save. The endpoint argument is ignored because the endpoint
	 * is fixed; new code should call NovelStore.saveCredentials directly so it
	 * can offer the explicit "remember" opt-in.
	 *
	 * @param {string} apiKey
	 * @param {string} apiPass
	 * @param {string=} endpoint  ignored legacy argument
	 * @returns {boolean}
	 */
	function saveCredentials(apiKey, apiPass, endpoint) { // eslint-disable-line no-unused-vars
		var store = credentialStore();
		if (!store || typeof store.saveCredentials !== 'function') { return false; }
		var result = store.saveCredentials(apiKey, apiPass, { remember: false });
		clearCache();
		return Boolean(result && result.ok);
	}

	function clearCredentials() {
		var store = credentialStore();
		if (!store || typeof store.clearCredentials !== 'function') {
			return { ok: false, problems: ['凭据存储模块未加载。'] };
		}
		clearCache();
		return store.clearCredentials();
	}

	/* ------------------------------------------------------------------ *
	 * Errors
	 * ------------------------------------------------------------------ */

	function apiError(code, message, extra) {
		var err = new Error(message);
		err.code = code;
		if (extra) { Object.keys(extra).forEach(function (k) { err[k] = extra[k]; }); }
		return err;
	}

	/**
	 * Keep a bounded, plain-text summary of a server body. Remote content is never
	 * surfaced verbatim: it would otherwise be rendered into the page by callers.
	 * @param {string} body
	 * @param {number=} maxLength
	 * @returns {string}
	 */
	function summarise(body, maxLength) {
		var limit = maxLength || 160;
		var cleaned = String(body || '')
			.replace(/<[^>]*>/g, ' ')
			.replace(/\s+/g, ' ')
			.trim();
		if (cleaned.length > limit) { cleaned = cleaned.slice(0, limit) + '\u2026'; }
		return cleaned;
	}

	/**
	 * Map a documented status/error code to an actionable message.
	 * @param {number|string|undefined} status
	 * @param {string=} fallback
	 * @returns {string}
	 */
	function describeHttpStatus(status, fallback) {
		var code = Number(status);
		if (code === 403) {
			return '权限不足 (403)：APIKey / APIPass 不正确，或该账号不具备 API 权限。' +
				'请到 FimTale 设置页核对密钥，或重新生成一对。';
		}
		if (code === 404) { return '资源未找到 (404)：请检查作品 ID 是否正确。'; }
		if (code === 429) { return '请求过于频繁 (429)：站点限制了调用频率，请稍后再试。'; }
		if (code >= 500) { return 'FimTale 服务器错误 (' + code + ')：请稍后重试。'; }
		return fallback || ('HTTP ' + code);
	}

	/**
	 * Only retry failures that can plausibly succeed on a retry. A bad key, a
	 * missing topic or a malformed body will fail identically every time, so those
	 * fail fast instead of tripling both the wait and our load on the site (which
	 * the spec explicitly asks us to avoid).
	 * @param {Error} error
	 * @returns {boolean}
	 */
	function isRetryable(error) {
		if (!error) { return false; }
		var status = Number(error.status);
		if (error.status !== undefined && error.status !== null && !isNaN(status)) {
			// A response was received, so the status decides. 403/404/4xx are final;
			// a body-read failure on 2xx is still worth a network retry.
			if (status === 429 || status === 408 || status >= 500) { return true; }
			if (status >= 200 && status < 300) {
				return error.code === 'ERR_TIMEOUT' || error.code === 'ERR_NETWORK';
			}
			return false;
		}
		return error.code === 'ERR_TIMEOUT' || error.code === 'ERR_NETWORK';
	}

	/**
	 * Cross-origin failures look different in every engine.
	 * @param {Error} error
	 * @returns {boolean}
	 */
	function looksLikeNetworkFailure(error) {
		if (!error) { return false; }
		var msg = String(error.message || '');
		return /Failed to fetch|NetworkError|Load failed|NS_ERROR_FAILURE|Network request failed/i.test(msg);
	}

	/* ------------------------------------------------------------------ *
	 * Request gate — polite serialisation
	 * ------------------------------------------------------------------ */

	/**
	 * The spec asks that the API not be used too frequently. This gate keeps the
	 * client to one in-flight NETWORK ATTEMPT at a time with a minimum gap
	 * between attempt starts. A logical request with retries therefore yields
	 * its slot between attempts; the queue cannot collapse back-to-back retries
	 * into one ungated burst.
	 *
	 * Dedupe is a separate concern: dedupe=false only prevents a call from
	 * joining an identical in-flight logical request; every attempt still
	 * queues here.
	 */
	var RequestGate = (function () {
		var chain = Promise.resolve();
		var lastStart = 0;
		var inFlight = new Map();

		/**
		 * Queue one real network attempt with the minimum start-to-start gap.
		 *
		 * @param {Function} task  performs exactly one attempt and returns a promise
		 * @returns {Promise}
		 */
		function attempt(task) {
			var run = chain.then(function () {
				var wait = Math.max(0, MIN_REQUEST_GAP_MS - (Date.now() - lastStart));
				return new Promise(function (resolve) { window.setTimeout(resolve, wait); });
			}).then(function () {
				lastStart = Date.now();
				return task();
			});

			// Keep the chain alive even when an attempt rejects.
			chain = run.catch(function () {});
			return run;
		}

		/**
		 * Collapse identical concurrent logical requests. The task itself must
		 * schedule each network attempt through attempt().
		 *
		 * @param {string} key  already free of credential values
		 * @param {Function} task  returns a promise
		 * @param {boolean} dedupe
		 * @returns {Promise}
		 */
		function track(key, task, dedupe) {
			var merge = dedupe !== false;
			if (merge && inFlight.has(key)) { return inFlight.get(key); }

			var run = task();
			if (merge) {
				inFlight.set(key, run);
				run.then(function () { inFlight.delete(key); }, function () { inFlight.delete(key); });
			}
			return run;
		}

		function clear() { inFlight.clear(); }

		return { attempt: attempt, track: track, clear: clear };
	})();

	/* ------------------------------------------------------------------ *
	 * Redaction and transport helpers
	 * ------------------------------------------------------------------ */

	/**
	 * Local redaction used when NovelSecurity is absent or throws. It must never
	 * fall back to raw text: the diagnostic may echo the request URL or an
	 * upstream ErrorMessage containing the credential pair.
	 *
	 * The credential snapshot used for the request is the source of truth, so a
	 * store cleared or replaced while the request was in flight cannot make the
	 * fallback miss the values that were actually sent.
	 *
	 * @param {string} text
	 * @param {{apiKey: (string|null), apiPass: (string|null)}=} creds
	 * @returns {string}
	 */
	function localRedactText(text, creds) {
		var result = String(text === null || text === undefined ? '' : text);
		var secrets = [];
		if (creds) {
			if (creds.apiKey) { secrets.push(String(creds.apiKey)); }
			if (creds.apiPass) { secrets.push(String(creds.apiPass)); }
		}
		secrets.sort(function (a, b) { return b.length - a.length; });
		secrets.forEach(function (secret) {
			var encoded = encodeURIComponent(secret);
			var formEncoded = encoded.replace(/%20/g, '+');
			result = result.split(secret).join('[redacted]');
			if (encoded !== secret) { result = result.split(encoded).join('[redacted]'); }
			if (formEncoded !== secret && formEncoded !== encoded) {
				result = result.split(formEncoded).join('[redacted]');
			}
		});
		// Mask values by parameter name even when a credential value was not
		// present in the snapshot (for example a replayed upstream URL).
		return result.replace(
			/((?:^|[?&;\s])(?:api_?key|api_?pass|token|secret|password)\s*=\s*)[^&#\s"'<>]*/gi,
			'$1[redacted]'
		);
	}

	/**
	 * Mask credential values (and credential-named query parameters) in any
	 * diagnostic built from a server response, path or URL. Nothing in this file
	 * logs or throws unredacted server text.
	 */
	function redactText(value, creds) {
		var text = value === null || value === undefined ? '' : String(value);
		try {
			if (window.NovelSecurity && typeof window.NovelSecurity.redactSecrets === 'function') {
				return window.NovelSecurity.redactSecrets(text, creds || undefined);
			}
		} catch (e) {
			// Fall through to the local snapshot redaction below.
		}
		return localRedactText(text, creds);
	}

	/**
	 * Encode a form value. Arrays and objects are JSON encoded; the FimTale API
	 * documents JSON arrays for fields such as `Users` / `Tags` / `Topics`.
	 */
	function formValue(value, keepEmpty) {
		if (value === null || value === undefined) { return null; }
		if (typeof value === 'string') { return value === '' && !keepEmpty ? null : value; }
		if (typeof value === 'number' || typeof value === 'boolean') { return String(value); }
		var encoded = JSON.stringify(value);
		return encoded === undefined ? null : encoded;
	}

	function appendParams(target, source, keepEmpty) {
		if (!source || typeof source !== 'object') { return; }
		Object.keys(source).forEach(function (name) {
			var value = formValue(source[name], keepEmpty);
			if (value !== null) { target.set(name, value); }
		});
	}

	function appendCredentials(target, creds) {
		target.set('APIKey', creds.apiKey);
		target.set('APIPass', creds.apiPass);
	}

	/**
	 * Canonical, non-secret parameter string used only for in-memory dedupe and
	 * cache keys. It never contains the credential pair because credentials are
	 * not part of params/body.
	 */
	function canonicalParams(source) {
		if (!source || typeof source !== 'object') { return ''; }
		var parts = [];
		Object.keys(source).sort().forEach(function (name) {
			var value = formValue(source[name]);
			if (value === null) { return; }
			parts.push(encodeURIComponent(name) + '=' + encodeURIComponent(value));
		});
		return parts.join('&');
	}

	/**
	 * Build a request URL and optional urlencoded body.
	 *
	 * GET compatibility mode keeps the official query-string form (credentials
	 * visibly in the URL). Every non-GET request, including the default POST auth
	 * mode, carries credentials and params only in an
	 * `application/x-www-form-urlencoded` body, a CORS simple request needing no
	 * preflight, with `credentials: 'omit'`.
	 */
	function buildRequest(method, placement, endpoint, params, body, creds) {
		var base = getAPIEndpoint();
		var query = new URLSearchParams();
		var form = new URLSearchParams();

		if (placement === 'body' && method !== 'GET') {
			appendCredentials(form, creds);
			appendParams(form, params);
			// Write bodies keep an explicit empty string: clearing a profile
			// field is meaningful for /settings mutations.
			appendParams(form, body, true);
			// Caller-supplied data must never replace the identity pair.
			form.set('APIKey', creds.apiKey);
			form.set('APIPass', creds.apiPass);
			return { url: base + endpoint, form: form.toString() };
		}

		appendCredentials(query, creds);
		appendParams(query, params);
		// Caller-supplied params must never replace the identity pair.
		query.set('APIKey', creds.apiKey);
		query.set('APIPass', creds.apiPass);
		return { url: base + endpoint + '?' + query.toString(), form: null };
	}

	function authMode() {
		var store = credentialStore();
		if (store && typeof store.getAuthMode === 'function') {
			try {
				var mode = store.getAuthMode();
				if (mode === 'get' || mode === 'post') { return mode; }
			} catch (e) { /* fall through */ }
		}
		return 'post';
	}

	/**
	 * Endpoint-level read method policy.
	 *
	 * [real] A dedicated-key six-way comparison run locally by the user on
	 * 2026-11-30 confirmed: POST `/` and GET `/` both succeed; POST `/topics`
	 * and POST `/t/{id}` fail with `ERR_NETWORK` while their GET forms succeed.
	 * The method is therefore chosen by endpoint, deterministically:
	 *   - `/` follows the user's configured home preference (post | get);
	 *   - `/topics` and `/t/{id}` always use GET (verified);
	 *   - every other, not-yet-method-verified read endpoint also uses GET as
	 *     the conservative choice, so the client never assumes POST works.
	 *
	 * The choice is fixed before the request and never changes after a failure:
	 * there is no automatic POST->GET fallback. A failing read is reported as
	 * the failure it is.
	 *
	 * @param {string} endpoint  e.g. '/', '/topics', '/t/4'
	 * @returns {('GET'|'POST')}
	 */
	function readMethodFor(endpoint) {
		if (String(endpoint) === '/') { return authMode() === 'get' ? 'GET' : 'POST'; }
		return 'GET';
	}

	/** Non-secret revision of the current credential pair (see NovelStore). */
	function credentialRevision() {
		var store = credentialStore();
		if (store && typeof store.getCredentialRevision === 'function') {
			try { return String(store.getCredentialRevision() || ''); } catch (e) { /* fall through */ }
		}
		return '';
	}

	function cacheScope() {
		return credentialRevision() + '\u0000' + authMode();
	}

	/* ------------------------------------------------------------------ *
	 * Short-lived read cache
	 * ------------------------------------------------------------------ */

	var responseCache = new Map();
	var activeCacheScope = '';

	/**
	 * Cache entries are isolated per credential revision and auth mode. A save,
	 * clear or mode change therefore makes every previous entry unreachable (and
	 * the next call drops the map entirely).
	 */
	function ensureCacheScope() {
		var scope = cacheScope();
		if (scope !== activeCacheScope) {
			responseCache.clear();
			activeCacheScope = scope;
		}
		return scope;
	}

	function clearCache() {
		responseCache.clear();
	}

	/**
	 * Drop expired entries and enforce the entry bound. Map iteration order is
	 * insertion order, so the oldest entry is the first key; replacing a key
	 * deletes and re-inserts it to keep that order meaningful.
	 */
	function pruneResponseCache(now) {
		responseCache.forEach(function (entry, key) {
			if (!entry || !(entry.expiresAt > now)) { responseCache.delete(key); }
		});
		while (responseCache.size >= READ_CACHE_MAX_ENTRIES) {
			var oldest = responseCache.keys().next().value;
			if (oldest === undefined) { break; }
			responseCache.delete(oldest);
		}
	}

	function cloneJson(value) {
		try { return JSON.parse(JSON.stringify(value)); } catch (e) { return value; }
	}

	function cacheKey(endpoint, params, scope, method) {
		return scope + '\u0000' + method + '\u0000' + endpoint + '\u0000' + canonicalParams(params);
	}

	/**
	 * A read adapter that wants the default short TTL. Callers may override with
	 * ttlMs (0 disables caching) and forceRefresh (skip the lookup, replace the
	 * entry). The endpoint policy still decides the method.
	 *
	 * @param {string} endpoint
	 * @param {Object} params
	 * @param {Object=} options
	 * @returns {Promise<Object>}
	 */
	function cachedRead(endpoint, params, options) {
		var opts = options ? Object.assign({}, options) : {};
		if (opts.ttlMs === undefined) { opts.ttlMs = READ_CACHE_TTL_MS; }
		return requestRead(endpoint, params, opts);
	}

	/* ------------------------------------------------------------------ *
	 * Core request
	 * ------------------------------------------------------------------ */

	/**
	 * Raise on the documented failure envelope.
	 * @param {Object} result
	 * @param {Object} creds
	 */
	function assertOkEnvelope(result, creds) {
		if (result && typeof result === 'object' && Object.prototype.hasOwnProperty.call(result, 'Status')) {
			if (Number(result.Status) === 0) {
				var code = result.ErrorCode;
				var message = result.ErrorMessage
					? String(result.ErrorMessage)
					: describeHttpStatus(code, '请求被 API 拒绝');
				throw apiError('ERR_API', redactText(message, creds), { status: Number(code) || undefined });
			}
		}
	}

	/**
	 * Record what an authenticated response proves about the CURRENT credential
	 * pair. A success confirms it; a 403 rejects it. A response that belongs to
	 * credentials that have since been cleared or replaced is ignored so a slow
	 * old request cannot label the new pair.
	 */
	function markAuthResult(creds, error) {
		var store = credentialStore();
		if (!store || typeof store.setAuthState !== 'function') { return; }
		var current = getStoredCredentials();
		if (current.apiKey !== creds.apiKey || current.apiPass !== creds.apiPass) { return; }

		if (error) {
			if (Number(error.status) === 403) {
				// Do not keep serving an earlier successful read after the same
				// pair has just been rejected.
				clearCache();
				// Do not persist a server message: it may replay request details.
				store.setAuthState('failed', { code: error.code || 'ERR_HTTP', status: 403 });
			}
			return;
		}
		store.setAuthState('verified', { source: 'api' });
	}

	function observeAuth(creds, promise) {
		return promise.then(function (result) {
			markAuthResult(creds);
			return result;
		}, function (error) {
			markAuthResult(creds, error);
			throw error;
		});
	}

	/**
	 * Read one endpoint with optional short-lived caching.
	 *
	 * The method comes from readMethodFor(endpoint): the home endpoint follows
	 * the configured preference, every other read endpoint uses GET. `options.method`
	 * overrides this only for explicit diagnostics/tests.
	 *
	 * @param {string} endpoint   e.g. '/t/18405', '/', '/topics'
	 * @param {Object=} params    non-secret query/body parameters
	 * @param {{ttlMs: number=, dedupe: boolean=, method: string=}=} options
	 * @returns {Promise<Object>}
	 */
	function requestRead(endpoint, params, options) {
		var opts = options || {};
		var requestParams = params || {};
		var ttl = Number(opts.ttlMs);
		if (!isFinite(ttl) || ttl <= 0) { ttl = 0; }
		var dedupe = opts.dedupe !== false;
		var scope = ensureCacheScope();
		// Explicit `method` exists only for diagnostics/tests. Production
		// callers use the endpoint policy; nothing switches method on failure.
		var method = opts.method ? String(opts.method).toUpperCase() : readMethodFor(endpoint);
		if (method !== 'GET' && method !== 'POST') {
			throw apiError('ERR_BAD_ARG', '读取方法只能是 GET 或 POST。');
		}
		// The method is part of the key even though the policy currently fixes
		// most reads to GET, so a diagnostic call cannot collide with policy.
		var key = cacheKey(endpoint, requestParams, scope, method);
		var bypass = opts.forceRefresh === true;

		if (ttl > 0) {
			pruneResponseCache(Date.now());
			if (!bypass) {
				var cached = responseCache.get(key);
				if (cached && cached.expiresAt > Date.now()) {
					return Promise.resolve(cloneJson(cached.value));
				}
			}
		}

		var request = makeRequest(endpoint, requestParams, {
			method: method,
			kind: 'read',
			dedupe: dedupe,
			onRetry: opts.onRetry
		});

		if (ttl <= 0) { return request; }

		return request.then(function (result) {
			// If credentials or mode changed while this request was in flight, do
			// not seed the new namespace with the old account's response.
			if (ensureCacheScope() === scope) {
				pruneResponseCache(Date.now());
				// Delete first so this key becomes the newest insertion.
				responseCache.delete(key);
				responseCache.set(key, { expiresAt: Date.now() + ttl, value: cloneJson(result) });
			}
			return cloneJson(result);
		});
	}

	/**
	 * Perform one API request.
	 *
	 * Backwards-compatible low-level entry point. Options:
	 *   method       'GET' | 'POST' (defaults to the selected auth mode for reads)
	 *   body         extra urlencoded/JSON-encodable form fields (writes)
	 *   authPlacement 'query' | 'body' (POST always uses the body)
	 *   kind          'read' | 'write' (writes never auto-retry)
	 *   dedupe        boolean (never disables the 350ms serial gate)
	 *   onRetry       callback(attempt, maxAttempts, lastError)
	 *
	 * @param {string} endpoint   e.g. '/t/18405', '/', '/json/getTags'
	 * @param {Object=} params    extra parameters
	 * @param {Object=} options
	 * @returns {Promise<Object>} the parsed JSON body
	 */
	async function makeRequest(endpoint, params, options) {
		var creds = getStoredCredentials();
		if (!creds.apiKey || !creds.apiPass) {
			throw apiError('ERR_NO_CREDENTIALS', '尚未配置 API 凭据，请先到 API 配置页填写 APIKey 与 APIPass。');
		}

		var opts = options || {};
		var explicitMethod = opts.method !== undefined && opts.method !== null && String(opts.method) !== '';
		var method = explicitMethod ? String(opts.method).toUpperCase() : '';
		var kind = opts.kind === 'write' ? 'write'
			: (opts.kind === 'read' ? 'read' : (explicitMethod && method !== 'GET' ? 'write' : 'read'));
		if (!explicitMethod) {
			// Reads follow the endpoint policy; an implicit write (never used by
			// the adapters) falls back to POST rather than the read policy.
			method = kind === 'write' ? 'POST' : readMethodFor(endpoint);
		}

		// Security invariant: a non-GET request never puts credentials in the URL.
		// authPlacement is therefore a compatibility hint, not an override: GET
		// always uses the query string and every other method always uses the body.
		var placement = method === 'GET' ? 'query' : 'body';

		var built = buildRequest(method, placement, endpoint, params, opts.body, creds);
		var dedupe = opts.dedupe !== undefined ? Boolean(opts.dedupe) : kind === 'read';
		var scope = ensureCacheScope();
		var dedupeKey = scope + '\u0000' + method + '\u0000' + endpoint + '\u0000' +
			canonicalParams(params) + '\u0000' + canonicalParams(opts.body);

		return observeAuth(creds, RequestGate.track(dedupeKey, function () {
			return attemptLoop(built, method, kind, opts, creds);
		}, dedupe));
	}

	/**
	 * Retry wrapper. Each network attempt is queued separately through the
	 * RequestGate, so retry-to-retry and retry-to-next spacing both honour the
	 * 350ms minimum. The controller and its timeout are created inside each
	 * attempt and always torn down; the timeout covers reading the body.
	 *
	 * Reads retry only network/timeout/408/429/5xx with exponential backoff, for
	 * at most three total attempts. Writes are attempted exactly once.
	 *
	 * @param {Object} built
	 * @param {string} method
	 * @param {('read'|'write')} kind
	 * @param {Object} opts
	 * @param {Object} creds
	 * @returns {Promise<Object>}
	 */
	async function attemptLoop(built, method, kind, opts, creds) {
		var onRetry = opts.onRetry;
		var maxAttempts = kind === 'write' ? 1 : MAX_ATTEMPTS;
		var lastError = null;

		for (var attempt = 1; attempt <= maxAttempts; attempt++) {
			if (attempt > 1) {
				if (onRetry) { onRetry(attempt, maxAttempts, lastError); }
				await new Promise(function (resolve) {
					window.setTimeout(resolve, 1000 * (attempt - 1));
				});
			}

			try {
				return await RequestGate.attempt(function () {
					return performAttempt(built, method, creds);
				});
			} catch (error) {
				lastError = error;

				if (error && error.name === 'AbortError') {
					lastError = apiError('ERR_TIMEOUT', error.lcarsTimedOut
						? '请求超时：FimTale 未在 30 秒内响应，请检查网络后重试。'
						: '请求已取消。');
				} else if (!error.code && looksLikeNetworkFailure(error)) {
					lastError = apiError('ERR_NETWORK',
						'无法连接 FimTale API。请确认网络可用；若由浏览器直接调用，' +
						'还需允许跨域（站点已返回 Access-Control-Allow-Origin: *）。');
				}

				if (lastError && typeof lastError.message === 'string') {
					lastError.message = redactText(lastError.message, creds);
				}

				if (attempt === maxAttempts || !isRetryable(lastError)) {
					throw lastError;
				}
			}
		}

		throw lastError || apiError('ERR_UNKNOWN', '请求失败。');
	}

	/**
	 * Perform exactly one network attempt. The caller queues this through the
	 * RequestGate; this function must not schedule anything by itself.
	 *
	 * @param {Object} built
	 * @param {string} method
	 * @param {Object} creds
	 * @returns {Promise<Object>}
	 */
	async function performAttempt(built, method, creds) {
		var controller = new AbortController();
		var timedOut = false;
		var timer = window.setTimeout(function () {
			timedOut = true;
			controller.abort();
		}, REQUEST_TIMEOUT_MS);

		try {
			var init = {
				method: method,
				signal: controller.signal,
				headers: { 'Accept': 'application/json' },
				// The key pair is the identity; never send site cookies.
				credentials: 'omit',
				cache: 'no-store'
			};

			if (built.form !== null) {
				// urlencoded rather than JSON: a CORS simple request, so no
				// preflight is needed. The API reads $_REQUEST.
				init.headers['Content-Type'] = 'application/x-www-form-urlencoded;charset=UTF-8';
				init.body = built.form;
			}

			var response = await fetch(built.url, init);

			var raw = '';
			try {
				raw = await response.text();
			} catch (readError) {
				if (readError && readError.name === 'AbortError') { throw readError; }
				// Headers arrived, so keep the status: a 403 with an unreadable
				// body must still stop retries and connection-test probing.
				throw apiError('ERR_NETWORK',
					'无法读取 FimTale API 响应正文，请检查网络后重试。',
					{ status: response.status });
			}

			if (!response.ok) {
				// A JSON error envelope carries a better message than the status.
				var envelope = null;
				try { envelope = JSON.parse(raw); } catch (e) { envelope = null; }

				var message;
				if (envelope && envelope.ErrorMessage) {
					message = describeHttpStatus(envelope.ErrorCode || response.status) +
						'（站点返回：' + String(envelope.ErrorMessage) + '）';
				} else {
					message = describeHttpStatus(response.status, 'HTTP ' + response.status);
					var detail = summarise(raw);
					if (detail) { message += ' ' + detail; }
				}
				throw apiError('ERR_HTTP', redactText(message, creds), { status: response.status });
			}

			var result;
			try {
				result = JSON.parse(raw);
			} catch (e) {
				throw apiError('ERR_BAD_JSON', 'API 返回的内容不是合法 JSON。');
			}

			// A 200 response can still be a failure (Status: 0).
			assertOkEnvelope(result, creds);
			return result;
		} catch (error) {
			if (error && error.name === 'AbortError') { error.lcarsTimedOut = timedOut; }
			throw error;
		} finally {
			window.clearTimeout(timer);
		}
	}

	/**
	 * POST helper that avoids a CORS preflight. Used for `/settings` mutations.
	 * Credentials and form fields travel in the body, never the URL.
	 * @param {string} endpoint
	 * @param {Object} body
	 * @param {Object=} options
	 */
	function formPost(endpoint, body, options) {
		return makeRequest(endpoint, {}, Object.assign({}, options, {
			method: 'POST',
			body: body,
			kind: 'write',
			dedupe: false
		}));
	}

	/* ------------------------------------------------------------------ *
	 * Response helpers
	 * ------------------------------------------------------------------ */

	/**
	 * First array found among the given candidate keys.
	 * @param {Object} data
	 * @param {Array<string>} keys
	 * @returns {Array}
	 */
	function pickArray(data, keys) {
		if (!data) { return []; }
		for (var i = 0; i < keys.length; i++) {
			if (Array.isArray(data[keys[i]])) { return data[keys[i]]; }
		}
		return [];
	}

	// The four documented home lists. At least one must be an actual array for
	// a home response to be usable; each individual array may legitimately be
	// empty and is rendered as its own empty state.
	var HOME_LIST_FIELDS = Object.freeze([
		'EditorRecommendTopicArray',
		'AnnouncementArray',
		'NewlyPostTopicArray',
		'NewlyUpdateTopicArray'
	]);

	function isPlainObject(value) {
		return value !== null && typeof value === 'object' && !Array.isArray(value);
	}

	function hasOwn(data, key) {
		return Object.prototype.hasOwnProperty.call(data, key);
	}

	function badShape(message) {
		return apiError('ERR_BAD_SHAPE', message);
	}

	/**
	 * A topic id must be a finite number or a bounded, control-character-free
	 * string. The same rule is used for flat topic maps and list rows so the
	 * adapters and the reader cannot disagree about usability.
	 */
	function validTopicId(value) {
		if (typeof value === 'number') { return isFinite(value); }
		if (typeof value !== 'string') { return false; }
		var text = value.trim();
		return Boolean(text) && text.length <= 128 && !/[\u0000-\u001F\u007F]/.test(text);
	}

	/** First usable topic id from the field spellings the site uses. */
	function topicIdFrom(raw) {
		if (!isPlainObject(raw)) { return null; }
		var keys = ['ID', 'Id', 'id', 'TopicID', 'TopicId'];
		for (var i = 0; i < keys.length; i++) {
			if (hasOwn(raw, keys[i]) && validTopicId(raw[keys[i]])) {
				return raw[keys[i]];
			}
		}
		return null;
	}

	/**
	 * Require a `/topics`-style envelope to carry an actual TopicArray or the
	 * legacy Topics array. A missing field or a present non-array is a shape
	 * failure, never a fabricated empty list.
	 */
	function topicListFrom(data, label) {
		var name = label || '作品列表';
		if (!isPlainObject(data)) {
			throw badShape(name + ' 响应必须是对象。');
		}
		if (Array.isArray(data.TopicArray)) { return data.TopicArray; }
		if (Array.isArray(data.Topics)) { return data.Topics; }
		throw badShape(name + ' 响应缺少 TopicArray/Topics 数组。');
	}

	/**
	 * Like topicListFrom, but also requires at least one row to have a usable
	 * id when the array is non-empty. Invalid rows are dropped; an array made
	 * only of unusable rows is a shape failure rather than a fake empty page.
	 */
	function topicRowsFrom(data, label) {
		var list = topicListFrom(data, label);
		var rows = [];
		for (var i = 0; i < list.length; i++) {
			if (topicIdFrom(list[i]) !== null) { rows.push(list[i]); }
		}
		if (list.length && !rows.length) {
			throw badShape((label || '作品列表') + ' 响应中的作品条目没有可用 ID。');
		}
		return rows;
	}

	/**
	 * Require a home envelope to contain at least one documented list array.
	 * Missing individual fields become empty arrays (per-list empty states),
	 * but a field present with the wrong type is a shape failure.
	 */
	function homeListsFrom(data) {
		if (!isPlainObject(data)) {
			throw badShape('首页响应必须是对象。');
		}
		var lists = {};
		var found = false;
		for (var i = 0; i < HOME_LIST_FIELDS.length; i++) {
			var key = HOME_LIST_FIELDS[i];
			if (hasOwn(data, key)) {
				if (!Array.isArray(data[key])) {
					throw badShape('首页响应字段 ' + key + ' 必须是数组。');
				}
				lists[key] = data[key];
				found = true;
			} else {
				lists[key] = [];
			}
		}
		if (!found) {
			throw badShape('首页响应缺少已记录的列表数组。');
		}
		return lists;
	}

	/**
	 * Extract the topic map from a `/t/{id}` response.
	 *
	 * [doc] Both the first page of a work and a chapter are expected to return
	 * the same envelope — `TopicInfo`, `Menu`, `ParentInfo`, `AuthorInfo`,
	 * `PrequelInfo`, `SequelInfo`, `RecommendWords`, `ChannelsInvolved`,
	 * `CurrentUser` — with only `TopicInfo` contents differing (`IsChapter` and
	 * whole-work fields such as `ChapterCount` are absent on a chapter).
	 * Earlier project notes also record a byte-identical `Menu`; those notes are
	 * not [real] evidence.
	 * [real] The 2026-11-30 local run verified only the homepage, so chapter
	 * Menu/ParentInfo and the exact chapter envelope remain unverified.
	 *
	 * Callers should read `menuFrom()` and tolerate a missing menu; do not
	 * assume a chapter response lacks a table of contents, but do not claim one
	 * is present until the local chapter check passes.
	 *
	 * @param {Object} data
	 * @returns {Object}
	 */
	function topicFrom(data) {
		if (!isPlainObject(data)) {
			throw badShape('作品响应必须是对象。');
		}
		if (hasOwn(data, 'TopicInfo')) {
			if (!isPlainObject(data.TopicInfo) || topicIdFrom(data.TopicInfo) === null) {
				throw badShape('作品响应的 TopicInfo 必须是带有效 ID 的对象。');
			}
			return data.TopicInfo;
		}
		// Some responses (and older fixtures) expose the topic fields at the
		// top level. Only a map with a usable id qualifies; {Status:1} does not.
		if (topicIdFrom(data) !== null) { return data; }
		throw badShape('作品响应缺少 TopicInfo 或带有效 ID 的扁平作品字段。');
	}

	/**
	 * Extract the table of contents from a `/t/{id}` response.
	 * @param {Object} data
	 * @returns {Array}
	 */
	function menuFrom(data) {
		return Array.isArray(data && data.Menu) ? data.Menu : [];
	}

	/**
	 * Determine the id of the WORK a topic belongs to, for grouping.
	 *
	 * Earlier project notes record that the API does not send a `MainID` field
	 * on `TopicInfo`, and that a chapter's parent work is `ParentInfo.ID` (for a
	 * work's own first page that id equals its own id). [real] unverified: the
	 * 2026-11-30 local run covered only the homepage.
	 *
	 * @param {Object} data  the raw `/t/{id}` envelope
	 * @returns {(number|string|null)}
	 */
	function mainIdFrom(data) {
		if (!data) { return null; }
		var parent = data.ParentInfo;
		if (parent && (parent.ID !== undefined && parent.ID !== null)) { return parent.ID; }
		var topic = topicFrom(data);
		if (topic.ID !== undefined && topic.ID !== null) { return topic.ID; }
		return null;
	}

	/**
	 * Pagination boundary for list responses.
	 *
	 * [doc] List endpoints return `Page` / `TotalPage`. [real] only the core
	 * homepage read has been verified locally; per-endpoint pagination is still
	 * a fixture/doc assumption.
	 *
	 * The result never derives a site-wide item total from this page's array.
	 * A missing or invalid `TotalPage` falls back to the current page as a
	 * floor; `hasNext` is false until a larger value is actually observed, so
	 * an unknown total is understated rather than invented.
	 *
	 * @param {Object} data
	 * @returns {{page: number, totalPage: number, hasPrevious: boolean, hasNext: boolean}}
	 */
	function paginationFrom(data) {
		var page = paginationNumber(data && data.Page, 1);
		var totalPage = paginationNumber(data && data.TotalPage, page);
		if (totalPage < page) { totalPage = page; }
		return {
			page: page,
			totalPage: totalPage,
			hasPrevious: page > 1,
			hasNext: totalPage > page
		};
	}

	/**
	 * Tolerant positive-integer reader for response values. Invalid or missing
	 * fields fall back instead of turning into a fake successful page count.
	 * @param {*} value
	 * @param {number} fallback
	 * @returns {number}
	 */
	function paginationNumber(value, fallback) {
		var number = Number(value);
		if (!isFinite(number) || Math.floor(number) !== number || number < 1) { return fallback; }
		if (number > 9007199254740991) { return fallback; }
		return number;
	}

	/* ------------------------------------------------------------------ *
	 * Endpoint adapter helpers
	 * ------------------------------------------------------------------ */

	/**
	 * Contract evidence labels used by the adapters below:
	 *   [doc]  the FimTale API v1 document (project record: /t/18405)
	 *   [site] behaviour observed on the public FimTale website
	 *   [real] this project's manual read-only contract tool run locally
	 *
	 * An adapter is labelled [real] only for behaviour that was actually run
	 * with a key. Everything else stays fixture/doc/site evidence.
	 */

	function adapterError(message) {
		return apiError('ERR_BAD_ARG', message);
	}

	/**
	 * Reject anything except the endpoint's own option names. This is what
	 * keeps unproven names such as `keyword`, `sort`, `order` and `limit` from
	 * being forwarded upstream.
	 *
	 * @param {Object=} options
	 * @param {Array<string>} allowedKeys
	 * @param {string} label
	 * @returns {Object}
	 */
	function adapterOptions(options, allowedKeys, label) {
		if (options === undefined || options === null) { return {}; }
		if (typeof options !== 'object' || Array.isArray(options)) {
			throw adapterError(label + ' 的选项必须是普通对象。');
		}
		var keys = Object.keys(options);
		for (var i = 0; i < keys.length; i++) {
			if (allowedKeys.indexOf(keys[i]) === -1) {
				throw adapterError(label + ' 不支持参数「' + keys[i] + '」。');
			}
		}
		return options;
	}

	/**
	 * Adapter page values are positive integers. Numeric strings are accepted
	 * because URL routes carry them as text; zero, negatives and fractions are
	 * rejected rather than sent upstream.
	 *
	 * @param {*} value
	 * @param {string} label
	 * @returns {number}
	 */
	function adapterPage(value, label) {
		if (value === undefined) { return 1; }
		var number = NaN;
		if (typeof value === 'number') {
			number = value;
		} else if (typeof value === 'string' && /^[1-9][0-9]*$/.test(value)) {
			number = Number(value);
		}
		if (!isFinite(number) || Math.floor(number) !== number || number < 1 ||
				number > 9007199254740991) {
			throw adapterError(label + ' 的 page 必须是正整数。');
		}
		return number;
	}

	/**
	 * Unverified ancillary endpoints must not send an implicit page=1. A page
	 * is returned only when the caller supplied one; an explicit value is
	 * validated exactly like the verified endpoints' page.
	 */
	function adapterOptionalPage(value, label) {
		if (value === undefined || value === null) { return undefined; }
		return adapterPage(value, label);
	}

	/** Query/body params for an optional page: `{}` when the caller omitted it. */
	function pageParams(page) {
		return page === undefined ? {} : { page: String(page) };
	}

	/**
	 * Path names and queries are trimmed text. An empty value is rejected
	 * unless the endpoint allows it (the timeline without a tag).
	 */
	function adapterText(value, label, allowEmpty) {
		if (typeof value !== 'string') {
			throw adapterError(label + ' 必须是文本。');
		}
		var text = value.trim();
		if (!text && !allowEmpty) {
			throw adapterError(label + ' 不能为空。');
		}
		return text;
	}

	/**
	 * Numeric IDs are explicitly allowed for endpoints that take an ID, but a
	 * numeric value is never accepted where the contract wants a tag name.
	 */
	function adapterId(value, label) {
		if (typeof value !== 'string' && typeof value !== 'number') {
			throw adapterError(label + ' 必须是字符串或数字。');
		}
		if (typeof value === 'number' && !isFinite(value)) {
			throw adapterError(label + ' 不是有效数字。');
		}
		var text = String(value).trim();
		if (!text) {
			throw adapterError(label + ' 不能为空。');
		}
		return text;
	}

	function adapterTopicSortby(value, label) {
		var sortby = value === undefined ? 'default' : value;
		if (typeof sortby !== 'string' || TOPIC_SORTBY_VALUES.indexOf(sortby) === -1) {
			throw adapterError(label + ' 的 sortby 只能是 ' + TOPIC_SORTBY_VALUES.join('/') + '。');
		}
		return sortby;
	}

	/**
	 * Return the explicit unsupported error when local evidence shows `/topics`
	 * ignores `q`. Callers must route the user to FimTale search instead of
	 * filtering the current page and calling that search.
	 */
	function assertSearchSupported(keyword) {
		if (keyword && searchSupportState === 'unsupported') {
			throw apiError('ERR_UNSUPPORTED_SEARCH',
				'FimTale API 的 /topics 关键词搜索尚未被真实契约支持；请改用 FimTale 主站搜索。');
		}
	}

	/**
	 * @returns {string} 'unverified' | 'supported' | 'unsupported'
	 */
	function getSearchSupport() {
		return searchSupportState;
	}

	/**
	 * Record local contract evidence about `/topics` keyword search.
	 *
	 * @param {string} state
	 * @returns {string}
	 */
	function setSearchSupport(state) {
		var value = String(state === undefined || state === null ? '' : state);
		if (SEARCH_SUPPORT_STATES.indexOf(value) === -1) {
			throw adapterError('搜索契约状态只能是 ' + SEARCH_SUPPORT_STATES.join('/') + '。');
		}
		searchSupportState = value;
		return searchSupportState;
	}

	/* ------------------------------------------------------------------ *
	 * Content pages: /t/{id}, /blogposts, /channels, /tags, /u/{name}
	 * ------------------------------------------------------------------ */

	/**
	 * A work, or one chapter of a work.
	 * @param {string|number} novelId
	 * @param {{format: string=, onRetry: Function=}=} options
	 * @returns {Promise<Object>} the raw envelope (use topicFrom / menuFrom)
	 */
	function getNovel(novelId, options) {
		var params = {};
		if (options && options.format) { params.format = options.format; }
		return makeRequest('/t/' + encodeURIComponent(novelId), params, options);
	}

	/**
	 * Convenience wrapper returning just the Topic map.
	 * @param {string|number} novelId
	 * @param {Object=} options
	 * @returns {Promise<Object>}
	 */
	async function getTopic(novelId, options) {
		return topicFrom(await getNovel(novelId, options));
	}

	/**
	 * Home page: EditorRecommendTopicArray, AnnouncementArray,
	 * NewlyPostTopicArray, NewlyUpdateTopicArray.
	 * @param {Object=} options
	 */
	function getHomePage(options) {
		return cachedRead('/', {}, options);
	}

	/**
	 * Notes list — `/blogposts`, returns `BlogpostArray`.
	 * [doc] list endpoint; [real] unverified. Page is the only parameter this
	 * adapter owns, so a generic limit/sort/order bag cannot leak upstream.
	 */
	async function getBlogposts(options) {
		var opts = adapterOptions(options, ['page', 'ttlMs', 'forceRefresh', 'dedupe'], 'getBlogposts');
		var page = adapterOptionalPage(opts.page, 'getBlogposts');
		return cachedRead('/blogposts', pageParams(page), opts);
	}

	/**
	 * Channel list — `/channels`, returns `ChannelArray`.
	 * [doc] list endpoint; [real] unverified. Page only.
	 */
	async function getChannels(options) {
		var opts = adapterOptions(options, ['page', 'ttlMs', 'forceRefresh', 'dedupe'], 'getChannels');
		var page = adapterOptionalPage(opts.page, 'getChannels');
		return cachedRead('/channels', pageParams(page), opts);
	}

	/**
	 * A single channel — `/channel/{id}`.
	 * [doc] path with a numeric channel ID; [real] unverified. Page only.
	 *
	 * @param {string|number} channelId
	 * @param {{page: (string|number)=}=} options
	 */
	async function getChannel(channelId, options) {
		var opts = adapterOptions(options, ['page', 'ttlMs', 'forceRefresh', 'dedupe'], 'getChannel');
		var id = adapterId(channelId, 'getChannel 的频道 ID');
		var page = adapterOptionalPage(opts.page, 'getChannel');
		return cachedRead('/channel/' + encodeURIComponent(id), pageParams(page), opts);
	}

	/**
	 * Tag list — `/tags`, returns `TagArray`.
	 * [doc] list endpoint; [real] unverified. Page only.
	 */
	async function getTags(options) {
		var opts = adapterOptions(options, ['page', 'ttlMs', 'forceRefresh', 'dedupe'], 'getTags');
		var page = adapterOptionalPage(opts.page, 'getTags');
		return cachedRead('/tags', pageParams(page), opts);
	}

	/**
	 * A single tag — `/tag/{标签名}`.
	 * [doc] tag detail is addressed by tag NAME; [real] unverified.
	 *
	 * A numeric argument is rejected instead of being turned into the old
	 * `/tag/{numeric id}` route, because the design forbids treating a numeric
	 * tag ID as a name. A numeric *string* remains usable when a caller really
	 * means a tag whose name is numeric.
	 *
	 * @param {string} tagName
	 * @param {{page: (string|number)=}=} options
	 */
	async function getTag(tagName, options) {
		var opts = adapterOptions(options, ['page', 'ttlMs', 'forceRefresh', 'dedupe'], 'getTag');
		if (typeof tagName !== 'string') {
			throw adapterError('getTag 的标签名必须是文本；数字标签 ID 不是标签名。');
		}
		var tag = adapterText(tagName, 'getTag 的标签名', false);
		var page = adapterOptionalPage(opts.page, 'getTag');
		return cachedRead('/tag/' + encodeURIComponent(tag), pageParams(page), opts);
	}

	/**
	 * User page — `/u/{name}`. The payload has `IsUser`; when true it carries
	 * `UserInfo`, otherwise `UserArray` holds similar names.
	 * [doc] path by user name; [real] unverified. No page/generic parameter.
	 *
	 * User reads are cacheable like the other read-only views. A manual refresh
	 * passes `{forceRefresh: true, dedupe: false}`; validation of the user name
	 * is unchanged.
	 *
	 * @param {string} userName
	 * @param {{ttlMs: number=, forceRefresh: boolean=, dedupe: boolean=}=} options
	 */
	async function getUser(userName, options) {
		var opts = adapterOptions(options, ['ttlMs', 'forceRefresh', 'dedupe'], 'getUser');
		var name = adapterText(userName, 'getUser 的用户名', false);
		return cachedRead('/u/' + encodeURIComponent(name), {}, opts);
	}

	/**
	 * Timeline — `/updates/{标签名}` with an encoded tag-name path segment.
	 * Without a tag it is `/updates/`.
	 * [doc] timeline; [site] public updates use a tag-name path; [real]
	 * unverified. The unproven `?tag=` query form is never sent.
	 *
	 * @param {string=} tagName
	 * @param {{page: (string|number)=}=} options
	 */
	async function getUpdates(tagName, options) {
		var opts = adapterOptions(options, ['page', 'ttlMs', 'forceRefresh', 'dedupe'], 'getUpdates');
		var tag = '';
		if (tagName !== undefined && tagName !== null) {
			if (typeof tagName !== 'string') {
				throw adapterError('getUpdates 的标签名必须是文本。');
			}
			tag = tagName.trim();
		}
		var page = adapterOptionalPage(opts.page, 'getUpdates');
		var suffix = tag ? encodeURIComponent(tag) : '';
		return cachedRead('/updates/' + suffix, pageParams(page), opts);
	}

	/**
	 * Work list — `/topics`, returns `TopicArray`.
	 *
	 * [doc] paginated work-list page with `Page` / `TotalPage`.
	 * [site] public lists use `q`, `page` and `sortby`; the project's old
	 *        `keyword` / `sort` / `order` / `limit` names had no `/api/v1`
	 *        evidence and are rejected rather than forwarded.
	 * [real] The user's local core homepage read passed, but the topics
	 *        parameter check has NOT been run. `q` is sent so the check can
	 *        settle it, but results must not be presented as a verified search.
	 *
	 * `sortby: 'default'` is the upstream default and is omitted. Other values
	 * come from the candidate whitelist; only values confirmed by the local
	 * check may later be advertised by UI.
	 *
	 * @param {{q: string=, page: (string|number)=, sortby: string=}=} options
	 * @returns {Promise<Object>}
	 */
	async function getTopics(options) {
		var opts = adapterOptions(options, ['q', 'page', 'sortby', 'dedupe', 'ttlMs', 'forceRefresh'], 'getTopics');
		var page = adapterPage(opts.page, 'getTopics');
		var q = opts.q === undefined ? '' : adapterText(opts.q, 'getTopics 的 q', true);
		var sortby = adapterTopicSortby(opts.sortby, 'getTopics');

		assertSearchSupported(q);

		var params = { page: String(page) };
		if (q) { params.q = q; }
		if (sortby !== 'default') { params.sortby = sortby; }
		// `dedupe` only controls identical in-flight coalescing; the request
		// gate still serialises every network attempt, including manual
		// refreshes. `forceRefresh` skips the TTL lookup and replaces the entry.
		var cacheOptions = {
			dedupe: opts.dedupe !== false,
			ttlMs: opts.ttlMs,
			forceRefresh: opts.forceRefresh === true
		};
		return cachedRead('/topics', params, cacheOptions);
	}

	/**
	 * Comment list — `/comments/{type}/{id}` where type is topic | channel | blog.
	 * Returns `MainComment` (when present) and `CommentArray`.
	 *
	 * [doc] path and page parameter; [real] unverified. The previous
	 * implementation called `/comments/?id=...`, which was not a documented
	 * path. Page only; no generic limit/sort/order.
	 *
	 * @param {'topic'|'channel'|'blog'} type
	 * @param {string|number} id
	 * @param {{page: (string|number)=}=} options
	 */
	async function getComments(type, id, options) {
		var opts = adapterOptions(options, ['page', 'ttlMs', 'forceRefresh', 'dedupe'], 'getComments');
		var kind = String(type === undefined || type === null ? '' : type).toLowerCase();
		if (['topic', 'channel', 'blog'].indexOf(kind) === -1) {
			throw adapterError('评论类型必须是 topic、channel 或 blog。');
		}
		var target = adapterId(id, 'getComments 的目标 ID');
		var page = adapterOptionalPage(opts.page, 'getComments');
		return cachedRead('/comments/' + kind + '/' + encodeURIComponent(target),
			pageParams(page), opts);
	}

	/**
	 * Favourites — `/favorites` (needs login).
	 * [doc] list endpoint; [real] unverified. Page only.
	 */
	async function getFavorites(options) {
		var opts = adapterOptions(options, ['page', 'ttlMs', 'forceRefresh', 'dedupe'], 'getFavorites');
		var page = adapterOptionalPage(opts.page, 'getFavorites');
		return cachedRead('/favorites', pageParams(page), opts);
	}

	/**
	 * Reading history — `/history` (needs login), returns `HistoryTopics`.
	 * [doc] endpoint; [real] unverified. Page is sent for the local pagination
	 * check; internal paging must stay hidden until that check passes.
	 */
	async function getHistory(options) {
		var opts = adapterOptions(options, ['page', 'ttlMs', 'forceRefresh', 'dedupe'], 'getHistory');
		var page = adapterOptionalPage(opts.page, 'getHistory');
		return cachedRead('/history', pageParams(page), opts);
	}

	/**
	 * Upvote list for a work or channel — `/(t|channel)/{id}/upvotes`.
	 * @param {'t'|'channel'} kind
	 * @param {string|number} id
	 */
	function getUpvotes(kind, id, options) {
		var k = kind === 'channel' ? 'channel' : 't';
		return cachedRead('/' + k + '/' + encodeURIComponent(id) + '/upvotes', {}, options);
	}

	/* ------------------------------------------------------------------ *
	 * JSON actions: /json/{action}
	 * ------------------------------------------------------------------ */

	/**
	 * Batch card lookup for a list of site URLs.
	 * @param {Array<string>|string} urls  JSON-encoded by this function
	 */
	function getInfoByURL(urls, options) {
		var encoded = Array.isArray(urls) ? JSON.stringify(urls) : String(urls);
		return makeRequest('/json/getInfoByURL', { urls: encoded }, options);
	}

	/**
	 * Selectable tag list — `/json/getTags` (needs login). Returns `TagArray` of
	 * [name, topicCount, isMainGroup, colour] tuples.
	 */
	function getJsonTags(options) {
		return makeRequest('/json/getTags', {}, options);
	}

	/**
	 * Main tag groups and badges — `/json/getMainTags`.
	 * @param {{interface: string=}=} options  interface=edit for edit-page mode
	 */
	function getMainTags(options, requestOptions) {
		var params = {};
		if (options && options.interface) { params.interface = options.interface; }
		return makeRequest('/json/getMainTags', params, requestOptions);
	}

	/** Current-user summary — `/json/getMyInfo` (needs login). */
	function getMyInfo(options) {
		return makeRequest('/json/getMyInfo', {}, options);
	}

	/**
	 * User-name search — `/json/getUsersWithSimilarName` (needs login).
	 * @param {string} userName
	 * @param {{length: (string|number)=}=} options
	 */
	function getUsersWithSimilarName(userName, options, requestOptions) {
		var params = { UserName: userName };
		if (options && options.length) { params.Length = options.length; }
		return makeRequest('/json/getUsersWithSimilarName', params, requestOptions);
	}

	/** Contacts — `/json/getContact` (needs login). Returns InboxArr / FriendArr. */
	function getContact(options) {
		return makeRequest('/json/getContact', {}, options);
	}

	/**
	 * Topic lookup by ID — `/json/getTopicByID` (needs login).
	 * The payload is `{ Info: { ID, Title, UserName, Background } }` — a summary,
	 * not a full Topic; use `getNovel()` for content.
	 *
	 * @param {string|number} topicID
	 * @returns {Promise<Object>} the `Info` map
	 */
	async function getTopicByID(topicID, options) {
		var data = await makeRequest('/json/getTopicByID', { TopicID: topicID }, options);
		return (data && data.Info) || {};
	}

	/**
	 * Related-work recommendations — `/json/recommend`.
	 * The spec notes this returns rendered HTML rather than a structured list for
	 * web use, so it is exposed as-is for callers that want it.
	 * @param {{type: string=, id: (string|number)=, title: string=, tags: string=}=} options
	 */
	function recommend(options, requestOptions) {
		var params = {};
		if (options) {
			if (options.type) { params.type = options.type; }
			if (options.id) { params.id = options.id; }
			if (options.title) { params.title = options.title; }
			if (options.tags) { params.tags = options.tags; }
		}
		return makeRequest('/json/recommend', params, requestOptions);
	}

	/* ------------------------------------------------------------------ *
	 * Settings (/settings) — GET reads, POST mutates
	 * ------------------------------------------------------------------ */

	/** Current settings — GET `/settings` (needs login). */
	function getSettings(options) {
		return makeRequest('/settings', {}, options);
	}

	/**
	 * Generic settings mutation.
	 *
	 * Spec: "POST 需登录，以 Action 指定操作。API 请求无需 FormHash."
	 * Sent as a urlencoded form so the browser needs no CORS preflight.
	 *
	 * @param {string} action
	 * @param {Object=} data
	 */
	function settingsAction(action, data, options) {
		var body = Object.assign({}, data || {}, { Action: action });
		return formPost('/settings', body, options);
	}

	/** Update profile fields (UserSex, UserHomepage, UserIntro, Theme, ...). */
	function updateUserInfo(data, options) {
		return settingsAction('UpdateUserInfo', data, options);
	}

	/** Content filter switches (NoRestricted, NoRedTags). */
	function setGrandFilter(data, options) {
		return settingsAction('SetGrandFilter', data, options);
	}

	/** Block list (Users / Tags / Topics as JSON arrays). */
	function setBlackList(data, options) {
		return settingsAction('SetBlackList', data, options);
	}

	/* ------------------------------------------------------------------ *
	 * Search
	 * ------------------------------------------------------------------ */

	/**
	 * Search works through `/topics`.
	 *
	 * [doc] The v1 document describes no dedicated search endpoint.
	 * [site] Main-site lists use `q`, which is the only keyword name this
	 *        adapter sends.
	 * [real] NOT verified. Until the user's local topics parameter check shows
	 *        that `q` actually filters, callers must not present these results
	 *        as a verified search and must not filter the current page client
	 *        side and call that search.
	 *
	 * The adapter still sends `q` so that check can settle the contract. If the
	 * evidence later shows `q` is ignored, set the search support state to
	 * 'unsupported': searchNovels then rejects with ERR_UNSUPPORTED_SEARCH and
	 * the UI must link to FimTale search instead.
	 *
	 * A blank query returns an honest empty result without browsing `/topics`.
	 *
	 * Response field fallback: `TopicArray` is preferred; the legacy `Topics`
	 * spelling is accepted next. If neither is an array, the returned object
	 * carries an explicit empty `TopicArray` and never invents entries. Other
	 * response fields are preserved.
	 *
	 * @param {string} query
	 * @param {{page: (string|number)=, sortby: string=}=} options
	 * @returns {Promise<Object>}
	 */
	async function searchNovels(query, options) {
		var opts = adapterOptions(options, ['page', 'sortby', 'dedupe', 'ttlMs', 'forceRefresh'], 'searchNovels');
		var page = adapterPage(opts.page, 'searchNovels');
		var sortby = adapterTopicSortby(opts.sortby, 'searchNovels');
		var keyword = adapterText(query, 'searchNovels 的 query', true);

		if (!keyword) {
			return { TopicArray: [], Page: 1, TotalPage: 1 };
		}
		var data = await getTopics({
			q: keyword,
			page: page,
			sortby: sortby,
			dedupe: opts.dedupe !== false,
			ttlMs: opts.ttlMs,
			forceRefresh: opts.forceRefresh === true
		});
		return Object.assign({}, data, {
			TopicArray: topicRowsFrom(data, 'searchNovels')
		});
	}

	/* ------------------------------------------------------------------ *
	 * Diagnostics
	 * ------------------------------------------------------------------ */

	/**
	 * Topic ids used to verify that a key pair works, in order.
	 *
	 * Earlier project notes record these against the public site:
	 *   4     — FimTale 用户手册, the id the specification itself uses in its
	 *           examples (`https://fimtale.com/api/v1/t/4`). Recorded as a work.
	 *   18405 — the API specification post, recorded as a chapter of work 4.
	 *   76448 — an independent work hard-coded by earlier revisions.
	 *
	 * [real] unverified: the 2026-11-30 local run exercised the homepage, not
	 * these probes. Trying more than one id means the connection test keeps
	 * validating the *credentials* even if a specific topic is later removed or
	 * made private, instead of reporting a credential failure for an unrelated
	 * reason.
	 */
	var PROBE_TOPIC_IDS = [4, 18405, 76448];

	/**
	 * Verify stored credentials against the live API.
	 *
	 * Reports which probe succeeded so a caller can distinguish "the key is wrong"
	 * from "the probe topic is gone".
	 *
	 * @param {Object=} options
	 * @param {number=} options.probeId  force a specific probe topic
	 * @returns {Promise<{success: boolean, data: (Object|undefined), error: (string|undefined), code: (string|undefined), summary: (Object|undefined), probeId: (number|undefined), attempts: Array<Object>}>}
	 */
	async function testConnection(options) {
		var creds = getStoredCredentials();
		var shape = validateCredentials(creds.apiKey, creds.apiPass);
		if (!shape.ok) {
			return {
				success: false,
				code: 'ERR_BAD_CREDENTIALS',
				error: '凭据格式不正确：' + shape.problems.join('；'),
				attempts: []
			};
		}

		var probes = (options && options.probeId)
			? [options.probeId]
			: PROBE_TOPIC_IDS.slice();

		var attempts = [];
		var lastError = null;

		for (var i = 0; i < probes.length; i++) {
			var probeId = probes[i];
			try {
				// getNovel uses the endpoint read policy: /t/{id} is verified
				// GET, independent of the configured home preference.
				var data = await getNovel(probeId, { dedupe: false });
				var topic = topicFrom(data);
				var currentUser = (data && data.CurrentUser) || {};
				attempts.push({ probeId: probeId, ok: true });
				return {
					success: true,
					data: data,
					probeId: probeId,
					attempts: attempts,
					summary: {
						id: topic.ID,
						title: topic.Title,
						author: topic.UserName,
						isChapter: topic.IsChapter,
						chapterCount: topic.ChapterCount,
						menuLength: menuFrom(data).length,
						user: currentUser.UserName || '(guest)',
						userRole: currentUser.UserRole
					}
				};
			} catch (error) {
				lastError = error;
				attempts.push({
					probeId: probeId,
					ok: false,
					code: error.code,
					status: error.status,
					error: error.message
				});

				// 403 means the key pair is wrong or lacks API permission — every probe
				// would fail identically, so stop rather than make the site answer three
				// times. A 404 means *this* probe topic is gone (deleted or made
				// private), which says nothing about the credentials, so try the next
				// id. A 5xx or network failure is likewise worth another attempt.
				// Both an HTTP 403 and an envelope {Status:0, ErrorCode:403}
				// prove the pair is rejected; further probes would only multiply
				// load without adding information.
				if (Number(error.status) === 403) { break; }
			}
		}

		return {
			success: false,
			error: lastError ? lastError.message : '连接测试失败',
			code: lastError ? lastError.code : 'ERR_UNKNOWN',
			probeId: probes[probes.length - 1],
			attempts: attempts
		};
	}

	/* ------------------------------------------------------------------ *
	 * Exports
	 * ------------------------------------------------------------------ */

	return {
		// configuration
		DEFAULT_ENDPOINT: DEFAULT_ENDPOINT,
		READ_CACHE_TTL_MS: READ_CACHE_TTL_MS,
		READ_CACHE_MAX_ENTRIES: READ_CACHE_MAX_ENTRIES,
		API_KEY_PATTERN: API_KEY_PATTERN,
		API_PASS_PATTERN: API_PASS_PATTERN,
		PROBE_TOPIC_IDS: PROBE_TOPIC_IDS,
		TOPIC_SORTBY_VALUES: TOPIC_SORTBY_VALUES,
		SEARCH_SUPPORT_STATES: SEARCH_SUPPORT_STATES,
		getAPIEndpoint: getAPIEndpoint,
		getReadMethod: readMethodFor,

		// credentials
		getStoredCredentials: getStoredCredentials,
		validateCredentials: validateCredentials,
		hasCredentials: hasCredentials,
		saveCredentials: saveCredentials,
		clearCredentials: clearCredentials,

		// core
		makeRequest: makeRequest,
		requestRead: requestRead,
		clearCache: clearCache,

		// content pages
		getNovel: getNovel,
		getTopic: getTopic,
		getHomePage: getHomePage,
		getBlogposts: getBlogposts,
		getChannels: getChannels,
		getChannel: getChannel,
		getTags: getTags,
		getTag: getTag,
		getUser: getUser,
		getUpdates: getUpdates,
		getTopics: getTopics,
		getComments: getComments,
		getFavorites: getFavorites,
		getHistory: getHistory,
		getUpvotes: getUpvotes,

		// json actions
		getInfoByURL: getInfoByURL,
		getJsonTags: getJsonTags,
		getMainTags: getMainTags,
		getMyInfo: getMyInfo,
		getUsersWithSimilarName: getUsersWithSimilarName,
		getContact: getContact,
		getTopicByID: getTopicByID,
		recommend: recommend,

		// settings
		getSettings: getSettings,
		settingsAction: settingsAction,
		updateUserInfo: updateUserInfo,
		setGrandFilter: setGrandFilter,
		setBlackList: setBlackList,

		// search + diagnostics
		searchNovels: searchNovels,
		getSearchSupport: getSearchSupport,
		setSearchSupport: setSearchSupport,
		testConnection: testConnection,

		// response helpers
		topicFrom: topicFrom,
		topicIdFrom: topicIdFrom,
		topicListFrom: topicListFrom,
		topicRowsFrom: topicRowsFrom,
		homeListsFrom: homeListsFrom,
		menuFrom: menuFrom,
		mainIdFrom: mainIdFrom,
		paginationFrom: paginationFrom,
		pickArray: pickArray
	};
})();

// Backwards compatibility with earlier revisions of this file.
if (typeof NovelAPI !== 'undefined' && !('API_ENDPOINT' in NovelAPI)) {
	NovelAPI.API_ENDPOINT = NovelAPI.getAPIEndpoint();
}
