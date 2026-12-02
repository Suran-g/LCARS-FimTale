/**
 * NovelProgress — local reading progress storage.
 *
 * The module is a classic script with no DOM dependency, so these tests run it
 * in a vm context with a synthetic localStorage. Every entry is invented.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PROGRESS_FILE = path.join(ROOT, 'assets/novel-progress.js');
const STORAGE_KEY = 'lcars_reading_progress_v1';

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

function loadProgress(storage) {
  const context = vm.createContext({
    window: { localStorage: storage },
    console
  });
  const source = fs.existsSync(PROGRESS_FILE) ? fs.readFileSync(PROGRESS_FILE, 'utf8') : '';
  vm.runInContext(source, context, { filename: PROGRESS_FILE });
  return (context.window && context.window.NovelProgress) || context.NovelProgress || {};
}

function plainEntry(entry) {
  return entry === null || entry === undefined ? entry : { ...entry };
}

function readRaw(storage) {
  const raw = storage.data.get(STORAGE_KEY);
  return raw === undefined ? null : JSON.parse(raw);
}

function requireFunction(progress, name) {
  assert.equal(typeof progress[name], 'function', `NovelProgress.${name} must be a function`);
}

test('NovelProgress exposes the documented interface, key and 50-entry limit', () => {
  const progress = loadProgress(createStorage());
  ['save', 'get', 'list', 'remove', 'clear'].forEach((name) => requireFunction(progress, name));
  assert.equal(progress.STORAGE_KEY, STORAGE_KEY);
  assert.equal(progress.LIMIT, 50);
});

test('save/get/list round-trip one validated entry', () => {
  const storage = createStorage();
  const progress = loadProgress(storage);

  const result = progress.save({
    mainId: 4,
    chapterId: 5,
    title: 'Fixture Chapter Two',
    scrollRatio: 0.42
  });
  assert.equal(result.ok, true);

  const entry = plainEntry(progress.get(4));
  assert.equal(String(entry.mainId), '4');
  assert.equal(String(entry.chapterId), '5');
  assert.equal(entry.title, 'Fixture Chapter Two');
  assert.equal(entry.scrollRatio, 0.42);
  assert.equal(typeof entry.updatedAt, 'number');

  // Numeric/string ids identify the same work.
  assert.equal(String(plainEntry(progress.get('4')).mainId), '4');
  assert.equal(progress.get(999), null);
  assert.equal(progress.list().length, 1);
});

test('saving the same work updates it and moves it to the newest position', () => {
  const storage = createStorage();
  const progress = loadProgress(storage);

  progress.save({ mainId: 4, chapterId: 4, title: 'Work', scrollRatio: 0.1 });
  progress.save({ mainId: 7, chapterId: 7, title: 'Other', scrollRatio: 0.2 });
  progress.save({ mainId: 4, chapterId: 5, title: 'Chapter Five', scrollRatio: 0.9 });

  const list = progress.list();
  assert.equal(list.length, 2);
  assert.equal(String(list[0].mainId), '4');
  assert.equal(String(list[0].chapterId), '5');
  assert.equal(list[0].scrollRatio, 0.9);
  assert.equal(String(list[1].mainId), '7');
});

test('schema validation rejects missing ids and non-finite ratios, clamps finite ratios', () => {
  const progress = loadProgress(createStorage());

  for (const bad of [
    { chapterId: 5, title: 'x', scrollRatio: 0.5 },
    { mainId: null, chapterId: 5, title: 'x', scrollRatio: 0.5 },
    { mainId: 4, title: 'x', scrollRatio: 0.5 },
    { mainId: 4, chapterId: 5, title: 'x', scrollRatio: Number.NaN },
    { mainId: 4, chapterId: 5, title: 'x', scrollRatio: Number.POSITIVE_INFINITY },
    { mainId: '   ', chapterId: 5, title: 'x', scrollRatio: 0.5 }
  ]) {
    const result = progress.save(bad);
    assert.equal(result.ok, false, JSON.stringify(bad));
    assert.equal(result.reason, 'invalid');
  }

  assert.equal(progress.list().length, 0);

  assert.equal(progress.save({ mainId: 1, chapterId: 1, title: 'low', scrollRatio: -3 }).ok, true);
  assert.equal(progress.get(1).scrollRatio, 0);
  assert.equal(progress.save({ mainId: 2, chapterId: 2, title: 'high', scrollRatio: 4 }).ok, true);
  assert.equal(progress.get(2).scrollRatio, 1);

  progress.save({ mainId: 3, chapterId: 3, title: 'T'.repeat(500), scrollRatio: 0.5 });
  assert.ok(progress.get(3).title.length <= 300);
});

test('corrupt JSON and corrupt entries are ignored without throwing', () => {
  const corrupt = createStorage({ [STORAGE_KEY]: '{not valid json' });
  const progress = loadProgress(corrupt);
  assert.deepEqual(Array.from(progress.list()), []);
  assert.equal(progress.get(5), null);

  const mixed = createStorage({
    [STORAGE_KEY]: JSON.stringify({
      version: 1,
      entries: [
        { mainId: '9', chapterId: '9', title: 'Valid A', scrollRatio: 0.5, updatedAt: 20 },
        { mainId: null, chapterId: '9', title: 'No id', scrollRatio: 0.5, updatedAt: 30 },
        { mainId: '10', chapterId: '10', title: 'Bad ratio', scrollRatio: 'nan', updatedAt: 31 },
        { mainId: '11', chapterId: '11', title: 'Valid B', scrollRatio: 1, updatedAt: 10 }
      ]
    })
  });
  const mixedProgress = loadProgress(mixed);
  assert.deepEqual(Array.from(mixedProgress.list(), (entry) => entry.title), ['Valid A', 'Valid B']);

  const bareArray = createStorage({
    [STORAGE_KEY]: JSON.stringify([
      { mainId: '12', chapterId: '12', title: 'Bare', scrollRatio: 0.25, updatedAt: 5 }
    ])
  });
  assert.equal(loadProgress(bareArray).list().length, 1);
});

test('keeps at most 50 entries and evicts the oldest', () => {
  const storage = createStorage();
  const progress = loadProgress(storage);

  for (let id = 1; id <= 55; id += 1) {
    const result = progress.save({
      mainId: id,
      chapterId: id,
      title: 'Work ' + id,
      scrollRatio: id / 100
    });
    assert.equal(result.ok, true);
  }

  const list = progress.list();
  assert.equal(list.length, 50);
  assert.equal(String(list[0].mainId), '55');
  assert.equal(String(list[49].mainId), '6');
  assert.equal(progress.get(1), null);
  assert.equal(progress.get(5), null);
  assert.ok(progress.get(6));
  assert.equal(readRaw(storage).entries.length, 50);
});

test('remove clears one work and clear removes every work', () => {
  const storage = createStorage();
  const progress = loadProgress(storage);
  progress.save({ mainId: 4, chapterId: 4, title: 'A', scrollRatio: 0.1 });
  progress.save({ mainId: 7, chapterId: 7, title: 'B', scrollRatio: 0.2 });

  assert.equal(progress.remove(4), true);
  assert.equal(progress.get(5), null);
  assert.equal(progress.list().length, 1);
  assert.equal(progress.remove(999), false);

  assert.equal(progress.clear(), true);
  assert.deepEqual(Array.from(progress.list()), []);
  assert.equal(storage.data.has(STORAGE_KEY), false);
});

test('storage write refusal is reported and never throws', () => {
  const storage = createStorage();
  storage.flags.set = true;
  const progress = loadProgress(storage);

  const result = progress.save({ mainId: 4, chapterId: 4, title: 'A', scrollRatio: 0.1 });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'storage');
  assert.equal(progress.list().length, 0);
  assert.equal(progress.get(5), null);
  assert.equal(progress.getStorageIssue(), 'write');
});

test('storage read refusal degrades to empty results', () => {
  const storage = createStorage({ [STORAGE_KEY]: '[]' });
  storage.flags.get = true;
  const progress = loadProgress(storage);

  assert.deepEqual(Array.from(progress.list()), []);
  assert.equal(progress.get(5), null);
  assert.equal(progress.getStorageIssue(), 'read');
  const result = progress.save({ mainId: 4, chapterId: 4, title: 'A', scrollRatio: 0.1 });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'storage');
});

test('stored entries never contain credentials or unknown fields', () => {
  const storage = createStorage();
  const progress = loadProgress(storage);
  progress.save({
    mainId: 4,
    chapterId: 4,
    title: 'A',
    scrollRatio: 0.5,
    apiKey: 'should-not-be-stored',
    apiPass: 'should-not-be-stored'
  });
  const raw = storage.data.get(STORAGE_KEY);
  assert.equal(raw.includes('should-not-be-stored'), false);
  assert.equal(raw.includes('apiKey'), false);
  assert.equal(raw.includes('apiPass'), false);
});
