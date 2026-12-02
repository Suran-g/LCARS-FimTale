/**
 * novel-security.js — shared safe rendering and diagnostic redaction
 * =================================================================
 * Part of the LCARS-FimTale project.
 *
 * Remote HTML is parsed in an inert document and rebuilt from a small
 * allow-list. URLs are rejected when they contain ASCII controls, resolved
 * with the platform URL parser, and checked against purpose-specific scheme
 * allow-lists. No remote string is ever assigned to innerHTML.
 *
 * Public API:
 *   NovelSecurity.safeUrl(value, {kind: 'link'|'image', base}) -> string|null
 *   NovelSecurity.sanitizeHtml(html) -> DocumentFragment
 *   NovelSecurity.redactSecrets(value, credentials?) -> string
 */
(function (root) {
	'use strict';

	var ASCII_CONTROL = /[\u0000-\u001F\u007F]/;
	var LINK_PROTOCOLS = { 'https:': true, 'http:': true, 'mailto:': true };
	var IMAGE_PROTOCOLS = { 'https:': true };

	/**
	 * Resolve and validate a remote URL for one specific rendering purpose.
	 * Protocol-relative URLs are rejected rather than inheriting the page's
	 * scheme; callers must receive an explicit HTTPS URL for remote images.
	 *
	 * @param {*} value
	 * @param {{kind: ('link'|'image'), base: (string|URL|undefined)}} options
	 * @returns {string|null}
	 */
	function safeUrl(value, options) {
		if (value === null || value === undefined) { return null; }
		var raw = String(value);
		if (!raw.trim() || ASCII_CONTROL.test(raw)) { return null; }

		var opts = options || {};
		var kind = opts.kind || 'link';
		if (kind !== 'link' && kind !== 'image') { return null; }

		var candidate = raw.trim();
		// new URL treats //, /\\ and backslash prefixes as network-path
		// references for HTTP(S) bases. None are accepted from remote data.
		if (candidate.charAt(0) === '\\' ||
			(candidate.charAt(0) === '/' && (candidate.charAt(1) === '/' || candidate.charAt(1) === '\\'))) {
			return null;
		}

		var base = opts.base;
		if (base === undefined && root.document) { base = root.document.baseURI; }

		var parsed;
		try {
			parsed = base === undefined ? new URL(candidate) : new URL(candidate, String(base));
		} catch (e) {
			return null;
		}

		var protocols = kind === 'image' ? IMAGE_PROTOCOLS : LINK_PROTOCOLS;
		return Object.prototype.hasOwnProperty.call(protocols, parsed.protocol) ? parsed.href : null;
	}

	var ALLOWED_TAGS = {
		P: [], BR: [], HR: [],
		H1: [], H2: [], H3: [], H4: [], H5: [], H6: [],
		STRONG: [], B: [], EM: [], I: [], U: [], S: [], DEL: [], SUP: [], SUB: [],
		UL: [], OL: [], LI: [], DL: [], DT: [], DD: [],
		BLOCKQUOTE: [], PRE: [], CODE: [], SPAN: [], DIV: [],
		TABLE: [], THEAD: [], TBODY: [], TFOOT: [], TR: [], TD: [], TH: [],
		FIGURE: [], FIGCAPTION: [], SECTION: [], ARTICLE: [],
		A: ['href', 'title'],
		IMG: ['src', 'alt', 'title', 'width', 'height']
	};

	/**
	 * Sanitize remote rich text. Disallowed elements are unwrapped: their
	 * children are copied as text/allowed formatting, never as live markup.
	 * Unsafe URL attributes are omitted entirely.
	 *
	 * @param {*} html
	 * @returns {DocumentFragment}
	 */
	function sanitizeHtml(html) {
		var document = root.document;
		if (!document) { throw new Error('NovelSecurity.sanitizeHtml requires a browser document'); }

		var output = document.createDocumentFragment();
		if (html === null || html === undefined || html === '') { return output; }

		var parsed = new root.DOMParser().parseFromString(String(html), 'text/html');

		function copyChildren(sourceParent, targetParent) {
			Array.prototype.forEach.call(sourceParent.childNodes, function (child) {
				if (child.nodeType === 3) {
					targetParent.appendChild(document.createTextNode(child.nodeValue));
					return;
				}
				if (child.nodeType !== 1) { return; }

				var tag = child.tagName.toUpperCase();
				if (!Object.prototype.hasOwnProperty.call(ALLOWED_TAGS, tag)) {
					copyChildren(child, targetParent);
					return;
				}

				var clean = document.createElement(tag.toLowerCase());
				ALLOWED_TAGS[tag].forEach(function (attribute) {
					var value = child.getAttribute(attribute);
					if (value === null) { return; }

					if (attribute === 'href') {
						var href = safeUrl(value, { kind: 'link', base: document.baseURI });
						if (href !== null) {
							clean.setAttribute('href', href);
							clean.setAttribute('target', '_blank');
							clean.setAttribute('rel', 'noopener noreferrer nofollow');
						}
						return;
					}
					if (attribute === 'src') {
						var src = safeUrl(value, { kind: 'image', base: document.baseURI });
						if (src !== null) { clean.setAttribute('src', src); }
						return;
					}
					clean.setAttribute(attribute, value);
				});

				if (tag === 'IMG') {
					clean.setAttribute('loading', 'lazy');
					clean.setAttribute('referrerpolicy', 'no-referrer');
				}
				copyChildren(child, clean);
				targetParent.appendChild(clean);
			});
		}

		copyChildren(parsed.body, output);
		return output;
	}

	var SECRET_NAME = /^(?:api_?key|api_?pass|token|secret|password)$/i;

	function addCredentialValues(value, secrets) {
		if (value === null || value === undefined) { return; }
		if (typeof value === 'string' || typeof value === 'number') {
			var secret = String(value);
			if (secret && secrets.indexOf(secret) === -1) { secrets.push(secret); }
			return;
		}
		if (Array.isArray(value)) {
			value.forEach(function (entry) { addCredentialValues(entry, secrets); });
			return;
		}
		if (typeof value === 'object') {
			Object.keys(value).forEach(function (key) {
				if (SECRET_NAME.test(key)) { addCredentialValues(value[key], secrets); }
			});
		}
	}

	function replaceLiteral(value, secret) {
		return value.split(secret).join('[redacted]');
	}

	/**
	 * Convert a diagnostic to text and mask stored/explicit credentials. Query
	 * parameter values are also masked by name so an error cannot replay a
	 * credential-bearing request URL when no credential object was supplied.
	 *
	 * @param {*} value
	 * @param {(Object|Array|string)=} credentials
	 * @returns {string}
	 */
	function redactSecrets(value, credentials) {
		var result = value === null || value === undefined ? '' : String(value);
		var secrets = [];
		var source = credentials;
		if (source === undefined && root.NovelAPI && typeof root.NovelAPI.getStoredCredentials === 'function') {
			try { source = root.NovelAPI.getStoredCredentials(); } catch (e) { source = null; }
		}
		addCredentialValues(source, secrets);
		secrets.sort(function (a, b) { return b.length - a.length; });

		secrets.forEach(function (secret) {
			result = replaceLiteral(result, secret);
			var encoded = encodeURIComponent(secret);
			if (encoded !== secret) { result = replaceLiteral(result, encoded); }
			var formEncoded = encoded.replace(/%20/g, '+');
			if (formEncoded !== secret && formEncoded !== encoded) {
				result = replaceLiteral(result, formEncoded);
			}
		});

		return result.replace(/([?&](?:api_?key|api_?pass|token|secret|password)=)[^&#\s]*/gi,
			'$1[redacted]');
	}

	root.NovelSecurity = {
		safeUrl: safeUrl,
		sanitizeHtml: sanitizeHtml,
		redactSecrets: redactSecrets
	};
})(typeof window !== 'undefined' ? window : globalThis);
