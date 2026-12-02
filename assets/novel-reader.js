/**
 * novel-reader.js — reader page entry
 * ===================================
 * Part of the LCARS-FimTale project.
 *
 * The reader's business code used to live in an inline <script> block in
 * novel-reader.html. It now lives here so the page can run under a strict
 * script-src 'self' policy. Behaviour is unchanged; the inline onclick
 * attributes were replaced by delegated data-* actions.
 *
 * Public entry point:
 *   NovelReader.init()   initialise the page once (also called automatically)
 */
/**
 * LCARS-FimTale novel reader
 * --------------------------
 * Shared behaviour that used to be duplicated here (interface helpers,
 * the clock/device/network readouts, playSound, playSoundAndRedirect,
 * topFunction) now lives in assets/lcars-ui.js and is reached through
 * window.LCARSUI. The data cascade on this page declares its own readout
 * prefix with data-lcars-readout="dc" on the wrapper element. Remote HTML,
 * URLs and diagnostic redaction are centralised in assets/novel-security.js.
 */
(function () {
	'use strict';

	var UI = window.LCARSUI;
	var Security = window.NovelSecurity;
	var Router = window.NovelRouter;
	var NovelUI = window.NovelUI;
	var Progress = window.NovelProgress;

	// The project has no verified deep search URL for the main site, so the
	// unsupported-search escape hatch points at the site itself rather than
	// inventing a route.
	var MAIN_SITE_URL = 'https://fimtale.com/';

	/* -------------------------------------------------------------- *
	 * Helpers
	 * -------------------------------------------------------------- */

	/** @param {string} id */
	function el(id) {
		return document.getElementById(id);
	}

	function setText(id, value) {
		var node = el(id);
		if (!node) { return; }
		node.textContent = (value === null || value === undefined) ? '' : String(value);
	}

	function show(id, visible) {
		var node = el(id);
		if (node) { node.style.display = visible ? 'block' : 'none'; }
	}

	/* -------------------------------------------------------------- *
	 * State
	 * -------------------------------------------------------------- */

	var currentNovelId = null;
	var currentChapterMenu = [];
	var currentChapterIndex = -1;
	var currentMainId = null;
	var currentIsChapter = false;

	// The read session whose scroll position may be written to local progress.
	// It is bound to the navigation generation so a stale response cannot save.
	var activeRead = null;
	var progressTimer = null;

	/**
	 * Navigation generation. Every route change increments it; every async
	 * success, error and finally branch must call isCurrent() before touching
	 * the DOM, sections, loading state or scroll position.
	 */
	var generation = 0;

	function isCurrent(gen) {
		return gen === generation;
	}

	/** All UI navigation goes through the router, never direct view mutation. */
	function navigateRoute(route, options) {
		if (!Router || typeof Router.navigate !== 'function') { return null; }
		return Router.navigate(route, options);
	}

	/** Open a work/topic in the read view. */
	function openNovel(novelId) {
		navigateRoute({ view: 'read', id: novelId });
	}

	/** Renderer callbacks receive the normalised item, not a bare id. */
	function openTopicItem(item) {
		if (!item || item.id === null || item.id === undefined) { return; }
		openNovel(item.id);
	}

	/**
	 * Open one chapter of the current work. The main work id stays in `id` and
	 * the chapter id travels in `chapter`; a standalone chapter link uses the
	 * chapter id for both so it still opens directly.
	 */
	function openChapter(chapterId) {
		// Prefer the parent work recovered from ParentInfo. When the response did
		// not identify a parent, a chapter stays a standalone chapter link rather
		// than rewriting the next chapter id into a main-work id.
		var mainId = (currentMainId !== null && currentMainId !== undefined)
			? currentMainId
			: null;
		if (mainId === null && !currentIsChapter && currentNovelId !== null) {
			mainId = currentNovelId;
		}
		if (mainId === null || mainId === undefined) {
			navigateRoute({ view: 'read', id: chapterId, chapter: chapterId });
			return;
		}
		if (String(mainId) === String(chapterId)) {
			navigateRoute({ view: 'read', id: mainId });
			return;
		}
		navigateRoute({ view: 'read', id: mainId, chapter: chapterId });
	}

	/** Channel ids must never be sent to /t/{id}. */
	function openChannel(channelId) {
		navigateRoute({ view: 'channel', id: channelId });
	}

	/** Public user profile entry for the author of the current read view. */
	function openUser(userName) {
		if (typeof userName !== 'string' || !userName.trim()) { return; }
		navigateRoute({ view: 'user', id: userName.trim() });
	}

	/** A chapter whose parent work is unknown has no safe comments target. */
	function commentsEntryUnavailable() {
		return Boolean(currentIsChapter) &&
			(currentMainId === null || currentMainId === undefined);
	}

	/**
	 * Keep the comments entry honest: a chapter with no ParentInfo must not
	 * fall back to its own chapter id. Disable it and explain why.
	 */
	function updateCommentsEntry() {
		var button = el('comments-btn');
		var note = el('comments-entry-note');
		var unavailable = commentsEntryUnavailable();

		if (button) {
			button.disabled = unavailable;
			if (unavailable) {
				button.setAttribute('aria-label', '该章节未提供所属作品信息，无法打开所属作品评论');
			} else {
				button.removeAttribute('aria-label');
			}
		}
		if (note) {
			if (unavailable) {
				note.textContent = '该章节未提供所属作品信息，无法定位所属作品评论；可在 FimTale 主站查看。';
				note.hidden = false;
			} else {
				note.textContent = '';
				note.hidden = true;
			}
		}
	}

	/**
	 * In-app comments entry for the current work. A chapter's comments belong
	 * to the main work recovered from ParentInfo, never to the chapter id.
	 */
	function openCommentsForCurrent() {
		if (commentsEntryUnavailable()) { return; }
		var target = (currentMainId !== null && currentMainId !== undefined)
			? currentMainId
			: currentNovelId;
		if (target === null || target === undefined) { return; }
		navigateRoute({ view: 'comments', type: 'topic', id: target });
	}

	/** Clone every route field so a retry keeps the original context exactly. */
	function cloneRoute(route) {
		return {
			view: route.view,
			id: route.id,
			type: route.type,
			q: route.q,
			sortby: route.sortby,
			page: route.page,
			chapter: route.chapter
		};
	}

	/** Official FimTale work URL for a validated topic id, else the site root. */
	function officialTopicUrl(id) {
		if (id === null || id === undefined) { return MAIN_SITE_URL; }
		var text = String(id);
		if (!/^[0-9][0-9A-Za-z_~-]*$/.test(text)) { return MAIN_SITE_URL; }
		return 'https://fimtale.com/t/' + encodeURIComponent(text);
	}

	/** Only read-only official FimTale links are offered for comment actions. */
	function officialCommentUrl(type, id) {
		if (type === 'topic') { return officialTopicUrl(id); }
		return MAIN_SITE_URL;
	}

	function safeOfficialHref(url) {
		if (!Security || typeof Security.safeUrl !== 'function') { return null; }
		var safe = Security.safeUrl(url, { kind: 'link' });
		if (!safe) { return null; }
		try {
			var parsed = new URL(safe);
			if (parsed.protocol !== 'https:') { return null; }
			if (!/(^|\.)fimtale\.com$/i.test(parsed.hostname)) { return null; }
			return parsed.href;
		} catch (e) {
			return null;
		}
	}

	/* -------------------------------------------------------------- *
	 * Local reading progress
	 * -------------------------------------------------------------- */

	function setProgressStatus(message) {
		var node = el('progress-status');
		if (!node) { return; }
		node.textContent = message || '';
		node.hidden = !message;
	}

	function currentScrollRatio() {
		var doc = document.documentElement;
		var viewport = window.innerHeight || (doc ? doc.clientHeight : 0) || 0;
		var maximum = (doc ? doc.scrollHeight : 0) - viewport;
		if (!isFinite(maximum) || maximum <= 0) { return 0; }
		var offset = window.scrollY || window.pageYOffset || (doc ? doc.scrollTop : 0) || 0;
		var ratio = offset / maximum;
		if (!isFinite(ratio)) { return 0; }
		return Math.max(0, Math.min(1, ratio));
	}

	function scrollToRatio(ratio) {
		var doc = document.documentElement;
		var viewport = window.innerHeight || (doc ? doc.clientHeight : 0) || 0;
		var maximum = (doc ? doc.scrollHeight : 0) - viewport;
		var top = maximum > 0
			? Math.round(maximum * Math.max(0, Math.min(1, ratio)))
			: 0;
		window.scrollTo({ top: top, behavior: 'auto' });
	}

	function saveActiveProgress(ratio) {
		if (!Progress || !activeRead) { return; }
		var value = typeof ratio === 'number' ? ratio : currentScrollRatio();
		var result = Progress.save({
			mainId: activeRead.mainId,
			chapterId: activeRead.chapterId,
			title: activeRead.title,
			scrollRatio: value
		});
		if (result && result.ok) {
			progressOperationWarning = '';
			if (!Progress.getStorageIssue()) { setProgressStatus(''); }
		} else if (result && result.reason === 'storage') {
			setProgressStatus('无法保存本地阅读进度：浏览器存储不可用或已满。');
		}
	}

	/** Save the current read position before the route generation changes. */
	function flushActiveProgress() {
		if (progressTimer) {
			clearTimeout(progressTimer);
			progressTimer = null;
		}
		if (!Progress || !activeRead) { return; }
		if (activeRead.generation !== generation) { return; }
		saveActiveProgress(currentScrollRatio());
	}

	function scheduleProgressSave() {
		if (!Progress || !activeRead) { return; }
		if (progressTimer) { clearTimeout(progressTimer); }
		progressTimer = setTimeout(function () {
			progressTimer = null;
			flushActiveProgress();
		}, 250);
	}

	function openProgressEntry(item) {
		if (!item || item.mainId === null || item.mainId === undefined) { return; }
		var mainId = item.mainId;
		var chapterId = item.chapterId;
		if (chapterId !== null && chapterId !== undefined && String(chapterId) !== String(mainId)) {
			navigateRoute({ view: 'read', id: mainId, chapter: chapterId });
			return;
		}
		navigateRoute({ view: 'read', id: mainId });
	}

	var progressOperationWarning = '';

	/** Storage read/remove/clear failures are surfaced, never silently blank. */
	function renderProgressHosts() {
		if (!NovelUI || typeof NovelUI.renderContinueReading !== 'function') { return; }
		var entries = Progress ? Progress.list() : [];
		var issue = Progress && typeof Progress.getStorageIssue === 'function'
			? Progress.getStorageIssue()
			: null;
		var warning = '';
		if (issue === 'read' || issue === 'unavailable') {
			warning = '无法读取本地阅读进度：浏览器存储不可用。';
		} else if (progressOperationWarning) {
			warning = progressOperationWarning;
		} else if (issue === 'write') {
			warning = '无法更新本地阅读进度：浏览器存储不可用。';
		}

		var options = {
			onOpen: openProgressEntry,
			onRemove: function (mainId) {
				var removed = Progress ? Progress.remove(mainId) : false;
				var currentIssue = Progress ? Progress.getStorageIssue() : null;
				progressOperationWarning = (!removed && currentIssue)
					? '无法更新本地阅读进度：浏览器存储不可用。'
					: '';
				renderProgressHosts();
			},
			onClear: function () {
				var cleared = Progress ? Progress.clear() : false;
				var currentIssue = Progress ? Progress.getStorageIssue() : null;
				progressOperationWarning = (!cleared && currentIssue)
					? '无法更新本地阅读进度：浏览器存储不可用。'
					: '';
				renderProgressHosts();
			}
		};
		['home-progress', 'catalog-progress'].forEach(function (id) {
			var host = el(id);
			if (!host) { return; }
			NovelUI.renderContinueReading(host, entries, options);
			if (warning) {
				var note = document.createElement('p');
				note.className = 'progress-status';
				note.textContent = warning;
				host.appendChild(note);
				host.hidden = false;
			}
		});
	}

	/**
	 * Run after the chapter has rendered and become visible. Restoring scroll
	 * and writing progress both check the generation first, so a stale response
	 * can neither move the page nor overwrite a newer reading position.
	 */
	function settleReadView(route, gen, info) {
		if (!isCurrent(gen)) { return; }

		var stored = Progress ? Progress.get(info.mainId) : null;
		var restore = 0;
		if (stored && String(stored.chapterId) === String(info.chapterId) &&
				isFinite(Number(stored.scrollRatio))) {
			restore = Math.max(0, Math.min(1, Number(stored.scrollRatio)));
		}

		if (restore > 0) {
			scrollToRatio(restore);
		} else {
			window.scrollTo({ top: 0, behavior: 'auto' });
		}

		activeRead = {
			generation: gen,
			mainId: info.mainId,
			chapterId: info.chapterId,
			title: info.title
		};

		if (Progress && Progress.getStorageIssue() === 'read') {
			setProgressStatus('无法读取本地阅读进度：浏览器存储不可用。');
		} else {
			setProgressStatus('');
		}

		saveActiveProgress(restore);
		renderProgressHosts();
	}

	/**
	 * Table-of-contents cache, keyed by main work id.
	 *
	 * Verified against the live API: every `/t/{id}` response — the work's
	 * first page AND every chapter — carries the same `Menu`, and the work is
	 * identified by `ParentInfo.ID` (there is no `MainID` field). The cache is
	 * therefore only an optimisation to avoid re-reading an identical menu; the
	 * response's own `Menu` is always preferred.
	 */
	var menuCache = Object.create(null);
	var MENU_CACHE_LIMIT = 12;

	/**
	 * @param {string|number} mainId
	 * @param {Array} menu
	 */
	function cacheMenu(mainId, menu) {
		if (!mainId || !Array.isArray(menu) || !menu.length) { return; }
		var keys = Object.keys(menuCache);
		if (keys.length >= MENU_CACHE_LIMIT && !menuCache[mainId]) {
			delete menuCache[keys[0]];
		}
		menuCache[mainId] = menu;
	}

	/**
	 * @param {(string|number|null)} mainId
	 * @returns {Array}
	 */
	function cachedMenu(mainId) {
		if (!mainId) { return []; }
		return menuCache[mainId] || [];
	}

	/* -------------------------------------------------------------- *
	 * Scoring
	 * -------------------------------------------------------------- */

	/**
	 * Weighted 0-10 score from the API's engagement fields.
	 * @returns {number}
	 */
	function calculateScore(views, upvotes, followers, comments, downvotes) {
		function num(v) { return parseInt(String(v).replace(/[^\d]/g, ''), 10) || 0; }

		views = num(views);
		upvotes = num(upvotes);
		followers = num(followers);
		comments = num(comments);
		downvotes = num(downvotes);

		var totalVotes = upvotes + downvotes;
		var positiveRatio = totalVotes > 0 ? upvotes / totalVotes : 0.5;

		var total =
			Math.log10(views + 1) * 1.5 +
			Math.log10(upvotes + 1) * 2.5 +
			Math.log10(followers + 1) * 2 +
			Math.log10(comments + 1) * 1.5 +
			positiveRatio * 2;

		return Math.min(Math.round(total * 10) / 10, 10);
	}

	/** Numeric value of a response field, or null when it is absent/invalid. */
	function numericField(value) {
		if (value === null || value === undefined || value === '') { return null; }
		var number = Number(String(value).replace(/[^\d.-]/g, ''));
		return isFinite(number) ? number : null;
	}

	/**
	 * The derived LCARS Score is only meaningful when at least one engagement
	 * field is actually present. Zero scores for missing data would look like
	 * an official rating, so absent data yields no badge at all.
	 */
	function hasEngagementData(topic) {
		if (!topic || typeof topic !== 'object') { return false; }
		var keys = ['Views', 'Upvotes', 'Followers', 'Comments', 'Downvotes'];
		for (var i = 0; i < keys.length; i++) {
			if (numericField(topic[keys[i]]) !== null) { return true; }
		}
		return false;
	}

	/** @returns {(number|null)} a derived LCARS Score, never an official rating. */
	function lcarsScoreFor(topic) {
		if (!hasEngagementData(topic)) { return null; }
		return calculateScore(
			topic.Views, topic.Upvotes, topic.Followers, topic.Comments, topic.Downvotes
		);
	}

	/* -------------------------------------------------------------- *
	 * Section switching
	 * -------------------------------------------------------------- */

	var SECTION_IDS = [
		'novel-display', 'novel-list-section', 'hot-section',
		'latest-section', 'default-section', 'search-section',
		'comments-section', 'view-section'
	];

	/**
	 * Show exactly one content section.
	 *
	 * The original code only ever hid some of them, so after a fresh load the
	 * HOT and LATEST lists rendered on top of the still-visible default
	 * "近日热门 / 最近更新" pair, and opening a novel left those lists under the
	 * chapter text.
	 * @param {string} activeId
	 */
	function showSection(activeId) {
		SECTION_IDS.forEach(function (id) { show(id, id === activeId); });
	}

	function setMode(mode) {
		if (UI && UI.setMode) { UI.setMode(mode); }
	}

	/* -------------------------------------------------------------- *
	 * Status line
	 * -------------------------------------------------------------- */

	var AUTH_LABELS = {
		unconfigured: {
			api: 'API: Unconfigured', sys: 'System: Limited', user: 'User: Not Configured',
			dcAuth: 'NONE', color: '#c66'
		},
		saved: {
			api: 'API: Saved (Unverified)', sys: 'System: Standby', user: 'User: Saved (Unverified)',
			dcAuth: 'SAVED', color: '#f96'
		},
		validating: {
			api: 'API: Validating', sys: 'System: Checking', user: 'User: Validating',
			dcAuth: 'WAIT', color: '#f96'
		},
		verified: {
			api: 'API: Verified', sys: 'System: Online', user: 'User: Verified',
			dcAuth: 'VERIFIED', color: '#6c6'
		},
		failed: {
			api: 'API: Failed', sys: 'System: Degraded', user: 'User: Verification Failed',
			dcAuth: 'FAILED', color: '#c66'
		}
	};

	function authState() {
		try {
			if (window.NovelStore && typeof window.NovelStore.getAuthState === 'function') {
				return window.NovelStore.getAuthState();
			}
			return (window.NovelAPI && window.NovelAPI.hasCredentials()) ? 'saved' : 'unconfigured';
		} catch (e) {
			return 'unconfigured';
		}
	}

	function updateStatusDisplay() {
		var state = authState();
		var labels = Object.prototype.hasOwnProperty.call(AUTH_LABELS, state)
			? AUTH_LABELS[state]
			: AUTH_LABELS.unconfigured;

		var apiStatusText = el('api-status-text');
		var sysStatus = el('sys-status');
		var userText = el('user-text');
		var dcAuth = el('dc-auth');

		if (apiStatusText) {
			apiStatusText.textContent = labels.api;
			apiStatusText.style.color = labels.color;
		}
		if (sysStatus) { sysStatus.textContent = labels.sys; }
		if (userText) {
			userText.textContent = labels.user;
			userText.style.color = labels.color;
		}
		// DC-SYS and DC-API belong to LCARSUI network/request telemetry and are
		// overwritten on refresh, visibility change and each API call. Auth gets
		// its own readout so it cannot be replaced by ONLINE or "Calls: N".
		if (dcAuth) {
			dcAuth.textContent = labels.dcAuth;
			dcAuth.style.color = labels.color;
		}
	}

	function showMigrationNotice(report) {
		var notice = el('auth-notice');
		if (!notice || !report) { return; }
		var parts = [];
		if (report.migrated) {
			parts.push(report.legacyRemoved === false
				? '旧版浏览器存储中的 API 凭据已迁移到当前标签页会话，但旧值未能从 localStorage 删除；请检查站点存储权限。'
				: '旧版浏览器存储中的 API 凭据已迁移到当前标签页会话，旧值已删除。');
		}
		if (report.endpointRemoved) {
			parts.push('旧版自定义 API 端点已删除；API 固定使用 https://fimtale.com/api/v1。');
		}
		if (report.problems && report.problems.length) {
			parts.push(report.problems.join(' '));
		}
		if (!parts.length) { return; }
		notice.textContent = Security.redactSecrets(parts.join(' '));
		notice.hidden = false;
	}

	function sameCredentialPair(left, right) {
		return Boolean(left && right &&
			left.apiKey === right.apiKey && left.apiPass === right.apiPass);
	}

	var STALE_TEST_NOTE = '注意：测试期间凭据已更改，本次结果未应用到当前凭据。';

	function settleChangedCredentials() {
		var current = window.NovelStore.getCredentials();
		window.NovelStore.setAuthState(
			current.apiKey && current.apiPass ? 'saved' : 'unconfigured',
			{ source: 'test-stale' }
		);
	}

	async function testAPIConnection() {
		if (!window.NovelAPI || !NovelAPI.hasCredentials()) {
			alert('请先在 API 配置页填入 API Key 与 API Pass');
			return;
		}

		var current = window.NovelStore
			? window.NovelStore.getCredentials()
			: NovelAPI.getStoredCredentials();
		var snapshot = { apiKey: current.apiKey, apiPass: current.apiPass };
		if (window.NovelStore) { window.NovelStore.setAuthState('validating', { source: 'test' }); }

		var result = await NovelAPI.testConnection();
		var stillCurrent = !window.NovelStore ||
			sameCredentialPair(window.NovelStore.getCredentials(), snapshot);

		if (result.success) {
			if (window.NovelStore) {
				if (stillCurrent) {
					window.NovelStore.setAuthState('verified', { source: 'test', probeId: result.probeId });
				} else {
					settleChangedCredentials();
				}
			}
			alert('API 连接成功' + (stillCurrent ? '' : '\n\n' + STALE_TEST_NOTE));
		} else {
			if (window.NovelStore) {
				if (stillCurrent) {
					window.NovelStore.setAuthState('failed', { source: 'test' });
				} else {
					settleChangedCredentials();
				}
			}
			var failure = 'API 连接失败\n\n' + result.error;
			if (!stillCurrent) { failure += '\n\n' + STALE_TEST_NOTE; }
			alert(Security.redactSecrets(failure, snapshot));
		}
	}

	/* -------------------------------------------------------------- *
	 * Chapter list / navigation
	 * -------------------------------------------------------------- */

	/**
	 * Show the chapter navigation state.
	 *
	 * The API only returns `Menu` with the FIRST page of a work, so when a
	 * chapter was opened directly (a deep link, or from search) there is no
	 * table of contents yet. Rather than claiming "first/last chapter", which
	 * was wrong, say the contents need loading and let the Catalog button do it.
	 */
	function updateChapterNavButtons() {
		var prevBtn = el('prev-btn');
		var nextBtn = el('next-btn');
		if (!prevBtn || !nextBtn) { return; }

		var haveMenu = currentChapterMenu.length > 0 && currentChapterIndex >= 0;

		if (!haveMenu) {
			prevBtn.disabled = true;
			nextBtn.disabled = true;
			prevBtn.textContent = '\u2190 目录未载入';
			nextBtn.textContent = '目录未载入 \u2192';
			prevBtn.title = 'FimTale API 仅在第一页返回章节目录，点击 Catalog 载入';
			nextBtn.title = prevBtn.title;
			return;
		}

		prevBtn.title = '';
		nextBtn.title = '';

		if (currentChapterIndex > 0) {
			prevBtn.disabled = false;
			prevBtn.textContent = '\u2190 ' + (currentChapterMenu[currentChapterIndex - 1].Title || '上一章');
		} else {
			prevBtn.disabled = true;
			prevBtn.textContent = '\u2190 已是第一章';
		}

		if (haveMenu && currentChapterIndex < currentChapterMenu.length - 1) {
			nextBtn.disabled = false;
			nextBtn.textContent = (currentChapterMenu[currentChapterIndex + 1].Title || '下一章') + ' \u2192';
		} else {
			nextBtn.disabled = true;
			nextBtn.textContent = '已是最后一章 \u2192';
		}
	}

	/**
	 * Visible explanation when the response did not carry a chapter menu.
	 * Navigation buttons stay disabled; the only offered actions are the
	 * explicit parent-work recovery and an official FimTale link. Nothing here
	 * silently rewrites the chapter id into the main-work id.
	 */
	function updateChapterNavNote() {
		var note = el('chapter-nav-note');
		if (!note) { return; }
		note.textContent = '';

		var haveMenu = currentChapterMenu.length > 0 && currentChapterIndex >= 0;
		if (haveMenu) {
			note.hidden = true;
			return;
		}

		var text = document.createElement('span');
		text.textContent = '章节目录未随本页返回，上一章 / 下一章和目录跳转已禁用。';
		note.appendChild(text);

		if (currentIsChapter && currentMainId !== null && currentMainId !== undefined &&
				String(currentMainId) !== String(currentNovelId)) {
			var recover = document.createElement('button');
			recover.type = 'button';
			recover.className = 'read-recover-btn';
			recover.textContent = '载入作品目录';
			recover.addEventListener('click', function () { openNovel(currentMainId); });
			note.appendChild(document.createTextNode(' '));
			note.appendChild(recover);
		}

		var href = safeOfficialHref(officialTopicUrl(currentNovelId));
		if (href) {
			var link = document.createElement('a');
			link.className = 'read-official-link';
			link.href = href;
			link.target = '_blank';
			link.rel = 'noopener noreferrer';
			link.textContent = '在 FimTale 查看目录';
			note.appendChild(document.createTextNode(' '));
			note.appendChild(link);
		}

		note.hidden = false;
	}

	function loadPrevChapter() {
		if (!currentNovelId) { alert('请先选择一部作品'); return; }
		if (!currentChapterMenu.length) {
			alert('目录尚未载入。\n\nFimTale API 只在作品的第一页返回章节目录，' +
				'请点击下方的 Catalog 载入目录后再用上一章 / 下一章。');
			return;
		}
		if (currentChapterIndex > 0) {
			if (UI) { UI.playSound('audio1'); }
			openChapter(currentChapterMenu[currentChapterIndex - 1].ID);
		} else {
			alert('这已经是第一章了');
		}
	}

	function loadNextChapter() {
		if (!currentNovelId) { alert('请先选择一部作品'); return; }
		if (!currentChapterMenu.length) {
			alert('目录尚未载入。\n\nFimTale API 只在作品的第一页返回章节目录，' +
				'请点击下方的 Catalog 载入目录后再用上一章 / 下一章。');
			return;
		}
		if (currentChapterIndex >= 0 && currentChapterIndex < currentChapterMenu.length - 1) {
			if (UI) { UI.playSound('audio1'); }
			openChapter(currentChapterMenu[currentChapterIndex + 1].ID);
		} else {
			alert('这已经是最后一章了');
		}
	}

	/* -------------------------------------------------------------- *
	 * Bonus content (table of contents, prequel/sequel, recommendations)
	 * -------------------------------------------------------------- */

	function displayExtraInfo(menu, prequelInfo, sequelInfo, recommendWords, channelsInvolved, topicInfo, novelId, authorInfo) {
		var host = el('extra-info-section');
		if (!host) { return; }
		host.textContent = '';

		/**
		 * @param {string} title
		 * @param {Array<{text: string, meta: string, onClick: (Function|undefined)}>} rows
		 */
		function addSection(title, rows) {
			if (!rows.length) { return; }

			var section = document.createElement('div');
			section.className = 'extra-section';

			var heading = document.createElement('h3');
			heading.className = 'section-title';
			heading.textContent = title;
			section.appendChild(heading);

			rows.forEach(function (row) {
				var item = document.createElement('div');
				item.className = 'menu-item';

				var titleSpan = document.createElement('span');
				titleSpan.className = 'menu-title';
				titleSpan.textContent = row.text;
				item.appendChild(titleSpan);

				if (row.meta) {
					var metaSpan = document.createElement('span');
					metaSpan.className = 'menu-meta';
					metaSpan.textContent = row.meta;
					item.appendChild(metaSpan);
				}

				if (row.onClick) {
					item.onclick = row.onClick;
					item.setAttribute('role', 'button');
					item.setAttribute('tabindex', '0');
					item.addEventListener('keydown', function (event) {
						if (event.key === 'Enter' || event.key === ' ') {
							event.preventDefault();
							row.onClick();
						}
					});
				}
				section.appendChild(item);
			});

			host.appendChild(section);
		}

		if (Array.isArray(menu) && menu.length) {
			addSection('Table of Contents (' + menu.length + ')', menu.map(function (chapter) {
				var meta = [];
				if (chapter.IsChapter) { meta.push('Chapter'); }
				if (chapter.WordCount) { meta.push(chapter.WordCount + ' words'); }
				if (chapter.DateUpdated) {
					meta.push(new Date(chapter.DateUpdated * 1000).toLocaleDateString());
				}
				var isCurrent = String(chapter.ID) === String(novelId);
				return {
					text: (isCurrent ? '\u25B8 ' : '') + (chapter.Title || 'Untitled'),
					meta: meta.join(' | '),
					onClick: function () {
						if (UI) { UI.playSound('audio1'); }
						openChapter(chapter.ID);
					}
				};
			}));
		}

		if (prequelInfo && prequelInfo.ID) {
			addSection('前传 / Prequel', [{
				text: prequelInfo.Title || 'Untitled',
				meta: prequelInfo.UserName || '',
				onClick: function () { openNovel(prequelInfo.ID); }
			}]);
		}

		if (sequelInfo && sequelInfo.ID) {
			addSection('续集 / Sequel', [{
				text: sequelInfo.Title || 'Untitled',
				meta: sequelInfo.UserName || '',
				onClick: function () { openNovel(sequelInfo.ID); }
			}]);
		}

		addSection('相关推荐 / Related', (Array.isArray(recommendWords) ? recommendWords : []).map(function (item) {
			if (typeof item === 'string') { return { text: item, meta: '', onClick: undefined }; }
			return {
				text: item.Title || item.Word || 'Untitled',
				meta: item.UserName || '',
				onClick: item.ID ? function () { openNovel(item.ID); } : undefined
			};
		}));

		addSection('频道 / Channels', (Array.isArray(channelsInvolved) ? channelsInvolved : []).map(function (item) {
			if (typeof item === 'string') { return { text: item, meta: '', onClick: undefined }; }
			var count = item.Collections || item.TopicCount || item.Count;
			return {
				text: item.Name || item.Title || 'Channel',
				meta: count ? count + ' collections' : '',
				onClick: item.ID ? function () { openChannel(item.ID); } : undefined
			};
		}));

		if (topicInfo && topicInfo.Intro) {
			var introSection = document.createElement('div');
			introSection.className = 'extra-section';
			var introHeading = document.createElement('h3');
			introHeading.className = 'section-title';
			introHeading.textContent = '简介 / Introduction';
			var introBody = document.createElement('div');
			introBody.appendChild(Security.sanitizeHtml(topicInfo.Intro));
			introSection.appendChild(introHeading);
			introSection.appendChild(introBody);
			host.appendChild(introSection);
		}

		// AuthorInfo is documented as part of the work page and was previously
		// fetched and discarded. It is a User map: UserName, UserIntro,
		// Topics, Followers, Badges, ...
		if (authorInfo && (authorInfo.UserName || authorInfo.UserIntro)) {
			var authorSection = document.createElement('div');
			authorSection.className = 'extra-section';

			var authorHeading = document.createElement('h3');
			authorHeading.className = 'section-title';
			authorHeading.textContent = '作者 / Author';
			authorSection.appendChild(authorHeading);

			var authorName = document.createElement('button');
			authorName.type = 'button';
			authorName.className = 'author-line author-link';
			authorName.textContent = authorInfo.UserName || 'Unknown';
			if (authorInfo.UserName) {
				authorName.setAttribute('data-reader-action', 'user');
				authorName.addEventListener('click', function () { openUser(authorInfo.UserName); });
			} else {
				authorName.disabled = true;
			}
			authorSection.appendChild(authorName);

			var stats = [];
			if (authorInfo.Topics) { stats.push(authorInfo.Topics + ' works'); }
			if (authorInfo.Followers) { stats.push(authorInfo.Followers + ' followers'); }
			if (authorInfo.Comments) { stats.push(authorInfo.Comments + ' comments'); }
			if (Array.isArray(authorInfo.Badges) && authorInfo.Badges.length) {
				stats.push(authorInfo.Badges.length + ' badges');
			}
			if (Array.isArray(authorInfo.Medals) && authorInfo.Medals.length) {
				stats.push(authorInfo.Medals.length + ' medals');
			}
			if (stats.length) {
				var authorStats = document.createElement('p');
				authorStats.className = 'menu-meta';
				authorStats.textContent = stats.join(' | ');
				authorSection.appendChild(authorStats);
			}
			if (authorInfo.UserIntro) {
				var authorIntro = document.createElement('div');
				authorIntro.appendChild(Security.sanitizeHtml(authorInfo.UserIntro));
				authorSection.appendChild(authorIntro);
			}
			var authorHomepage = Security.safeUrl(authorInfo.UserHomepage, {
				kind: 'link', base: document.baseURI
			});
			if (authorHomepage) {
				var authorLink = document.createElement('a');
				authorLink.href = authorHomepage;
				authorLink.target = '_blank';
				authorLink.rel = 'noopener noreferrer';
				authorLink.textContent = authorHomepage;
				authorSection.appendChild(authorLink);
			}

			host.appendChild(authorSection);
		}
	}

	/* -------------------------------------------------------------- *
	 * Novel rendering
	 * -------------------------------------------------------------- */


	/**
	 * Render the reader from a successful API response.
	 *
	 * Per the FimTale API spec, `/t/{id}` has two shapes:
	 *   - the FIRST page of a work  -> { TopicInfo, Menu, AuthorInfo,
	 *     PrequelInfo, SequelInfo, RecommendWords, ChannelsInvolved, ... }
	 *   - a chapter of a work       -> just the Topic map, with no Menu
	 * so the table of contents is cached per work (see menuCache) and the
	 * caller passes in the menu it resolved.
	 *
	 * @param {Object} novelData  the raw API envelope
	 * @param {string|number} novelId  the id that was requested
	 * @param {Array} menu  table of contents to use (may be empty)
	 * @param {string|number|null} mainId  main work id when known
	 */
	function renderNovel(novelData, novelId, menu, mainId) {
		var topicInfo = NovelAPI.topicFrom(novelData);

		var title = topicInfo.Title || 'Unknown Novel';
		var author = topicInfo.UserName || 'Unknown Author';
		var isChapter = Boolean(topicInfo.IsChapter);
		var stamp = topicInfo.DateUpdated || topicInfo.DateCreated;
		var date = stamp ? new Date(stamp * 1000).toLocaleDateString() : 'Unknown Date';
		var words = topicInfo.WordCount || 0;
		var views = topicInfo.Views || 0;
		var followers = topicInfo.Followers || 0;
		var likes = topicInfo.Upvotes || 0;
		var downvotes = topicInfo.Downvotes || 0;
		var comments = topicInfo.Comments || 0;
		var tags = topicInfo.Tags || {};
		var chapterCount = topicInfo.ChapterCount || 0;
		var content = topicInfo.Content || '';
		var reviewStatus = topicInfo.ReviewStatus || '';
		var background = topicInfo.Background || null;

		currentIsChapter = isChapter;
		updateCommentsEntry();
		currentChapterMenu = Array.isArray(menu) ? menu : [];
		currentChapterIndex = -1;
		for (var i = 0; i < currentChapterMenu.length; i++) {
			if (String(currentChapterMenu[i].ID) === String(novelId)) { currentChapterIndex = i; break; }
		}

		var dcPage = el('dc-page');
		if (dcPage) {
			dcPage.textContent = currentChapterIndex >= 0
				? String(currentChapterIndex + 1).padStart(3, '0')
				: (isChapter ? '---' : '001');
		}

		var engagement = hasEngagementData(topicInfo);
		var score = engagement
			? calculateScore(views, likes, followers, comments, downvotes)
			: null;

		// Meta line. Built from nodes rather than string concatenation: parts of
		// it derive from API data, and concatenating that into innerHTML was one
		// of the injection points.
		var metaHost = el('novel-meta');
		if (metaHost) {
			metaHost.textContent = '';

			// Each entry is either a string (rendered in a <span>) or a Node.
			var parts = [];
			if (isChapter) {
				parts.push(currentChapterIndex >= 0
					? 'Chapter ' + (currentChapterIndex + 1) + ' / ' + currentChapterMenu.length
					: 'Chapter');
			} else if (chapterCount > 0) {
				parts.push(chapterCount + ' Chapters');
			}
			if (reviewStatus) { parts.push(reviewStatus); }
			parts.push('Date: ' + date);
			if (likes > 0 || downvotes > 0) {
				var ratio = (likes + downvotes) > 0 ? Math.round(likes / (likes + downvotes) * 100) : 0;
				parts.push('\uD83D\uDC4D ' + ratio + '%');
			}
			var coverUrl = Security.safeUrl(background, { kind: 'image', base: document.baseURI });
			if (coverUrl) {
				var cover = document.createElement('a');
				cover.href = coverUrl;
				cover.target = '_blank';
				cover.rel = 'noopener noreferrer';
				cover.textContent = 'Cover';
				parts.push(cover);
			}

			parts.forEach(function (part, index) {
				if (index) { metaHost.appendChild(document.createTextNode('  |  ')); }
				if (typeof part === 'string') {
					var span = document.createElement('span');
					span.textContent = part;
					metaHost.appendChild(span);
				} else {
					metaHost.appendChild(part);
				}
			});
		}

		setText('novel-title', title);
		setText('author-name', 'by ' + author);

		var sourceIndicator = el('source-indicator');
		if (sourceIndicator) {
			sourceIndicator.hidden = false;
			sourceIndicator.style.display = '';
			sourceIndicator.textContent = 'API Data';
			sourceIndicator.className = 'source-indicator source-api';
		}

		setText('novel-words', words);
		setText('novel-views', views);
		setText('novel-chapters', chapterCount > 0 ? chapterCount : (isChapter ? '1' : '--'));
		setText('novel-score', score === null ? '--' : score.toFixed(1));

		// Tags
		var tagsContainer = el('novel-tags');
		if (tagsContainer) {
			tagsContainer.textContent = '';
			var tagValues = [];
			// Live API field names; `Rate` (not `Rating`) is what the site sends.
			['Type', 'Length', 'Source', 'Rate', 'Rating', 'Status'].forEach(function (key) {
				if (tags[key]) { tagValues.push(key + ': ' + tags[key]); }
			});
			if (Array.isArray(tags.OtherTags)) {
				tags.OtherTags.forEach(function (tag) { tagValues.push(String(tag)); });
			}
			tagValues.forEach(function (tag) {
				var span = document.createElement('span');
				span.className = 'tag';
				span.textContent = tag;
				tagsContainer.appendChild(span);
			});
		}

		// Chapter body
		var contentDiv = el('novel-body');
		if (contentDiv) {
			contentDiv.textContent = '';
			if (content) {
				contentDiv.appendChild(Security.sanitizeHtml(content));
			} else {
				var empty = document.createElement('p');
				empty.textContent = 'No content available for this chapter.';
				contentDiv.appendChild(empty);
			}
		}

		updateChapterNavButtons();
		updateChapterNavNote();
		displayExtraInfo(currentChapterMenu, novelData.PrequelInfo, novelData.SequelInfo,
			novelData.RecommendWords, novelData.ChannelsInvolved, topicInfo, novelId,
			novelData.AuthorInfo);
	}

	/**
	 * Honest read state for a missing-credentials or failed request.
	 *
	 * No placeholder content is fabricated and no "Mock Data" badge is shown:
	 * the reader either loads real API data or explains why it cannot.
	 *
	 * @param {Object} route the full route being read
	 * @param {('no-credentials'|'error')} kind
	 * @param {string} message
	 */
	function renderReadState(route, kind, message) {
		var novelId = (route.chapter !== null && route.chapter !== undefined)
			? route.chapter
			: route.id;
		setText('novel-title', kind === 'error'
			? '无法加载作品'
			: (kind === 'unsupported' ? '无法识别的作品响应' : '未配置 API 凭据'));
		setText('author-name', '');
		setText('novel-words', '--');
		setText('novel-views', '--');
		setText('novel-chapters', '--');
		setText('novel-score', '--');

		var metaHost = el('novel-meta');
		if (metaHost) { metaHost.textContent = ''; }

		var tagsContainer = el('novel-tags');
		if (tagsContainer) { tagsContainer.textContent = ''; }

		// Never label non-API content as API data, and never keep a stale badge.
		var sourceIndicator = el('source-indicator');
		if (sourceIndicator) {
			// `hidden` alone is not enough: .source-indicator sets an explicit
			// display value, which would override the UA [hidden] rule.
			sourceIndicator.hidden = true;
			sourceIndicator.style.display = 'none';
			sourceIndicator.textContent = '';
			sourceIndicator.className = 'source-indicator';
		}

		var dcPage = el('dc-page');
		if (dcPage) { dcPage.textContent = '---'; }

		var contentDiv = el('novel-body');
		if (contentDiv) {
			NovelUI.renderState(contentDiv, {
				kind: kind,
				message: message,
				action: kind === 'error'
					? {
						label: '重试',
						onClick: function () {
							// Preserve id + chapter + type; the chapter id must never be
							// rewritten into the main-work id on retry.
							navigateRoute(cloneRoute(route), { replace: true });
						}
					}
					: undefined
			});
		}

		currentChapterMenu = [];
		currentChapterIndex = -1;
		var note = el('chapter-nav-note');
		if (note) {
			note.textContent = '';
			note.hidden = true;
		}
		setProgressStatus('');
		updateChapterNavButtons();
		updateCommentsEntry();

		var extra = el('extra-info-section');
		if (extra) { extra.textContent = ''; }
	}

	/**
	 * Load and display one routed chapter or work.
	 *
	 * `route.id` is the main work (or a standalone topic) and `route.chapter`
	 * is the chapter to request when present. Every asynchronous branch checks
	 * the navigation generation before it may render, scroll or change the
	 * loading state.
	 *
	 * @param {Object} route
	 * @param {number} gen
	 */
	async function displayNovelData(route, gen) {
		var novelId = (route.chapter !== null && route.chapter !== undefined)
			? route.chapter
			: route.id;
		if (novelId === null || novelId === undefined) { return; }

		currentNovelId = novelId;
		currentMainId = null;
		// A routed chapter has no safe comments target until its ParentInfo is
		// known; keep the entry disabled during loading and on failures.
		currentIsChapter = route.chapter !== null && route.chapter !== undefined;
		currentChapterMenu = [];
		currentChapterIndex = -1;
		activeRead = null;
		setProgressStatus('');
		updateCommentsEntry();

		var note = el('chapter-nav-note');
		if (note) {
			note.textContent = '';
			note.hidden = true;
		}

		show('loading-indicator', true);
		showSection('novel-display');
		show('novel-display', false);

		var dcChap = el('dc-chap');
		if (dcChap) { dcChap.textContent = Security.redactSecrets(novelId); }
		setMode('READ');

		var settled = false;

		try {
			if (!hasCredentials()) {
				if (isCurrent(gen)) {
					renderReadState(route, 'no-credentials',
						'当前没有可显示的内容。请在 API 配置页填写 FimTale API Key 与 API Pass 后重试。');
				}
			} else {
				if (UI) { UI.startAPICall(); }
				var novelData;
				try {
					novelData = await NovelAPI.getNovel(novelId, {
						onRetry: function (attempt, total) {
							if (!isCurrent(gen)) { return; }
							var indicator = el('loading-indicator');
							if (indicator) {
								var h2 = indicator.querySelector('h2');
								if (h2) { h2.textContent = 'RETRYING (' + attempt + '/' + total + ')...'; }
							}
						}
					});
				} finally {
					if (UI) { UI.endAPICall(); }
				}

				if (!isCurrent(gen)) { return; }

				// Recover the main work from ParentInfo. A chapter that does not
				// identify a parent is kept standalone; its own chapter id is not
				// promoted to a main-work id.
				var parentInfo = novelData && novelData.ParentInfo;
				var parentId = parentInfo && parentInfo.ID !== undefined && parentInfo.ID !== null
					? parentInfo.ID
					: null;
				var topicInfo = NovelAPI.topicFrom(novelData);
				currentIsChapter = Boolean(topicInfo.IsChapter);
				if (parentId !== null) {
					currentMainId = parentId;
				} else if (!currentIsChapter) {
					currentMainId = NovelAPI.mainIdFrom(novelData);
				} else {
					currentMainId = null;
				}

				// Prefer the menu from this response; the cache only covers the
				// case where a response somehow omits it.
				var menu = NovelAPI.menuFrom(novelData);
				if (menu.length) {
					cacheMenu(currentMainId, menu);
				} else {
					menu = cachedMenu(currentMainId);
				}

				renderNovel(novelData, novelId, menu, currentMainId);

				// The display must be visible before measuring scrollHeight, so
				// progress restoration happens after showing the rendered content.
				if (isCurrent(gen)) {
					show('loading-indicator', false);
					show('novel-display', true);
					var titleNode = el('novel-title');
					settleReadView(route, gen, {
						mainId: currentMainId !== null && currentMainId !== undefined
							? currentMainId
							: novelId,
						chapterId: novelId,
						title: titleNode ? titleNode.textContent : ''
					});
					settled = true;
				}
			}
		} catch (error) {
			console.error(Security.redactSecrets('Failed to load novel ' + novelId + ': ' + error));
			if (isCurrent(gen)) {
				if (error && error.code === 'ERR_BAD_SHAPE') {
					renderReadState(route, 'unsupported',
						'FimTale 作品接口返回内容无法识别（需要 TopicInfo 或带有效 ID 的作品字段），因此不显示伪造的章节内容。');
				} else {
					renderReadState(route, 'error',
						'无法加载作品：' + (error && error.message ? error.message : '未知错误'));
				}
			}
		} finally {
			if (isCurrent(gen)) {
				show('loading-indicator', false);
				show('novel-display', true);
				var h2 = el('loading-indicator') && el('loading-indicator').querySelector('h2');
				if (h2) { h2.textContent = 'LOADING NOVEL DATA...'; }
				if (!settled) {
					window.scrollTo({ top: 0, behavior: 'auto' });
				}
			}
		}
	}

	/* -------------------------------------------------------------- *
	 * Lists
	 * -------------------------------------------------------------- */

	/**
	 * Build a 近日热门 row.
	 *
	 * The API's NewlyPostTopicArray order is authoritative: this renderer does
	 * not re-sort the list. A derived LCARS Score is shown only when the
	 * response carried engagement fields, and it is labelled as ours.
	 *
	 * @returns {HTMLElement}
	 */
	function buildHotItem(novel, index) {
		var row = document.createElement('button');
		row.type = 'button';
		row.className = 'hot-item';

		var rank = document.createElement('span');
		rank.className = 'hot-rank';
		rank.textContent = String(index + 1);

		var body = document.createElement('span');
		body.className = 'hot-body';

		var title = document.createElement('span');
		title.className = 'hot-title';
		title.textContent = novel.title;
		body.appendChild(title);

		if (novel.score !== null && novel.score !== undefined && isFinite(Number(novel.score))) {
			var badge = document.createElement('span');
			badge.className = 'novel-score-badge';
			badge.textContent = 'LCARS Score ' + Number(novel.score).toFixed(1);
			body.appendChild(badge);
		}

		var meta = document.createElement('span');
		meta.className = 'hot-meta';
		meta.textContent = novel.author + ' | ' + novel.views + ' Views | ' + novel.wordCount + ' Words';
		body.appendChild(meta);

		row.appendChild(rank);
		row.appendChild(body);
		row.addEventListener('click', function () { openNovel(novel.id); });
		return row;
	}

	/**
	 * Build a "latest update" row as a native control.
	 * @returns {HTMLElement}
	 */
	function buildLatestItem(novel) {
		var row = document.createElement('button');
		row.type = 'button';
		row.className = 'novel-list-item';

		var title = document.createElement('span');
		title.className = 'title';
		title.textContent = novel.title;

		var meta = document.createElement('span');
		meta.className = 'meta';
		meta.textContent = novel.author + ' | Updated: ' + novel.date + ' | ' + novel.wordCount + ' Words';

		row.appendChild(title);
		row.appendChild(meta);
		row.addEventListener('click', function () { openNovel(novel.id); });
		return row;
	}

	/**
	 * Flatten the home endpoint's arrays.
	 *
	 * The spec documents four arrays on `/`: EditorRecommendTopicArray,
	 * AnnouncementArray, NewlyPostTopicArray and NewlyUpdateTopicArray. The
	 * first two were previously ignored entirely.
	 *
	 * @param {Object} homeData
	 * @returns {{recommended: Array, announcements: Array, hot: Array, latest: Array, page: number, totalPage: number}}
	 */
	function collectHomeLists(homeData) {
		var arrays = NovelAPI.homeListsFrom(homeData);

		function normaliseList(rawList, normalise) {
			var items = [];
			rawList.forEach(function (raw) {
				var item = normalise(raw);
				if (item) { items.push(item); }
			});
			return {
				items: items,
				malformed: rawList.length > 0 && items.length === 0
			};
		}

		var recommended = normaliseList(arrays.EditorRecommendTopicArray, function (topic) {
			if (!topic || typeof topic !== 'object' || Array.isArray(topic)) { return null; }
			var id = NovelAPI.topicIdFrom(topic);
			if (id === null) { return null; }
			return {
				id: id,
				title: topic.Title || 'Unknown',
				author: topic.UserName || 'Unknown',
				intro: topic.Intro || ''
			};
		});

		var announcements = normaliseList(arrays.AnnouncementArray, function (item) {
			if (!item) { return null; }
			if (typeof item !== 'object' || Array.isArray(item)) {
				return { title: String(item) };
			}
			return {
				id: item.ID,
				title: item.Title || String(item)
			};
		});

		// Preserve the official NewlyPostTopicArray order. It used to be
		// re-sorted by the project's own score, which silently replaced the
		// upstream "newly posted" semantics with an invented ranking.
		var hot = normaliseList(arrays.NewlyPostTopicArray, function (topic) {
			if (!topic || typeof topic !== 'object' || Array.isArray(topic)) { return null; }
			var id = NovelAPI.topicIdFrom(topic);
			if (id === null) { return null; }
			return {
				id: id,
				title: topic.Title || 'Unknown',
				author: topic.UserName || 'Unknown',
				views: topic.Views || 0,
				likes: topic.Upvotes || 0,
				favorites: topic.Followers || 0,
				comments: topic.Comments || 0,
				downvotes: topic.Downvotes || 0,
				wordCount: topic.WordCount || 0,
				score: lcarsScoreFor(topic)
			};
		});

		var latest = normaliseList(arrays.NewlyUpdateTopicArray, function (topic) {
			if (!topic || typeof topic !== 'object' || Array.isArray(topic)) { return null; }
			var id = NovelAPI.topicIdFrom(topic);
			if (id === null) { return null; }
			return {
				id: id,
				title: topic.Title || 'Unknown',
				author: topic.UserName || 'Unknown',
				date: topic.DateUpdated ? new Date(topic.DateUpdated * 1000).toLocaleDateString() : 'Recently',
				wordCount: topic.WordCount || 0
			};
		});

		var page = NovelAPI.paginationFrom(homeData);
		return {
			recommended: recommended,
			announcements: announcements,
			hot: hot,
			latest: latest,
			page: page.page,
			totalPage: page.totalPage
		};
	}

	function renderHomeListState(host, list, emptyMessage, malformedMessage) {
		if (list.malformed) {
			NovelUI.renderState(host, { kind: 'unsupported', message: malformedMessage });
			return true;
		}
		if (!list.items.length) {
			NovelUI.renderState(host, { kind: 'empty', message: emptyMessage });
			return true;
		}
		return false;
	}

	function renderAnnouncementState(host, message, kind) {
		host.textContent = '';
		var li = document.createElement('li');
		li.className = 'novel-state novel-state-' + kind;
		li.textContent = message;
		host.appendChild(li);
	}

	/**
	 * Editor's-choice cards from EditorRecommendTopicArray.
	 * @param {HTMLElement} host
	 * @param {{items: Array, malformed: boolean}} list
	 */
	function renderRecommended(host, list) {
		var section = el('default-recommend-section');
		if (!host) { return; }
		if (section) { section.style.display = 'block'; }
		if (renderHomeListState(host, list,
			'FimTale 当前没有返回编辑精选。',
			'编辑精选列表结构无法识别，因此不显示伪造内容。')) { return; }

		host.textContent = '';
		list.items.forEach(function (novel) {
			var card = document.createElement('button');
			card.type = 'button';
			card.className = 'recommend-card';

			var title = document.createElement('span');
			title.className = 'rc-title';
			title.textContent = novel.title;
			card.appendChild(title);

			var meta = document.createElement('span');
			meta.className = 'rc-meta';
			meta.textContent = novel.author;
			if (novel.intro) {
				meta.appendChild(document.createTextNode(' \u2014 '));
				meta.appendChild(Security.sanitizeHtml(novel.intro));
			}
			card.appendChild(meta);

			card.addEventListener('click', function () { openNovel(novel.id); });
			host.appendChild(card);
		});
	}

	/**
	 * Announcement titles from AnnouncementArray.
	 * @param {HTMLElement} host
	 * @param {{items: Array, malformed: boolean}} list
	 */
	function renderAnnouncements(host, list) {
		var section = el('default-announce-section');
		if (!host) { return; }
		if (section) { section.style.display = 'block'; }
		if (list.malformed) {
			renderAnnouncementState(host, '公告列表结构无法识别，因此不显示伪造内容。', 'unsupported');
			return;
		}
		if (!list.items.length) {
			renderAnnouncementState(host, 'FimTale 当前没有返回公告。', 'empty');
			return;
		}
		host.textContent = '';
		list.items.forEach(function (item) {
			var li = document.createElement('li');
			li.textContent = item.title;
			host.appendChild(li);
		});
	}

	function renderHotList(host, list) {
		if (renderHomeListState(host, list,
			'FimTale 当前没有返回近日热门作品。',
			'近日热门列表结构无法识别，因此不显示伪造内容。')) { return; }
		host.textContent = '';
		host.setAttribute('aria-busy', 'false');
		list.items.forEach(function (novel, index) {
			host.appendChild(buildHotItem(novel, index));
		});
	}

	function renderLatestList(host, list) {
		if (renderHomeListState(host, list,
			'FimTale 当前没有返回最近更新作品。',
			'最近更新列表结构无法识别，因此不显示伪造内容。')) { return; }
		host.textContent = '';
		host.setAttribute('aria-busy', 'false');
		list.items.forEach(function (novel) { host.appendChild(buildLatestItem(novel)); });
	}

	/* -------------------------------------------------------------- *
	 * Shared list-view helpers
	 * -------------------------------------------------------------- */

	var SORT_LABELS = {
		default: '默认顺序',
		publish: '按发布时间',
		update: '按更新时间',
		lasttime: '按最后活跃',
		wordcount: '按字数',
		replies: '按回复数',
		views: '按浏览数',
		rating: '按评分'
	};

	var DISCOVERY_VIEW = {
		view: 'topics',
		section: 'novel-list-section',
		form: 'discovery-form',
		input: 'discovery-input',
		sort: 'discovery-sortby',
		validation: 'discovery-validation',
		summary: 'catalog-summary',
		list: 'catalog-list',
		pagination: 'catalog-pagination',
		refresh: 'catalog-refresh'
	};

	var SEARCH_VIEW = {
		view: 'search',
		section: 'search-section',
		form: 'search-form',
		input: 'search-input',
		sort: 'search-sortby',
		validation: 'search-validation',
		summary: 'search-summary',
		list: 'search-results',
		pagination: 'search-pagination',
		refresh: 'search-refresh'
	};

	/** Set by the refresh control; consumed by the next route render only. */
	var forceNextLoad = false;

	function hasCredentials() {
		return Boolean(window.NovelAPI && NovelAPI.hasCredentials());
	}

	/**
	 * Refresh is a promise that a new request can be made. It is hidden and
	 * disabled whenever the current view cannot issue one (no credentials, or
	 * the contract-unverified updates view), so the control never implies a
	 * request it cannot perform.
	 *
	 * @param {string} id
	 * @param {boolean} available
	 */
	function setRefreshAvailable(id, available) {
		var control = el(id);
		if (!control) { return; }
		control.hidden = !available;
		control.disabled = !available;
	}

	function currentRoute() {
		return (Router && typeof Router.parse === 'function')
			? Router.parse(window.location.href)
			: { view: 'home', id: null, type: null, q: null, sortby: null, page: 1, chapter: null };
	}

	/**
	 * Ancillary endpoint contracts are unverified, so `page` is sent only when
	 * the URL explicitly carries it. Router.page defaults to 1; that default is
	 * not evidence that the caller asked for a page parameter.
	 */
	function explicitRoutePage() {
		try {
			var params = new URLSearchParams(window.location.search);
			if (!params.has('page')) { return undefined; }
			return currentRoute().page;
		} catch (e) {
			return undefined;
		}
	}

	function setSummaryText(config, text) {
		var node = el(config.summary);
		if (node) { node.textContent = text; }
	}

	function setValidation(config, message) {
		var node = el(config.validation);
		if (!node) { return; }
		node.textContent = message || '';
		node.hidden = !message;
	}

	/** Fill one sort select from the adapter's accepted candidate list. */
	function populateSortSelect(select) {
		if (!select) { return; }
		var values = (window.NovelAPI && Array.isArray(NovelAPI.TOPIC_SORTBY_VALUES))
			? NovelAPI.TOPIC_SORTBY_VALUES
			: ['default'];
		var previous = select.value || 'default';
		select.textContent = '';
		values.forEach(function (value) {
			var option = document.createElement('option');
			option.value = value;
			option.textContent = SORT_LABELS[value] || value;
			select.appendChild(option);
		});
		select.value = values.indexOf(previous) === -1 ? 'default' : previous;
	}

	function syncListControls(config, route) {
		var input = el(config.input);
		if (input) { input.value = route.q || ''; }
		var sort = el(config.sort);
		if (sort) {
			var wanted = route.sortby || 'default';
			sort.value = wanted;
			if (sort.value !== wanted) { sort.value = 'default'; }
		}
		setValidation(config, '');
	}

	function summaryText(count, paging) {
		return '第 ' + paging.page + ' / ' + paging.totalPage + ' 页 · 本页 ' + count + ' 项';
	}

	/** Navigate within one list view, preserving its q/sortby context. */
	function navigateListPage(config, route, page) {
		var next = { view: config.view, page: page };
		if (route.q) { next.q = route.q; }
		if (route.sortby) { next.sortby = route.sortby; }
		navigateRoute(next);
	}

	/** Form submission for discovery and search. Empty search is inline-only. */
	function submitListForm(config, route) {
		var input = el(config.input);
		var value = input ? input.value.trim() : '';
		if (!value && config.view === 'search') {
			setValidation(config, '请输入搜索关键词');
			if (input) { input.focus(); }
			return;
		}
		setValidation(config, '');
		var next = { view: config.view, page: 1 };
		if (value) { next.q = value; }
		if (route.sortby) { next.sortby = route.sortby; }
		navigateRoute(next);
	}

	/** Changing the sort field always returns to page 1. */
	function changeListSort(config, route) {
		var select = el(config.sort);
		var input = el(config.input);
		var value = select ? select.value : 'default';
		var keyword = input ? input.value.trim() : (route.q || '');
		var next = { view: config.view, page: 1 };
		if (keyword) { next.q = keyword; }
		if (value && value !== 'default') { next.sortby = value; }
		navigateRoute(next);
	}

	/** Manual refresh: bypass cache/dedupe, never the gate or generation. */
	function refreshCurrentView() {
		forceNextLoad = true;
		navigateRoute(currentRoute(), { replace: true });
	}

	/**
	 * Normalise a topic from /topics into the shared card shape. The derived
	 * LCARS Score is omitted entirely when no engagement field was present.
	 */
	function normalizeTopic(topic) {
		var id = NovelAPI.topicIdFrom(topic);
		if (id === null) { return null; }
		var stamp = topic.DateUpdated || topic.DateCreated;
		var item = {
			id: id,
			title: topic.Title || 'Unknown',
			author: topic.UserName || '',
			views: numericField(topic.Views),
			wordCount: numericField(topic.WordCount),
			date: stamp ? new Date(stamp * 1000).toLocaleDateString() : ''
		};
		var score = lcarsScoreFor(topic);
		if (score !== null) { item.score = score; }
		return item;
	}

	function listOpenHandler(item) {
		if (UI) { UI.playSound('audio1'); }
		openNovel(item.id);
	}

	/**
	 * Render a list response into one view's hosts. The summary describes THIS
	 * page only; TotalPage is never converted into a claimed site-wide total.
	 */
	function renderTopicResponse(config, route, data, gen) {
		if (!isCurrent(gen)) { return; }
		var host = el(config.list);
		var pager = el(config.pagination);
		if (!host) { return; }

		var raw;
		try {
			raw = NovelAPI.topicRowsFrom(data, '作品列表');
		} catch (error) {
			renderListFailure(config, error);
			return;
		}
		var paging = NovelAPI.paginationFrom(data);
		var items = raw.map(normalizeTopic).filter(Boolean);

		if (!items.length) {
			var message;
			var action;
			if (paging.page > 1) {
				message = '第 ' + paging.page + ' 页没有作品。';
				action = {
					label: '返回第 1 页',
					onClick: function () { navigateListPage(config, route, 1); }
				};
			} else if (route.q) {
				message = '没有找到与 “' + route.q + '” 匹配的作品。';
				if (config.view === 'search') {
					action = { label: '前往 FimTale 主站搜索', href: MAIN_SITE_URL, external: true };
				}
			} else {
				message = 'FimTale 当前没有返回可显示的作品。';
			}
			NovelUI.renderState(host, { kind: 'empty', message: message, action: action });
			if (pager) { pager.textContent = ''; }
			setSummaryText(config, summaryText(0, paging));
			return;
		}

		NovelUI.renderTopicList(host, items, { onOpen: listOpenHandler });
		NovelUI.renderPagination(pager, paging, function (nextPage) {
			navigateListPage(config, route, nextPage);
		});
		setSummaryText(config, summaryText(items.length, paging));
	}

	function renderListFailure(config, error) {
		var host = el(config.list);
		var pager = el(config.pagination);
		if (!host) { return; }
		if (pager) { pager.textContent = ''; }
		setSummaryText(config, '');

		var code = error && error.code;
		if (code === 'ERR_NO_CREDENTIALS') {
			NovelUI.renderState(host, {
				kind: 'no-credentials',
				message: '请先在 API 配置页填写 API 凭据后再继续。'
			});
			return;
		}
		if (code === 'ERR_UNSUPPORTED_SEARCH') {
			NovelUI.renderState(host, {
				kind: 'unsupported',
				message: 'FimTale API 的关键词搜索尚未被真实契约支持；请改用 FimTale 主站搜索。',
				action: { label: '前往 FimTale 主站搜索', href: MAIN_SITE_URL, external: true }
			});
			return;
		}
		if (code === 'ERR_BAD_SHAPE') {
			NovelUI.renderState(host, {
				kind: 'unsupported',
				message: 'FimTale 作品列表返回内容无法识别（需要 TopicArray/Topics 数组与可用作品 ID），因此不显示伪造的空结果。',
				action: { label: '前往 FimTale 主站浏览', href: MAIN_SITE_URL, external: true }
			});
			return;
		}
		NovelUI.renderState(host, {
			kind: 'error',
			message: '加载失败：' + (error && error.message ? error.message : '未知错误'),
			action: { label: '重试', onClick: refreshCurrentView }
		});
	}

	/**
	 * Discovery (`/topics`) and search share one URL-driven loader. Search
	 * requires q; discovery may browse without one. Manual refresh bypasses the
	 * short-lived read cache (forceRefresh) and disables identical-request
	 * dedupe, but the request gate and navigation generation still apply.
	 */
	async function loadListView(route, gen, options) {
		var config = route.view === 'search' ? SEARCH_VIEW : DISCOVERY_VIEW;
		var isSearch = config.view === 'search';
		var force = Boolean(options && options.force);

		showSection(config.section);
		setMode(isSearch ? 'SEARCH' : 'LIST');
		setRefreshAvailable(config.refresh, hasCredentials());
		syncListControls(config, route);
		setSummaryText(config, '');
		var pager = el(config.pagination);
		if (pager) { pager.textContent = ''; }

		var host = el(config.list);
		if (!host) { return; }

		if (isSearch && !route.q) {
			// An empty search cannot issue a request even with credentials.
			setRefreshAvailable(config.refresh, false);
			NovelUI.renderState(host, {
				kind: 'empty',
				message: '输入关键词后按 Enter 或点击 SEARCH。'
			});
			return;
		}

		if (!hasCredentials()) {
			NovelUI.renderState(host, {
				kind: 'no-credentials',
				message: isSearch
					? '请先在 API 配置页填写 API 凭据后再搜索'
					: '请先在 API 配置页填写 API 凭据后再浏览作品列表'
			});
			return;
		}

		NovelUI.renderState(host, {
			kind: 'loading',
			message: isSearch ? '正在搜索…' : '正在加载作品列表…'
		});

		try {
			if (UI) { UI.startAPICall(); }
			var data;
			try {
				if (isSearch) {
					data = await NovelAPI.searchNovels(route.q, {
						page: route.page,
						sortby: route.sortby || 'default',
						dedupe: force ? false : true,
						forceRefresh: force
					});
				} else {
					var query = {
						page: route.page,
						sortby: route.sortby || 'default',
						dedupe: force ? false : true,
						forceRefresh: force
					};
					if (route.q) { query.q = route.q; }
					data = await NovelAPI.getTopics(query);
				}
			} finally {
				if (UI) { UI.endAPICall(); }
			}
			renderTopicResponse(config, route, data, gen);
		} catch (error) {
			console.error('List request failed: ' + Security.redactSecrets(error));
			if (isCurrent(gen)) { renderListFailure(config, error); }
		}
	}

	/* -------------------------------------------------------------- *
	 * Home / hot / latest
	 * -------------------------------------------------------------- */

	/**
	 * Fetch the home endpoint and hand the lists to a renderer.
	 *
	 * The fetch may be shared with another consumer through the transport's
	 * dedupe, so the gate is the navigation generation rather than aborting a
	 * promise someone else still needs.
	 *
	 * @param {number} gen
	 * @param {Function} onData
	 * @param {Function} onFailure  receives {kind: 'empty'|'error'|'no-credentials', message}
	 * @param {boolean=} force  manual refresh: bypass the read cache for this call
	 */
	async function withHomeData(gen, onData, onFailure, force) {
		if (!isCurrent(gen)) { return; }
		if (!hasCredentials()) {
			onFailure({ kind: 'no-credentials', message: '未配置 API 凭据' });
			return;
		}

		try {
			if (UI) { UI.startAPICall(); }
			var homeData;
			try {
				homeData = await NovelAPI.getHomePage(force
					? { forceRefresh: true, dedupe: false }
					: undefined);
			} finally {
				if (UI) { UI.endAPICall(); }
			}
			if (!isCurrent(gen)) { return; }
			onData(collectHomeLists(homeData));
		} catch (error) {
			console.error('Failed to load home data: ' + Security.redactSecrets(error));
			if (isCurrent(gen)) {
				if (error && error.code === 'ERR_BAD_SHAPE') {
					onFailure({
						kind: 'unsupported',
						message: 'FimTale 首页端点返回内容无法识别：' +
							(error.message || '缺少已记录的列表数组') + ' 因此不显示伪造的空首页。'
					});
					return;
				}
				onFailure({
					kind: 'error',
					message: '加载失败：' + (error && error.message ? error.message : '未知错误')
				});
			}
		}
	}

	function renderHomeFailure(host, failure) {
		if (!host || !failure) { return; }
		NovelUI.renderState(host, {
			kind: failure.kind || 'error',
			message: failure.message,
			action: failure.kind === 'error'
				? { label: '重试', onClick: refreshCurrentView }
				: undefined
		});
	}

	/** HOT and LATEST are single home snapshots; a page parameter is dropped. */
	function dropSnapshotPage(route) {
		if (!route || !(route.page > 1)) { return ''; }
		var corrected = { view: route.view, page: 1 };
		try {
			if (Router && typeof Router.toUrl === 'function' &&
					window.history && typeof window.history.replaceState === 'function') {
				window.history.replaceState({ lcarsRoute: corrected }, '', Router.toUrl(corrected));
			}
		} catch (e) {
			// History can be unavailable in sandboxed frames; rendering still works.
		}
		return '该视图仅展示 FimTale 首页快照，不支持已验证的翻页；已返回到第 1 页。';
	}

	async function loadHotNovels(gen, notice, force) {
		showSection('hot-section');
		setMode('HOT');
		setRefreshAvailable('hot-refresh', hasCredentials());
		var noticeNode = el('hot-page-notice');
		if (noticeNode) {
			noticeNode.textContent = notice || '';
			noticeNode.hidden = !notice;
		}
		var host = el('hot-list');
		if (!host) { return; }

		if (!hasCredentials()) {
			NovelUI.renderState(host, {
				kind: 'no-credentials',
				message: '请先在 API 配置页填写 API 凭据后再查看近日热门。'
			});
			return;
		}

		NovelUI.renderState(host, { kind: 'loading', message: '正在加载近日热门…' });
		await withHomeData(gen, function (lists) {
			if (!isCurrent(gen)) { return; }
			renderHotList(host, lists.hot);
		}, function (failure) {
			if (!isCurrent(gen)) { return; }
			renderHomeFailure(host, failure);
		}, force);
	}

	async function loadLatestUpdates(gen, notice, force) {
		showSection('latest-section');
		setMode('LATEST');
		setRefreshAvailable('latest-refresh', hasCredentials());
		var noticeNode = el('latest-page-notice');
		if (noticeNode) {
			noticeNode.textContent = notice || '';
			noticeNode.hidden = !notice;
		}
		var host = el('latest-list');
		if (!host) { return; }

		if (!hasCredentials()) {
			NovelUI.renderState(host, {
				kind: 'no-credentials',
				message: '请先在 API 配置页填写 API 凭据后再查看最近更新。'
			});
			return;
		}

		NovelUI.renderState(host, { kind: 'loading', message: '正在加载最近更新…' });
		await withHomeData(gen, function (lists) {
			if (!isCurrent(gen)) { return; }
			renderLatestList(host, lists.latest);
		}, function (failure) {
			if (!isCurrent(gen)) { return; }
			renderHomeFailure(host, failure);
		}, force);
	}

	/** The reader's landing view: editor's choice, announcements, hot list, latest updates. */
	async function loadDefaultView(gen, force) {
		showSection('default-section');
		setMode('HOME');
		setRefreshAvailable('home-refresh', hasCredentials());

		var stateHost = el('default-state');
		var content = el('default-content');

		// One clear configuration CTA instead of repeating the same error in
		// every list on the page.
		if (!hasCredentials()) {
			if (content) { content.style.display = 'none'; }
			if (stateHost) {
				stateHost.style.display = 'block';
				NovelUI.renderState(stateHost, {
					kind: 'no-credentials',
					message: '请先在 API 配置页填写 FimTale API Key 与 API Pass，首页内容需要 API 凭据。'
				});
			}
			return;
		}

		if (stateHost) {
			stateHost.textContent = '';
			stateHost.style.display = 'none';
		}
		if (content) { content.style.display = 'block'; }

		var hotHost = el('default-hot-list');
		var latestHost = el('default-latest-list');
		var recommendHost = el('default-recommend-list');
		var announceHost = el('default-announce-list');
		if (hotHost) { NovelUI.renderState(hotHost, { kind: 'loading', message: '正在加载近日热门…' }); }
		if (latestHost) { NovelUI.renderState(latestHost, { kind: 'loading', message: '正在加载最近更新…' }); }

		await withHomeData(gen, function (lists) {
			if (!isCurrent(gen)) { return; }
			renderRecommended(recommendHost, lists.recommended);
			renderAnnouncements(announceHost, lists.announcements);
			renderHotList(hotHost, lists.hot);
			renderLatestList(latestHost, lists.latest);
		}, function (failure) {
			if (!isCurrent(gen)) { return; }
			renderHomeFailure(hotHost, failure);
			renderHomeFailure(latestHost, failure);
		}, force);
	}


	/* -------------------------------------------------------------- *
	 * Read-only comments
	 * -------------------------------------------------------------- */

	/**
	 * Render a read-only comment page. The API contract for this endpoint is
	 * not real-verified, so a failure is an honest unsupported state with an
	 * official FimTale entry, never a fake empty list or a local write control.
	 */
	function showExternalCommentLink(host, url) {
		if (!host) { return; }
		host.textContent = '';
		var href = safeOfficialHref(url);
		if (!href) { host.hidden = true; return; }
		var link = document.createElement('a');
		link.className = 'comments-external-link';
		link.href = href;
		link.target = '_blank';
		link.rel = 'noopener noreferrer';
		link.textContent = '在 FimTale 主站查看 / 回复';
		host.appendChild(link);
		host.hidden = false;
	}

	async function loadCommentsView(route, gen, force) {
		showSection('comments-section');
		setMode('COMMENTS');
		setRefreshAvailable('comments-refresh', hasCredentials());

		var stateHost = el('comments-state');
		var listHost = el('comments-list');
		var externalHost = el('comments-external');
		if (stateHost) { stateHost.textContent = ''; }
		if (listHost) { listHost.textContent = ''; }
		if (externalHost) { externalHost.textContent = ''; externalHost.hidden = true; }

		var title = el('comments-title');
		if (title) {
			title.textContent = route.type === 'topic' ? '只读评论' : '只读评论（' + route.type + '）';
		}

		var official = officialCommentUrl(route.type, route.id);

		if (!hasCredentials()) {
			if (stateHost) {
				NovelUI.renderState(stateHost, {
					kind: 'no-credentials',
					message: '评论需要 API 凭据；你仍可在 FimTale 主站查看或回复。'
				});
			}
			showExternalCommentLink(externalHost, official);
			return;
		}

		if (stateHost) {
			NovelUI.renderState(stateHost, { kind: 'loading', message: '正在加载评论…' });
		}

		try {
			if (UI) { UI.startAPICall(); }
			var data;
			try {
				data = await NovelAPI.getComments(route.type, route.id, {
					page: explicitRoutePage(),
					forceRefresh: force,
					dedupe: force ? false : true
				});
			} finally {
				if (UI) { UI.endAPICall(); }
			}
			if (!isCurrent(gen)) { return; }

			// A comment envelope is only valid when one of the documented
			// list fields is an actual array. A present-but-wrong field must not
			// become a fake empty comment page.
			var commentArray = (data && Array.isArray(data.CommentArray))
				? data.CommentArray
				: ((data && Array.isArray(data.Comments)) ? data.Comments : null);
			var mainComment = (data && data.MainComment &&
				typeof data.MainComment === 'object' && !Array.isArray(data.MainComment))
				? data.MainComment
				: null;
			var validComments = 0;
			if (commentArray !== null) {
				commentArray.forEach(function (comment) {
					if (comment && typeof comment === 'object' && !Array.isArray(comment)) {
						validComments += 1;
					}
				});
			}
			if (commentArray === null || (commentArray.length > 0 && !validComments && !mainComment)) {
				if (stateHost) {
					NovelUI.renderState(stateHost, {
						kind: 'unsupported',
						message: '评论接口返回内容无法识别（需要 CommentArray 数组或 MainComment）；你仍可在 FimTale 主站查看或回复。'
					});
				}
				if (listHost) { listHost.textContent = ''; }
				showExternalCommentLink(externalHost, official);
				return;
			}

			if (stateHost) {
				stateHost.textContent = '';
				stateHost.setAttribute('aria-busy', 'false');
			}
			if (externalHost) { externalHost.hidden = true; }
			if (listHost) {
				// The comments contract is unverified. Render the response we
				// actually received, but do not offer internal previous/next
				// navigation; the official FimTale link is the only paging path.
				NovelUI.renderComments(listHost, commentArray, {
					mainComment: mainComment,
					externalReplyUrl: official
				});
			}
		} catch (error) {
			console.error('Comments request failed: ' + Security.redactSecrets(error));
			if (!isCurrent(gen)) { return; }
			if (stateHost) {
				NovelUI.renderState(stateHost, {
					kind: 'unsupported',
					message: '评论接口尚未通过真实契约验证，当前无法读取评论。你仍可在 FimTale 主站查看或回复。'
				});
			}
			if (listHost) { listHost.textContent = ''; }
			showExternalCommentLink(externalHost, official);
		}
	}

	/* -------------------------------------------------------------- *
	 * Account and taxonomy views (read-only)
	 * -------------------------------------------------------------- */

	var VIEW_HOST_IDS = ['view-state', 'view-list', 'view-pagination', 'view-external'];

	function prepareView(title, note) {
		showSection('view-section');
		setMode('VIEW');
		setRefreshAvailable('view-refresh', hasCredentials());
		setText('view-title', title);
		var noteNode = el('view-note');
		if (noteNode) {
			noteNode.textContent = note || '';
			noteNode.hidden = !note;
		}
		VIEW_HOST_IDS.forEach(function (id) {
			var host = el(id);
			if (!host) { return; }
			host.textContent = '';
			host.setAttribute('aria-busy', 'false');
		});
		var external = el('view-external');
		if (external) { external.hidden = true; }
	}

	/** One validated HTTPS FimTale link per view, never a fabricated route. */
	function renderViewExternal(url, label) {
		var host = el('view-external');
		if (!host) { return; }
		host.textContent = '';
		var href = safeOfficialHref(url);
		if (!href) { host.hidden = true; return; }
		var link = document.createElement('a');
		link.className = 'comments-external-link';
		link.href = href;
		link.target = '_blank';
		link.rel = 'noopener noreferrer';
		link.textContent = label || '在 FimTale 主站查看';
		host.appendChild(link);
		host.hidden = false;
	}

	function viewState() {
		return el('view-state');
	}

	function showViewState(kind, message) {
		var host = viewState();
		if (host) { NovelUI.renderState(host, { kind: kind, message: message }); }
	}

	function clearViewState() {
		var host = viewState();
		if (!host) { return; }
		host.textContent = '';
		host.setAttribute('aria-busy', 'false');
	}

	function showViewEmpty(message) {
		showViewState('empty', message);
	}

	function showViewUnsupported(message, externalUrl, externalLabel) {
		showViewState('unsupported', message);
		renderViewExternal(externalUrl || MAIN_SITE_URL, externalLabel || '在 FimTale 主站查看');
	}

	function showViewNoCredentials(message, externalUrl, externalLabel) {
		showViewState('no-credentials', message);
		renderViewExternal(externalUrl || MAIN_SITE_URL, externalLabel || '在 FimTale 主站查看');
	}

	async function withAPICall(task) {
		if (UI) { UI.startAPICall(); }
		try {
			return await task();
		} finally {
			if (UI) { UI.endAPICall(); }
		}
	}

	function logAncillaryFailure(label, error) {
		console.error(label + ': ' + Security.redactSecrets(error));
	}

	function openHistoryEntry(item) {
		if (!item || item.id === null || item.id === undefined) { return; }
		if (item.lastReadChapter !== null && item.lastReadChapter !== undefined &&
				String(item.lastReadChapter).trim() !== '') {
			navigateRoute({ view: 'read', id: item.id, chapter: item.lastReadChapter });
			return;
		}
		navigateRoute({ view: 'read', id: item.id });
	}

	async function loadFavoritesView(route, gen, force) {
		prepareView('我的收藏', '只读展示；收藏管理请在 FimTale 主站完成。');
		renderViewExternal(MAIN_SITE_URL, '前往 FimTale 管理收藏');

		if (!hasCredentials()) {
			showViewNoCredentials('收藏需要 API 凭据；管理收藏请前往 FimTale 主站。');
			return;
		}

		showViewState('loading', '正在加载收藏…');
		try {
			var data = await withAPICall(function () {
				return NovelAPI.getFavorites({
					page: explicitRoutePage(),
					forceRefresh: force,
					dedupe: force ? false : true
				});
			});
			if (!isCurrent(gen)) { return; }

			clearViewState();
			var result = NovelUI.renderFavorites(el('view-list'), data, {
				onOpen: openTopicItem,
				externalManageUrl: MAIN_SITE_URL
			});
			if (!result.ok) {
				showViewUnsupported('收藏接口返回内容无法识别（需要 FavoriteArray 数组），因此不显示伪造的空收藏。你仍可前往 FimTale 主站管理收藏。');
				return;
			}
			if (!result.count) {
				showViewEmpty('FimTale 当前没有返回收藏作品。');
				return;
			}
		} catch (error) {
			logAncillaryFailure('Favourites request failed', error);
			if (!isCurrent(gen)) { return; }
			showViewUnsupported('收藏接口尚未通过真实契约验证，当前无法读取收藏。你仍可前往 FimTale 主站管理收藏。');
		}
	}

	async function loadHistoryView(route, gen, force) {
		prepareView('阅读历史（只读）', '仅只读展示 FimTale 返回的历史；本地续读不会写回上游。');
		renderViewExternal(MAIN_SITE_URL, '前往 FimTale 查看历史');

		if (!hasCredentials()) {
			showViewNoCredentials('阅读历史需要 API 凭据；本地续读仍保存在当前浏览器。');
			return;
		}

		showViewState('loading', '正在加载阅读历史…');
		try {
			var data = await withAPICall(function () {
				return NovelAPI.getHistory({
					page: explicitRoutePage(),
					forceRefresh: force,
					dedupe: force ? false : true
				});
			});
			if (!isCurrent(gen)) { return; }

			if (!data || !Array.isArray(data.HistoryTopics)) {
				showViewUnsupported('历史接口返回内容无法识别（需要 HistoryTopics 数组），因此不显示伪造的空历史。你仍可前往 FimTale 主站查看。');
				return;
			}

			clearViewState();
			var result = NovelUI.renderHistory(el('view-list'), data.HistoryTopics, {
				onOpen: openHistoryEntry
			});
			if (!result.ok) {
				showViewUnsupported('历史接口返回的条目结构无法识别，因此不显示伪造的空历史。你仍可前往 FimTale 主站查看。');
				return;
			}
			if (!result.count) {
				showViewEmpty('FimTale 当前没有返回阅读历史。');
					return;
			}
		} catch (error) {
			logAncillaryFailure('History request failed', error);
			if (!isCurrent(gen)) { return; }
			showViewUnsupported('历史接口尚未通过真实契约验证，当前无法读取阅读历史。你仍可前往 FimTale 主站查看。');
		}
	}

	async function loadTagsView(route, gen, force) {
		prepareView('标签列表', '标签详情按标签名称打开；数字标签 ID 不会被当作名称。');
		renderViewExternal(MAIN_SITE_URL, '在 FimTale 主站浏览标签');

		if (!hasCredentials()) {
			showViewNoCredentials('标签列表需要 API 凭据。');
			return;
		}

		showViewState('loading', '正在加载标签…');
		try {
			var data = await withAPICall(function () {
				return NovelAPI.getTags({
					page: explicitRoutePage(),
					forceRefresh: force,
					dedupe: force ? false : true
				});
			});
			if (!isCurrent(gen)) { return; }

			if (!data || !Array.isArray(data.TagArray)) {
				showViewUnsupported('标签接口返回内容无法识别（需要 TagArray 数组），因此不显示伪造的空标签列表。你仍可前往 FimTale 主站浏览。');
				return;
			}

			clearViewState();
			var result = NovelUI.renderTags(el('view-list'), data.TagArray, {
				onOpen: function (tagName) {
					navigateRoute({ view: 'tag', id: tagName });
				}
			});
			if (!result.ok) {
				showViewUnsupported('标签数据中没有可用的标签名称（数字 ID 不是标签名），因此不显示伪造列表。你仍可前往 FimTale 主站浏览。');
				return;
			}
			if (!result.count) {
				showViewEmpty('FimTale 当前没有返回标签。');
					return;
			}
		} catch (error) {
			logAncillaryFailure('Tags request failed', error);
			if (!isCurrent(gen)) { return; }
			showViewUnsupported('标签接口尚未通过真实契约验证，当前无法读取标签列表。你仍可前往 FimTale 主站浏览。');
		}
	}

	async function loadTagView(route, gen, force) {
		prepareView('标签：' + route.id, '只读展示该标签下的作品；本页条数不是全站总数。');
		renderViewExternal(MAIN_SITE_URL, '在 FimTale 主站浏览标签');

		if (!hasCredentials()) {
			showViewNoCredentials('标签详情需要 API 凭据。');
			return;
		}

		showViewState('loading', '正在加载标签详情…');
		try {
			var data = await withAPICall(function () {
				return NovelAPI.getTag(route.id, {
					page: explicitRoutePage(),
					forceRefresh: force,
					dedupe: force ? false : true
				});
			});
			if (!isCurrent(gen)) { return; }

			var rawTopics = data && Array.isArray(data.TopicArray)
				? data.TopicArray
				: (data && Array.isArray(data.Topics) ? data.Topics : null);
			if (rawTopics === null) {
				showViewUnsupported('标签详情接口返回内容无法识别（需要 TopicArray 数组），因此不显示伪造的空结果。你仍可前往 FimTale 主站浏览。');
				return;
			}

			clearViewState();
			var result = NovelUI.renderTopicCollection(el('view-list'), rawTopics, { onOpen: openTopicItem });
			if (!result.ok) {
				showViewUnsupported('标签详情中的作品结构无法识别，因此不显示伪造的空结果。你仍可前往 FimTale 主站浏览。');
				return;
			}
			if (!result.count) {
				showViewEmpty('该标签当前没有返回作品。');
					return;
			}
		} catch (error) {
			logAncillaryFailure('Tag request failed', error);
			if (!isCurrent(gen)) { return; }
			showViewUnsupported('标签详情接口尚未通过真实契约验证，当前无法读取。你仍可前往 FimTale 主站浏览。');
		}
	}

	async function loadChannelsView(route, gen, force) {
		prepareView('频道列表', '频道 ID 只用于频道视图，不会当作作品 ID 进入作品页。');
		renderViewExternal(MAIN_SITE_URL, '在 FimTale 主站浏览频道');

		if (!hasCredentials()) {
			showViewNoCredentials('频道列表需要 API 凭据。');
			return;
		}

		showViewState('loading', '正在加载频道…');
		try {
			var data = await withAPICall(function () {
				return NovelAPI.getChannels({
					page: explicitRoutePage(),
					forceRefresh: force,
					dedupe: force ? false : true
				});
			});
			if (!isCurrent(gen)) { return; }

			if (!data || !Array.isArray(data.ChannelArray)) {
				showViewUnsupported('频道接口返回内容无法识别（需要 ChannelArray 数组），因此不显示伪造的空频道列表。你仍可前往 FimTale 主站浏览。');
				return;
			}

			clearViewState();
			var result = NovelUI.renderChannels(el('view-list'), data, {
				onOpen: openChannel
			});
			if (!result.ok) {
				showViewUnsupported('频道列表中的条目结构无法识别，因此不显示伪造的空列表。你仍可前往 FimTale 主站浏览。');
				return;
			}
			if (!result.count) {
				showViewEmpty('FimTale 当前没有返回频道。');
					return;
			}
		} catch (error) {
			logAncillaryFailure('Channels request failed', error);
			if (!isCurrent(gen)) { return; }
			showViewUnsupported('频道接口尚未通过真实契约验证，当前无法读取频道列表。你仍可前往 FimTale 主站浏览。');
		}
	}

	async function loadChannelView(route, gen, force) {
		prepareView('频道详情', '只读展示频道作品与协作者；本页条数不是全站总数。');
		renderViewExternal(MAIN_SITE_URL, '在 FimTale 主站浏览频道');

		if (!hasCredentials()) {
			showViewNoCredentials('频道详情需要 API 凭据。');
			return;
		}

		showViewState('loading', '正在加载频道详情…');
		try {
			var data = await withAPICall(function () {
				return NovelAPI.getChannel(route.id, {
					page: explicitRoutePage(),
					forceRefresh: force,
					dedupe: force ? false : true
				});
			});
			if (!isCurrent(gen)) { return; }

			var info = data && data.ChannelInfo;
			if (info && typeof info === 'object' && !Array.isArray(info)) {
				var channelName = info.Name || info.Title;
				if (typeof channelName === 'string' && channelName.trim()) {
					setText('view-title', channelName.trim());
				}
			}

			clearViewState();
			var result = NovelUI.renderChannel(el('view-list'), data, {
				onOpenTopic: openTopicItem
			});
			if (!result.ok) {
				showViewUnsupported('频道详情接口返回内容无法识别（需要 ChannelInfo 与 TopicArray），因此不显示伪造内容。你仍可前往 FimTale 主站浏览。');
				return;
			}
			if (!result.count) {
				showViewEmpty('该频道当前没有返回作品。');
			}
		} catch (error) {
			logAncillaryFailure('Channel request failed', error);
			if (!isCurrent(gen)) { return; }
			showViewUnsupported('频道详情接口尚未通过真实契约验证，当前无法读取。你仍可前往 FimTale 主站浏览。');
		}
	}

	function userProfileUrl(name) {
		if (typeof name !== 'string' || !name.trim()) { return MAIN_SITE_URL; }
		return 'https://fimtale.com/u/' + encodeURIComponent(name.trim());
	}

	async function loadUserView(route, gen, force) {
		prepareView('用户资料', '只读展示公开资料；关注、编辑等操作请前往 FimTale 主站。');
		renderViewExternal(MAIN_SITE_URL, '在 FimTale 主站查看用户');

		if (!hasCredentials()) {
			showViewNoCredentials('用户资料需要 API 凭据。');
			return;
		}

		showViewState('loading', '正在加载用户资料…');
		try {
			var data = await withAPICall(function () {
				return NovelAPI.getUser(route.id, {
					forceRefresh: force,
					dedupe: force ? false : true
				});
			});
			if (!isCurrent(gen)) { return; }

			var displayName = route.id;
			if (data && data.IsUser === true && data.UserInfo && typeof data.UserInfo === 'object') {
				displayName = data.UserInfo.UserName || data.UserInfo.Name || route.id;
			}
			if (typeof displayName === 'string' && displayName.trim()) {
				setText('view-title', displayName.trim());
			}
			renderViewExternal(userProfileUrl(displayName), '在 FimTale 主站查看用户');

			clearViewState();
			var result = NovelUI.renderUser(el('view-list'), data, {
				userName: route.id,
				externalProfileUrl: userProfileUrl(displayName),
				onOpenUser: function (name) {
					navigateRoute({ view: 'user', id: name });
				},
				onOpenTopic: openTopicItem
			});
			if (!result.ok) {
				showViewUnsupported('用户接口返回内容无法识别（需要 IsUser 与 UserInfo 或 UserArray），因此不显示伪造资料。你仍可前往 FimTale 主站查看。');
				return;
			}
			if (!result.count) {
				showViewEmpty('没有找到匹配的公开用户。');
				return;
			}
			if (result.works === 'invalid') {
				showViewUnsupported('用户公开作品列表结构无法识别，因此不显示伪造作品。公开作品需前往 FimTale 查看。');
				return;
			}
			if (result.works === 'absent') {
				showViewEmpty('该用户接口未返回公开作品列表；公开作品需前往 FimTale 查看。');
				return;
			}
			if (result.works === 'empty') {
				showViewEmpty('该用户当前没有公开作品；公开作品需前往 FimTale 查看。');
			}
		} catch (error) {
			logAncillaryFailure('User request failed', error);
			if (!isCurrent(gen)) { return; }
			showViewUnsupported('用户接口尚未通过真实契约验证，当前无法读取公开资料。你仍可前往 FimTale 主站查看。');
		}
	}

	/**
	 * Updates stay conditional: the path/shape has no real-contract evidence,
	 * so the route is honest-unsupported and never sends a speculative request.
	 * It is also deliberately absent from the reader navigation.
	 */
	function renderUpdatesView() {
		prepareView('动态（契约未验证）', '动态接口尚未通过真实契约验证，因此本版本不提供内部动态导航。');
		setRefreshAvailable('view-refresh', false);
		showViewUnsupported('动态接口的路径与返回结构尚未通过真实契约验证，本版本不接入动态列表；请前往 FimTale 主站查看。');
	}

	/* -------------------------------------------------------------- *
	 * Page actions
	 * -------------------------------------------------------------- */

	/**
	 * Bind one discovery/search form: submit, IME-safe Enter, sort and refresh.
	 *
	 * The form uses a native submit control (no data-sound attribute, whose
	 * delegated handler would preventDefault the submission). Enter is only
	 * blocked while an IME is composing; otherwise the form submits normally.
	 */
	function bindListForm(config) {
		var form = el(config.form);
		if (form) {
			form.addEventListener('submit', function (event) {
				event.preventDefault();
				submitListForm(config, currentRoute());
			});
		}

		var input = el(config.input);
		if (input) {
			input.addEventListener('keydown', function (event) {
				if (event.key !== 'Enter') { return; }
				// Chinese IME confirms candidates with Enter. `isComposing` is
				// the standard signal; keyCode 229 is the legacy one.
				if (event.isComposing || event.keyCode === 229) {
					event.preventDefault();
					event.stopPropagation();
				}
			});
		}

		var sort = el(config.sort);
		if (sort) {
			sort.addEventListener('change', function () {
				changeListSort(config, currentRoute());
			});
		}

		var refresh = el(config.refresh);
		if (refresh) {
			refresh.addEventListener('click', refreshCurrentView);
		}
	}

	/**
	 * Bind the reader's own controls. The shared data-href / data-sound /
	 * data-action handling lives in LCARSUI.bindActions(); this map covers the
	 * buttons that call reader functions.
	 */
	function bindPageActions() {
		var actions = {
			'home': function () { navigateRoute({ view: 'home' }); },
			'list': function () { navigateRoute({ view: 'topics' }); },
			'search-page': function () { navigateRoute({ view: 'search' }); },
			'hot': function () { navigateRoute({ view: 'hot' }); },
			'latest': function () { navigateRoute({ view: 'latest' }); },
			'favorites': function () { navigateRoute({ view: 'favorites' }); },
			'history': function () { navigateRoute({ view: 'history' }); },
			'tags': function () { navigateRoute({ view: 'tags' }); },
			'channels': function () { navigateRoute({ view: 'channels' }); },
			'comments': openCommentsForCurrent,
			'prev': loadPrevChapter,
			'next': loadNextChapter
		};

		document.addEventListener('click', function (event) {
			var target = event.target;
			if (!target || typeof target.closest !== 'function') { return; }
			var trigger = target.closest('[data-reader-action]');
			if (!trigger) { return; }

			var action = trigger.getAttribute('data-reader-action');
			if (!Object.prototype.hasOwnProperty.call(actions, action)) { return; }

			event.preventDefault();
			actions[action]();
		});

		bindListForm(DISCOVERY_VIEW);
		bindListForm(SEARCH_VIEW);

		// Every cached view carries a native refresh control. A manual refresh
		// bypasses the read cache through forceRefresh but still uses the
		// request gate and the navigation generation guard.
		['home-refresh', 'hot-refresh', 'latest-refresh', 'comments-refresh', 'view-refresh']
			.forEach(function (id) {
				var control = el(id);
				if (control) { control.addEventListener('click', refreshCurrentView); }
			});
	}

	/* -------------------------------------------------------------- *
	 * Boot
	 * -------------------------------------------------------------- */


	/** Clear transient read loading UI before every new route render. */
	function resetLoadingIndicator() {
		show('loading-indicator', false);
		var indicator = el('loading-indicator');
		var h2 = indicator && indicator.querySelector('h2');
		if (h2) { h2.textContent = 'LOADING NOVEL DATA...'; }
	}

	/** Correct a legacy/invalid URL in place without adding a history entry. */
	function canonicalizeRoute(route) {
		if (!Router || typeof Router.toUrl !== 'function') { return; }
		try {
			var canonical = Router.toUrl(route);
			var target = new URL(canonical, window.location.href);
			if (target.pathname !== window.location.pathname || target.search !== window.location.search) {
				window.history.replaceState({ lcarsRoute: route }, '', canonical);
			}
		} catch (e) {
			// History can be unavailable in sandboxed frames; rendering still works.
		}
	}

	/**
	 * Single route dispatcher. Each call owns a new generation; loaders rebuild
	 * exactly one section and every async branch is guarded by isCurrent().
	 */
	function handleRoute(route) {
		// Persist the position of the view being left before the generation
		// changes. A subsequent stale response can then neither restore scroll
		// nor write over the newer position.
		flushActiveProgress();
		activeRead = null;
		generation += 1;
		var gen = generation;
		var force = forceNextLoad;
		forceNextLoad = false;
		resetLoadingIndicator();

		switch (route.view) {
			case 'home':
				loadDefaultView(gen, force);
				break;
			case 'topics':
			case 'search':
				loadListView(route, gen, { force: force });
				break;
			case 'hot':
				loadHotNovels(gen, dropSnapshotPage(route), force);
				break;
			case 'latest':
				loadLatestUpdates(gen, dropSnapshotPage(route), force);
				break;
			case 'read':
				displayNovelData(route, gen);
				break;
			case 'comments':
				loadCommentsView(route, gen, force);
				break;
			case 'favorites':
				loadFavoritesView(route, gen, force);
				break;
			case 'history':
				loadHistoryView(route, gen, force);
				break;
			case 'tags':
				loadTagsView(route, gen, force);
				break;
			case 'tag':
				loadTagView(route, gen, force);
				break;
			case 'channels':
				loadChannelsView(route, gen, force);
				break;
			case 'channel':
				loadChannelView(route, gen, force);
				break;
			case 'user':
				loadUserView(route, gen, force);
				break;
			case 'updates':
				renderUpdatesView(route);
				break;
			default:
				loadDefaultView(gen, force);
				break;
		}
	}

	var initialized = false;

	/** The page's single initialisation entry point. */
	function init() {
		if (initialized) { return; }
		initialized = true;

		if (window.NovelStore) {
			showMigrationNotice(window.NovelStore.migrateLegacyCredentials());
			window.NovelStore.subscribe(updateStatusDisplay);
		}
		updateStatusDisplay();
		populateSortSelect(el(DISCOVERY_VIEW.sort));
		populateSortSelect(el(SEARCH_VIEW.sort));
		bindPageActions();
		renderProgressHosts();

		window.addEventListener('scroll', scheduleProgressSave, { passive: true });
		window.addEventListener('pagehide', flushActiveProgress);
		document.addEventListener('visibilitychange', function () {
			if (document.visibilityState === 'hidden') { flushActiveProgress(); }
		});

		if (Router && typeof Router.start === 'function' && typeof Router.parse === 'function') {
			Router.start(handleRoute);
			var route = Router.parse(window.location.href);
			canonicalizeRoute(route);
			handleRoute(route);
		} else {
			handleRoute({ view: 'home' });
		}
	}

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', init, { once: true });
	} else {
		init();
	}

	window.NovelReader = {
		init: init
	};
})();
