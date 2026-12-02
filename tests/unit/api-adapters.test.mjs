import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const STORE_FILE = path.join(ROOT, 'assets/novel-store.js');
const SECURITY_FILE = path.join(ROOT, 'assets/novel-security.js');
const API_FILE = path.join(ROOT, 'assets/novel-api.js');

const CREDS = Object.freeze({ apiKey: '0123abcd', apiPass: '012345abcdef' });

const GENERIC_PARAMS = ['keyword', 'sort', 'order', 'limit'];

function createStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem(key) { return data.has(key) ? data.get(key) : null; },
    setItem(key, value) { data.set(key, String(value)); },
    removeItem(key) { data.delete(key); }
  };
}

/**
 * Load the production scripts into a vm realm with an injectable fetch. No test
 * ever reaches a network. Responses are synthetic.
 */
function createHarness(handler) {
  const clock = { now: 0 };
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const fetches = [];

  const window = {
    localStorage: createStorage(),
    sessionStorage: createStorage(),
    setTimeout(callback, delay) {
      const amount = Number(delay) || 0;
      return realSetTimeout(() => {
        clock.now += amount;
        callback();
      }, 0);
    },
    clearTimeout(id) { realClearTimeout(id); }
  };

  const fetchImpl = async (url, init) => {
    const call = { url: String(url), init: init || {}, startedAt: clock.now };
    fetches.push(call);
    const reply = handler ? await handler(call, fetches.length) : { status: 200, body: { Status: 1 } };
    if (reply && reply.thrown) { throw reply.thrown; }
    const status = reply && reply.status !== undefined ? reply.status : 200;
    const ok = reply && reply.ok !== undefined ? reply.ok : (status >= 200 && status < 300);
    return {
      ok,
      status,
      async text() {
        if (reply && reply.textError) { throw reply.textError; }
        if (reply && typeof reply.text === 'string') { return reply.text; }
        return JSON.stringify(reply && reply.body !== undefined ? reply.body : { Status: 1 });
      }
    };
  };

  const context = vm.createContext({
    window,
    console,
    fetch: fetchImpl,
    AbortController,
    URL,
    URLSearchParams,
    Date: { now: () => clock.now }
  });

  for (const file of [STORE_FILE, SECURITY_FILE, API_FILE]) {
    vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  }
  window.NovelAPI = context.NovelAPI;

  const harness = {
    window,
    clock,
    fetches,
    api: window.NovelAPI,
    store: window.NovelStore
  };
  const saved = harness.store.saveCredentials(CREDS.apiKey, CREDS.apiPass);
  assert.equal(saved.ok, true, 'fixture credentials must save');
  return harness;
}

function plain(value) {
  return value === null || value === undefined ? value : JSON.parse(JSON.stringify(value));
}

function lastCall(harness) {
  assert.ok(harness.fetches.length > 0, 'a request should have been made');
  return harness.fetches[harness.fetches.length - 1];
}

function requestPath(call) {
  return new URL(call.url).pathname.replace(/^\/api\/v1/, '');
}

function requestParams(call) {
  if (call.init.method === 'GET') {
    assert.equal(call.init.body, undefined, 'a GET read must not carry a body');
    return new URL(call.url).searchParams;
  }
  assert.equal(call.init.method, 'POST', 'non-home reads are GET; only writes/home POST');
  assert.equal(typeof call.init.body, 'string');
  return new URLSearchParams(call.init.body);
}

function assertNoGenericParams(body) {
  for (const name of GENERIC_PARAMS) {
    assert.equal(body.has(name), false, name + ' must never be sent upstream');
  }
}

function expectBadArg(promise) {
  return assert.rejects(promise, (error) => {
    assert.equal(error.code, 'ERR_BAD_ARG');
    return true;
  });
}

test('adapter constants expose the exact sort candidates and search support states', () => {
  const harness = createHarness();
  assert.deepEqual(
    Array.from(harness.api.TOPIC_SORTBY_VALUES),
    ['default', 'publish', 'update', 'lasttime', 'wordcount', 'replies', 'views', 'rating']
  );
  assert.deepEqual(
    Array.from(harness.api.SEARCH_SUPPORT_STATES),
    ['unverified', 'supported', 'unsupported']
  );
});

