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

const CREDS_A = Object.freeze({ apiKey: '0123abcd', apiPass: '012345abcdef' });
const CREDS_B = Object.freeze({ apiKey: '89abcdef', apiPass: 'abcdef012345' });

function createStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  const flags = { get: false, set: false, remove: false };
  return {
    data,
    flags,
    getItem(key) {
      if (flags.get) { throw new Error('storage read blocked'); }
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      if (flags.set) { throw new Error('storage write blocked'); }
      data.set(key, String(value));
    },
    removeItem(key) {
      if (flags.remove) { throw new Error('storage remove blocked'); }
      data.delete(key);
    }
  };
}

function plain(value) {
  return value === null || value === undefined ? value : JSON.parse(JSON.stringify(value));
}

function pathOf(call) {
  const pathname = new URL(call.url).pathname;
  return pathname.startsWith('/api/v1') ? pathname.slice('/api/v1'.length) || '/' : pathname;
}

function advance(harness, milliseconds) {
  return new Promise((resolve) => harness.window.setTimeout(resolve, milliseconds));
}

/**
 * Load the three production scripts into a vm realm with a synthetic clock and
 * an injectable fetch. Every network call is recorded; nothing leaves the
 * process.
 */
function createHarness(handler, options = {}) {
  const clock = { now: 0 };
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const fetches = [];
  const localStorage = createStorage();
  const sessionStorage = createStorage();

  const window = {
    localStorage,
    sessionStorage,
    setTimeout(callback, delay) {
      const amount = Number(delay) || 0;
      return realSetTimeout(() => {
        clock.now += amount;
        callback();
      }, 0);
    },
    clearTimeout(id) {
      realClearTimeout(id);
    }
  };

  const fetchImpl = async (url, init) => {
    const call = {
      url: String(url),
      init: init || {},
      startedAt: clock.now
    };
    fetches.push(call);

    const reply = handler
      ? await handler(call, fetches.length)
      : { status: 200, body: { Status: 1, Ok: true } };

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

  const scripts = options.includeSecurity === false
    ? [STORE_FILE, API_FILE]
    : [STORE_FILE, SECURITY_FILE, API_FILE];
  for (const file of scripts) {
    vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  }
  window.NovelAPI = context.NovelAPI;

  return {
    window,
    localStorage,
    sessionStorage,
    clock,
    fetches,
    api: context.NovelAPI,
    store: window.NovelStore,
    security: window.NovelSecurity
  };
}

function save(harness, credentials) {
  const result = harness.store.saveCredentials(credentials.apiKey, credentials.apiPass);
  assert.equal(result.ok, true, 'fixture credentials must save');
  return result;
}

function formBody(call) {
  assert.equal(typeof call.init.body, 'string', 'a form request must carry a string body');
  return new URLSearchParams(call.init.body);
}

function assertNoCredentialsInUrl(call, credentials) {
  assert.ok(!call.url.includes(credentials.apiKey), 'APIKey must not appear in the URL');
  assert.ok(!call.url.includes(credentials.apiPass), 'APIPass must not appear in the URL');
  assert.ok(!/api_?key|api_?pass/i.test(new URL(call.url).search), 'no credential parameter names in the URL');
}

test('NovelAPI exposes requestRead, clearCache and a non-secret credential revision', () => {
  const harness = createHarness();
  assert.equal(typeof harness.api.requestRead, 'function');
  assert.equal(typeof harness.api.clearCache, 'function');
  assert.equal(typeof harness.store.getCredentialRevision, 'function');

  assert.equal(harness.store.getCredentialRevision(), '');
  save(harness, CREDS_A);
  const revisionA = harness.store.getCredentialRevision();
  assert.ok(revisionA.length > 0);
  assert.ok(!revisionA.includes(CREDS_A.apiKey));
  assert.ok(!revisionA.includes(CREDS_A.apiPass));

  save(harness, CREDS_B);
  assert.notEqual(harness.store.getCredentialRevision(), revisionA);
});

test('POST transport keeps credentials and params in an urlencoded simple body, never the URL', async () => {
  const harness = createHarness();
  save(harness, CREDS_A);

  const data = await harness.api.requestRead('/', { page: '2', format: 'md' }, { dedupe: false });
  assert.deepEqual(plain(data), { Status: 1, Ok: true });

  assert.equal(harness.fetches.length, 1);
  const call = harness.fetches[0];
  assert.equal(call.init.method, 'POST');
  assert.equal(call.init.credentials, 'omit');
  assertNoCredentialsInUrl(call, CREDS_A);
  assert.equal(new URL(call.url).search, '', 'POST body mode must not append a query string');

  assert.match(call.init.headers['Content-Type'], /^application\/x-www-form-urlencoded/);
  assert.ok(!/application\/json/i.test(call.init.headers['Content-Type']));
  assert.ok(!('Content-Type' in call.init.headers) || /urlencoded/i.test(call.init.headers['Content-Type']));

  const body = formBody(call);
  assert.equal(body.get('APIKey'), CREDS_A.apiKey);
  assert.equal(body.get('APIPass'), CREDS_A.apiPass);
  assert.equal(body.get('page'), '2');
  assert.equal(body.get('format'), 'md');
});

test('configured GET home uses the documented query-string form', async () => {
  const harness = createHarness();
  save(harness, CREDS_A);
  harness.store.setAuthMode('get');

  await harness.api.requestRead('/', {
    page: '1',
    // A caller cannot replace the identity pair.
    APIKey: 'deadbeef',
    APIPass: 'ffffffffffff'
  }, { dedupe: false });

  const call = harness.fetches[0];
  assert.equal(call.init.method, 'GET');
  assert.equal(call.init.credentials, 'omit');
  assert.equal(call.init.body, undefined);
  const url = new URL(call.url);
  assert.equal(url.searchParams.get('APIKey'), CREDS_A.apiKey);
  assert.equal(url.searchParams.get('APIPass'), CREDS_A.apiPass);
  assert.equal(url.searchParams.get('page'), '1');
});

test('every request passes the serial gate even when dedupe is disabled', async () => {
  const harness = createHarness();
  save(harness, CREDS_A);

  await Promise.all([
    harness.api.requestRead('/t/4', {}, { dedupe: false }),
    harness.api.requestRead('/t/5', {}, { dedupe: false })
  ]);

  assert.equal(harness.fetches.length, 2);
  const gap = harness.fetches[1].startedAt - harness.fetches[0].startedAt;
  assert.ok(gap >= 350, `requests must be at least 350ms apart, got ${gap}`);
});

test('dedupe collapses identical concurrent reads without bypassing the gate', async () => {
  const harness = createHarness();
  save(harness, CREDS_A);

  const [first, second] = await Promise.all([
    harness.api.requestRead('/t/4', {}),
    harness.api.requestRead('/t/4', {})
  ]);

  assert.equal(harness.fetches.length, 1);
  assert.deepEqual(plain(first), plain(second));
});

test('reads retry only transient failures and stop at three total attempts', async () => {
  for (const status of [500, 503, 429, 408]) {
    const harness = createHarness(async () => ({ status, body: { Status: 0, ErrorCode: status } }));
    save(harness, CREDS_A);
    await assert.rejects(harness.api.requestRead('/t/4', {}, { dedupe: false }));
    assert.equal(harness.fetches.length, 3, `HTTP ${status} must be attempted three times`);
    assert.ok(harness.fetches[1].startedAt - harness.fetches[0].startedAt >= 1000, 'retry must back off');
  }

  const network = createHarness(async () => ({ thrown: new TypeError('Failed to fetch') }));
  save(network, CREDS_A);
  await assert.rejects(network.api.requestRead('/t/4', {}, { dedupe: false }), (error) => {
    assert.equal(error.code, 'ERR_NETWORK');
    return true;
  });
  assert.equal(network.fetches.length, 3);

  const denied = createHarness(async () => ({ status: 400, body: { Status: 0, ErrorCode: 400 } }));
  save(denied, CREDS_A);
  await assert.rejects(denied.api.requestRead('/t/4', {}, { dedupe: false }));
  assert.equal(denied.fetches.length, 1, 'non-retryable failures must not be repeated');
});

test('HTTP 403 and envelope 403 both stop connection-test probing', async () => {
  const httpDenied = createHarness(async () => ({ status: 403, body: { Status: 0, ErrorCode: 403 } }));
  save(httpDenied, CREDS_A);
  const httpResult = await httpDenied.api.testConnection();
  assert.equal(httpResult.success, false);
  assert.equal(httpDenied.fetches.length, 1, 'HTTP 403 must stop after the first probe');
  assert.equal(httpResult.attempts.length, 1);

  const envelopeDenied = createHarness(async () => ({
    status: 200,
    body: { Status: 0, ErrorCode: 403, ErrorMessage: 'synthetic denial' }
  }));
  save(envelopeDenied, CREDS_A);
  const envelopeResult = await envelopeDenied.api.testConnection();
  assert.equal(envelopeResult.success, false);
  assert.equal(envelopeDenied.fetches.length, 1, 'envelope 403 must stop after the first probe');
  assert.equal(envelopeResult.attempts.length, 1);
});

test('writes never auto-retry and array fields are JSON encoded in the form body', async () => {
  const failing = createHarness(async () => ({ status: 500, body: { Status: 0, ErrorCode: 500 } }));
  save(failing, CREDS_A);
  await assert.rejects(failing.api.makeRequest('/settings', {}, {
    method: 'POST',
    body: { Action: 'UpdateUserInfo' },
    kind: 'write'
  }));
  assert.equal(failing.fetches.length, 1, 'a write must never be retried');

  const harness = createHarness();
  save(harness, CREDS_A);
  await harness.api.setBlackList({ Users: ['0123abcd'], Tags: ['sci-fi', 'drama'], Note: '' });

  assert.equal(harness.fetches.length, 1);
  const call = harness.fetches[0];
  assert.equal(call.init.method, 'POST');
  assertNoCredentialsInUrl(call, CREDS_A);
  const body = formBody(call);
  assert.equal(body.get('APIKey'), CREDS_A.apiKey);
  assert.equal(body.get('APIPass'), CREDS_A.apiPass);
  assert.equal(body.get('Action'), 'SetBlackList');
  assert.equal(body.get('Users'), '["0123abcd"]');
  assert.equal(body.get('Tags'), '["sci-fi","drama"]');
  assert.equal(body.get('Note'), '', 'an explicit empty write field must survive form encoding');
});

test('a 403 whose body cannot be read is not retried and stops connection-test probing', async () => {
  const harness = createHarness(async () => ({
    status: 403,
    textError: new Error('synthetic forbidden stream blocked')
  }));
  save(harness, CREDS_A);

  await assert.rejects(harness.api.requestRead('/t/4', {}, { dedupe: false }), (error) => {
    assert.equal(error.code, 'ERR_NETWORK');
    assert.equal(error.status, 403, 'the received HTTP status must be preserved');
    return true;
  });
  assert.equal(harness.fetches.length, 1, 'an HTTP 403 must never be retried');

  const probe = createHarness(async () => ({
    status: 403,
    textError: new Error('synthetic forbidden stream blocked')
  }));
  save(probe, CREDS_A);

  const result = await probe.api.testConnection();
  assert.equal(result.success, false);
  assert.equal(probe.fetches.length, 1, 'HTTP 403 must stop after the first probe');
  assert.equal(result.attempts.length, 1);
});

test('body-read failures are classified as transient network errors', async () => {
  const harness = createHarness(async () => ({
    status: 200,
    textError: new Error('response stream broke')
  }));
  save(harness, CREDS_A);

  await assert.rejects(harness.api.requestRead('/t/4', {}, { dedupe: false }), (error) => {
    assert.equal(error.code, 'ERR_NETWORK');
    assert.match(error.message, /响应正文|正文/);
    return true;
  });
  assert.equal(harness.fetches.length, 3, 'a body-read failure is retryable');
});

test('cache is scoped to the credential revision and mode and never caches a failure', async () => {
  let responseStatus = 200;
  const harness = createHarness(async (call, index) => responseStatus === 500
    ? { status: 500, body: { Status: 0, ErrorCode: 500 } }
    : { status: 200, body: { Status: 1, N: index } });
  save(harness, CREDS_A);

  const first = await harness.api.requestRead('/t/4', {}, { ttlMs: 5000 });
  const second = await harness.api.requestRead('/t/4', {}, { ttlMs: 5000 });
  assert.deepEqual(plain(first), plain(second));
  assert.equal(harness.fetches.length, 1, 'a TTL read must be served from cache');

  harness.api.clearCache();
  const third = await harness.api.requestRead('/t/4', {}, { ttlMs: 5000 });
  assert.notDeepEqual(plain(third), plain(first));
  assert.equal(harness.fetches.length, 2, 'clearCache must drop entries');

  save(harness, CREDS_B);
  const afterCredentialChange = await harness.api.requestRead('/t/4', {}, { ttlMs: 5000 });
  assert.notDeepEqual(plain(afterCredentialChange), plain(third));
  assert.equal(harness.fetches.length, 3, 'a credential change must not reuse cache');

  harness.store.setAuthMode('get');
  await harness.api.requestRead('/t/4', {}, { ttlMs: 5000 });
  assert.equal(harness.fetches.length, 4, 'a mode change must not reuse cache');
  assert.equal(harness.fetches[3].init.method, 'GET', 'the new mode must be used');
  await harness.api.requestRead('/t/4', {}, { ttlMs: 5000 });
  assert.equal(harness.fetches.length, 4, 'the GET entry is cached under its own namespace');

  // Failures are never cached as success.
  const failing = createHarness(async (call, index) => index <= 3
    ? { status: 500, body: { Status: 0, ErrorCode: 500 } }
    : { status: 200, body: { Status: 1, Ok: true } });
  save(failing, CREDS_A);
  await assert.rejects(failing.api.requestRead('/t/4', {}, { ttlMs: 5000 }));
  const recovered = await failing.api.requestRead('/t/4', {}, { ttlMs: 5000 });
  assert.deepEqual(plain(recovered), { Status: 1, Ok: true });
  assert.equal(failing.fetches.length, 4, 'the failed attempt must not be served from cache');
});

test('errors and connection summaries never contain credential values or a credential URL', async () => {
  const echoed = 'https://fimtale.com/api/v1/t/4?APIKey=' + CREDS_A.apiKey + '&APIPass=' + CREDS_A.apiPass;

  const httpHarness = createHarness(async () => ({
    status: 403,
    body: {
      Status: 0,
      ErrorCode: 403,
      ErrorMessage: 'denied ' + CREDS_A.apiKey + ' ' + CREDS_A.apiPass + ' via ' + echoed
    }
  }));
  save(httpHarness, CREDS_A);
  await assert.rejects(httpHarness.api.requestRead('/t/4', {}, { dedupe: false }), (error) => {
    assert.match(error.message, /\[redacted\]/);
    assert.ok(!error.message.includes(CREDS_A.apiKey));
    assert.ok(!error.message.includes(CREDS_A.apiPass));
    assert.ok(!error.message.includes('?' + 'APIKey=' + CREDS_A.apiKey));
    return true;
  });

  const probe = createHarness(async () => ({
    status: 403,
    body: { Status: 0, ErrorCode: 403, ErrorMessage: 'bad pair ' + CREDS_A.apiKey + CREDS_A.apiPass }
  }));
  save(probe, CREDS_A);
  const result = await probe.api.testConnection();
  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes(CREDS_A.apiKey));
  assert.ok(!serialized.includes(CREDS_A.apiPass));
});

