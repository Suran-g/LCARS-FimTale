import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const STORE_FILE = path.join(ROOT, 'assets/novel-store.js');

const KEYS = Object.freeze({
  apiKey: 'lcars_novel_api_key',
  apiPass: 'lcars_novel_api_pass',
  endpoint: 'lcars_novel_api_endpoint',
  remember: 'lcars_novel_api_remember',
  authState: 'lcars_novel_auth_state',
  authMode: 'lcars_novel_auth_mode'
});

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

function loadStore(local, session) {
  const context = vm.createContext({
    window: { localStorage: local, sessionStorage: session },
    console
  });
  const source = fs.existsSync(STORE_FILE) ? fs.readFileSync(STORE_FILE, 'utf8') : '';
  vm.runInContext(source, context, { filename: STORE_FILE });
  return (context.window && context.window.NovelStore) || context.NovelStore || {};
}

/** Copy a vm-realm result into a host-realm plain object for strict comparison. */
function plain(value) {
  return value === null || value === undefined ? value : { ...value };
}

function seedPair(storage, creds) {
  storage.data.set(KEYS.apiKey, creds.apiKey);
  storage.data.set(KEYS.apiPass, creds.apiPass);
}

function requireFunction(store, name) {
  assert.equal(typeof store[name], 'function', `NovelStore.${name} must be a function`);
}

test('NovelStore exposes the credential, state and mode interfaces', () => {
  const store = loadStore(createStorage(), createStorage());
  ['getCredentials', 'saveCredentials', 'clearCredentials', 'migrateLegacyCredentials',
    'getAuthState', 'setAuthState', 'subscribe', 'getAuthMode', 'setAuthMode']
    .forEach((name) => requireFunction(store, name));
  assert.deepEqual(Array.from(store.AUTH_STATES || []),
    ['unconfigured', 'saved', 'validating', 'verified', 'failed']);
});

test('new credentials default to sessionStorage and are never reported as verified', () => {
  const local = createStorage();
  const session = createStorage();
  const store = loadStore(local, session);

  const result = plain(store.saveCredentials(CREDS_A.apiKey, CREDS_A.apiPass));
  assert.equal(result.ok, true);
  assert.equal(result.persistence, 'session');
  assert.deepEqual(Array.from(result.problems), []);
  assert.equal(session.getItem(KEYS.apiKey), CREDS_A.apiKey);
  assert.equal(session.getItem(KEYS.apiPass), CREDS_A.apiPass);
  assert.equal(local.getItem(KEYS.apiKey), null);
  assert.equal(local.getItem(KEYS.apiPass), null);
  assert.equal(local.getItem(KEYS.remember), null);

  assert.deepEqual(plain(store.getCredentials()), {
    apiKey: CREDS_A.apiKey,
    apiPass: CREDS_A.apiPass,
    persistence: 'session'
  });
  assert.equal(store.getAuthState(), 'saved');
});

test('explicit remember persists to localStorage and survives into a new tab', () => {
  const local = createStorage();
  const session = createStorage();
  const store = loadStore(local, session);

  const result = plain(store.saveCredentials(CREDS_A.apiKey, CREDS_A.apiPass, { remember: true }));
  assert.equal(result.ok, true);
  assert.equal(result.persistence, 'local');
  assert.equal(local.getItem(KEYS.apiKey), CREDS_A.apiKey);
  assert.equal(local.getItem(KEYS.apiPass), CREDS_A.apiPass);
  assert.equal(local.getItem(KEYS.remember), '1');
  assert.equal(session.getItem(KEYS.apiKey), null);
  assert.equal(session.getItem(KEYS.apiPass), null);

  // A new tab shares localStorage but starts with its own empty sessionStorage.
  const newTab = loadStore(local, createStorage());
  assert.deepEqual(plain(newTab.getCredentials()), {
    apiKey: CREDS_A.apiKey,
    apiPass: CREDS_A.apiPass,
    persistence: 'local'
  });
  assert.equal(newTab.getAuthState(), 'saved');
});