// Dated real-contract regression: on 2026-12-01 a dedicated key pair returned
// 20 TopicArray items for GET /topics?page=1 and 20 for page=2, while a q that
// matched nothing returned 0. That is evidence that q filters upstream, so the
// adapter's default state is 'supported'. The run did NOT establish sort
// direction or exact ordering, so callers must not claim that.
test('search support defaults to supported from the 2026-12-01 contract evidence', async () => {
  const harness = createHarness(async () => ({
    status: 200,
    body: { TopicArray: [{ ID: 1, Title: 'Synthetic result' }], Page: 1, TotalPage: 1 }
  }));
  assert.equal(harness.api.getSearchSupport(), 'supported');

  await harness.api.searchNovels('dragon', { page: 1 });
  assert.equal(harness.fetches.length, 1, 'supported search must reach /topics');
  assert.equal(requestParams(lastCall(harness)).get('q'), 'dragon');
});

test('non-home read adapters use GET and keep credentials in the query', async () => {
  const harness = createHarness();

  await harness.api.getNovel(4);
  await harness.api.getTopics({ page: 1 });
  await harness.api.getTags({ page: 1 });
  await harness.api.getUser('name');

  assert.equal(harness.fetches.length, 4);
  for (const call of harness.fetches) {
    assert.equal(call.init.method, 'GET');
    assert.equal(call.init.body, undefined);
    const url = new URL(call.url);
    assert.equal(url.searchParams.get('APIKey'), CREDS.apiKey);
    assert.equal(url.searchParams.get('APIPass'), CREDS.apiPass);
  }
});

test('getTopics sends only q/page/sortby and omits the upstream default sort', async () => {
  const harness = createHarness();

  await harness.api.getTopics();
  let call = lastCall(harness);
  assert.equal(call.init.method, 'GET', '/topics reads are verified GET');
  assert.equal(requestPath(call), '/topics');
  let body = requestParams(call);
  assert.equal(body.get('page'), '1');
  assert.equal(body.has('q'), false, 'an empty q must not be sent');
  assert.equal(body.has('sortby'), false, 'default sort must not be sent');
  assertNoGenericParams(body);

  await harness.api.getTopics({ q: '  dragon  ', page: 2, sortby: 'publish' });
  call = lastCall(harness);
  body = requestParams(call);
  assert.equal(requestPath(call), '/topics');
  assert.equal(body.get('q'), 'dragon', 'q must be trimmed');
  assert.equal(body.get('page'), '2');
  assert.equal(body.get('sortby'), 'publish');
  assertNoGenericParams(body);
});

test('getTopics accepts every candidate sortby value', async () => {
  const harness = createHarness();
  for (const sortby of harness.api.TOPIC_SORTBY_VALUES) {
    await harness.api.getTopics({ sortby });
    const body = requestParams(lastCall(harness));
    if (sortby === 'default') {
      assert.equal(body.has('sortby'), false, 'default is the upstream default and must be omitted');
    } else {
      assert.equal(body.get('sortby'), sortby);
    }
    assertNoGenericParams(body);
  }
});

test('getTopics rejects keyword/sort/order/limit, unknown options and invalid values before any request', async () => {
  const harness = createHarness();

  for (const option of [
    { keyword: 'dragon' },
    { sort: 'views' },
    { order: 'desc' },
    { limit: '10' },
    { sortby: 'new' },
    { sortby: 'views-desc' },
    { foo: 'bar' }
  ]) {
    await expectBadArg(harness.api.getTopics(option));
    assert.equal(harness.fetches.length, 0, 'invalid adapter options must never reach the network');
  }

  for (const page of [0, -1, 1.5, '1.5', 'abc', '', ' 1 ', null, Infinity]) {
    await expectBadArg(harness.api.getTopics({ page }));
    assert.equal(harness.fetches.length, 0);
  }

  for (const q of [42, {}, [], true]) {
    await expectBadArg(harness.api.getTopics({ q }));
    assert.equal(harness.fetches.length, 0);
  }

  await harness.api.getTopics({ page: '2' });
  assert.equal(requestParams(lastCall(harness)).get('page'), '2');
});