test('makeRequest compatibility options control placement without leaking credentials', async () => {
  const harness = createHarness();
  save(harness, CREDS_A);

  await harness.api.makeRequest('/t/4', { format: 'md' }, {
    method: 'GET', authPlacement: 'query', kind: 'read', dedupe: false
  });
  const getCall = harness.fetches[0];
  assert.equal(getCall.init.method, 'GET');
  assert.equal(new URL(getCall.url).searchParams.get('format'), 'md');

  await harness.api.makeRequest('/t/5', { format: 'md' }, {
    method: 'POST', authPlacement: 'query', kind: 'read', dedupe: false
  });
  const postCall = harness.fetches[1];
  assert.equal(postCall.init.method, 'POST');
  assertNoCredentialsInUrl(postCall, CREDS_A);
  assert.equal(formBody(postCall).get('format'), 'md');
});

test('endpoint read policy: home follows the configured mode; verified reads are always GET', async () => {
  const post = createHarness();
  save(post, CREDS_A);

  assert.equal(post.api.getReadMethod('/'), 'POST');
  assert.equal(post.api.getReadMethod('/topics'), 'GET');
  assert.equal(post.api.getReadMethod('/t/4'), 'GET');
  assert.equal(post.api.getReadMethod('/tags'), 'GET');

  await post.api.getHomePage();
  assert.equal(post.fetches[0].init.method, 'POST', 'default home preference is POST');
  assert.ok(post.fetches[0].init.body.includes('APIKey='));

  await post.api.getTopics({ page: 1 });
  assert.equal(post.fetches[1].init.method, 'GET');
  const topicsUrl = new URL(post.fetches[1].url);
  assert.equal(topicsUrl.searchParams.get('page'), '1');
  assert.equal(topicsUrl.searchParams.get('APIKey'), CREDS_A.apiKey);
  assert.equal(post.fetches[1].init.body, undefined);

  await post.api.getNovel(4);
  assert.equal(post.fetches[2].init.method, 'GET');
  assert.equal(new URL(post.fetches[2].url).searchParams.get('APIKey'), CREDS_A.apiKey);

  const get = createHarness();
  save(get, CREDS_A);
  get.store.setAuthMode('get');
  assert.equal(get.api.getReadMethod('/'), 'GET');
  await get.api.getHomePage();
  assert.equal(get.fetches[0].init.method, 'GET');
  assert.equal(new URL(get.fetches[0].url).searchParams.get('APIKey'), CREDS_A.apiKey);
});