test('legacy localStorage credentials migrate to sessionStorage and old values are removed', () => {
  const local = createStorage();
  const session = createStorage();
  seedPair(local, CREDS_A);
  local.data.set(KEYS.endpoint, 'https://mirror.invalid/api/v1');

  const store = loadStore(local, session);
  const report = plain(store.migrateLegacyCredentials());

  assert.equal(report.migrated, true);
  assert.equal(report.endpointRemoved, true);
  assert.equal(session.getItem(KEYS.apiKey), CREDS_A.apiKey);
  assert.equal(session.getItem(KEYS.apiPass), CREDS_A.apiPass);
  assert.equal(local.getItem(KEYS.apiKey), null);
  assert.equal(local.getItem(KEYS.apiPass), null);
  assert.equal(local.getItem(KEYS.endpoint), null);
  assert.deepEqual(plain(store.getCredentials()), {
    apiKey: CREDS_A.apiKey,
    apiPass: CREDS_A.apiPass,
    persistence: 'session'
  });
  assert.equal(store.getAuthState(), 'saved');

  const second = plain(store.migrateLegacyCredentials());
  assert.equal(second.migrated, false);
  assert.equal(second.endpointRemoved, false);
});

test('legacy migration falls back to memory when session storage refuses writes', () => {
  const local = createStorage();
  const session = createStorage();
  seedPair(local, CREDS_A);
  session.flags.set = true;

  const store = loadStore(local, session);
  const report = plain(store.migrateLegacyCredentials());

  assert.equal(report.migrated, true);
  assert.match(Array.from(report.problems).join(' '), /内存/);
  assert.equal(local.getItem(KEYS.apiKey), null);
  assert.deepEqual(plain(store.getCredentials()), {
    apiKey: CREDS_A.apiKey,
    apiPass: CREDS_A.apiPass,
    persistence: 'memory'
  });
  assert.equal(store.getAuthState(), 'saved');

  // Memory is bounded to one page: a reload with the same (empty) storages
  // loses the pair rather than pretending it was persisted.
  const reloaded = loadStore(local, session);
  assert.equal(reloaded.getCredentials().apiKey, null);
  assert.equal(reloaded.getAuthState(), 'unconfigured');
});

test('malformed legacy credentials are removed and can never enter saved or verified', () => {
  const local = createStorage();
  const session = createStorage();
  local.data.set(KEYS.apiKey, 'not-hex');
  local.data.set(KEYS.apiPass, 'short');

  const store = loadStore(local, session);
  const report = plain(store.migrateLegacyCredentials());

  assert.equal(report.migrated, false);
  assert.equal(local.getItem(KEYS.apiKey), null);
  assert.equal(local.getItem(KEYS.apiPass), null);
  assert.equal(session.getItem(KEYS.apiKey), null);
  assert.deepEqual(plain(store.getCredentials()), {
    apiKey: null,
    apiPass: null,
    persistence: 'none'
  });
  assert.equal(store.getAuthState(), 'unconfigured');
  assert.equal(store.setAuthState('verified'), 'unconfigured');
  assert.equal(store.getAuthState(), 'unconfigured');
});

test('storage write failures fall back to bounded memory and are reported honestly', () => {
  const local = createStorage();
  const session = createStorage();
  local.flags.set = true;
  session.flags.set = true;

  const store = loadStore(local, session);
  const result = plain(store.saveCredentials(CREDS_A.apiKey, CREDS_A.apiPass));

  assert.equal(result.ok, true);
  assert.equal(result.persistence, 'memory');
  const problems = Array.from(result.problems).join(' ');
  assert.match(problems, /内存/);
  assert.match(problems, /刷新|关闭/);
  assert.equal(session.data.has(KEYS.apiKey), false);
  assert.equal(local.data.has(KEYS.apiKey), false);

  assert.deepEqual(plain(store.getCredentials()), {
    apiKey: CREDS_A.apiKey,
    apiPass: CREDS_A.apiPass,
    persistence: 'memory'
  });
  assert.equal(store.getAuthState(), 'saved');

  plain(store.clearCredentials());
  assert.equal(store.getCredentials().apiKey, null);
  assert.equal(store.getAuthState(), 'unconfigured');
});

test('remember falls back to sessionStorage when local persistence is refused', () => {
  const local = createStorage();
  const session = createStorage();
  local.flags.set = true;

  const store = loadStore(local, session);
  const result = plain(store.saveCredentials(CREDS_A.apiKey, CREDS_A.apiPass, { remember: true }));

  assert.equal(result.ok, true);
  assert.equal(result.persistence, 'session');
  assert.ok(Array.from(result.problems).length > 0);
  assert.equal(session.getItem(KEYS.apiKey), CREDS_A.apiKey);
  assert.equal(local.getItem(KEYS.apiKey), null);
  assert.equal(local.getItem(KEYS.remember), null);
});