test('getTopics tolerates empty arrays and missing fields without inventing success', async () => {
  const empty = createHarness(async () => ({
    status: 200,
    body: { TopicArray: [], Page: 1, TotalPage: 1 }
  }));
  const emptyData = await empty.api.getTopics();
  assert.deepEqual(Array.from(emptyData.TopicArray), []);
  assert.deepEqual(plain(empty.api.paginationFrom(emptyData)), {
    page: 1, totalPage: 1, hasPrevious: false, hasNext: false
  });

  const missing = createHarness(async () => ({
    status: 200,
    body: { Status: 1, SomethingElse: 'synthetic' }
  }));
  const missingData = await missing.api.getTopics({ q: 'dragon' });
  assert.equal(Object.prototype.hasOwnProperty.call(missingData, 'TopicArray'), false,
    'a missing field must not be fabricated as a successful empty list');
  assert.deepEqual(Array.from(missing.api.pickArray(missingData, ['TopicArray'])), []);
  assert.deepEqual(plain(missing.api.paginationFrom(missingData)), {
    page: 1, totalPage: 1, hasPrevious: false, hasNext: false
  });
});


test('centralized shape predicates reject malformed envelopes instead of faking empty data', () => {
  const harness = createHarness();
  const { api } = harness;

  for (const bad of [{}, [], { Status: 1, SomethingElse: 'x' }, { TopicArray: 'oops' }, { Topics: 5 }]) {
    assert.throws(() => api.topicListFrom(bad, '作品列表'), (error) => {
      assert.equal(error.code, 'ERR_BAD_SHAPE');
      return true;
    }, JSON.stringify(bad));
  }
  assert.deepEqual(Array.from(api.topicListFrom({ TopicArray: [] }, '作品列表')), []);
  assert.equal(api.topicListFrom({ Topics: [{ ID: 1 }] }, '作品列表').length, 1);
  assert.equal(api.topicListFrom({ TopicArray: [{ ID: 2 }], Topics: [{ ID: 3 }] }, '作品列表')[0].ID, 2);

  assert.throws(() => api.topicRowsFrom({ TopicArray: [{}] }, '作品列表'), (error) => {
    assert.equal(error.code, 'ERR_BAD_SHAPE');
    return true;
  });
  assert.throws(() => api.topicRowsFrom({ TopicArray: [[], null] }, '作品列表'), (error) => {
    assert.equal(error.code, 'ERR_BAD_SHAPE');
    return true;
  });
  assert.deepEqual(Array.from(api.topicRowsFrom({ TopicArray: [] }, '作品列表')), []);
  assert.equal(api.topicRowsFrom({ TopicArray: [{ ID: 4 }] }, '作品列表').length, 1);

  for (const bad of [null, [], {}, { Status: 1 }, { TopicInfo: null }, { TopicInfo: [] }, { TopicInfo: {} }]) {
    assert.throws(() => api.topicFrom(bad), (error) => {
      assert.equal(error.code, 'ERR_BAD_SHAPE');
      return true;
    }, JSON.stringify(bad));
  }
  assert.equal(api.topicFrom({ TopicInfo: { ID: 4, Title: 'Synthetic' } }).ID, 4);
  assert.equal(api.topicFrom({ ID: 7, Title: 'Flat map' }).ID, 7);
});