test('verified topics/chapter reads never attempt POST or silently fall back', async () => {
  const harness = createHarness();
  save(harness, CREDS_A);

  await harness.api.getTopics({ page: 1 });
  await harness.api.getNovel(4);
  await harness.api.getNovel(5);
  assert.equal(harness.fetches.length, 3);
  assert.deepEqual(harness.fetches.map((call) => call.init.method), ['GET', 'GET', 'GET']);
  for (const call of harness.fetches) {
    assert.equal(call.init.body, undefined, 'verified reads must not carry a POST body');
    const url = new URL(call.url);
    assert.equal(url.searchParams.get('APIKey'), CREDS_A.apiKey);
    assert.equal(url.searchParams.get('APIPass'), CREDS_A.apiPass);
  }

  // A failing GET is retried only as GET; there is no method switch.
  const failing = createHarness(async () => ({ thrown: new TypeError('Failed to fetch') }));
  save(failing, CREDS_A);
  await assert.rejects(failing.api.getTopics({ page: 1 }), (error) => {
    assert.equal(error.code, 'ERR_NETWORK');
    return true;
  });
  assert.equal(failing.fetches.length, 3);
  assert.ok(failing.fetches.every((call) => call.init.method === 'GET'));
});

test('cache entries for the same endpoint never collide across GET and POST', async () => {
  let counter = 0;
  const harness = createHarness(async () => ({ status: 200, body: { Status: 1, N: ++counter } }));
  save(harness, CREDS_A);

  const posted = await harness.api.requestRead('/t/4', {}, { ttlMs: 5000, method: 'POST' });
  const fetched = await harness.api.requestRead('/t/4', {}, { ttlMs: 5000, method: 'GET' });
  assert.equal(harness.fetches.length, 2);
  assert.equal(harness.fetches[0].init.method, 'POST');
  assert.equal(harness.fetches[1].init.method, 'GET');
  assert.notDeepEqual(plain(posted), plain(fetched));

  const again = await harness.api.requestRead('/t/4', {}, { ttlMs: 5000, method: 'GET' });
  assert.deepEqual(plain(again), plain(fetched));
  assert.equal(harness.fetches.length, 2, 'each method keeps its own cache entry');
});

