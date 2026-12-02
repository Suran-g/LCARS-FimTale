/**
 * contract.js — local, read-only FimTale API contract checks
 * ==========================================================
 * Part of the LCARS-FimTale project, test tooling only. This file is NEVER
 * shipped in the production Pages artifact.
 *
 * Rules enforced here:
 *   - every check is started by a human click; nothing runs on load and no
 *     "run all" action exists;
 *   - only read endpoints are called (no /settings Action, no vote, no write);
 *   - responses are inspected for field NAMES, booleans and counts only;
 *   - keys, complete request URLs and private response content are never
 *     rendered, copied or logged;
 *   - the output record is exactly {name, ok, status, detail, fields}.
 *
 * Uses the production transport (NovelAPI) so the run exercises the same
 * serial gate, retry policy, auth mode and redaction as the reading pages.
 */
(function (window, document) {
	'use strict';

	var API = window.NovelAPI;
	var Store = window.NovelStore;
	var Security = window.NovelSecurity;

	var NO_MATCH_TOKEN = 'lcars-contract-no-such-topic-7f3a91';
	var PROBE_TOPIC_ID = 4;

	var results = [];

	function el(id) {
		return document.getElementById(id);
	}

	/**
	 * Current production auth mode, read live from NovelStore at call time. This
	 * tool never writes the mode; it only reports what the reading pages would use.
	 */
	function authModeLabel() {
		var mode = 'post';
		try {
			if (Store && typeof Store.getAuthMode === 'function') {
				var current = Store.getAuthMode();
				if (current === 'get' || current === 'post') { mode = current; }
			}
		} catch (e) { /* fall through to post */ }
		return mode === 'get' ? 'GET' : 'POST';
	}

	function refreshAuthMode() {
		var node = el('contract-auth-mode');
		if (!node) { return; }
		node.textContent = '首页认证模式：' + authModeLabel() +
			'（仅 / 遵循；/topics 与 /t/{id} 固定使用 GET，凭据在请求 URL 中；实时读取 NovelStore，本页不会修改该设置）';
	}

	/**
	 * Effective read method for a check, from the production endpoint policy.
	 * The home endpoint follows the configured preference; verified and
	 * unverified non-home reads use GET.
	 */
	function readMethodLabel(endpoint) {
		try {
			if (API && typeof API.getReadMethod === 'function') {
				return API.getReadMethod(endpoint);
			}
		} catch (e) { /* fall through */ }
		return endpoint === '/' ? authModeLabel() : 'GET';
	}

	/** Snapshot the pair at request start so a later clear cannot unredact output. */
	function credentialSnapshot() {
		if (!Store) { return { apiKey: null, apiPass: null }; }
		var current = Store.getCredentials();
		return { apiKey: current.apiKey, apiPass: current.apiPass };
	}

	function mask(value, credentials) {
		var text = value === null || value === undefined ? '' : String(value);
		try {
			if (Security && typeof Security.redactSecrets === 'function') {
				return Security.redactSecrets(text, credentials);
			}
		} catch (e) { /* fall through */ }
		return text;
	}

	function setStatus(message) {
		var node = el('contract-status');
		if (node) { node.textContent = mask(message, credentialSnapshot()); }
	}

	function fieldNames(value) {
		if (!value || typeof value !== 'object' || Array.isArray(value)) { return []; }
		return Object.keys(value).sort().slice(0, 40);
	}

	function pickArray(data, names) {
		if (!data) { return null; }
		for (var i = 0; i < names.length; i++) {
			if (Array.isArray(data[names[i]])) { return data[names[i]]; }
		}
		return null;
	}

	function errorStatus(error) {
		if (!error) { return 'error'; }
		if (error.status !== undefined && error.status !== null) { return 'HTTP ' + error.status; }
		return error.code || 'error';
	}

	function renderResult(result) {
		var list = el('contract-results');
		if (!list) { return; }
		var item = document.createElement('li');
		item.className = 'contract-result ' + (result.ok ? 'is-ok' : 'is-fail');

		var heading = document.createElement('strong');
		heading.textContent = result.name + ' — ' + (result.ok ? 'PASS' : 'FAIL') +
			' (' + result.status + ')';
		item.appendChild(heading);

		var detail = document.createElement('p');
		detail.textContent = result.detail;
		item.appendChild(detail);

		var fields = document.createElement('p');
		fields.textContent = 'fields: ' + (result.fields.length ? result.fields.join(', ') : '(none)');
		item.appendChild(fields);

		list.appendChild(item);
	}

	function record(name, ok, status, detail, fields, credentials) {
		var result = {
			name: String(name),
			ok: Boolean(ok),
			status: String(status || ''),
			// Every result names the home preference that was active when it was
			// recorded. The per-check detail states the effective method, because
			// non-home reads ignore this preference and always use GET.
			detail: '[首页模式=' + authModeLabel() + '] ' + mask(detail, credentials),
			fields: (fields || []).map(String).slice(0, 40)
		};
		results.push(result);
		renderResult(result);
		updateExport();
		return result;
	}

	function updateExport() {
		var textarea = el('contract-export');
		if (!textarea) { return; }
		if (!results.length) {
			textarea.value = '尚未运行任何检查。';
			return;
		}
		var lines = ['FimTale read-only contract checks (sanitized)'];
		results.forEach(function (result) {
			lines.push([
				result.name,
				result.ok ? 'PASS' : 'FAIL',
				result.status,
				result.detail,
				'fields=' + (result.fields.length ? result.fields.join(',') : '(none)')
			].join(' | '));
		});
		// detail was masked when recorded; fields are names only.
		textarea.value = lines.join('\n');
	}

	/* ------------------------------------------------------------------ *
	 * Checks
	 * ------------------------------------------------------------------ */

	async function checkCoreCors() {
		var data = await API.requestRead('/', {}, { dedupe: false });
		var fields = fieldNames(data);
		var ok = Boolean(data) && typeof data === 'object' && !Array.isArray(data) && fields.length > 0;
		return {
			ok: ok,
			status: ok ? 'read-ok' : 'unexpected-shape',
			detail: '有效方法：' + readMethodLabel('/') + ' /（首页遵循配置）；' +
				(ok
					? '首页 JSON 已通过生产传输层在浏览器中读取，说明本次会话下核心读取与 CORS 可用；顶层字段数 ' + fields.length + '。'
					: '响应可读取，但不是预期的 JSON 对象；CORS 可能通过但结构不符合预期。'),
			fields: fields
		};
	}

	// Six independent combinations: three endpoints, each with an explicit POST
	// and an explicit GET. The methods are passed per request, so this check is
	// independent of (and never changes) the stored auth mode or its risk warning.
	var COMPARISON_TARGETS = [
		{ label: '/', endpoint: '/', params: {} },
		{ label: '/topics page=1', endpoint: '/topics', params: { page: '1' } },
		{ label: '/t/4', endpoint: '/t/4', params: {} }
	];
	var COMPARISON_METHODS = ['POST', 'GET'];

	/**
	 * One explicit method/endpoint probe through the production transport.
	 * Placements follow production semantics: POST keeps credentials and params
	 * in the urlencoded body (URL free of both); GET uses the official query form.
	 * Only classification, field names and counts are returned.
	 */
	async function comparisonProbe(target, method) {
		try {
			var data = await API.makeRequest(target.endpoint, target.params, {
				method: method,
				authPlacement: method === 'GET' ? 'query' : 'body',
				kind: 'read',
				dedupe: false
			});
			var fields = fieldNames(data);
			var shaped = Boolean(data) && typeof data === 'object' && !Array.isArray(data);
			return {
				ok: shaped,
				status: shaped ? 'read-ok' : 'unexpected-shape',
				fields: fields
			};
		} catch (error) {
			// Classification only: never copy ErrorMessage or response content.
			return { ok: false, status: errorStatus(error), fields: [] };
		}
	}

	async function checkPostGet() {
		var lines = [];
		var collected = [];
		var successes = 0;

		for (var t = 0; t < COMPARISON_TARGETS.length; t++) {
			var target = COMPARISON_TARGETS[t];
			for (var m = 0; m < COMPARISON_METHODS.length; m++) {
				var method = COMPARISON_METHODS[m];
				var outcome = await comparisonProbe(target, method);
				if (outcome.ok) {
					successes += 1;
					collected = collected.concat(outcome.fields);
				}
				lines.push(method + ' ' + target.label + ': ' +
					(outcome.ok
						? outcome.fields.length + ' 个顶层字段'
						: '失败 (' + outcome.status + ')'));
			}
		}

		var fields = collected.filter(function (name, index) {
			return collected.indexOf(name) === index;
		}).sort();
		var total = COMPARISON_TARGETS.length * COMPARISON_METHODS.length;
		var ok = successes === total;
		var status = ok ? 'comparison-ok'
			: (successes > 0 ? 'comparison-partial' : 'comparison-failed');

		return {
			ok: ok,
			status: status,
			detail: '当前首页认证模式 ' + authModeLabel() + '（仅 / 遵循；/topics 与 /t/{id} 固定 GET），' +
				'本检查不修改该设置；显式发送六种方法/端点组合：' +
				lines.join('；') + '。' +
				(ok
					? '六种组合全部成功。'
					: '六种组合中 ' + successes + '/' + total + ' 成功；请按方法与状态分类判断，部分成功不算通过。') +
				'未比较正文内容；GET 会把凭据放进 URL，属已知风险。',
			fields: fields
		};
	}

	/**
	 * Probe `/topics` through the production adapter. Only counts, field names
	 * and error categories are kept; titles and bodies are never read.
	 */
	async function topicsProbe(params) {
		try {
			var data = await API.getTopics(params);
			var topics = pickArray(data, ['TopicArray', 'Topics']);
			if (!topics) {
				// A resolved 200 alone is not a topics result. Without a real
				// array the probe is missing, never a successful -1 count.
				return {
					ok: false,
					missing: true,
					data: data,
					count: -1,
					status: 'topics-field-missing',
					fields: fieldNames(data)
				};
			}
			return {
				ok: true,
				missing: false,
				data: data,
				count: topics.length,
				fields: fieldNames(data)
			};
		} catch (error) {
			return {
				ok: false,
				missing: false,
				data: null,
				count: -1,
				status: errorStatus(error),
				fields: []
			};
		}
	}

	async function checkTopics() {
		// The adapter owns the whitelist: q / page / candidate sortby only.
		// keyword/sort/order/limit are rejected by production code, not probed.
		var baseline = await topicsProbe({ page: 1 });
		if (!baseline.ok) {
			if (baseline.missing) {
				return {
					ok: false,
					status: 'topics-field-missing',
					detail: 'page=1 响应可读取，但顶层缺少 TopicArray/Topics 数组（字段：' +
						(baseline.fields.length ? baseline.fields.join(', ') : '(none)') +
						'）；未继续运行其余 topics 探测。',
					fields: baseline.fields
				};
			}
			return {
				ok: false,
				status: 'topics-baseline-failed',
				detail: 'page=1 读取失败（' + baseline.status + '）；未继续运行其余 topics 探测。',
				fields: []
			};
		}

		var query = await topicsProbe({ q: NO_MATCH_TOKEN, page: 1 });
		var pageTwo = await topicsProbe({ page: 2 });

		var candidates = (API.TOPIC_SORTBY_VALUES || [])
			.filter(function (name) { return name !== 'default'; });
		var accepted = [];
		var rejected = [];
		for (var i = 0; i < candidates.length; i++) {
			var probe = await topicsProbe({ sortby: candidates[i], page: 1 });
			if (probe.ok) {
				accepted.push(candidates[i] + '=' + probe.count);
			} else {
				rejected.push(candidates[i] + '(' + probe.status + ')');
			}
		}

		var lines = [];
		lines.push('page=1（默认排序）: ' + baseline.count + ' 条');
		if (query.ok) {
			lines.push('q(无匹配词): ' + query.count + ' 条' +
				(query.count > 0 ? '（q 很可能被忽略）' : '（被过滤或确实无匹配）'));
		} else {
			lines.push('q(无匹配词): ' + (query.missing ? '字段缺失' : '失败 (' + query.status + ')'));
		}
		lines.push('page=2: ' + (pageTwo.ok
			? pageTwo.count + ' 条'
			: (pageTwo.missing ? '字段缺失' : '失败 (' + pageTwo.status + ')')));
		lines.push('sortby 被接受: ' + (accepted.length ? accepted.join('、') : '无'));
		lines.push('sortby 被拒绝/失败: ' + (rejected.length ? rejected.join('、') : '无'));
		lines.push('只统计数量，不读取标题或正文；被接受不等于已确认排序方向');

		var ok = baseline.ok && query.ok && pageTwo.ok;
		var missing = Boolean(query.missing || pageTwo.missing);
		return {
			ok: ok,
			status: ok ? 'topics-read-ok' : (missing ? 'topics-field-missing' : 'topics-read-failed'),
			detail: '有效方法：GET /topics（凭据在请求 URL 中）；' + lines.join('；') + '。',
			fields: baseline.fields
		};
	}

	async function checkChapter() {
		var ids = (API.PROBE_TOPIC_IDS || [PROBE_TOPIC_ID]).slice(0, 3);
		var lines = [];
		var fields = [];
		var successes = 0;
		var allHaveTopic = true;
		var anyMissingMenuOrParent = false;

		for (var i = 0; i < ids.length; i++) {
			try {
				var data = await API.requestRead('/t/' + encodeURIComponent(ids[i]), {}, { dedupe: false });
				var topic = data && data.TopicInfo && typeof data.TopicInfo === 'object';
				var menu = data && Array.isArray(data.Menu) ? data.Menu.length : null;
				var parent = Boolean(data && data.ParentInfo &&
					data.ParentInfo.ID !== undefined && data.ParentInfo.ID !== null);
				var isChapter = Boolean(topic && data.TopicInfo.IsChapter);
				successes += 1;
				if (!topic) { allHaveTopic = false; }
				if (menu === null || !parent) { anyMissingMenuOrParent = true; }
				lines.push('topic ' + ids[i] + ': TopicInfo=' + (topic ? '有' : '无') +
					', Menu=' + (menu === null ? '缺' : menu + ' 条') +
					', ParentInfo=' + (parent ? '有' : '缺') +
					', IsChapter=' + (topic ? String(isChapter) : '—'));
				fields = fields.concat(fieldNames(data));
			} catch (error) {
				lines.push('topic ' + ids[i] + ': 失败 (' + errorStatus(error) + ')');
				allHaveTopic = false;
			}
		}

		var uniqueFields = fields.filter(function (name, index) {
			return fields.indexOf(name) === index;
		}).sort();
		return {
			ok: successes > 0 && allHaveTopic,
			status: successes > 0 ? 'chapter-probes-ran' : 'chapter-probes-failed',
			detail: '有效方法：GET /t/{id}（凭据在请求 URL 中）；' + lines.join('；') +
				(anyMissingMenuOrParent ? '。至少一个响应缺少 Menu 或 ParentInfo，目录/上下章需要降级处理。' : '。'),
			fields: uniqueFields
		};
	}

	async function checkComments() {
		var data = await API.getComments('topic', PROBE_TOPIC_ID, { page: 1 });
		var comments = pickArray(data, ['CommentArray', 'Comments']);
		var hasMain = Boolean(data && data.MainComment);
		return {
			ok: Boolean(comments) || hasMain,
			status: (comments || hasMain) ? 'comments-read-ok' : 'comments-field-missing',
			detail: 'CommentArray: ' + (comments ? comments.length + ' 条' : '缺失') +
				'；MainComment: ' + (hasMain ? '存在' : '缺失') + '。不读取评论正文。',
			fields: fieldNames(data)
		};
	}

	async function checkArrayEndpoint(name, load, arrayNames) {
		var data = await load();
		var array = pickArray(data, arrayNames);
		return {
			ok: Boolean(array),
			status: array ? name + '-read-ok' : name + '-field-missing',
			detail: (arrayNames.join(' / ') || 'array') + ': ' +
				(array ? array.length + ' 条' : '缺失') + '。不读取条目内容。',
			fields: fieldNames(data)
		};
	}

	async function checkUser() {
		var input = el('contractUser');
		var userName = input ? input.value.trim() : '';
		if (!userName) {
			return {
				ok: false,
				status: 'missing-username',
				detail: '请在上方填写一个公开用户名后再运行此项。',
				fields: []
			};
		}
		var data = await API.getUser(userName);
		var hasShape = Boolean(data) && (
			data.IsUser !== undefined ||
			(data.UserInfo && typeof data.UserInfo === 'object') ||
			Array.isArray(data.UserArray)
		);
		// Report only public-works field names and counts, never row content.
		var worksFields = [];
		function noteWorks(container, prefix) {
			if (!container || typeof container !== 'object') { return; }
			['TopicArray', 'Topics', 'WorksArray', 'Works'].forEach(function (name) {
				if (Array.isArray(container[name])) {
					worksFields.push(prefix + name + '（' + container[name].length + ' 条）');
				}
			});
		}
		noteWorks(data, '');
		noteWorks(data && data.UserInfo, 'UserInfo.');
		return {
			ok: hasShape,
			status: hasShape ? 'user-read-ok' : 'user-field-missing',
			detail: 'IsUser/UserInfo/UserArray 结构: ' + (hasShape ? '存在' : '缺失') +
				'；公开作品字段: ' + (worksFields.length ? worksFields.join(', ') : '无') +
				'。不读取用户资料或作品内容。',
			fields: fieldNames(data)
		};
	}

	/* ------------------------------------------------------------------ *
	 * Runner — one click = one check
	 * ------------------------------------------------------------------ */

	var CHECK_LABELS = {
		'core-cors': '核心 CORS / 首页读取',
		'post-get': 'POST / GET 对照',
		'topics': 'topics 参数',
		'chapter': '章节 Menu / ParentInfo',
		'comments': '评论',
		'favorites': '收藏',
		'history': '历史',
		'tags': '标签',
		'channels': '频道',
		'user': '用户'
	};

	var CHECKS = {
		'core-cors': checkCoreCors,
		'post-get': checkPostGet,
		'topics': checkTopics,
		'chapter': checkChapter,
		'comments': checkComments,
		'favorites': function () {
			return checkArrayEndpoint('favorites',
				function () { return API.getFavorites({ page: 1 }); },
				['FavoriteArray', 'Favorites']);
		},
		'history': function () {
			return checkArrayEndpoint('history',
				function () { return API.getHistory({ page: 1 }); },
				['HistoryTopics', 'HistoryArray']);
		},
		'tags': function () {
			return checkArrayEndpoint('tags',
				function () { return API.getTags({ page: 1 }); },
				['TagArray', 'Tags']);
		},
		'channels': function () {
			return checkArrayEndpoint('channels',
				function () { return API.getChannels({ page: 1 }); },
				['ChannelArray', 'Channels']);
		},
		'user': checkUser
	};

	var running = false;

	async function runCheck(key) {
		if (running) { return; }
		var check = CHECKS[key];
		if (!check) { return; }
		var name = CHECK_LABELS[key] || key;
		var credentials = credentialSnapshot();

		if (!credentials.apiKey || !credentials.apiPass) {
			record(name, false, 'no-credentials', '尚未载入凭据；请先在上方点击“载入到当前标签页会话”。', [], credentials);
			setStatus('尚未载入凭据。');
			return;
		}

		running = true;
		setStatus('正在运行：' + name + ' …');
		try {
			var outcome = await check();
			record(name, outcome.ok, outcome.status, outcome.detail, outcome.fields, credentials);
			setStatus('已完成：' + name + (outcome.ok ? '（通过）' : '（未通过，请查看结果）'));
		} catch (error) {
			record(name, false, errorStatus(error), (error && error.message) || '未知错误', [], credentials);
			setStatus('失败：' + name + '（' + errorStatus(error) + '）');
		} finally {
			running = false;
		}
	}

	function loadCredentials() {
		if (!Store || !API) {
			setStatus('生产脚本未加载，无法运行。');
			return;
		}
		var keyInput = el('contractKey');
		var passInput = el('contractPass');
		var key = keyInput ? keyInput.value.trim() : '';
		var pass = passInput ? passInput.value.trim() : '';

		var shape = API.validateCredentials(key, pass);
		if (!shape.ok) {
			setStatus('凭据格式不正确：' + shape.problems.join('；'));
			return;
		}

		var saved = Store.saveCredentials(key, pass, { remember: false });
		if (!saved || !saved.ok) {
			setStatus('无法保存到本页会话：' + ((saved && saved.problems) || ['未知存储错误']).join('；'));
			return;
		}
		if (keyInput) { keyInput.value = ''; }
		if (passInput) { passInput.value = ''; }
		if (API && typeof API.clearCache === 'function') { API.clearCache(); }

		// Report where the pair actually went. NovelStore can succeed with
		// persistence 'memory' and/or security-relevant removal problems; this
		// tool must not claim sessionStorage when that is not true.
		var persistence = saved.persistence;
		var message;
		if (persistence === 'local') {
			message = '凭据已记住在此浏览器（localStorage）。注意：同源脚本或 XSS 可以读取此存储。请先运行核心检查。';
		} else if (persistence === 'session') {
			message = '凭据已载入当前标签页会话（sessionStorage，未写入 localStorage）。请先运行核心检查。';
		} else if (persistence === 'memory') {
			message = '无法写入浏览器存储：凭据仅保存在当前页面内存中，刷新或关闭页面后会丢失。';
		} else {
			message = '凭据未能保存；请检查浏览器存储权限后重试。';
		}
		if (saved.problems && saved.problems.length) {
			message += ' 存储警告：' + saved.problems.join('；');
		}
		setStatus(message);
	}

	function clearCredentials() {
		if (!Store) { setStatus('凭据存储模块未加载。'); return; }
		if (API && typeof API.clearCache === 'function') { API.clearCache(); }
		var cleared = Store.clearCredentials();
		if (cleared && cleared.problems && cleared.problems.length) {
			setStatus('已请求清除，但存在存储问题：' + cleared.problems.join('；'));
		} else {
			setStatus('已清除本页会话中的凭据与认证状态。');
		}
	}

	function bind() {
		refreshAuthMode();
		// Keep the display honest when the mode changes in another tab or on
		// return to this tab; the check itself also reads it live.
		window.addEventListener('focus', refreshAuthMode);
		window.addEventListener('storage', function (event) {
			if (!event || !event.key || event.key === 'lcars_novel_auth_mode') {
				refreshAuthMode();
			}
		});

		document.addEventListener('click', function (event) {
			var target = event.target;
			if (!target || typeof target.closest !== 'function') { return; }

			// Refresh before any action so a stale label is never shown as current.
			refreshAuthMode();

			var checkButton = target.closest('[data-contract-check]');
			if (checkButton) {
				event.preventDefault();
				runCheck(checkButton.getAttribute('data-contract-check'));
				return;
			}

			var actionButton = target.closest('[data-contract-action]');
			if (!actionButton) { return; }
			event.preventDefault();
			var action = actionButton.getAttribute('data-contract-action');
			if (action === 'load') { loadCredentials(); }
			else if (action === 'clear') { clearCredentials(); }
			else if (action === 'copy') {
				updateExport();
				var textarea = el('contract-export');
				if (textarea) { textarea.focus(); textarea.select(); }
				setStatus('已生成脱敏摘要；请手动复制文本框内容。');
			}
		});
	}

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', bind, { once: true });
	} else {
		bind();
	}

	window.ContractTool = {
		results: results,
		updateExport: updateExport
	};
})(window, document);