test('home shape requires at least one documented array and preserves valid empty arrays', () => {
  const harness = createHarness();
  const { api } = harness;

  for (const bad of [{}, [], { Status: 1 }, { SomethingElse: [] }, { NewlyPostTopicArray: 'oops' }, { AnnouncementArray: {} }]) {
    assert.throws(() => api.homeListsFrom(bad), (error) => {
      assert.equal(error.code, 'ERR_BAD_SHAPE');
      return true;
    }, JSON.stringify(bad));
  }

  const onlyEditor = api.homeListsFrom({
    EditorRecommendTopicArray: [{ ID: 101, Title: 'Synthetic pick' }],
    AnnouncementArray: []
  });
  assert.equal(onlyEditor.EditorRecommendTopicArray.length, 1);
  assert.deepEqual(Array.from(onlyEditor.AnnouncementArray), []);
  assert.deepEqual(Array.from(onlyEditor.NewlyPostTopicArray), []);
  assert.deepEqual(Array.from(onlyEditor.NewlyUpdateTopicArray), []);

  const empty = api.homeListsFrom({
    EditorRecommendTopicArray: [],
    AnnouncementArray: [],
    NewlyPostTopicArray: [],
    NewlyUpdateTopicArray: []
  });
  for (const key of ['EditorRecommendTopicArray', 'AnnouncementArray', 'NewlyPostTopicArray', 'NewlyUpdateTopicArray']) {
    assert.deepEqual(Array.from(empty[key]), [], key + ' must remain a valid empty array');
  }
});

test('searchNovels preserves a valid empty array but rejects missing or wrong list fields', async () => {
  const missing = createHarness(async () => ({ status: 200, body: { Status: 1 } }));
  await assert.rejects(missing.api.searchNovels('dragon'), (error) => {
    assert.equal(error.code, 'ERR_BAD_SHAPE');
    return true;
  });

  const wrong = createHarness(async () => ({ status: 200, body: { TopicArray: 'oops' } }));
  await assert.rejects(wrong.api.searchNovels('dragon'), (error) => {
    assert.equal(error.code, 'ERR_BAD_SHAPE');
    return true;
  });

  const unusable = createHarness(async () => ({ status: 200, body: { TopicArray: [{}] } }));
  await assert.rejects(unusable.api.searchNovels('dragon'), (error) => {
    assert.equal(error.code, 'ERR_BAD_SHAPE');
    return true;
  });

  const empty = createHarness(async () => ({
    status: 200,
    body: { TopicArray: [], Page: 1, TotalPage: 1 }
  }));
  const emptyData = await empty.api.searchNovels('dragon');
  assert.equal(Array.isArray(emptyData.TopicArray), true);
  assert.equal(emptyData.TopicArray.length, 0);

  const legacy = createHarness(async () => ({
    status: 200,
    body: { Topics: [{ ID: 301, Title: 'Synthetic legacy' }] }
  }));
  const legacyData = await legacy.api.searchNovels('dragon');
  assert.equal(legacyData.TopicArray.length, 1);
  assert.equal(legacyData.TopicArray[0].ID, 301);
});

test('getTopics propagates non-JSON and Status:0 instead of converting them to fake success', async () => {
  const nonJson = createHarness(async () => ({ status: 200, text: '<html>not json</html>' }));
  await assert.rejects(nonJson.api.getTopics(), (error) => {
    assert.equal(error.code, 'ERR_BAD_JSON');
    return true;
  });

  const denied = createHarness(async () => ({
    status: 200,
    body: { Status: 0, ErrorCode: 400, ErrorMessage: 'synthetic denial' }
  }));
  await assert.rejects(denied.api.getTopics(), (error) => {
    assert.equal(error.code, 'ERR_API');
    return true;
  });

  const http = createHarness(async () => ({
    status: 400,
    body: { Status: 0, ErrorCode: 400, ErrorMessage: 'synthetic bad request' }
  }));
  await assert.rejects(http.api.getTopics(), (error) => {
    assert.equal(error.code, 'ERR_HTTP');
    return true;
  });
});