test('testConnection probes use the chapter GET policy under a POST home preference', async () => {
  const harness = createHarness(async () => ({
    status: 200,
    body: {
      TopicInfo: { ID: 4, Title: 'Synthetic probe', IsChapter: false },
      Menu: [],
      CurrentUser: { UserName: 'FixtureUser' }
    }
  }));
  save(harness, CREDS_A);
  assert.equal(harness.store.getAuthMode(), 'post');

  const result = await harness.api.testConnection();
  assert.equal(result.success, true);
  assert.equal(harness.fetches.length, 1);
  assert.equal(harness.fetches[0].init.method, 'GET');
  assert.equal(harness.fetches[0].init.body, undefined);
  assert.equal(new URL(harness.fetches[0].url).searchParams.get('APIKey'), CREDS_A.apiKey);
});

test('safe read adapters share a bounded short-lived cache and return isolated clones', async () => {
  const harness = createHarness(async (call, index) => ({ status: 200, body: { Status: 1, N: index } }));
  save(harness, CREDS_A);

  assert.equal(harness.api.READ_CACHE_TTL_MS, 300000, 'the default read TTL is five minutes');
  assert.ok(Number.isInteger(harness.api.READ_CACHE_MAX_ENTRIES));
  assert.ok(harness.api.READ_CACHE_MAX_ENTRIES > 1);

  const home = await harness.api.getHomePage();
  const homeAgain = await harness.api.getHomePage();
  assert.equal(harness.fetches.filter((call) => pathOf(call) === '/').length, 1);
  assert.notEqual(home, homeAgain, 'each caller receives its own object');
  assert.deepEqual(plain(home), plain(homeAgain));
  home.Mutated = true;
  const homeThird = await harness.api.getHomePage();
  assert.equal(homeThird.Mutated, undefined, 'mutating a returned object must not poison the cache');
  assert.equal(harness.fetches.filter((call) => pathOf(call) === '/').length, 1);

  await harness.api.getTopics({ page: 1 });
  await harness.api.getTopics({ page: 1 });
  await harness.api.getTopics({ page: 2 });
  await harness.api.getTopics({ q: 'dragon', page: 1 });
  await harness.api.getTopics({ q: 'dragon', page: 1, sortby: 'views' });
  await harness.api.getTopics({ q: 'dragon', page: 1, sortby: 'views' });
  assert.equal(
    harness.fetches.filter((call) => pathOf(call) === '/topics').length,
    4,
    'q, sortby and page each own a separate cache entry'
  );

  await harness.api.getTags();
  await harness.api.getTags();
  assert.equal(harness.fetches.filter((call) => pathOf(call) === '/tags').length, 1);

  await harness.api.getChannels();
  await harness.api.getChannels();
  assert.equal(harness.fetches.filter((call) => pathOf(call) === '/channels').length, 1);

  await harness.api.getTag('sci-fi');
  await harness.api.getTag('sci-fi');
  assert.equal(harness.fetches.filter((call) => pathOf(call) === '/tag/sci-fi').length, 1);

  await harness.api.getComments('topic', 4, { page: 1 });
  await harness.api.getComments('topic', 4, { page: 1 });
  assert.equal(harness.fetches.filter((call) => pathOf(call) === '/comments/topic/4').length, 1);

  await harness.api.getFavorites();
  await harness.api.getFavorites();
  assert.equal(harness.fetches.filter((call) => pathOf(call) === '/favorites').length, 1);

  // Reading the current chapter must never be served stale from a list cache.
  await harness.api.getNovel(4);
  await harness.api.getNovel(4);
  assert.equal(
    harness.fetches.filter((call) => pathOf(call) === '/t/4').length,
    2,
    'chapter reads are not cached by default'
  );
});

