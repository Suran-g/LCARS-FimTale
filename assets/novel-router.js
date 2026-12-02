/**
 * novel-router.js — query-string router
 * =====================================
 * Part of the LCARS-FimTale project.
 *
 * The reader is a static page, so routes travel in the query string rather than
 * in SPA path segments that would need a server rewrite:
 *
 *   novel-reader.html?view=read&id=4&chapter=5
 *   novel-reader.html?view=search&q=dragon&sortby=views&page=2
 *
 * Responsibilities stay deliberately small: parse an approved route, generate
 * a canonical URL, push/replace history and fan `popstate` out to subscribers.
 * DOM rendering belongs to the page entry (assets/novel-reader.js).
 *
 * Public API:
 *   NovelRouter.parse(url)             -> {view,id,type,q,sortby,page,chapter}
 *   NovelRouter.toUrl(route)           -> canonical relative URL
 *   NovelRouter.navigate(route, opts)  -> pushState (or replaceState)
 *   NovelRouter.start(handler)         -> unsubscribe function
 *
 * Security: upstream/user values are only ever handled through URLSearchParams
 * and plain strings. Nothing here builds markup or concatenates raw attribute
 * values; callers must render every route value with textContent.
 */
(function (root) {
	'use strict';

	// The approved route surface. Anything else is corrected to the home view.
	var VIEWS = Object.freeze([
		'home', 'topics', 'hot', 'latest', 'search', 'read', 'comments',
		'favorites', 'history', 'tags', 'tag', 'channels', 'channel', 'user',
		'updates'
	]);

	// Resource types the query string may carry. Unknown types never reach UI.
	var TYPES = Object.freeze(['topic', 'novel', 'user', 'channel', 'tag', 'update']);

	// Mirror of NovelAPI.TOPIC_SORTBY_VALUES (Task 5) for the router-only unit
	// harness. The live API list is preferred whenever it is loaded.
	var FALLBACK_SORTBY_VALUES = Object.freeze([
		'default', 'publish', 'update', 'lasttime',
		'wordcount', 'replies', 'views', 'rating'
	]);

	var MAX_QUERY_LENGTH = 200;
	var MAX_RESOURCE_LENGTH = 128;
	var CONTROL_CHARS = /[\u0000-\u001F\u007F]/;
	var READ_ID_PATTERN = /^[0-9][0-9A-Za-z_~-]*$/;

	function sortbyValues() {
		var api = root.NovelAPI;
		if (api && Array.isArray(api.TOPIC_SORTBY_VALUES) && api.TOPIC_SORTBY_VALUES.length) {
			return api.TOPIC_SORTBY_VALUES;
		}
		return FALLBACK_SORTBY_VALUES;
	}

	/* ------------------------------------------------------------------ *
	 * Value validation
	 * ------------------------------------------------------------------ */

	function trimmed(value) {
		if (value === null || value === undefined) { return null; }
		var text = String(value).trim();
		return text ? text : null;
	}

	/** Free-text query values: bounded, trimmed and control-character free. */
	function queryText(value) {
		var text = trimmed(value);
		if (text === null || text.length > MAX_QUERY_LENGTH || CONTROL_CHARS.test(text)) {
			return null;
		}
		return text;
	}

	/** Positive integer pages; invalid values fall back to page 1. */
	function pageNumber(value) {
		if (value === null || value === undefined) { return 1; }
		if (typeof value === 'number' && !Number.isSafeInteger(value)) { return 1; }
		var text = String(value).trim();
		if (!/^[1-9][0-9]*$/.test(text)) { return 1; }
		var number = Number(text);
		return Number.isSafeInteger(number) && number > 0 ? number : 1;
	}

	/**
	 * Resource identifiers. FimTale topic IDs are numeric, but the reader has
	 * always also deep-linked safe diagnostic tokens (for example the redaction
	 * regression's "4-<credential>"). Numeric ids become numbers; a token that
	 * starts with a digit and stays within a conservative alphabet remains a
	 * string. Everything else is rejected so typo'ed or hostile routes cannot
	 * become API paths.
	 */
	function resourceId(value) {
		if (value === null || value === undefined) { return null; }
		if (typeof value === 'number') {
			return Number.isSafeInteger(value) && value > 0 ? value : null;
		}
		var text = String(value).trim();
		if (!text || text.length > MAX_RESOURCE_LENGTH || CONTROL_CHARS.test(text)) {
			return null;
		}
		if (/^0+$/.test(text)) { return null; }
		if (!READ_ID_PATTERN.test(text)) { return null; }
		if (/^[1-9][0-9]*$/.test(text)) {
			var number = Number(text);
			return Number.isSafeInteger(number) ? number : null;
		}
		return text;
	}

	/**
	 * Tag, channel-name and username values travel as encoded query values.
	 * They may contain spaces and non-ASCII text but never control characters
	 * or characters that could confuse later path construction.
	 */
	function resourceName(value) {
		var text = trimmed(value);
		if (text === null || text.length > 100 || CONTROL_CHARS.test(text)) { return null; }
		if (/[<>"'`\\]/.test(text)) { return null; }
		return text;
	}

	function sortbyValue(value) {
		var text = trimmed(value);
		if (text === null) { return null; }
		var normalized = text.toLowerCase();
		if (normalized === 'default') { return null; }
		return sortbyValues().indexOf(normalized) === -1 ? null : normalized;
	}

	function typeValue(value, fallback) {
		var text = trimmed(value);
		if (text === null) { return fallback; }
		var normalized = text.toLowerCase();
		return TYPES.indexOf(normalized) === -1 ? fallback : normalized;
	}

	/* ------------------------------------------------------------------ *
	 * Parsing
	 * ------------------------------------------------------------------ */

	function paramsFrom(url) {
		var raw = url === null || url === undefined ? '' : String(url).trim();
		var query = '';
		if (raw.charAt(0) === '?') {
			query = raw.slice(1);
		} else {
			var question = raw.indexOf('?');
			if (question !== -1) {
				query = raw.slice(question + 1);
			} else if (raw.indexOf('=') !== -1 && raw.indexOf('/') === -1 && raw.charAt(0) !== '#') {
				// Accept a bare query string ("view=hot&id=4") for tests and callers
				// that already split the URL themselves.
				query = raw;
			}
		}
		var hash = query.indexOf('#');
		if (hash !== -1) { query = query.slice(0, hash); }
		try {
			return new URLSearchParams(query);
		} catch (e) {
			return new URLSearchParams();
		}
	}

	function emptyRoute() {
		return {
			view: 'home',
			id: null,
			type: null,
			q: null,
			sortby: null,
			page: 1,
			chapter: null
		};
	}

	function resolveView(params) {
		var explicit = trimmed(params.get('view'));
		if (explicit !== null) {
			var normalized = explicit.toLowerCase();
			return VIEWS.indexOf(normalized) === -1 ? 'home' : normalized;
		}
		// Legacy deep links had no `view`: ?id= / ?novel= / ?chapter= opened a read.
		if (params.has('id') || params.has('novel') || params.has('chapter')) {
			return 'read';
		}
		return 'home';
	}

	/**
	 * Parse any absolute/relative URL or query string into the canonical route
	 * shape. Invalid routes collapse to a safe fallback (home, page 1, no
	 * sortby) rather than throwing or producing a partial route.
	 *
	 * @param {string=} url
	 * @returns {{view: string, id: (string|number|null), type: (string|null), q: (string|null), sortby: (string|null), page: number, chapter: (string|number|null)}}
	 */
	function parse(url) {
		var params = paramsFrom(url);
		var view = resolveView(params);
		var route = emptyRoute();
		route.view = view;

		switch (view) {
			case 'read': {
				var id = resourceId(params.get('id'));
				if (id === null) { id = resourceId(params.get('novel')); }
				var chapter = resourceId(params.get('chapter'));
				if (id === null) {
					if (chapter === null) { return emptyRoute(); }
					id = chapter;
				}
				route.id = id;
				route.chapter = chapter;
				route.type = typeValue(params.get('type'), null);
				break;
			}
			case 'comments': {
				var commentId = resourceId(params.get('id'));
				if (commentId === null) { return emptyRoute(); }
				route.id = commentId;
				route.type = typeValue(params.get('type'), 'topic');
				route.page = pageNumber(params.get('page'));
				break;
			}
			case 'channel': {
				var channelId = resourceId(params.get('id'));
				if (channelId === null) { return emptyRoute(); }
				route.id = channelId;
				route.page = pageNumber(params.get('page'));
				break;
			}
			case 'tag':
			case 'updates': {
				var tagName = resourceName(params.get('id'));
				if (tagName === null) { return emptyRoute(); }
				route.id = tagName;
				route.page = pageNumber(params.get('page'));
				break;
			}
			case 'user': {
				var userName = resourceName(params.get('id'));
				if (userName === null) { return emptyRoute(); }
				route.id = userName;
				route.page = pageNumber(params.get('page'));
				break;
			}
			case 'topics':
			case 'search': {
				route.q = queryText(params.get('q'));
				route.sortby = sortbyValue(params.get('sortby'));
				route.page = pageNumber(params.get('page'));
				break;
			}
			case 'hot':
			case 'latest':
			case 'favorites':
			case 'history':
			case 'tags':
			case 'channels': {
				route.page = pageNumber(params.get('page'));
				break;
			}
			default:
				// home: no query context survives canonicalisation.
				break;
		}

		return route;
	}

	/* ------------------------------------------------------------------ *
	 * URL generation
	 * ------------------------------------------------------------------ */

	function buildParts(route) {
		if (!route || typeof route !== 'object') { return null; }
		var view = typeof route.view === 'string' ? route.view.trim().toLowerCase() : '';
		if (VIEWS.indexOf(view) === -1) { return null; }

		var id = null;
		var type = null;
		var chapter = null;
		var q = null;
		var sortby = null;
		var page = 1;

		switch (view) {
			case 'read': {
				id = resourceId(route.id);
				chapter = resourceId(route.chapter);
				if (id === null) {
					if (chapter === null) { return null; }
					id = chapter;
				}
				type = typeValue(route.type, null);
				break;
			}
			case 'comments':
				id = resourceId(route.id);
				if (id === null) { return null; }
				type = typeValue(route.type, 'topic');
				page = pageNumber(route.page);
				break;
			case 'channel':
				id = resourceId(route.id);
				if (id === null) { return null; }
				page = pageNumber(route.page);
				break;
			case 'tag':
			case 'updates':
			case 'user':
				id = resourceName(route.id);
				if (id === null) { return null; }
				page = pageNumber(route.page);
				break;
			case 'topics':
			case 'search':
				q = queryText(route.q);
				sortby = sortbyValue(route.sortby);
				page = pageNumber(route.page);
				break;
			case 'hot':
			case 'latest':
			case 'favorites':
			case 'history':
			case 'tags':
			case 'channels':
				page = pageNumber(route.page);
				break;
			default:
				break;
		}

		var params = new URLSearchParams();
		params.append('view', view);
		if (id !== null) { params.append('id', String(id)); }
		if (type !== null) { params.append('type', type); }
		if (chapter !== null) { params.append('chapter', String(chapter)); }
		if (q !== null) { params.append('q', q); }
		if (sortby !== null) { params.append('sortby', sortby); }
		if (page > 1) { params.append('page', String(page)); }
		return params.toString();
	}

	/**
	 * Canonical relative URL. Invalid route objects collapse to the home route,
	 * mirroring parse()'s safe fallback.
	 * @param {Object} route
	 * @returns {string}
	 */
	function toUrl(route) {
		var query = buildParts(route);
		// Home is the default view, so its canonical URL is the bare page. This
		// also keeps the existing classic-standard -> novel-reader navigation
		// link ending at novel-reader.html instead of inventing a query.
		if (!query || query === 'view=home') { return 'novel-reader.html'; }
		return 'novel-reader.html?' + query;
	}

	/* ------------------------------------------------------------------ *
	 * History and subscribers
	 * ------------------------------------------------------------------ */

	var handlers = [];
	var listening = false;

	function stateFor(route) {
		return {
			lcarsRoute: {
				view: route.view,
				id: route.id,
				type: route.type,
				q: route.q,
				sortby: route.sortby,
				page: route.page,
				chapter: route.chapter
			}
		};
	}

	function sameLocation(url) {
		try {
			var target = new URL(url, root.location.href);
			return target.pathname === root.location.pathname && target.search === root.location.search;
		} catch (e) {
			return false;
		}
	}

	function writeHistory(url, replace, state) {
		if (!root.history) { return; }
		try {
			if (replace && typeof root.history.replaceState === 'function') {
				root.history.replaceState(state, '', url);
			} else if (typeof root.history.pushState === 'function') {
				root.history.pushState(state, '', url);
			}
		} catch (e) {
			// History can be unavailable in sandboxed frames; routing still works.
		}
	}

	function dispatch(route, meta) {
		for (var i = 0; i < handlers.length; i++) {
			try {
				handlers[i](route, meta || { source: 'unknown' });
			} catch (error) {
				if (typeof console !== 'undefined' && console.error) {
					console.error('NovelRouter subscriber failed: ' + (error && error.message ? error.message : error));
				}
			}
		}
	}

	function onPopState() {
		var route = parse(root.location ? root.location.href : '');
		var canonical = toUrl(route);
		if (!sameLocation(canonical)) {
			writeHistory(canonical, true, stateFor(route));
		}
		dispatch(route, { source: 'popstate' });
	}

	/**
	 * Navigate to a route. Identical canonical URLs use replaceState so repeated
	 * clicks do not grow history; `opts.replace` forces replacement.
	 *
	 * @param {Object} route
	 * @param {{replace: boolean=}=} options
	 * @returns {Object} the canonical route that was rendered
	 */
	function navigate(route, options) {
		var opts = options || {};
		var canonical = toUrl(route);
		var parsed = parse(canonical);
		var replace = opts.replace === true || sameLocation(canonical);
		writeHistory(canonical, replace, stateFor(parsed));
		dispatch(parsed, { source: 'navigate' });
		return parsed;
	}

	/**
	 * Subscribe to route changes (popstate and navigate). The handler receives
	 * (route, {source: 'navigate'|'popstate'}); initial rendering is the page
	 * entry's responsibility, so start() never invokes the handler itself.
	 *
	 * @param {(route: Object, meta: Object) => void} handler
	 * @returns {Function} unsubscribe
	 */
	function start(handler) {
		if (typeof handler !== 'function') {
			return function () {};
		}
		handlers.push(handler);
		if (!listening && typeof root.addEventListener === 'function') {
			root.addEventListener('popstate', onPopState);
			listening = true;
		}

		var active = true;
		return function unsubscribe() {
			if (!active) { return; }
			active = false;
			var index = handlers.indexOf(handler);
			if (index !== -1) { handlers.splice(index, 1); }
			if (listening && handlers.length === 0 && typeof root.removeEventListener === 'function') {
				root.removeEventListener('popstate', onPopState);
				listening = false;
			}
		};
	}

	root.NovelRouter = {
		VIEWS: VIEWS,
		parse: parse,
		toUrl: toUrl,
		navigate: navigate,
		start: start
	};
})(typeof window !== 'undefined' ? window : globalThis);