test('switching credentials resets verification and stale verification does not survive a change', () => {
  const local = createStorage();
  const session = createStorage();
  const store = loadStore(local, session);

  store.saveCredentials(CREDS_A.apiKey, CREDS_A.apiPass);
  assert.equal(store.setAuthState('verified', { probeId: 4 }), 'verified');
  assert.equal(store.getAuthState(), 'verified');

  store.saveCredentials(CREDS_B.apiKey, CREDS_B.apiPass);
  assert.equal(store.getAuthState(), 'saved');

  assert.equal(store.setAuthState('verified'), 'verified');
  // Same tab reload: the verification record is bound to the exact credential pair.
  const reloaded = loadStore(local, session);
  assert.equal(reloaded.getAuthState(), 'verified');

  // A credential change made directly in storage must invalidate that record.
  session.data.set(KEYS.apiKey, 'deadbeef');
  assert.equal(store.getAuthState(), 'saved');
  assert.equal(loadStore(local, session).getAuthState(), 'saved');
});

test('clear removes credentials from both storages and discards endpoint and auth state', () => {
  const local = createStorage();
  const session = createStorage();
  seedPair(session, CREDS_A);
  seedPair(local, CREDS_A);
  local.data.set(KEYS.remember, '1');
  local.data.set(KEYS.endpoint, 'https://mirror.invalid/api/v1');

  const store = loadStore(local, session);
  store.setAuthMode('get');
  assert.equal(store.setAuthState('verified'), 'verified');

  plain(store.clearCredentials());

  for (const storage of [local, session]) {
    assert.equal(storage.getItem(KEYS.apiKey), null);
    assert.equal(storage.getItem(KEYS.apiPass), null);
    assert.equal(storage.getItem(KEYS.endpoint), null);
    assert.equal(storage.getItem(KEYS.remember), null);
    assert.equal(storage.getItem(KEYS.authState), null);
  }
  assert.deepEqual(plain(store.getCredentials()), {
    apiKey: null,
    apiPass: null,
    persistence: 'none'
  });
  assert.equal(store.getAuthState(), 'unconfigured');
  // The request mode is a non-sensitive preference and survives a credential clear.
  assert.equal(store.getAuthMode(), 'get');
});

test('invalid credential shapes cannot enter saved or verified and do not replace stored values', () => {
  const local = createStorage();
  const session = createStorage();
  const store = loadStore(local, session);

  const rejected = plain(store.saveCredentials('zzzzzzzz', 'zzzzzzzzzzzz'));
  assert.equal(rejected.ok, false);
  assert.equal(rejected.persistence, 'none');
  assert.ok(Array.from(rejected.problems).length >= 2);
  assert.equal(store.getAuthState(), 'unconfigured');
  assert.equal(session.data.has(KEYS.apiKey), false);

  store.saveCredentials(CREDS_A.apiKey, CREDS_A.apiPass);
  store.setAuthState('verified');
  const invalidUpdate = plain(store.saveCredentials(CREDS_A.apiKey, 'too-short'));
  assert.equal(invalidUpdate.ok, false);
  assert.equal(invalidUpdate.persistence, 'session');
  assert.equal(store.getAuthState(), 'verified');
  assert.deepEqual(plain(store.getCredentials()), {
    apiKey: CREDS_A.apiKey,
    apiPass: CREDS_A.apiPass,
    persistence: 'session'
  });
});

test('subscribe reports state changes, ignores unknown states and unsubscribes cleanly', () => {
  const local = createStorage();
  const session = createStorage();
  const store = loadStore(local, session);
  const seen = [];
  const unsubscribe = store.subscribe((state, detail) => {
    seen.push({ state, detail: detail || null });
  });

  assert.equal(store.setAuthState('verified'), 'unconfigured');
  assert.deepEqual(seen, []);

  store.saveCredentials(CREDS_A.apiKey, CREDS_A.apiPass);
  assert.equal(store.getAuthState(), 'saved');
  assert.deepEqual(seen.map((entry) => entry.state), ['saved']);

  assert.equal(store.setAuthState('online'), 'saved');
  seen.length = 0;

  assert.equal(store.setAuthState('verified', { probeId: 4 }), 'verified');
  assert.deepEqual(seen, [{ state: 'verified', detail: { probeId: 4 } }]);

  unsubscribe();
  store.setAuthState('failed');
  assert.deepEqual(seen, [{ state: 'verified', detail: { probeId: 4 } }]);
  assert.equal(store.getAuthState(), 'failed');
});

