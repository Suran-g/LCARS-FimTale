import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SECURITY_FILE = path.join(ROOT, 'assets/novel-security.js');

function loadSecurity() {
  const context = vm.createContext({ URL, encodeURIComponent });
  const source = fs.existsSync(SECURITY_FILE) ? fs.readFileSync(SECURITY_FILE, 'utf8') : '';
  vm.runInContext(source, context, { filename: SECURITY_FILE });
  return context.NovelSecurity || {};
}

const security = loadSecurity();

function requireApi(name) {
  assert.equal(typeof security[name], 'function', `NovelSecurity.${name} must be a function`);
}

test('NovelSecurity exposes the three shared rendering interfaces', () => {
  requireApi('safeUrl');
  requireApi('sanitizeHtml');
  requireApi('redactSecrets');
});

test('safeUrl rejects control-character scheme obfuscation instead of normalising it', () => {
  requireApi('safeUrl');
  const dangerous = [
    'java\tscript:alert(1)',
    'java\nscript:alert(1)',
    'java\rscript:alert(1)',
    '\u0000javascript:alert(1)',
    '\u007fjavascript:alert(1)',
    'https://example.test/\u0001hidden'
  ];

  for (const value of dangerous) {
    assert.equal(security.safeUrl(value, {
      kind: 'link', base: 'https://reader.invalid/novel-reader.html'
    }), null, JSON.stringify(value));
  }
});

test('safeUrl rejects mixed-case active schemes, data, file and protocol-relative URLs', () => {
  requireApi('safeUrl');
  const dangerous = [
    'JaVaScRiPt:alert(1)',
    'DATA:text/html,hello',
    'file:///tmp/private',
    '//attacker.invalid/profile',
    'blob:https://reader.invalid/00000000-0000-0000-0000-000000000000'
  ];

  for (const kind of ['link', 'image']) {
    for (const value of dangerous) {
      assert.equal(security.safeUrl(value, {
        kind, base: 'https://reader.invalid/novel-reader.html'
      }), null, `${kind}: ${value}`);
    }
  }
});

test('safeUrl uses separate link and image protocol allowlists', () => {
  requireApi('safeUrl');
  const options = { kind: 'link', base: 'https://reader.invalid/novel-reader.html' };
  assert.equal(security.safeUrl('HTTP://example.invalid/chapter', options), 'http://example.invalid/chapter');
  assert.equal(security.safeUrl('HTTPS://example.invalid/chapter', options), 'https://example.invalid/chapter');
  assert.equal(security.safeUrl('mailto:reader@example.invalid', options), 'mailto:reader@example.invalid');
  assert.equal(security.safeUrl('http://example.invalid/cover.png', { ...options, kind: 'image' }), null);
  assert.equal(security.safeUrl('data:image/png;base64,AA==', { ...options, kind: 'image' }), null);
  assert.equal(
    security.safeUrl('https://example.invalid/cover.png', { ...options, kind: 'image' }),
    'https://example.invalid/cover.png'
  );
});

test('safeUrl resolves legal relative paths against the supplied base', () => {
  requireApi('safeUrl');
  const options = { kind: 'link', base: 'https://reader.invalid/library/novel-reader.html' };
  assert.equal(security.safeUrl('../chapters/chapter 2.html', options), 'https://reader.invalid/chapters/chapter%202.html');
  assert.equal(security.safeUrl('#paragraph-2', options), 'https://reader.invalid/library/novel-reader.html#paragraph-2');
  assert.equal(security.safeUrl('', options), null);
  assert.equal(security.safeUrl(null, options), null);
});

test('redactSecrets masks explicit credentials and their URL-encoded forms', () => {
  requireApi('redactSecrets');
  const credentials = { apiKey: '0123abcd', apiPass: 'pass word/+=' };
  const value = 'key=0123abcd pass=pass%20word%2F%2B%3D raw=pass word/+=';
  const result = security.redactSecrets(value, credentials);
  assert.equal(typeof result, 'string');
  assert.ok(!result.includes('0123abcd'));
  assert.ok(!result.includes('pass word/+='));
  assert.ok(!result.includes('pass%20word%2F%2B%3D'));
  assert.ok(result.includes('[redacted]'));
});

test('redactSecrets masks credential query parameters even without a credential object', () => {
  requireApi('redactSecrets');
  const result = security.redactSecrets(
    'GET https://reader.invalid/api?APIKey=abcdef12&APIPass=012345abcdef&ID=4'
  );
  assert.equal(result, 'GET https://reader.invalid/api?APIKey=[redacted]&APIPass=[redacted]&ID=4');
});

test('the public credential echo tool and duplicate legacy configuration form are removed', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'legacy/test-api.html')), false);

  const legacy = fs.readFileSync(path.join(ROOT, 'apikey-login.html'), 'utf8');
  assert.match(legacy, /<meta\s+http-equiv=["']refresh["']\s+content=["']0;\s*url=api-config\.html["']/i);
  assert.doesNotMatch(legacy, /<(?:input|form|script)\b/i);
  assert.doesNotMatch(legacy, /novel-api\.js|window\.open|APIKey|APIPass|apiKey|apiPass/i);
});
