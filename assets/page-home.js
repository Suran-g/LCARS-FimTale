/**
 * page-home.js — classic home page entry
 * =====================================
 * Part of the LCARS-FimTale project.
 *
 * The home page reflects the same unified authentication state as the reader
 * and the API configuration page. It never claims "online"/"logged in" merely
 * because a key is stored, and it makes no FimTale request on load.
 *
 * Public entry point:
 *   HomePage.init()   initialise the page once (also called automatically)
 */
(function (window, document) {
	'use strict';

	var LABELS = {
		unconfigured: { api: '未配置', user: '未配置', connection: '未验证', color: '#c66' },
		saved: { api: '已保存', user: '已保存（未验证）', connection: '未验证', color: '#f96' },
		validating: { api: '验证中', user: '验证中', connection: '验证中…', color: '#f96' },
		verified: { api: '已验证', user: '已验证', connection: '已验证', color: '#6c6' },
		failed: { api: '验证失败', user: '验证失败', connection: '验证失败', color: '#c66' }
	};

	function redact(value) {
		try {
			if (window.NovelSecurity && typeof window.NovelSecurity.redactSecrets === 'function') {
				return window.NovelSecurity.redactSecrets(value);
			}
		} catch (e) { /* fall through */ }
		return value === null || value === undefined ? '' : String(value);
	}

	function showMigrationNotice(report) {
		var notice = document.getElementById('auth-notice');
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
		notice.textContent = redact(parts.join(' '));
		notice.hidden = false;
	}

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

	/**
	 * Reflect the unified auth state in the page's status line.
	 *
	 * The clock/device/network readouts in the data cascade are handled by
	 * assets/lcars-ui.js through data-lcars-readout="home".
	 */
	function checkAPIStatus() {
		var state = authState();
		var labels = Object.prototype.hasOwnProperty.call(LABELS, state) ? LABELS[state] : LABELS.unconfigured;

		var apiStatus = document.getElementById('api-status');
		var userStatus = document.getElementById('user-status');
		var connectionStatus = document.getElementById('connection-status');

		if (apiStatus) {
			apiStatus.textContent = 'API 状态: ' + labels.api;
			apiStatus.style.color = labels.color;
		}
		if (userStatus) {
			userStatus.textContent = '认证: ' + labels.user;
			userStatus.style.color = labels.color;
		}
		if (connectionStatus) {
			connectionStatus.textContent = '验证: ' + labels.connection;
			connectionStatus.style.color = labels.color;
		}
	}

	var initialized = false;

	/** The page's single initialisation entry point. */
	function init() {
		if (initialized) { return; }
		initialized = true;

		if (window.NovelStore && typeof window.NovelStore.migrateLegacyCredentials === 'function') {
			showMigrationNotice(window.NovelStore.migrateLegacyCredentials());
			window.NovelStore.subscribe(checkAPIStatus);
		}
		checkAPIStatus();
	}

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', init, { once: true });
	} else {
		init();
	}

	window.HomePage = {
		init: init
	};
})(window, document);
