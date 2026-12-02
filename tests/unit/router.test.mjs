import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ROUTER_FILE = path.join(ROOT, 'assets/novel-router.js');

const ALL_VIEWS = [
  'home', 'topics', 'hot', 'latest', 'search', 'read', 'comments',
  'favorites', 'history', 'tags', 'tag', 'channels', 'channel', 'user', 'updates'
];

function plain(value) {
  return value === null || value === undefined ? value : JSON.parse(JSON.stringify(value));
}

/**
 * Load the production router into a vm realm with a fake window, history and
 * event target. Nothing touches a real browser or network.
 */
function createHarness() {
  const listeners = new Map();

  function applyUrl(url) {
    const resolved = new URL(url, window.location.href);
    window.location.href = resolved.href;
    window.location.pathname = resolved.pathname;
    window.location.search = resolved.search;
  }

  const window = {
    location: {
      href: 'https://example.test/novel-reader.html',
      pathname: '/novel-reader.html',
      search: ''
    },
    history: {
      entries: [],
      pushState(state, title, url) {
        this.entries.push({ kind: 'push', state, url });
        applyUrl(url);
      },
      replaceState(state, title, url) {
        this.entries.push({ kind: 'replace', state, url });
        applyUrl(url);
      }
    },
    addEventListener(type, listener) {
      if (!listeners.has(type)) { listeners.set(type, []); }
      listeners.get(type).push(listener);
    },
    removeEventListener(type, listener) {
      const current = listeners.get(type) || [];
      const index = current.indexOf(listener);
      if (index !== -1) { current.splice(index, 1); }
    }
  };

  const context = vm.createContext({ window, URL, URLSearchParams, console });
  vm.runInContext(fs.readFileSync(ROUTER_FILE, 'utf8'), context, { filename: ROUTER_FILE });
  assert.equal(typeof window.NovelRouter, 'object', 'NovelRouter must be exported on window');
  assert.equal(typeof window.NovelRouter.parse, 'function');

  function dispatchPopState() {
    for (const listener of (listeners.get('popstate') || []).slice()) {
      listener({ type: 'popstate' });
    }
  }

  function popStateListenerCount() {
    return (listeners.get('popstate') || []).length;
  }

  return { router: window.NovelRouter, window, dispatchPopState, popStateListenerCount };
}

function parse(href) {
  return plain(createHarness().router.parse(href));
}

test('parse returns the canonical route shape for every approved view', () => {
  const cases = {
    'novel-reader.html': {
      view: 'home', id: null, type: null, q: null, sortby: null, page: 1, chapter: null
    },
    'novel-reader.html?view=topics': {
      view: 'topics', id: null, type: null, q: null, sortby: null, page: 1, chapter: null
    },
    'novel-reader.html?view=hot': {
      view: 'hot', id: null, type: null, q: null, sortby: null, page: 1, chapter: null
    },
    'novel-reader.html?view=latest': {
      view: 'latest', id: null, type: null, q: null, sortby: null, page: 1, chapter: null
    },
    'novel-reader.html?view=search&q=dragon&page=2&sortby=views': {
      view: 'search', id: null, type: null, q: 'dragon', sortby: 'views', page: 2, chapter: null
    },
    'novel-reader.html?view=read&id=4': {
      view: 'read', id: 4, type: null, q: null, sortby: null, page: 1, chapter: null
    },
    'novel-reader.html?view=read&id=4&chapter=5': {
      view: 'read', id: 4, type: null, q: null, sortby: null, page: 1, chapter: 5
    },
    'novel-reader.html?view=comments&id=4&type=topic&page=2': {
      view: 'comments', id: 4, type: 'topic', q: null, sortby: null, page: 2, chapter: null
    },
    'novel-reader.html?view=favorites': {
      view: 'favorites', id: null, type: null, q: null, sortby: null, page: 1, chapter: null
    },
    'novel-reader.html?view=history&page=3': {
      view: 'history', id: null, type: null, q: null, sortby: null, page: 3, chapter: null
    },
    'novel-reader.html?view=tags': {
      view: 'tags', id: null, type: null, q: null, sortby: null, page: 1, chapter: null
    },
    'novel-reader.html?view=tag&id=%E7%A7%91%E5%B9%BB&page=2': {
      view: 'tag', id: '科幻', type: null, q: null, sortby: null, page: 2, chapter: null
    },
    'novel-reader.html?view=channels': {
      view: 'channels', id: null, type: null, q: null, sortby: null, page: 1, chapter: null
    },
    'novel-reader.html?view=channel&id=900': {
      view: 'channel', id: 900, type: null, q: null, sortby: null, page: 1, chapter: null
    },
    'novel-reader.html?view=user&id=FixtureUser': {
      view: 'user', id: 'FixtureUser', type: null, q: null, sortby: null, page: 1, chapter: null
    },
    'novel-reader.html?view=updates&id=%E7%A7%91%E5%B9%BB': {
      view: 'updates', id: '科幻', type: null, q: null, sortby: null, page: 1, chapter: null
    }
  };

  for (const [href, expected] of Object.entries(cases)) {
    assert.deepEqual(parse(href), expected, href);
  }

  // Every approved view name is routable and no unapproved view is.
  for (const view of ALL_VIEWS) {
    let href = 'novel-reader.html?view=' + view;
    if (view === 'read') { href += '&id=4'; }
    if (view === 'comments') { href += '&id=4'; }
    if (view === 'tag' || view === 'updates') { href += '&id=FixtureTag'; }
    if (view === 'channel') { href += '&id=900'; }
    if (view === 'user') { href += '&id=FixtureUser'; }
    assert.equal(parse(href).view, view, href);
  }
});