test('forceRefresh bypasses the cache, refreshes the entry and still waits on the gate', async () => {
  let counter = 0;
  const harness = createHarness(async () => ({ status: 200, body: { Status: 1, N: ++counter } }));
  save(harness, CREDS_A);

  const first = await harness.api.getHomePage();
  const refreshed = await harness.api.getHomePage({ forceRefresh: true });
  assert.equal(harness.fetches.length, 2, 'a manual refresh must send a new request');
  assert.notEqual(first.N, refreshed.N);
  assert.ok(
    harness.fetches[1].startedAt - harness.fetches[0].startedAt >= 350,
    'a refresh is queued behind the serial gate like every other request'
  );

  const cached = await harness.api.getHomePage();
  assert.equal(harness.fetches.length, 2, 'the refreshed response replaces the cached entry');
  assert.equal(cached.N, refreshed.N);

  await harness.api.getTopics({ page: 1 });
  await harness.api.getTopics({ page: 1 });
  assert.equal(harness.fetches.filter((call) => pathOf(call) === '/topics').length, 1);
  await harness.api.getTopics({ page: 1, forceRefresh: true, dedupe: false });
  assert.equal(
    harness.fetches.filter((call) => pathOf(call) === '/topics').length,
    2,
    'list adapters also honour forceRefresh'
  );
});

