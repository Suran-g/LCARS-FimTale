/**
 * novel-ui.js — shared discovery cards, pagination and view states
 * ===============================================================
 * Part of the LCARS-FimTale project.
 *
 * Every remote value reaches the DOM through textContent or a validated
 * attribute; nothing here assigns remote strings to innerHTML. Controls are
 * native <button> / <a> elements so Enter and Space work without extra
 * keyboard emulation, and the LCARS focus-visible ring applies automatically.
 *
 * Public API:
 *   NovelUI.renderState(container, {kind, message, action})
 *   NovelUI.renderTopicList(container, items, {onOpen})
 *   NovelUI.renderPagination(container, pagination, onPage)
 *   NovelUI.clear(container)
 *
 * State kinds: loading | empty | error | no-credentials | unsupported.
 * `action` is either {label, href, external} or {label, onClick}. A
 * no-credentials state defaults to one API configuration CTA.
 */
(function (root) {
	'use strict';

	var STATE_KINDS = ['loading', 'empty', 'error', 'no-credentials', 'unsupported'];

	var DEFAULT_MESSAGES = {
		loading: '正在加载…',
		empty: '没有可显示的内容。',
		error: '加载失败。',
		'no-credentials': '需要 FimTale API 凭据才能继续。',
		unsupported: '此操作暂不支持。'
	};

	var CONTROL_CHARS = /[\u0000-\u001F\u007F]/;

	function security() {
		return root.NovelSecurity && typeof root.NovelSecurity.redactSecrets === 'function'
			? root.NovelSecurity
			: null;
	}

	/** Diagnostics can carry remote text; mask stored credentials if possible. */
	function safeText(value) {
		var text = value === null || value === undefined ? '' : String(value);
		var guard = security();
		if (!guard) { return text; }
		try { return guard.redactSecrets(text); } catch (e) { return text; }
	}

	/**
	 * Resolve a container argument. Accepts an element or an element id.
	 * @param {(Element|string)} container
	 * @returns {(Element|null)}
	 */
	function resolve(container) {
		if (!container) { return null; }
		if (typeof container === 'string') {
			return root.document ? root.document.getElementById(container) : null;
		}
		return typeof container.appendChild === 'function' ? container : null;
	}

	function clearElement(container) {
		var host = resolve(container);
		if (!host) { return null; }
		host.textContent = '';
		return host;
	}

	function isSafeRelative(href) {
		if (!href || CONTROL_CHARS.test(href)) { return false; }
		// Protocol-relative and backslash-prefixed values inherit or smuggle a
		// scheme; only explicit http(s)/mailto or a same-site relative path is
		// allowed for an action link.
		if (href.charAt(0) === '\\') { return false; }
		if (href.charAt(0) === '/' && (href.charAt(1) === '/' || href.charAt(1) === '\\')) {
			return false;
		}
		return true;
	}

	/**
	 * Validate an action href. Relative paths are kept relative (so a static
	 * page link stays portable); absolute URLs pass the shared URL allow-list.
	 * @param {*} value
	 * @returns {(string|null)}
	 */
	function actionHref(value) {
		if (value === null || value === undefined) { return null; }
		var href = String(value).trim();
		if (!isSafeRelative(href)) { return null; }
		if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(href)) {
			var guard = root.NovelSecurity;
			if (guard && typeof guard.safeUrl === 'function') {
				try { return guard.safeUrl(href, { kind: 'link' }); } catch (e) { return null; }
			}
			return /^(?:https?|mailto):/i.test(href) ? href : null;
		}
		return href;
	}

	function buildAction(action) {
		if (!action || typeof action !== 'object') { return null; }

		var label = action.label === null || action.label === undefined
			? ''
			: String(action.label).trim();
		if (!label) { return null; }

		var href = actionHref(action.href);

		if (href !== null && typeof action.onClick !== 'function') {
			var link = root.document.createElement('a');
			link.className = 'novel-state-action';
			link.href = href;
			if (action.external === true || /^https?:/i.test(href)) {
				link.target = '_blank';
				link.rel = 'noopener noreferrer';
			}
			link.textContent = label;
			return link;
		}

		if (typeof action.onClick === 'function') {
			var button = root.document.createElement('button');
			button.type = 'button';
			button.className = 'novel-state-action';
			button.textContent = label;
			button.addEventListener('click', function () { action.onClick(); });
			return button;
		}

		return null;
	}

	/**
	 * Render a uniform state block.
	 *
	 * @param {(Element|string)} container
	 * @param {{kind: string, message: (string|undefined), action: (Object|undefined)}} options
	 * @returns {(Element|null)}
	 */
	function renderState(container, options) {
		var host = resolve(container);
		if (!host) { return null; }

		var opts = options || {};
		var kind = STATE_KINDS.indexOf(opts.kind) === -1 ? 'empty' : opts.kind;
		var message = opts.message === null || opts.message === undefined
			? DEFAULT_MESSAGES[kind]
			: safeText(opts.message);

		var action = opts.action;
		if (!action && kind === 'no-credentials') {
			action = { label: '配置 API 凭据', href: 'api-config.html' };
		}

		host.textContent = '';
		host.setAttribute('aria-busy', kind === 'loading' ? 'true' : 'false');

		var box = root.document.createElement('div');
		box.className = 'novel-state novel-state-' + kind;
		box.setAttribute('role', kind === 'error' ? 'alert' : 'status');
		box.setAttribute('aria-live', kind === 'error' ? 'assertive' : 'polite');

		var text = root.document.createElement('p');
		text.className = 'novel-state-message';
		text.textContent = message;
		box.appendChild(text);

		var control = buildAction(action);
		if (control) {
			var actions = root.document.createElement('p');
			actions.className = 'novel-state-actions';
			actions.appendChild(control);
			box.appendChild(actions);
		}

		host.appendChild(box);
		return box;
	}

	function numberOrNull(value) {
		if (value === null || value === undefined || value === '') { return null; }
		var number = Number(String(value).replace(/[^\d.-]/g, ''));
		return isFinite(number) ? number : null;
	}

	function metaText(item) {
		var parts = [];
		if (item.meta) { parts.push(String(item.meta)); }
		if (item.author) { parts.push('by ' + item.author); }
		if (item.views !== null && item.views !== undefined) { parts.push(item.views + ' 浏览'); }
		if (item.wordCount !== null && item.wordCount !== undefined) {
			parts.push(item.wordCount + ' 字');
		}
		if (item.date) { parts.push(String(item.date)); }
		return parts.join(' | ');
	}

	/**
	 * Render a topic list as native controls.
	 *
	 * @param {(Element|string)} container
	 * @param {Array<Object>} items  normalized topics
	 * @param {{onOpen: (Function|undefined)}=} options
	 * @returns {(Element|null)}
	 */
	function renderTopicList(container, items, options) {
		var host = resolve(container);
		if (!host) { return null; }
		var opts = options || {};
		var list = Array.isArray(items) ? items : [];

		host.textContent = '';
		host.setAttribute('aria-busy', 'false');

		if (!list.length) {
			return renderState(host, { kind: 'empty' });
		}

		var ul = root.document.createElement('ul');
		ul.className = 'novel-topic-list';

		list.forEach(function (item) {
			if (!item || typeof item !== 'object') { return; }

			var li = root.document.createElement('li');
			li.className = 'novel-topic-item';

			var hasId = item.id !== null && item.id !== undefined && String(item.id).trim() !== '';
			var card;
			if (typeof opts.onOpen === 'function' && hasId) {
				card = root.document.createElement('button');
				card.type = 'button';
				card.className = 'novel-list-item novel-topic-card';
				card.addEventListener('click', function () { opts.onOpen(item); });
			} else {
				var href = actionHref(item.href);
				if (href !== null && /^novel-reader\.html(?:[?#]|$)/.test(href)) {
					card = root.document.createElement('a');
					card.className = 'novel-list-item novel-topic-card';
					card.href = href;
					if (typeof opts.onOpen === 'function') {
						card.addEventListener('click', function (event) {
							event.preventDefault();
							opts.onOpen(item);
						});
					}
				} else {
					card = root.document.createElement('div');
					card.className = 'novel-list-item novel-topic-card novel-topic-static';
				}
			}

			var title = root.document.createElement('span');
			title.className = 'title novel-topic-title';
			title.textContent = item.title === null || item.title === undefined
				? 'Unknown'
				: String(item.title);
			card.appendChild(title);

			var meta = metaText(item);
			if (meta) {
				var metaNode = root.document.createElement('span');
				metaNode.className = 'meta novel-topic-meta';
				metaNode.textContent = meta;
				card.appendChild(metaNode);
			}

			if (item.score !== null && item.score !== undefined && isFinite(Number(item.score))) {
				var score = root.document.createElement('span');
				score.className = 'novel-topic-score';
				score.textContent = 'LCARS Score ' + Number(item.score).toFixed(1);
				card.appendChild(score);
			}

			li.appendChild(card);
			ul.appendChild(li);
		});

		host.appendChild(ul);
		return host;
	}

	/**
	 * Render previous / next pagination for a list response.
	 *
	 * @param {(Element|string)} container
	 * @param {{page: number, totalPage: number, hasPrevious: boolean, hasNext: boolean}} pagination
	 * @param {(page: number) => void} onPage
	 * @returns {(Element|null)}
	 */
	function renderPagination(container, pagination, onPage) {
		var host = resolve(container);
		if (!host) { return null; }
		host.textContent = '';

		var data = pagination || {};
		var page = Number(data.page);
		var totalPage = Number(data.totalPage);
		var hasPrevious = data.hasPrevious === true;
		var hasNext = data.hasNext === true;

		if (!isFinite(page) || page < 1) { page = 1; }
		if (!isFinite(totalPage) || totalPage < page) { totalPage = page; }

		if (!hasPrevious && !hasNext && totalPage <= 1) {
			return null;
		}

		var nav = root.document.createElement('nav');
		nav.className = 'novel-pagination';
		nav.setAttribute('aria-label', '分页');

		var previous = root.document.createElement('button');
		previous.type = 'button';
		previous.className = 'novel-page-btn novel-page-previous';
		previous.textContent = '← 上一页';
		previous.disabled = !hasPrevious;
		if (hasPrevious && typeof onPage === 'function') {
			previous.addEventListener('click', function () { onPage(page - 1); });
		}
		nav.appendChild(previous);

		var indicator = root.document.createElement('span');
		indicator.className = 'novel-page-indicator';
		indicator.textContent = '第 ' + page + ' / ' + totalPage + ' 页';
		nav.appendChild(indicator);

		var next = root.document.createElement('button');
		next.type = 'button';
		next.className = 'novel-page-btn novel-page-next';
		next.textContent = '后一页 →';
		next.disabled = !hasNext;
		if (hasNext && typeof onPage === 'function') {
			next.addEventListener('click', function () { onPage(page + 1); });
		}
		nav.appendChild(next);

		host.appendChild(nav);
		return nav;
	}


	/* ------------------------------------------------------------------ *
	 * Local continue reading
	 * ------------------------------------------------------------------ */

	function firstDefined() {
		for (var i = 0; i < arguments.length; i++) {
			var value = arguments[i];
			if (value !== null && value !== undefined && value !== '') { return value; }
		}
		return null;
	}

	/**
	 * Render local reading-progress entries as native controls.
	 *
	 * Progress is personal local data, so nothing here touches the network.
	 * The host is hidden when there is nothing to continue; clearing and
	 * removing are explicit native buttons.
	 *
	 * @param {(Element|string)} container
	 * @param {Array<Object>} items
	 * @param {{onOpen: Function, onRemove: Function, onClear: Function}} options
	 * @returns {(Element|null)}
	 */
	function renderContinueReading(container, items, options) {
		var host = resolve(container);
		if (!host) { return null; }
		var opts = options || {};
		var list = Array.isArray(items) ? items : [];

		host.textContent = '';
		host.setAttribute('aria-busy', 'false');

		var section = root.document.createElement('section');
		section.className = 'novel-progress';
		section.setAttribute('aria-label', '继续阅读');

		var heading = root.document.createElement('h3');
		heading.className = 'progress-heading';
		heading.textContent = '继续阅读';
		section.appendChild(heading);

		var rendered = 0;
		var ul = root.document.createElement('ul');
		ul.className = 'progress-list';

		list.forEach(function (item) {
			if (!item || typeof item !== 'object') { return; }
			var mainId = firstDefined(item.mainId, item.main_id);
			if (mainId === null) { return; }
			var chapterId = firstDefined(item.chapterId, item.chapter_id, mainId);
			var title = firstDefined(item.title, item.Title, item.name) || '未命名作品';
			var ratio = Number(item.scrollRatio);
			var percent = isFinite(ratio) ? Math.round(Math.max(0, Math.min(1, ratio)) * 100) : null;

			var li = root.document.createElement('li');
			li.className = 'progress-item';

			var open = root.document.createElement('button');
			open.type = 'button';
			open.className = 'progress-open';
			if (typeof opts.onOpen === 'function') {
				open.addEventListener('click', function () { opts.onOpen(item); });
			}

			var titleNode = root.document.createElement('span');
			titleNode.className = 'progress-title';
			titleNode.textContent = String(title);
			open.appendChild(titleNode);

			var meta = root.document.createElement('span');
			meta.className = 'progress-meta';
			meta.textContent = percent === null ? '进度 --' : '进度 ' + percent + '%';
			open.appendChild(meta);
			li.appendChild(open);

			var remove = root.document.createElement('button');
			remove.type = 'button';
			remove.className = 'progress-remove';
			remove.textContent = '移除';
			remove.setAttribute('aria-label', '移除「' + String(title) + '」的本地进度');
			if (typeof opts.onRemove === 'function') {
				remove.addEventListener('click', function () { opts.onRemove(mainId, chapterId); });
			}
			li.appendChild(remove);

			ul.appendChild(li);
			rendered += 1;
		});

		if (!rendered) {
			host.hidden = true;
			return host;
		}

		section.appendChild(ul);

		var clear = root.document.createElement('button');
		clear.type = 'button';
		clear.className = 'progress-clear';
		clear.textContent = '清除全部本地进度';
		if (typeof opts.onClear === 'function') {
			clear.addEventListener('click', function () { opts.onClear(); });
		}
		section.appendChild(clear);

		host.appendChild(section);
		host.hidden = false;
		return section;
	}

	/* ------------------------------------------------------------------ *
	 * Read-only comments
	 * ------------------------------------------------------------------ */

	/**
	 * External comment links may only point at the official FimTale host.
	 * There is no write contract, so a reply/manage action is never a local
	 * button; it is an ordinary link that opens the main site.
	 */
	function officialFimtaleUrl(value) {
		if (!value) { return null; }
		var guard = root.NovelSecurity;
		if (!guard || typeof guard.safeUrl !== 'function') { return null; }
		var safe;
		try { safe = guard.safeUrl(value, { kind: 'link' }); } catch (e) { return null; }
		if (!safe) { return null; }
		try {
			var parsed = new root.URL(safe);
			if (parsed.protocol !== 'https:') { return null; }
			if (!/(^|\.)fimtale\.com$/i.test(parsed.hostname)) { return null; }
			return parsed.href;
		} catch (e) {
			return null;
		}
	}

	function appendExternalFooter(host, url) {
		var safe = officialFimtaleUrl(url);
		if (!safe) { return null; }
		var paragraph = root.document.createElement('p');
		paragraph.className = 'comments-external';
		var link = root.document.createElement('a');
		link.className = 'comments-external-link';
		link.href = safe;
		link.target = '_blank';
		link.rel = 'noopener noreferrer';
		link.textContent = '在 FimTale 主站查看 / 回复';
		paragraph.appendChild(link);
		host.appendChild(paragraph);
		return link;
	}

	function commentAuthor(comment) {
		var value = firstDefined(comment.UserName, comment.Author, comment.User,
			comment.Name, comment.author, comment.user, comment.name);
		return value === null ? '匿名' : safeText(value);
	}

	function commentTime(comment) {
		var value = firstDefined(comment.DateCreated, comment.Date, comment.Time,
			comment.CreateTime, comment.date, comment.time);
		if (value === null) { return ''; }
		if (typeof value === 'number' && isFinite(value)) {
			try {
				return new Date(value * 1000).toLocaleString();
			} catch (e) {
				return String(value);
			}
		}
		var text = safeText(value);
		return text.length > 80 ? text.slice(0, 80) : text;
	}

	function commentContentNode(comment) {
		var value = firstDefined(comment.Content, comment.Body, comment.Text,
			comment.content, comment.body, comment.text);
		if (value === null) { return root.document.createTextNode(''); }
		var guard = root.NovelSecurity;
		if (guard && typeof guard.sanitizeHtml === 'function') {
			try { return guard.sanitizeHtml(String(value)); } catch (e) { /* fall through */ }
		}
		return root.document.createTextNode(String(value));
	}

	/**
	 * Render a read-only comment list with optional pagination and one
	 * official external reply link. Remote comment HTML goes through the same
	 * sanitizer as chapter bodies; author/time text is never markup.
	 *
	 * @param {(Element|string)} container
	 * @param {Array<Object>} comments
	 * @param {{onPage: (Function|undefined), externalReplyUrl: (string|undefined), pagination: (Object|undefined)}=} options
	 * @returns {(Element|null)}
	 */
	function buildCommentItem(comment) {
		if (!comment || typeof comment !== 'object' || Array.isArray(comment)) { return null; }

		var li = root.document.createElement('li');
		li.className = 'comment-item';

		var head = root.document.createElement('div');
		head.className = 'comment-head';

		var author = root.document.createElement('span');
		author.className = 'comment-author';
		author.textContent = commentAuthor(comment);
		head.appendChild(author);

		var timeText = commentTime(comment);
		if (timeText) {
			var time = root.document.createElement('span');
			time.className = 'comment-time';
			time.textContent = timeText;
			head.appendChild(time);
		}
		li.appendChild(head);

		var content = root.document.createElement('div');
		content.className = 'comment-content';
		content.appendChild(commentContentNode(comment));
		li.appendChild(content);

		var up = numberOrNull(firstDefined(comment.Upvotes, comment.Likes, comment.upvotes));
		var down = numberOrNull(firstDefined(comment.Downvotes, comment.Dislikes, comment.downvotes));
		if (up !== null || down !== null) {
			var stats = root.document.createElement('div');
			stats.className = 'comment-stats';
			var parts = [];
			if (up !== null) { parts.push('赞 ' + up); }
			if (down !== null) { parts.push('踩 ' + down); }
			stats.textContent = parts.join(' · ');
			li.appendChild(stats);
		}

		return li;
	}

	function emptyCommentNote() {
		var note = root.document.createElement('p');
		note.className = 'novel-state novel-state-empty';
		note.textContent = '本页没有其他评论。';
		return note;
	}

	/**
	 * Render a read-only comment list with optional pagination and one
	 * official external reply link. Remote comment HTML goes through the same
	 * sanitizer as chapter bodies; author/time text is never markup.
	 *
	 * `opts.mainComment` is rendered separately when the endpoint returns it
	 * (for example, a topic's opening post). An empty CommentArray is a valid
	 * empty state, but pagination is still rendered when the response says
	 * more pages exist — otherwise page two would be unreachable.
	 *
	 * @param {(Element|string)} container
	 * @param {Array<Object>} comments
	 * @param {{onPage: (Function|undefined), externalReplyUrl: (string|undefined), pagination: (Object|undefined), mainComment: (Object|undefined)}=} options
	 * @returns {(Element|null)}
	 */
	function renderComments(container, comments, options) {
		var host = resolve(container);
		if (!host) { return null; }
		var opts = options || {};
		var list = Array.isArray(comments) ? comments : [];
		var mainComment = opts.mainComment && typeof opts.mainComment === 'object' &&
			!Array.isArray(opts.mainComment) ? opts.mainComment : null;

		host.textContent = '';
		host.setAttribute('aria-busy', 'false');

		var section = root.document.createElement('section');
		section.className = 'novel-comments';

		if (mainComment) {
			var mainWrap = root.document.createElement('section');
			mainWrap.className = 'comment-main';
			var mainHeading = root.document.createElement('h4');
			mainHeading.className = 'comment-main-heading';
			mainHeading.textContent = '主楼评论';
			mainWrap.appendChild(mainHeading);
			var mainList = root.document.createElement('ul');
			mainList.className = 'comment-list comment-main-list';
			var mainItem = buildCommentItem(mainComment);
			if (mainItem) {
				mainItem.classList.add('comment-main-item');
				mainList.appendChild(mainItem);
			}
			mainWrap.appendChild(mainList);
			section.appendChild(mainWrap);
		}

		var ul = root.document.createElement('ul');
		ul.className = 'comment-list';
		list.forEach(function (comment) {
			var item = buildCommentItem(comment);
			if (item) { ul.appendChild(item); }
		});
		if (ul.children.length) { section.appendChild(ul); }

		if (!ul.children.length) {
			if (!mainComment) {
				var stateHost = root.document.createElement('div');
				renderState(stateHost, { kind: 'empty', message: '暂无评论。' });
				section.appendChild(stateHost);
			} else {
				section.appendChild(emptyCommentNote());
			}
		}

		var paging = opts.pagination;
		var hasPaging = paging && typeof paging === 'object' &&
			(paging.hasPrevious === true || paging.hasNext === true || Number(paging.totalPage) > 1);
		if (hasPaging) {
			var pagerHost = root.document.createElement('div');
			pagerHost.className = 'comments-pagination';
			section.appendChild(pagerHost);
			renderPagination(pagerHost, paging, opts.onPage);
		}

		appendExternalFooter(section, opts.externalReplyUrl);
		host.appendChild(section);
		return section;
	}

	/* ------------------------------------------------------------------ *
	 * Read-only account and taxonomy views
	 * ------------------------------------------------------------------ */

	/**
	 * Normalise a topic-like row from any of the account/taxonomy endpoints.
	 * A row without a usable id is invalid rather than a title-only success.
	 * @param {*} raw
	 * @returns {(Object|null)}
	 */
	function normaliseTopicItem(raw) {
		if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { return null; }
		var id = firstDefined(raw.ID, raw.Id, raw.id, raw.TopicID, raw.TopicId);
		if (id === null) { return null; }
		if (typeof id !== 'string' && typeof id !== 'number') { return null; }
		var idText = String(id).trim();
		if (!idText || idText.length > 128 || CONTROL_CHARS.test(idText)) { return null; }
		var title = firstDefined(raw.Title, raw.title, raw.Name, raw.name);
		var item = {
			id: id,
			title: title === null ? 'Unknown' : safeText(title)
		};
		var author = firstDefined(raw.UserName, raw.Author, raw.author, raw.User);
		if (author !== null) { item.author = safeText(author); }
		var meta = firstDefined(raw.Meta, raw.meta);
		if (meta !== null) { item.meta = safeText(meta); }
		var views = numberOrNull(firstDefined(raw.Views, raw.views));
		if (views !== null) { item.views = views; }
		var words = numberOrNull(firstDefined(raw.WordCount, raw.Wordcount, raw.words));
		if (words !== null) { item.wordCount = words; }
		return item;
	}

	/**
	 * Render a validated array of topic-like rows. Returns `{ok, count}`:
	 * `ok:false` means the array was non-empty but no row had a usable shape,
	 * so the caller must show an unsupported state instead of a fake empty one.
	 */
	function renderTopicCollection(container, rawItems, options) {
		var host = resolve(container);
		if (!host) { return { ok: false, reason: 'missing-host' }; }
		var opts = options || {};
		var raw = Array.isArray(rawItems) ? rawItems : [];
		var items = [];
		for (var i = 0; i < raw.length; i++) {
			var item = normaliseTopicItem(raw[i]);
			if (item) { items.push(item); }
		}
		if (raw.length && !items.length) { return { ok: false, reason: 'shape' }; }
		if (!items.length) {
			host.textContent = '';
			return { ok: true, count: 0 };
		}
		renderTopicList(host, items, { onOpen: opts.onOpen });
		return { ok: true, count: items.length };
	}

	/**
	 * Favourites — requires the documented `FavoriteArray` array. A missing or
	 * non-array field is a shape failure, not an empty favourites list.
	 *
	 * @param {(Element|string)} container
	 * @param {Object} data
	 * @param {{onOpen: (Function|undefined), externalManageUrl: (string|undefined)}=} options
	 */
	function renderFavorites(container, data, options) {
		if (!data || typeof data !== 'object' || !Object.prototype.hasOwnProperty.call(data, 'FavoriteArray')) {
			return { ok: false, reason: 'shape' };
		}
		if (!Array.isArray(data.FavoriteArray)) { return { ok: false, reason: 'shape' }; }
		return renderTopicCollection(container, data.FavoriteArray, options);
	}

	/**
	 * Reading history — the caller extracts the `HistoryTopics` array after
	 * checking that the field really is an array. Remote progress is displayed
	 * only; nothing here writes upstream.
	 *
	 * @param {(Element|string)} container
	 * @param {Array<Object>} items
	 * @param {{onOpen: (Function|undefined)}=} options
	 */
	function renderHistory(container, items, options) {
		var host = resolve(container);
		if (!host || !Array.isArray(items)) { return { ok: false, reason: 'shape' }; }
		var opts = options || {};
		var mapped = [];
		for (var i = 0; i < items.length; i++) {
			var raw = items[i];
			var item = normaliseTopicItem(raw);
			if (!item) { continue; }
			if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
				var last = firstDefined(raw.LastReadChapter, raw.LastChapter, raw.ChapterID,
					raw.ChapterId, raw.lastReadChapter);
				if (last !== null) {
					var chapterText = safeText(last);
					var lastText = firstDefined(raw.LastReadTitle, raw.ChapterTitle, raw.LastChapterTitle);
					item.meta = '上次阅读章节 ' + chapterText + (lastText !== null ? '：' + safeText(lastText) : '');
					item.lastReadChapter = last;
				}
			}
			mapped.push(item);
		}
		if (items.length && !mapped.length) { return { ok: false, reason: 'shape' }; }
		if (!mapped.length) {
			host.textContent = '';
			return { ok: true, count: 0 };
		}
		renderTopicList(host, mapped, { onOpen: opts.onOpen });
		return { ok: true, count: mapped.length };
	}

	/**
	 * Normalise one tag row. The tag NAME is the only value used for routing;
	 * a numeric tag id is never promoted to a name. Array rows use the
	 * documented `[name, count, isOfficial, color]` order.
	 * @param {*} raw
	 * @returns {(Object|null)}
	 */
	function normaliseTagRow(raw) {
		if (Array.isArray(raw)) {
			if (!raw.length || typeof raw[0] !== 'string') { return null; }
			var arrayName = raw[0].trim();
			if (!arrayName || arrayName.length > 100 || CONTROL_CHARS.test(arrayName)) { return null; }
			return {
				name: arrayName,
				count: numberOrNull(raw[1]),
				official: raw[2] === true
			};
		}
		if (!raw || typeof raw !== 'object') { return null; }
		var name = firstDefined(raw.Name, raw.TagName, raw.Title, raw.name, raw.tagName);
		if (typeof name !== 'string') { return null; }
		name = name.trim();
		if (!name || name.length > 100 || CONTROL_CHARS.test(name)) { return null; }
		return {
			name: name,
			count: numberOrNull(firstDefined(raw.Count, raw.TopicCount, raw.Topics, raw.count)),
			official: raw.IsOfficial === true || raw.Official === true
		};
	}

	/**
	 * Tag list as native buttons. Opening one routes by the encoded tag NAME.
	 *
	 * @param {(Element|string)} container
	 * @param {Array<*>} items
	 * @param {{onOpen: Function}=} options
	 */
	function renderTags(container, items, options) {
		var host = resolve(container);
		if (!host) { return { ok: false, reason: 'missing-host' }; }
		if (!Array.isArray(items)) { return { ok: false, reason: 'shape' }; }
		var opts = options || {};
		var tags = [];
		for (var i = 0; i < items.length; i++) {
			var tag = normaliseTagRow(items[i]);
			if (tag) { tags.push(tag); }
		}
		if (items.length && !tags.length) { return { ok: false, reason: 'shape' }; }

		host.textContent = '';
		if (!tags.length) { return { ok: true, count: 0 }; }

		var ul = root.document.createElement('ul');
		ul.className = 'tag-list';

		tags.forEach(function (tag) {
			var li = root.document.createElement('li');
			li.className = 'tag-list-item';

			var button = root.document.createElement('button');
			button.type = 'button';
			button.className = 'tag-button';
			if (typeof opts.onOpen === 'function') {
				button.addEventListener('click', function () { opts.onOpen(tag.name); });
			}

			var nameNode = root.document.createElement('span');
			nameNode.className = 'tag-name';
			nameNode.textContent = tag.name;
			button.appendChild(nameNode);

			if (tag.count !== null) {
				var countNode = root.document.createElement('span');
				countNode.className = 'tag-count';
				countNode.textContent = tag.count + ' 部作品';
				button.appendChild(countNode);
			}
			if (tag.official) {
				var officialNode = root.document.createElement('span');
				officialNode.className = 'tag-official';
				officialNode.textContent = '官方';
				button.appendChild(officialNode);
			}

			li.appendChild(button);
			ul.appendChild(li);
		});

		host.appendChild(ul);
		return { ok: true, count: tags.length };
	}

	function normaliseChannelItem(raw) {
		if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { return null; }
		var id = firstDefined(raw.ID, raw.Id, raw.id, raw.ChannelID, raw.ChannelId);
		if (id === null) { return null; }
		if (typeof id !== 'string' && typeof id !== 'number') { return null; }
		if (String(id).trim() === '' || CONTROL_CHARS.test(String(id))) { return null; }
		var name = firstDefined(raw.Name, raw.Title, raw.name);
		if (typeof name !== 'string' || !name.trim()) { return null; }
		return {
			id: id,
			name: name.trim(),
			collections: numberOrNull(firstDefined(raw.Collections, raw.TopicCount, raw.Count))
		};
	}

	/**
	 * Channel list. A channel opens the channel route, never `/t/{id}`.
	 *
	 * @param {(Element|string)} container
	 * @param {Object} data  `{ChannelArray: [...]}`
	 * @param {{onOpen: Function}=} options
	 */
	function renderChannels(container, data, options) {
		var host = resolve(container);
		if (!host) { return { ok: false, reason: 'missing-host' }; }
		if (!data || typeof data !== 'object' || !Array.isArray(data.ChannelArray)) {
			return { ok: false, reason: 'shape' };
		}
		var opts = options || {};
		var channels = [];
		for (var i = 0; i < data.ChannelArray.length; i++) {
			var channel = normaliseChannelItem(data.ChannelArray[i]);
			if (channel) { channels.push(channel); }
		}
		if (data.ChannelArray.length && !channels.length) { return { ok: false, reason: 'shape' }; }

		host.textContent = '';
		if (!channels.length) { return { ok: true, count: 0 }; }

		var ul = root.document.createElement('ul');
		ul.className = 'channel-list';

		channels.forEach(function (channel) {
			var li = root.document.createElement('li');
			li.className = 'channel-list-item';

			var button = root.document.createElement('button');
			button.type = 'button';
			button.className = 'novel-list-item channel-card';
			if (typeof opts.onOpen === 'function') {
				button.addEventListener('click', function () { opts.onOpen(channel.id); });
			}

			var nameNode = root.document.createElement('span');
			nameNode.className = 'channel-name';
			nameNode.textContent = channel.name;
			button.appendChild(nameNode);

			var metaNode = root.document.createElement('span');
			metaNode.className = 'channel-meta';
			metaNode.textContent = channel.collections === null
				? '频道'
				: channel.collections + ' 个收藏';
			button.appendChild(metaNode);

			li.appendChild(button);
			ul.appendChild(li);
		});

		host.appendChild(ul);
		return { ok: true, count: channels.length };
	}

	/**
	 * Channel detail: ChannelInfo plus its topics and any collaborators the
	 * response actually carried. A missing ChannelInfo or topic array is a
	 * shape failure; an empty topic array is a valid empty state reported by
	 * `count: 0`.
	 *
	 * @param {(Element|string)} container
	 * @param {Object} data
	 * @param {{onOpenTopic: Function}=} options
	 */
	function renderChannel(container, data, options) {
		var host = resolve(container);
		if (!host) { return { ok: false, reason: 'missing-host' }; }
		var opts = options || {};
		if (!data || typeof data !== 'object') { return { ok: false, reason: 'shape' }; }
		var info = data.ChannelInfo;
		if (!info || typeof info !== 'object' || Array.isArray(info)) { return { ok: false, reason: 'shape' }; }
		var rawTopics = Array.isArray(data.TopicArray)
			? data.TopicArray
			: (Array.isArray(data.Topics) ? data.Topics : null);
		if (rawTopics === null) { return { ok: false, reason: 'shape' }; }

		var topics = [];
		for (var i = 0; i < rawTopics.length; i++) {
			var item = normaliseTopicItem(rawTopics[i]);
			if (item) { topics.push(item); }
		}
		if (rawTopics.length && !topics.length) { return { ok: false, reason: 'shape' }; }

		host.textContent = '';

		var introSection = root.document.createElement('div');
		introSection.className = 'view-intro';
		introSection.id = 'view-intro';
		var intro = firstDefined(info.Intro, info.Description, info.Desc);
		if (intro !== null) {
			var guard = root.NovelSecurity;
			if (guard && typeof guard.sanitizeHtml === 'function') {
				try {
					introSection.appendChild(guard.sanitizeHtml(String(intro)));
				} catch (e) {
					introSection.textContent = safeText(intro);
				}
			} else {
				introSection.textContent = safeText(intro);
			}
		}
		if (introSection.childNodes.length) { host.appendChild(introSection); }

		var collaborators = Array.isArray(data.Collaborators)
			? data.Collaborators
			: (Array.isArray(info.Collaborators) ? info.Collaborators : []);
		if (collaborators.length) {
			var collabSection = root.document.createElement('div');
			collabSection.className = 'channel-collaborators';
			collabSection.id = 'view-collaborators';
			var collabHeading = root.document.createElement('h4');
			collabHeading.className = 'view-subheading';
			collabHeading.textContent = '协作者';
			collabSection.appendChild(collabHeading);
			var collabList = root.document.createElement('ul');
			collaborators.forEach(function (entry) {
				if (!entry || typeof entry !== 'object' || Array.isArray(entry)) { return; }
				var name = firstDefined(entry.UserName, entry.Name, entry.name);
				if (name === null) { return; }
				var li = root.document.createElement('li');
				li.textContent = safeText(name);
				collabList.appendChild(li);
			});
			if (collabList.children.length) {
				collabSection.appendChild(collabList);
				host.appendChild(collabSection);
			}
		}

		if (topics.length) {
			var topicsHost = root.document.createElement('div');
			topicsHost.className = 'channel-topics';
			host.appendChild(topicsHost);
			renderTopicList(topicsHost, topics, { onOpen: opts.onOpenTopic });
		}

		return { ok: true, count: topics.length };
	}

	/**
	 * Locate a public works array in a user response. `TopicArray` / `Topics`
	 * are the list names the rest of this client uses; `WorksArray` / `Works`
	 * are accepted as documented equivalents. Inside UserInfo, `Topics` is a
	 * count in existing fixtures, so it only counts as works when it is really
	 * an array. A present-but-wrong field is reported as malformed rather than
	 * silently treated as absent.
	 *
	 * @param {Object} data
	 * @returns {{present: boolean, valid: boolean, field: (string|null), items: Array}}
	 */
	function userWorksFrom(data) {
		var candidates = [
			[data, 'TopicArray', 'TopicArray'],
			[data, 'Topics', 'Topics'],
			[data, 'WorksArray', 'WorksArray'],
			[data, 'Works', 'Works']
		];
		var info = data && data.UserInfo;
		if (info && typeof info === 'object' && !Array.isArray(info)) {
			candidates.push([info, 'TopicArray', 'UserInfo.TopicArray']);
			candidates.push([info, 'WorksArray', 'UserInfo.WorksArray']);
			candidates.push([info, 'Works', 'UserInfo.Works']);
			if (Array.isArray(info.Topics)) {
				candidates.push([info, 'Topics', 'UserInfo.Topics']);
			}
		}
		for (var i = 0; i < candidates.length; i++) {
			var container = candidates[i][0];
			var key = candidates[i][1];
			if (!container || !Object.prototype.hasOwnProperty.call(container, key)) { continue; }
			var value = container[key];
			return {
				present: true,
				valid: Array.isArray(value),
				field: candidates[i][2],
				items: Array.isArray(value) ? value : []
			};
		}
		return { present: false, valid: true, field: null, items: [] };
	}

	/**
	 * User page. `IsUser: true` requires a UserInfo map; `IsUser: false`
	 * requires a UserArray of similar names. Anything else is a shape failure.
	 * Following or editing a profile stays on the official FimTale site.
	 *
	 * @param {(Element|string)} container
	 * @param {Object} data
	 * @param {{onOpenUser: (Function|undefined), onOpenTopic: (Function|undefined), externalProfileUrl: (string|undefined)}=} options
	 */
	function renderUser(container, data, options) {
		var host = resolve(container);
		if (!host) { return { ok: false, reason: 'missing-host' }; }
		var opts = options || {};
		if (!data || typeof data !== 'object') { return { ok: false, reason: 'shape' }; }

		if (data.IsUser === true) {
			var info = data.UserInfo;
			if (!info || typeof info !== 'object' || Array.isArray(info)) {
				return { ok: false, reason: 'shape' };
			}
			var name = firstDefined(info.UserName, info.Name, opts.userName);
			if (name === null) { return { ok: false, reason: 'shape' }; }

			host.textContent = '';
			var profile = root.document.createElement('section');
			profile.className = 'profile-card';
			profile.id = 'view-profile';

			var nameNode = root.document.createElement('h4');
			nameNode.className = 'profile-name';
			nameNode.textContent = safeText(name);
			profile.appendChild(nameNode);

			var stats = [];
			var topics = numberOrNull(firstDefined(info.Topics, info.TopicCount));
			var followers = numberOrNull(firstDefined(info.Followers, info.FollowerCount));
			var comments = numberOrNull(firstDefined(info.Comments, info.CommentCount));
			if (topics !== null) { stats.push(topics + ' 作品'); }
			if (followers !== null) { stats.push(followers + ' 关注者'); }
			if (comments !== null) { stats.push(comments + ' 评论'); }
			if (stats.length) {
				var statsNode = root.document.createElement('p');
				statsNode.className = 'profile-stats';
				statsNode.textContent = stats.join(' | ');
				profile.appendChild(statsNode);
			}

			var intro = firstDefined(info.UserIntro, info.Intro, info.Bio);
			if (intro !== null) {
				var introNode = root.document.createElement('div');
				introNode.className = 'profile-intro';
				var guard = root.NovelSecurity;
				if (guard && typeof guard.sanitizeHtml === 'function') {
					try {
						introNode.appendChild(guard.sanitizeHtml(String(intro)));
					} catch (e) {
						introNode.textContent = safeText(intro);
					}
				} else {
					introNode.textContent = safeText(intro);
				}
				profile.appendChild(introNode);
			}

			var profileUrl = officialFimtaleUrl(opts.externalProfileUrl);
			if (profileUrl) {
				var link = root.document.createElement('a');
				link.className = 'profile-link';
				link.href = profileUrl;
				link.target = '_blank';
				link.rel = 'noopener noreferrer';
				link.textContent = '在 FimTale 查看 / 关注';
				profile.appendChild(link);
			}

			host.appendChild(profile);

			var works = userWorksFrom(data);
			if (works.present && !works.valid) {
				return { ok: true, count: 1, works: 'invalid', worksField: works.field };
			}
			if (works.present) {
				var worksSection = root.document.createElement('section');
				worksSection.className = 'profile-works';
				var worksHeading = root.document.createElement('h4');
				worksHeading.className = 'profile-works-heading';
				worksHeading.textContent = '公开作品';
				worksSection.appendChild(worksHeading);
				var worksHost = root.document.createElement('div');
				worksHost.className = 'profile-works-list';
				worksSection.appendChild(worksHost);
				profile.appendChild(worksSection);

				var rendered = renderTopicCollection(worksHost, works.items, { onOpen: opts.onOpenTopic });
				if (!rendered.ok) {
					profile.removeChild(worksSection);
					return { ok: true, count: 1, works: 'invalid', worksField: works.field };
				}
				if (!rendered.count) {
					// An empty works array gets an explicit empty state from the
					// caller, not an empty "公开作品" heading.
					profile.removeChild(worksSection);
					return { ok: true, count: 1, works: 'empty', worksField: works.field };
				}
				return { ok: true, count: 1, works: 'present', worksField: works.field };
			}

			return { ok: true, count: 1, works: 'absent' };
		}

		if (data.IsUser === false) {
			if (!Array.isArray(data.UserArray)) { return { ok: false, reason: 'shape' }; }
			var users = [];
			for (var i = 0; i < data.UserArray.length; i++) {
				var raw = data.UserArray[i];
				if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { continue; }
				var userName = firstDefined(raw.UserName, raw.Name, raw.name);
				if (typeof userName !== 'string' || !userName.trim()) { continue; }
				users.push({
					name: userName.trim(),
					intro: firstDefined(raw.UserIntro, raw.Intro, raw.Bio)
				});
			}
			if (data.UserArray.length && !users.length) { return { ok: false, reason: 'shape' }; }

			host.textContent = '';
			if (!users.length) { return { ok: true, count: 0, works: 'not-applicable' }; }

			var ul = root.document.createElement('ul');
			ul.className = 'user-similar-list';
			users.forEach(function (user) {
				var li = root.document.createElement('li');
				li.className = 'user-similar-entry';
				var button = root.document.createElement('button');
				button.type = 'button';
				button.className = 'novel-list-item user-similar-item';
				if (typeof opts.onOpenUser === 'function') {
					button.addEventListener('click', function () { opts.onOpenUser(user.name); });
				}
				var title = root.document.createElement('span');
				title.className = 'user-similar-name';
				title.textContent = user.name;
				button.appendChild(title);
				if (user.intro !== null) {
					var introText = root.document.createElement('span');
					introText.className = 'user-similar-intro';
					introText.textContent = safeText(user.intro);
					button.appendChild(introText);
				}
				li.appendChild(button);
				ul.appendChild(li);
			});
			host.appendChild(ul);
			return { ok: true, count: users.length, works: 'not-applicable' };
		}

		return { ok: false, reason: 'shape' };
	}

	/**
	 * Updates feed renderer. The route stays conditional in the reader because
	 * the contract is unverified; this renderer exists so a verified later
	 * contract can reuse the same safe list and pagination semantics.
	 *
	 * @param {(Element|string)} container
	 * @param {Array<Object>} items
	 * @param {{onOpen: (Function|undefined)}=} options
	 */
	function renderUpdates(container, items, options) {
		if (!Array.isArray(items)) { return { ok: false, reason: 'shape' }; }
		return renderTopicCollection(container, items, options);
	}

	root.NovelUI = {
		STATE_KINDS: STATE_KINDS,
		renderState: renderState,
		renderTopicList: renderTopicList,
		renderPagination: renderPagination,
		renderContinueReading: renderContinueReading,
		renderComments: renderComments,
		renderFavorites: renderFavorites,
		renderHistory: renderHistory,
		renderTags: renderTags,
		renderChannels: renderChannels,
		renderChannel: renderChannel,
		renderUser: renderUser,
		renderUpdates: renderUpdates,
		renderTopicCollection: renderTopicCollection,
		clear: clearElement
	};
})(typeof window !== 'undefined' ? window : globalThis);