test('parse preserves legacy id, novel and chapter deep links', () => {
  assert.deepEqual(parse('novel-reader.html?id=4'), {
    view: 'read', id: 4, type: null, q: null, sortby: null, page: 1, chapter: null
  });
  assert.deepEqual(parse('novel-reader.html?novel=4'), {
    view: 'read', id: 4, type: null, q: null, sortby: null, page: 1, chapter: null
  });
  assert.deepEqual(parse('novel-reader.html?chapter=5'), {
    view: 'read', id: 5, type: null, q: null, sortby: null, page: 1, chapter: 5
  });
  // id wins over novel, matching the old novelIdFromQuery precedence.
  assert.equal(parse('novel-reader.html?id=4&novel=5').id, 4);
  // A chapter link with a parent keeps both values.
  assert.deepEqual(parse('novel-reader.html?id=4&chapter=5'), {
    view: 'read', id: 4, type: null, q: null, sortby: null, page: 1, chapter: 5
  });
});

test('parse falls back safely for invalid pages, sort orders and views', () => {
  for (const page of ['0', '-1', '1.5', '2abc', '', ' ', '999999999999999999999999']) {
    assert.equal(parse('novel-reader.html?view=topics&page=' + encodeURIComponent(page)).page, 1, page);
  }
  assert.equal(parse('novel-reader.html?view=topics&page=3').page, 3);

  for (const sortby of ['evil', 'DROP TABLE', '<script>', '', 'default', 'DEFAULT']) {
    assert.equal(parse('novel-reader.html?view=topics&sortby=' + encodeURIComponent(sortby)).sortby,
      null, sortby);
  }
  for (const sortby of ['publish', 'update', 'lasttime', 'wordcount', 'replies', 'views', 'rating']) {
    assert.equal(parse('novel-reader.html?view=topics&sortby=' + sortby).sortby, sortby);
  }

  // Unknown or missing view parameters never escape the whitelist.
  assert.equal(parse('novel-reader.html?view=bogus').view, 'home');
  assert.equal(parse('novel-reader.html?view=list').view, 'home');
  assert.equal(parse('novel-reader.html?view=%3Cscript%3E').view, 'home');
  assert.equal(parse('novel-reader.html?view=read').view, 'home');
  assert.equal(parse('novel-reader.html?view=comments').view, 'home');
  assert.equal(parse('novel-reader.html?view=channel&id=abc').view, 'home');
  assert.equal(parse('novel-reader.html?view=tag&id=').view, 'home');
  assert.equal(parse('novel-reader.html?view=user&id=' + encodeURIComponent('\u0000bad')).view, 'home');
  assert.equal(parse('novel-reader.html?view=tag&id=' + encodeURIComponent('<script>')).view, 'home');

  // An invalid chapter is dropped instead of discarding a valid work route.
  assert.deepEqual(parse('novel-reader.html?view=read&id=4&chapter=abc'), {
    view: 'read', id: 4, type: null, q: null, sortby: null, page: 1, chapter: null
  });

  // Query text is preserved as data (never HTML) and bounded.
  assert.equal(parse('novel-reader.html?view=search&q=' + encodeURIComponent('<img src=x onerror=x>')).q,
    '<img src=x onerror=x>');
  assert.equal(parse('novel-reader.html?view=search&q=' + encodeURIComponent('\u0000evil')).q, null);
  assert.equal(parse('novel-reader.html?view=search&q=' + 'a'.repeat(201)).q, null);
});

