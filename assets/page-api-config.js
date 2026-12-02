/**
 * page-api-config.js — API configuration page entry
 * =================================================
 * Part of the LCARS-FimTale project.
 *
 * Credential policy lives in NovelStore:
 *   - a new save is session-only unless "remember" is explicitly checked;
 *   - legacy localStorage credentials migrate into the current tab session;
 *   - the production endpoint is fixed and no longer editable;
 *   - the page shows one of the five unified auth states.
 *
 * The APIPass is never written back into the password input. A saved pass is
 * shown as "已保存" and must be retyped to change it.
 *
 * Public entry point:
 *   ApiConfigPage.init()   initialise the page once (also called automatically)
 */
(function (window, document) {
	'use strict';

	var Security = window.NovelSecurity;
	var Store = window.NovelStore;

	var FIXED_ENDPOINT = (Store && Store.FIXED_ENDPOINT) || 'https://fimtale.com/api/v1';

	var AUTH_LABELS = {
		unconfigured: '未配置',
		saved: '已保存（未验证）',
		validating: '验证中…',
		verified: '已验证',
		failed: '验证失败'
	};

	var AUTH_COLORS = {
		unconfigured: '#c66',
		saved: '#f96',
		validating: '#f96',
		verified: '#6c6',
		failed: '#c66'
	};

	var STORAGE_LABELS = {
		session: '仅本标签页会话',
		local: '已记住（此浏览器）',
		memory: '仅内存（刷新丢失）',
		none: '未保存'
	};

	/**
	 * Redact with an explicit credential snapshot when one is supplied. The
	 * snapshot matters: when a slow request fails after the user cleared or
	 * replaced credentials, reading storage at alert time would no longer mask
	 * the credentials that actually built the request.
	 */
	function redact(value, credentials) {
		try {
			if (Security && typeof Security.redactSecrets === 'function') {
				return Security.redactSecrets(value, credentials);
			}
		} catch (e) { /* fall through */ }
		return value === null || value === undefined ? '' : String(value);
	}

	function notify(message, credentials) {
		window.alert(redact(message, credentials));
	}

	function el(id) {
		return document.getElementById(id);
	}

	function clearReadCache() {
		if (window.NovelAPI && typeof window.NovelAPI.clearCache === 'function') {
			window.NovelAPI.clearCache();
		}
	}

	function setStatus(message, color) {
		var status = el('connectionStatus');
		if (!status) { return; }
		status.textContent = redact(message);
		status.style.color = color || '';
	}

	function setFieldHint(id, message, isError) {
		var hint = el(id);
		if (!hint) { return; }
		hint.textContent = message || '';
		hint.style.color = isError ? '#c66' : '#99a';
	}

	function renderAuthState(state) {
		var normalized = Object.prototype.hasOwnProperty.call(AUTH_LABELS, state) ? state : 'unconfigured';
		setStatus(AUTH_LABELS[normalized], AUTH_COLORS[normalized]);
	}

	function updateStorageState() {
		var node = el('storageState');
		if (!node || !Store) { return; }
		var persistence = Store.getCredentials().persistence;
		node.textContent = STORAGE_LABELS[persistence] || STORAGE_LABELS.none;
		node.style.color = persistence === 'memory' ? '#c66' : (persistence === 'none' ? '#99a' : '#6c6');
	}

	function updateAuthModeUI() {
		if (!Store) { return; }
		var mode = Store.getAuthMode();
		var select = el('authMode');
		var risk = el('authModeRisk');
		if (select) { select.value = mode; }
		if (risk) { risk.hidden = mode !== 'get'; }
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
			parts.push('旧版自定义 API 端点已删除；API 固定使用 ' + FIXED_ENDPOINT + '。');
		}
		if (report.problems && report.problems.length) {
			parts.push(report.problems.join(' '));
		}
		if (!parts.length) { return; }
		notice.textContent = redact(parts.join(' '));
		notice.hidden = false;
	}

	/**
	 * Load the stored credential metadata into the form.
	 * APIPass plaintext is deliberately never copied into the input.
	 */
	function loadStoredCredentials() {
		if (!Store) { return; }
		var credentials = Store.getCredentials();
		var keyInput = el('apiKey');
		var passInput = el('apiPass');
		var fixed = el('fixedEndpoint');

		if (keyInput) { keyInput.value = credentials.apiKey || ''; }
		if (passInput) { passInput.value = ''; }
		if (fixed) { fixed.textContent = FIXED_ENDPOINT; }

		var currentKey = el('currentKey');
		var currentPass = el('currentPass');
		if (currentKey) { currentKey.textContent = credentials.apiKey ? '已配置' : '未配置'; }
		if (currentPass) { currentPass.textContent = credentials.apiPass ? '已保存' : '未配置'; }

		updateStorageState();
		renderAuthState(Store.getAuthState());
		validateForm();
	}

	function validateForm() {
		var keyInput = el('apiKey');
		var passInput = el('apiPass');
		if (!keyInput || !passInput || !window.NovelAPI) { return { ok: false, problems: [] }; }

		var result = window.NovelAPI.validateCredentials(keyInput.value, passInput.value);

		var keyOk = window.NovelAPI.API_KEY_PATTERN.test(keyInput.value.trim().toLowerCase());
		var passOk = window.NovelAPI.API_PASS_PATTERN.test(passInput.value.trim().toLowerCase());

		if (keyInput.value.trim() && !keyOk) {
			setFieldHint('apiKeyHint', '格式应为 8 位小写十六进制（0-9a-f），当前 ' +
				keyInput.value.trim().length + ' 位。', true);
		} else {
			setFieldHint('apiKeyHint', 'FimTale 设置页生成的 8 位十六进制字符串。', false);
		}

		if (passInput.value.trim() && !passOk) {
			setFieldHint('apiPassHint', '格式应为 12 位小写十六进制（0-9a-f），当前 ' +
				passInput.value.trim().length + ' 位。', true);
		} else {
			setFieldHint('apiPassHint', '已保存的 APIPass 不会回填；修改凭据时请重新输入完整一对。', false);
		}

		return result;
	}

	function readForm() {
		var keyInput = el('apiKey');
		var passInput = el('apiPass');
		var remember = el('rememberCredentials');
		return {
			apiKey: keyInput ? keyInput.value.trim() : '',
			apiPass: passInput ? passInput.value.trim() : '',
			remember: Boolean(remember && remember.checked)
		};
	}

	function saveAPIKey() {
		if (!Store) { notify('凭据存储模块未加载，无法保存。'); return; }
		var values = readForm();

		if (!values.apiKey) {
			notify('请输入 API Key');
			if (el('apiKey')) { el('apiKey').focus(); }
			return;
		}
		if (!values.apiPass) {
			notify('请输入 API Pass（已保存的密码不会回填，修改时需重新输入）');
			if (el('apiPass')) { el('apiPass').focus(); }
			return;
		}

		var shape = window.NovelAPI.validateCredentials(values.apiKey, values.apiPass);
		if (!shape.ok) {
			validateForm();
			notify('凭据格式不正确：\n\n' + shape.problems.join('\n') +
				'\n\n请到 FimTale 设置页复制完整的 APIKey 与 APIPass。');
			return;
		}

		var result = Store.saveCredentials(values.apiKey, values.apiPass, { remember: values.remember });
		clearReadCache();
		if (!result || !result.ok) {
			notify('无法保存配置：\n\n' + ((result && result.problems) || ['未知存储错误']).join('\n'));
			return;
		}

		// Reflect persistence honestly; never say "saved" when only memory was used.
		loadStoredCredentials();
		var message;
		if (result.persistence === 'local') {
			message = 'API 配置已保存（已记住在此浏览器）。注意：同源脚本或 XSS 可以读取此存储。';
		} else if (result.persistence === 'session') {
			message = 'API 配置已保存（仅当前标签页会话）。关闭标签页后需要重新输入；如需持久保存，请勾选“记住密钥”。';
		} else {
			message = '无法写入浏览器存储：API 配置仅保存在当前页面内存中，刷新或关闭页面后会丢失。';
		}
		if (result.problems && result.problems.length) {
			message += '\n\n' + result.problems.join('\n');
		}
		notify(message);
	}

	function clearAPIKey() {
		if (!Store) { notify('凭据存储模块未加载，无法清除。'); return; }
		clearReadCache();
		var result = Store.clearCredentials();
		loadStoredCredentials();
		if (result && result.problems && result.problems.length) {
			notify('API 配置已清除，但存在存储问题：\n\n' + result.problems.join('\n'));
		} else {
			notify('API 配置已清除（两种浏览器存储均已删除）。');
		}
	}

	function sameCredentials(left, right) {
		return Boolean(left && right &&
			left.apiKey === right.apiKey && left.apiPass === right.apiPass);
	}

	var STALE_TEST_NOTE = '注意：测试期间凭据已更改，本次结果未应用到当前凭据。';

	/**
	 * A test result belongs to the credential pair that built the request.
	 * If the pair changed while it was pending, leave the new pair at
	 * saved/unconfigured instead of stamping it verified or failed.
	 */
	function settleChangedCredentials() {
		var current = Store.getCredentials();
		Store.setAuthState(
			current.apiKey && current.apiPass ? 'saved' : 'unconfigured',
			{ source: 'test-stale' }
		);
	}

	/**
	 * Test the connection and report the outcome.
	 *
	 * The credential snapshot is taken before the request. The complete failure
	 * diagnostic is redacted against that snapshot, not against whatever storage
	 * happens to contain when a slow response finally arrives.
	 */
	async function testAPIConnection() {
		if (!Store) { notify('凭据存储模块未加载，无法测试连接。'); return; }
		var values = readForm();

		if (values.apiKey && values.apiPass) {
			var shape = window.NovelAPI.validateCredentials(values.apiKey, values.apiPass);
			if (!shape.ok) {
				validateForm();
				notify('凭据格式不正确：\n\n' + shape.problems.join('\n') +
					'\n\n请到 FimTale 设置页复制完整的 APIKey 与 APIPass。');
				return;
			}
			var saved = Store.saveCredentials(values.apiKey, values.apiPass, { remember: values.remember });
			clearReadCache();
			if (!saved || !saved.ok) {
				notify('无法保存配置：\n\n' + ((saved && saved.problems) || ['未知存储错误']).join('\n'));
				return;
			}
			loadStoredCredentials();
		} else if (values.apiKey || values.apiPass) {
			var stored = Store.getCredentials();
			if (values.apiKey && !values.apiPass && stored.apiKey && stored.apiPass &&
				stored.apiKey === values.apiKey) {
				// The key field is prefilled and the pass intentionally is not;
				// test the saved pair.
			} else {
				notify('请同时输入 APIKey 与 APIPass，或使用已保存的完整凭据。');
				return;
			}
		}

		var snapshot = Store.getCredentials();
		if (!snapshot.apiKey || !snapshot.apiPass) {
			Store.setAuthState('unconfigured');
			notify('请先配置 API Key 和 API Pass');
			return;
		}
		var requestCredentials = { apiKey: snapshot.apiKey, apiPass: snapshot.apiPass };

		Store.setAuthState('validating', { source: 'test' });

		var result;
		try {
			result = await window.NovelAPI.testConnection();
		} catch (error) {
			result = { success: false, error: error && error.message ? error.message : '未知错误' };
		}

		var stillCurrent = sameCredentials(Store.getCredentials(), requestCredentials);
		if (result.success) {
			if (stillCurrent) {
				Store.setAuthState('verified', { source: 'test', probeId: result.probeId });
			} else {
				settleChangedCredentials();
			}
			var summary = result.summary || {};
			var lines = [
				'API 连接测试成功',
				'',
				'端点: ' + FIXED_ENDPOINT,
				'探测请求: GET /t/' + result.probeId + '（作品读取固定 GET，凭据在请求 URL 中）',
				'返回作品: ' + (summary.title ? '《' + summary.title + '》' : '(无标题)'),
				'作者: ' + (summary.author || '(未知)'),
				'目录条目: ' + (typeof summary.menuLength === 'number' ? summary.menuLength : '—'),
				'API 身份: ' + (summary.user || '(guest)')
			];
			if (!stillCurrent) { lines.push('', STALE_TEST_NOTE); }
			notify(lines.join('\n'), requestCredentials);
		} else {
			if (stillCurrent) {
				Store.setAuthState('failed', { source: 'test' });
			} else {
				settleChangedCredentials();
			}
			var failure = 'API 连接测试失败\n\n' + result.error;
			if (!stillCurrent) { failure += '\n\n' + STALE_TEST_NOTE; }
			notify(failure, requestCredentials);
		}
	}

	function bindPageActions() {
		var actions = {
			'save': saveAPIKey,
			'clear': clearAPIKey,
			'test': testAPIConnection
		};

		document.addEventListener('click', function (event) {
			var target = event.target;
			if (!target || typeof target.closest !== 'function') { return; }
			var trigger = target.closest('[data-config-action]');
			if (!trigger) { return; }
			var action = trigger.getAttribute('data-config-action');
			if (!Object.prototype.hasOwnProperty.call(actions, action)) { return; }
			event.preventDefault();
			actions[action]();
		});

		var modeSelect = el('authMode');
		if (modeSelect) {
			modeSelect.addEventListener('change', function () {
				if (!Store) { return; }
				Store.setAuthMode(modeSelect.value);
				// Cached reads belong to the previous transport; drop them at once.
				clearReadCache();
				updateAuthModeUI();
			});
		}

		['apiKey', 'apiPass'].forEach(function (id) {
			var input = el(id);
			if (input) { input.addEventListener('input', validateForm); }
		});
	}

	var initialized = false;

	/** The page's single initialisation entry point. */
	function init() {
		if (initialized) { return; }
		initialized = true;

		if (!Store) {
			setStatus('凭据存储模块未加载', '#c66');
			return;
		}

		showMigrationNotice(Store.migrateLegacyCredentials());
		bindPageActions();
		Store.subscribe(function () {
			renderAuthState(Store.getAuthState());
			updateStorageState();
		});
		updateAuthModeUI();
		loadStoredCredentials();
	}

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', init, { once: true });
	} else {
		init();
	}

	window.ApiConfigPage = {
		init: init
	};
})(window, document);