test('searchNovels delegates q/page/sortby to getTopics and never sends keyword', async () => {
  const harness = createHarness(async () => ({
    status: 200,
    body: { TopicArray: [{ ID: 1, Title: 'Synthetic result' }], Page: 1, TotalPage: 1 }
  }));

  await harness.api.searchNovels('  dragon  ', { page: 2, sortby: 'views' });
  let call = lastCall(harness);
  assert.equal(call.init.method, 'GET', 'search reads /topics with verified GET');
  let body = requestParams(call);
  assert.equal(requestPath(call), '/topics');
  assert.equal(body.get('q'), 'dragon');
  assert.equal(body.get('page'), '2');
  assert.equal(body.get('sortby'), 'views');
  assertNoGenericParams(body);

  // The old call shape passed null request options as the second argument.
  await harness.api.searchNovels('owl', null);
  call = lastCall(harness);
  body = requestParams(call);
  assert.equal(body.get('q'), 'owl');
  assert.equal(body.get('page'), '1');
  assertNoGenericParams(body);
});

test('searchNovels rejects non-search options and invalid queries', async () => {
  const harness = createHarness();

  for (const option of [
    { keyword: 'dragon' },
    { limit: 10 },
    { sort: 'views' },
    { order: 'desc' },
    { q: 'other' }
  ]) {
    await expectBadArg(harness.api.searchNovels('dragon', option));
    assert.equal(harness.fetches.length, 0);
  }

  await expectBadArg(harness.api.searchNovels(42));
  assert.equal(harness.fetches.length, 0);

  const blank = await harness.api.searchNovels('   ');
  assert.deepEqual(Array.from(blank.TopicArray), []);
  assert.equal(harness.fetches.length, 0, 'a blank search must not browse the unfiltered list');
});

test('searchNovels normalizes TopicArray or the legacy Topics field without inventing items', async () => {
  const harness = createHarness(async () => ({
    status: 200,
    body: { Status: 1, Topics: [{ ID: 301, Title: 'Synthetic topic' }] }
  }));
  const fromTopics = await harness.api.searchNovels('dragon');
  assert.equal(Array.isArray(fromTopics.TopicArray), true);
  assert.equal(fromTopics.TopicArray.length, 1);
  assert.equal(fromTopics.TopicArray[0].ID, 301);

  const both = createHarness(async () => ({
    status: 200,
    body: {
      Status: 1,
      TopicArray: [{ ID: 302, Title: 'Preferred' }],
      Topics: [{ ID: 303, Title: 'Fallback' }]
    }
  }));
  const preferred = await both.api.searchNovels('dragon');
  assert.equal(preferred.TopicArray[0].ID, 302, 'TopicArray must win over the legacy Topics fallback');

  const neither = createHarness(async () => ({ status: 200, body: { Status: 1 } }));
  await assert.rejects(neither.api.searchNovels('dragon'), (error) => {
    assert.equal(error.code, 'ERR_BAD_SHAPE');
    return true;
  }, 'neither field is an explicit shape failure, never a fabricated empty list');
});

test('searchNovels has an explicit unsupported pathway instead of client-side filtering', async () => {
  const harness = createHarness();

  harness.api.setSearchSupport('unsupported');
  await assert.rejects(harness.api.searchNovels('dragon'), (error) => {
    assert.equal(error.code, 'ERR_UNSUPPORTED_SEARCH');
    return true;
  });
  await assert.rejects(harness.api.getTopics({ q: 'dragon' }), (error) => {
    assert.equal(error.code, 'ERR_UNSUPPORTED_SEARCH');
    return true;
  });
  assert.equal(harness.fetches.length, 0, 'unsupported search must not call /topics');

  // Browsing without a keyword is still allowed and must not be labelled search.
  await harness.api.getTopics({ page: 1 });
  assert.equal(harness.fetches.length, 1);

  harness.api.setSearchSupport('unverified');
  harness.api.clearCache();
  const valid = createHarness(async () => ({
    status: 200,
    body: { TopicArray: [{ ID: 1, Title: 'Synthetic result' }], Page: 1, TotalPage: 1 }
  }));
  await valid.api.searchNovels('dragon');
  assert.equal(valid.fetches.length, 1);

  assert.throws(() => harness.api.setSearchSupport('maybe'), (error) => {
    assert.equal(error.code, 'ERR_BAD_ARG');
    return true;
  });
});