test('read ids keep numeric ids and only accept safe numeric-leading tokens', () => {
  // The security regression in Task 2 deep-links a diagnostic token and expects
  // it to reach the API (then be redacted), so safe tokens must survive routing.
  assert.equal(parse('novel-reader.html?id=4-0123abcd-012345abcdef').id, '4-0123abcd-012345abcdef');
  assert.equal(parse('novel-reader.html?id=abc').view, 'home');
  assert.equal(parse('novel-reader.html?id=' + encodeURIComponent('../../etc/passwd')).view, 'home');
  assert.equal(parse('novel-reader.html?id=' + encodeURIComponent('<svg onload=x>')).view, 'home');
  assert.equal(parse('novel-reader.html?id=0').view, 'home');
  assert.equal(parse('novel-reader.html?id=4&chapter=5-bad_id').chapter, '5-bad_id');
});

test('toUrl emits canonical, encoded query strings', () => {
  const { router } = createHarness();

  assert.equal(router.toUrl({ view: 'home' }), 'novel-reader.html');
  assert.equal(router.toUrl({ view: 'hot' }), 'novel-reader.html?view=hot');
  assert.equal(router.toUrl({ view: 'topics', page: 1 }), 'novel-reader.html?view=topics');
  assert.equal(router.toUrl({ view: 'topics', page: 3, q: 'dragon', sortby: 'views' }),
    'novel-reader.html?view=topics&q=dragon&sortby=views&page=3');
  // The explicit upstream default is redundant and is dropped canonically.
  assert.equal(router.toUrl({ view: 'topics', sortby: 'default' }),
    'novel-reader.html?view=topics');
  assert.equal(router.toUrl({ view: 'read', id: 4, chapter: 5 }),
    'novel-reader.html?view=read&id=4&chapter=5');
  assert.equal(router.toUrl({ view: 'comments', id: 4, type: 'topic', page: 2 }),
    'novel-reader.html?view=comments&id=4&type=topic&page=2');
  assert.equal(router.toUrl({ view: 'tag', id: '科幻', page: 2 }),
    'novel-reader.html?view=tag&id=%E7%A7%91%E5%B9%BB&page=2');
  assert.equal(router.toUrl({ view: 'user', id: 'FixtureUser' }),
    'novel-reader.html?view=user&id=FixtureUser');

  // Round trips are stable.
  const urls = [
    'novel-reader.html',
    'novel-reader.html?view=topics&q=dragon&sortby=views&page=3',
    'novel-reader.html?view=read&id=4&chapter=5',
    'novel-reader.html?view=comments&id=4&type=topic&page=2',
    'novel-reader.html?view=tag&id=%E7%A7%91%E5%B9%BB&page=2',
    'novel-reader.html?view=updates&id=%E7%A7%91%E5%B9%BB',
    'novel-reader.html?view=channel&id=900',
    'novel-reader.html?view=user&id=FixtureUser'
  ];
  for (const url of urls) {
    assert.equal(router.toUrl(router.parse(url)), url, url);
  }

  // Invalid route objects collapse to the safe home route.
  assert.equal(router.toUrl({ view: 'bogus' }), 'novel-reader.html');
  assert.equal(router.toUrl({ view: 'read' }), 'novel-reader.html');
  assert.equal(router.toUrl({ view: 'read', id: '<script>' }), 'novel-reader.html');

  // Attacker-controlled text can never become markup or an extra parameter.
  const hostile = router.toUrl({ view: 'search', q: '"><img src=x onerror=alert(1)>', page: 2 });
  assert.equal(hostile,
    'novel-reader.html?view=search&q=%22%3E%3Cimg+src%3Dx+onerror%3Dalert%281%29%3E&page=2');
  assert.ok(!hostile.includes('<'));
  assert.ok(!hostile.includes('"'));
});