test('cached reads expire after the default TTL', async () => {
  const harness = createHarness(async (call, index) => ({ status: 200, body: { Status: 1, N: index } }));
  save(harness, CREDS_A);

  await harness.api.getTopics({ page: 1 });
  await harness.api.getTopics({ page: 1 });
  assert.equal(harness.fetches.length, 1, 'the second read is cached');

  await advance(harness, harness.api.READ_CACHE_TTL_MS + 1);
  const refreshed = await harness.api.getTopics({ page: 1 });
  assert.equal(harness.fetches.length, 2, 'an expired entry must be fetched again');
  assert.equal(refreshed.N, 2);
});

test('the read cache evicts the oldest entry at its bound', async () => {
  const harness = createHarness(async (call, index) => ({ status: 200, body: { Status: 1, N: index } }));
  save(harness, CREDS_A);

  const max = harness.api.READ_CACHE_MAX_ENTRIES;
  assert.ok(Number.isInteger(max) && max > 1);
  for (let index = 0; index < max; index += 1) {
    await harness.api.requestRead('/probe/' + index, {}, { ttlMs: 600000 });
  }
  assert.equal(harness.fetches.length, max);

  await harness.api.requestRead('/probe/0', {}, { ttlMs: 600000 });
  assert.equal(
    harness.fetches.length,
    max + 1,
    'the oldest entry is evicted instead of retaining unbounded responses'
  );
});