test('auth mode defaults to post, persists an explicit get and ignores unknown values', () => {
  const local = createStorage();
  const session = createStorage();
  const store = loadStore(local, session);

  assert.equal(store.getAuthMode(), 'post');
  assert.equal(store.setAuthMode('get'), 'get');
  assert.equal(store.getAuthMode(), 'get');
  assert.equal(local.getItem(KEYS.authMode), 'get');

  const reloaded = loadStore(local, session);
  assert.equal(reloaded.getAuthMode(), 'get');

  assert.equal(reloaded.setAuthMode('delete'), 'get');
  assert.equal(reloaded.getAuthMode(), 'get');
  assert.equal(reloaded.setAuthMode('POST'), 'post');
  assert.equal(reloaded.getAuthMode(), 'post');
});

test('the persisted verification record contains no plaintext credential values', () => {
  const local = createStorage();
  const session = createStorage();
  const store = loadStore(local, session);

  store.saveCredentials(CREDS_A.apiKey, CREDS_A.apiPass);
  store.setAuthState('verified');

  const record = session.getItem(KEYS.authState);
  assert.ok(record, 'a verification record must exist');
  assert.ok(!record.includes(CREDS_A.apiKey), 'auth record must not contain APIKey');
  assert.ok(!record.includes(CREDS_A.apiPass), 'auth record must not contain APIPass');
});

test('removeItem failures are collected and deletion is never claimed as successful', () => {
  const local = createStorage();
  const session = createStorage();
  seedPair(session, CREDS_A);
  seedPair(local, CREDS_A);
  local.data.set(KEYS.remember, '1');
  session.data.set(KEYS.authState, JSON.stringify({ state: 'verified', fingerprint: 'deadbeefdeadbeef' }));
  local.flags.remove = true;
  session.flags.remove = true;

  const store = loadStore(local, session);
  const result = plain(store.clearCredentials());

  assert.equal(result.ok, false, 'a blocked removal must not be reported as a clean clear');
  const problems = Array.from(result.problems).join(' ');
  assert.match(problems, /删除|清除/);
  assert.match(problems, /存储|权限/);
  // The values are still readable, so the store must not pretend they are gone.
  assert.equal(session.getItem(KEYS.apiKey), CREDS_A.apiKey);
  assert.equal(local.getItem(KEYS.apiKey), CREDS_A.apiKey);
  assert.deepEqual(plain(store.getCredentials()), {
    apiKey: CREDS_A.apiKey,
    apiPass: CREDS_A.apiPass,
    persistence: 'session'
  });
});

test('failed rollbacks and legacy removals are visible instead of silently claimed', () => {
  const rollbackLocal = createStorage();
  const rollbackSession = createStorage();
  rollbackLocal.flags.set = true;
  rollbackSession.flags.set = true;
  rollbackLocal.flags.remove = true;
  rollbackSession.flags.remove = true;

  const rollbackStore = loadStore(rollbackLocal, rollbackSession);
  const saved = plain(rollbackStore.saveCredentials(CREDS_A.apiKey, CREDS_A.apiPass));
  assert.equal(saved.ok, true);
  assert.equal(saved.persistence, 'memory');
  assert.match(Array.from(saved.problems).join(' '), /回滚|残留|不完整/);

  const local = createStorage();
  const session = createStorage();
  seedPair(local, CREDS_A);
  local.flags.remove = true;

  const store = loadStore(local, session);
  const report = plain(store.migrateLegacyCredentials());
  assert.equal(report.migrated, true);
  assert.equal(report.legacyRemoved, false);
  assert.match(Array.from(report.problems).join(' '), /无法删除|未能删除/);
  assert.equal(local.getItem(KEYS.apiKey), CREDS_A.apiKey);
});