test('navigate pushes or replaces canonical history entries and notifies handlers', () => {
  const harness = createHarness();
  const seen = [];
  const stop = harness.router.start((route, meta) => {
    seen.push({ route: plain(route), source: meta && meta.source });
  });

  assert.equal(seen.length, 0, 'start must not render by itself');

  harness.router.navigate({ view: 'read', id: 4 });
  assert.equal(harness.window.history.entries.length, 1);
  assert.equal(harness.window.history.entries[0].kind, 'push');
  assert.equal(harness.window.location.search, '?view=read&id=4');
  assert.deepEqual(seen[0], {
    route: { view: 'read', id: 4, type: null, q: null, sortby: null, page: 1, chapter: null },
    source: 'navigate'
  });

  // The same canonical route must not create duplicate history entries.
  harness.router.navigate({ view: 'read', id: 4 });
  assert.equal(harness.window.history.entries.length, 2);
  assert.equal(harness.window.history.entries[1].kind, 'replace');

  harness.router.navigate({ view: 'latest' }, { replace: true });
  assert.equal(harness.window.history.entries[2].kind, 'replace');
  assert.equal(harness.window.location.search, '?view=latest');

  // Invalid navigation is corrected to the safe home route.
  harness.router.navigate({ view: 'read' });
  assert.equal(harness.window.location.search, '');
  assert.equal(harness.window.location.pathname, '/novel-reader.html');

  // popstate restores the URL and calls the handler with source=popstate.
  harness.window.location.href = 'https://example.test/novel-reader.html?view=hot';
  harness.window.location.pathname = '/novel-reader.html';
  harness.window.location.search = '?view=hot';
  harness.dispatchPopState();
  assert.equal(seen[seen.length - 1].route.view, 'hot');
  assert.equal(seen[seen.length - 1].source, 'popstate');

  // A legacy URL pushed by Back/Forward is canonicalised without another entry push.
  harness.window.location.href = 'https://example.test/novel-reader.html?id=4';
  harness.window.location.pathname = '/novel-reader.html';
  harness.window.location.search = '?id=4';
  harness.dispatchPopState();
  assert.equal(seen[seen.length - 1].route.view, 'read');
  assert.equal(harness.window.location.search, '?view=read&id=4');
  assert.equal(harness.window.history.entries[harness.window.history.entries.length - 1].kind, 'replace');

  stop();
  assert.equal(harness.popStateListenerCount(), 0, 'unsubscribe removes the popstate listener');
  const count = seen.length;
  harness.dispatchPopState();
  assert.equal(seen.length, count, 'unsubscribed handlers are not called');
});

test('multiple subscribers share one popstate listener', () => {
  const harness = createHarness();
  const a = [];
  const b = [];
  const stopA = harness.router.start((route) => a.push(route.view));
  const stopB = harness.router.start((route) => b.push(route.view));
  assert.equal(harness.popStateListenerCount(), 1);

  harness.dispatchPopState();
  assert.deepEqual(a, ['home']);
  assert.deepEqual(b, ['home']);

  stopA();
  assert.equal(harness.popStateListenerCount(), 1);
  stopB();
  assert.equal(harness.popStateListenerCount(), 0);
});