test('each retry and the following request are separated by the request gate', async () => {
  let failures = 0;
  const harness = createHarness(async (call) => {
    if (pathOf(call) === '/t/4') {
      if (failures < 2) {
        failures += 1;
        return { status: 500, body: { Status: 0, ErrorCode: 500 } };
      }
      return { status: 200, body: { Status: 1, Ok: true } };
    }
    return { status: 200, body: { Status: 1, Ok: true } };
  });
  save(harness, CREDS_A);

  await harness.api.requestRead('/t/4', {}, { dedupe: false });
  const attempts = harness.fetches.filter((call) => pathOf(call) === '/t/4');
  assert.equal(attempts.length, 3);
  for (let index = 1; index < attempts.length; index += 1) {
    assert.ok(
      attempts[index].startedAt - attempts[index - 1].startedAt >= 350,
      `retry ${index + 1} must also wait on the gate`
    );
  }

  const lastAttemptStart = attempts[attempts.length - 1].startedAt;
  await harness.api.requestRead('/t/5', {}, { dedupe: false });
  const next = harness.fetches[harness.fetches.length - 1];
  assert.equal(pathOf(next), '/t/5');
  assert.ok(
    next.startedAt - lastAttemptStart >= 350,
    'a request after retries must not start inside the previous attempt window'
  );
});