test('getTag uses an encoded tag-name path segment and page, never a numeric ID route', async () => {
  const harness = createHarness();

  await harness.api.getTag('科幻 小说', { page: 2 });
  let call = lastCall(harness);
  assert.equal(requestPath(call), '/tag/%E7%A7%91%E5%B9%BB%20%E5%B0%8F%E8%AF%B4');
  assert.equal(requestParams(call).get('page'), '2');

  await harness.api.getTag('sci/fi');
  call = lastCall(harness);
  assert.equal(requestPath(call), '/tag/sci%2Ffi', 'a slash inside a tag name must stay inside one path segment');
  assert.equal(requestParams(call).has('page'), false, 'getTag must not send an implicit page=1');

  await harness.api.getTag('sci-fi', { page: 1 });
  assert.equal(requestParams(lastCall(harness)).get('page'), '1');

  const before = harness.fetches.length;
  await expectBadArg(harness.api.getTag(123));
  await expectBadArg(harness.api.getTag(''));
  await expectBadArg(harness.api.getTag('  '));
  await expectBadArg(harness.api.getTag('sci-fi', { page: 0 }));
  await expectBadArg(harness.api.getTag('sci-fi', { limit: 5 }));
  assert.equal(harness.fetches.length, before);
});

test('getUpdates uses a tag-name path segment, never the ?tag= query form', async () => {
  const harness = createHarness();

  await harness.api.getUpdates('科幻', { page: 2 });
  let call = lastCall(harness);
  let body = requestParams(call);
  assert.equal(requestPath(call), '/updates/%E7%A7%91%E5%B9%BB');
  assert.equal(body.get('page'), '2');
  assert.equal(body.has('tag'), false, 'the unproven ?tag= form must not be used');

  await harness.api.getUpdates();
  call = lastCall(harness);
  body = requestParams(call);
  assert.equal(requestPath(call), '/updates/');
  assert.equal(body.has('page'), false, 'getUpdates must not send an implicit page=1');
  assert.equal(body.has('tag'), false);

  const before = harness.fetches.length;
  await expectBadArg(harness.api.getUpdates(5));
  await expectBadArg(harness.api.getUpdates('sci-fi', { page: -1 }));
  await expectBadArg(harness.api.getUpdates('sci-fi', { sort: 'new' }));
  assert.equal(harness.fetches.length, before);
});

test('comments/favorites/history/tags/channels/channel use page-only adapter parameters', async () => {
  const harness = createHarness();

  await harness.api.getComments('topic', 4, { page: 2 });
  let call = lastCall(harness);
  assert.equal(requestPath(call), '/comments/topic/4');
  assert.equal(requestParams(call).get('page'), '2');

  await harness.api.getComments('Topic', 4);
  call = lastCall(harness);
  assert.equal(requestPath(call), '/comments/topic/4');
  assert.equal(requestParams(call).has('page'), false,
    'unverified ancillary endpoints must not send an implicit page=1');

  await harness.api.getComments('topic', 4, { page: 1 });
  assert.equal(requestParams(lastCall(harness)).get('page'), '1',
    'an explicit page must still be sent');

  const pageAdapters = [
    ['/favorites', () => harness.api.getFavorites({ page: 2 })],
    ['/history', () => harness.api.getHistory({ page: 2 })],
    ['/tags', () => harness.api.getTags({ page: 2 })],
    ['/channels', () => harness.api.getChannels({ page: 2 })],
    ['/channel/900', () => harness.api.getChannel(900, { page: 2 })]
  ];
  for (const [expectedPath, load] of pageAdapters) {
    await load();
    call = lastCall(harness);
    const body = requestParams(call);
    assert.equal(requestPath(call), expectedPath);
    assert.equal(body.get('page'), '2');
    assertNoGenericParams(body);
  }

  await harness.api.getChannel(' 900 ');
  assert.equal(requestPath(lastCall(harness)), '/channel/900');
  assert.equal(requestParams(lastCall(harness)).has('page'), false);

  // Earlier calls cached the same no-page URLs (the default read TTL is five
  // minutes); clear so each adapter's own request is observable.
  harness.api.clearCache();
  for (const [expectedPath, load] of [
    ['/favorites', () => harness.api.getFavorites()],
    ['/history', () => harness.api.getHistory()],
    ['/tags', () => harness.api.getTags()],
    ['/channels', () => harness.api.getChannels()],
    ['/channel/900', () => harness.api.getChannel(900)],
    ['/comments/topic/4', () => harness.api.getComments('topic', 4)],
    ['/updates/', () => harness.api.getUpdates()]
  ]) {
    await load();
    call = lastCall(harness);
    assert.equal(requestPath(call), expectedPath);
    assert.equal(requestParams(call).has('page'), false,
      expectedPath + ' must omit page when the caller omits it');
  }

  await harness.api.getUser('作者 name');
  call = lastCall(harness);
  const userBody = requestParams(call);
  assert.equal(requestPath(call), '/u/%E4%BD%9C%E8%80%85%20name');
  assert.equal(userBody.has('page'), false, 'getUser takes no page parameter');
  assertNoGenericParams(userBody);

  const before = harness.fetches.length;
  await expectBadArg(harness.api.getComments('bad', 4));
  await expectBadArg(harness.api.getComments('topic', ''));
  await expectBadArg(harness.api.getComments('topic', 4, { limit: 2 }));
  await expectBadArg(harness.api.getFavorites({ limit: 2 }));
  await expectBadArg(harness.api.getHistory({ sort: 'new' }));
  await expectBadArg(harness.api.getTags({ order: 'desc' }));
  await expectBadArg(harness.api.getChannels({ keyword: 'x' }));
  await expectBadArg(harness.api.getChannel('', { page: 1 }));
  await expectBadArg(harness.api.getChannel(900, { page: 0 }));
  await expectBadArg(harness.api.getUser(''));
  await expectBadArg(harness.api.getUser('name', { page: 2 }));
  assert.equal(harness.fetches.length, before);
});