test('redaction without NovelSecurity masks snapshot credentials', async () => {
  const encodedKey = encodeURIComponent(CREDS_A.apiKey);
  const encodedPass = encodeURIComponent(CREDS_A.apiPass);
  const handler = async () => ({
    status: 403,
    body: {
      Status: 0,
      ErrorCode: 403,
      ErrorMessage: 'denied ' + CREDS_A.apiKey + ' ' + CREDS_A.apiPass +
        ' encoded=' + encodedKey + '/' + encodedPass +
        ' url=https://fimtale.com/api/v1/t/4?APIKey=' + CREDS_A.apiKey +
        '&APIPass=' + CREDS_A.apiPass
    }
  });

  const harness = createHarness(handler, { includeSecurity: false });
  assert.equal(harness.security, undefined, 'this harness must not load NovelSecurity');
  save(harness, CREDS_A);

  await assert.rejects(harness.api.requestRead('/t/4', {}, { dedupe: false }), (error) => {
    assert.match(error.message, /\[redacted\]/);
    assert.ok(!error.message.includes(CREDS_A.apiKey), 'the APIKey must be masked');
    assert.ok(!error.message.includes(CREDS_A.apiPass), 'the APIPass must be masked');
    assert.ok(!error.message.includes(encodedKey), 'the encoded APIKey must be masked');
    assert.ok(!error.message.includes(encodedPass), 'the encoded APIPass must be masked');
    return true;
  });

  const throwing = createHarness(handler);
  save(throwing, CREDS_A);
  throwing.security.redactSecrets = () => { throw new Error('synthetic redactor failure'); };
  await assert.rejects(throwing.api.requestRead('/t/4', {}, { dedupe: false }), (error) => {
    assert.match(error.message, /\[redacted\]/);
    assert.ok(!error.message.includes(CREDS_A.apiKey));
    assert.ok(!error.message.includes(CREDS_A.apiPass));
    return true;
  });
});


test('getUser accepts a forceRefresh request option without weakening validation', async () => {
  const harness = createHarness(async (call, index) => ({ status: 200, body: { Status: 1, N: index } }));
  save(harness, CREDS_A);

  await harness.api.getUser('FixtureUser');
  await harness.api.getUser('FixtureUser');
  assert.equal(harness.fetches.filter((call) => pathOf(call) === '/u/FixtureUser').length, 1);

  await harness.api.getUser('FixtureUser', { forceRefresh: true, dedupe: false });
  assert.equal(
    harness.fetches.filter((call) => pathOf(call) === '/u/FixtureUser').length,
    2,
    'a forced user refresh must send a new request'
  );

  await assert.rejects(harness.api.getUser('FixtureUser', { page: 1 }), (error) => {
    assert.equal(error.code, 'ERR_BAD_ARG');
    return true;
  });
  await assert.rejects(harness.api.getUser(''), (error) => {
    assert.equal(error.code, 'ERR_BAD_ARG');
    return true;
  });
});