test('getBlogposts is page-only instead of reusing a generic parameter bag', async () => {
  const harness = createHarness();

  await harness.api.getBlogposts({ page: 2 });
  const body = requestParams(lastCall(harness));
  assert.equal(requestPath(lastCall(harness)), '/blogposts');
  assert.equal(body.get('page'), '2');
  assertNoGenericParams(body);

  await harness.api.getBlogposts();
  assert.equal(requestParams(lastCall(harness)).has('page'), false,
    'getBlogposts must not send an implicit page=1');

  await expectBadArg(harness.api.getBlogposts({ limit: 2 }));
});

test('paginationFrom reports explicit previous/next and never fabricates an item total', () => {
  const harness = createHarness();
  const { api } = harness;

  assert.deepEqual(plain(api.paginationFrom({ Page: 2, TotalPage: 3 })), {
    page: 2, totalPage: 3, hasPrevious: true, hasNext: true
  });
  assert.deepEqual(plain(api.paginationFrom({ Page: 1, TotalPage: 1 })), {
    page: 1, totalPage: 1, hasPrevious: false, hasNext: false
  });
  assert.deepEqual(plain(api.paginationFrom({ Page: 3, TotalPage: 3 })), {
    page: 3, totalPage: 3, hasPrevious: true, hasNext: false
  });
  assert.deepEqual(plain(api.paginationFrom({ Page: '2', TotalPage: '4' })), {
    page: 2, totalPage: 4, hasPrevious: true, hasNext: true
  });
  assert.deepEqual(plain(api.paginationFrom({})), {
    page: 1, totalPage: 1, hasPrevious: false, hasNext: false
  });
  assert.deepEqual(plain(api.paginationFrom({ Page: 5 })), {
    page: 5, totalPage: 5, hasPrevious: true, hasNext: false
  });
  assert.deepEqual(plain(api.paginationFrom({ Page: 2, TotalPage: 1 })), {
    page: 2, totalPage: 2, hasPrevious: true, hasNext: false
  });

  const result = api.paginationFrom({ Page: 2, TotalPage: 3, TopicArray: [1, 2] });
  assert.equal(Object.prototype.hasOwnProperty.call(result, 'totalItems'), false,
    'pagination must not derive a site-wide item total from the current page');
});
