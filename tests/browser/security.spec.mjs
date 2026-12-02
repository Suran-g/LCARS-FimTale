import { test, expect } from '@playwright/test';
import { installApiMock } from '../helpers/api-mock.mjs';
import { novelWork4, FIXTURE_CREDENTIALS } from '../fixtures/api.mjs';

const ACTIVE_PAGES = [
  'index.html',
  'classic-standard.html',
  'novel-reader.html',
  'api-config.html',
  'about.html',
  'apikey-login.html'
];

// Task 3 default: credentials live in sessionStorage, not localStorage.
async function seedCredentials(page) {
  await page.addInitScript((credentials) => {
    sessionStorage.setItem('lcars_novel_api_key', credentials.apiKey);
    sessionStorage.setItem('lcars_novel_api_pass', credentials.apiPass);
  }, FIXTURE_CREDENTIALS);
}

function hostileNovel(overrides = {}) {
  const fixture = JSON.parse(JSON.stringify(novelWork4));
  return {
    ...fixture,
    ...overrides,
    TopicInfo: { ...fixture.TopicInfo, ...(overrides.TopicInfo || {}) },
    AuthorInfo: { ...fixture.AuthorInfo, ...(overrides.AuthorInfo || {}) }
  };
}

test('sanitizeHtml preserves expected prose formatting', async ({ page }) => {
  await page.goto('/novel-reader.html');
  const html = await page.evaluate(() => {
    const host = document.createElement('div');
    host.appendChild(window.NovelSecurity.sanitizeHtml(
      '<p>First <strong>bold</strong> <em>italic</em><br>next</p>' +
      '<blockquote><p>Quote</p></blockquote><ul><li>One</li><li>Two</li></ul>'
    ));
    return host.innerHTML;
  });

  expect(html).toBe(
    '<p>First <strong>bold</strong> <em>italic</em><br>next</p>' +
    '<blockquote><p>Quote</p></blockquote><ul><li>One</li><li>Two</li></ul>'
  );
});

test('sanitizeHtml unwraps script/style/iframe as inert text and removes event attributes', async ({ page }) => {
  await page.goto('/novel-reader.html');
  const result = await page.evaluate(() => {
    const host = document.createElement('div');
    host.appendChild(window.NovelSecurity.sanitizeHtml(
      '<p onclick="window.__eventRan = true" onmouseover="window.__eventRan = true">before' +
      '<script>window.__scriptRan = true;</script>' +
      '<style>body { display: none; }</style>' +
      '<iframe src="https://attacker.invalid">frame fallback</iframe>after</p>'
    ));
    document.body.appendChild(host);
    const snapshot = {
      html: host.innerHTML,
      text: host.textContent,
      forbidden: host.querySelectorAll('script, style, iframe').length,
      eventAttributes: Array.from(host.querySelectorAll('*')).flatMap((node) =>
        Array.from(node.attributes).filter((attribute) => /^on/i.test(attribute.name)).map((attribute) => attribute.name)
      )
    };
    host.remove();
    return snapshot;
  });

  expect(result.forbidden).toBe(0);
  expect(result.eventAttributes).toEqual([]);
  expect(result.text).toBe('beforewindow.__scriptRan = true;body { display: none; }frame fallbackafter');
  expect(await page.evaluate(() => window.__scriptRan)).toBeUndefined();
  expect(await page.evaluate(() => window.__eventRan)).toBeUndefined();
});

test('sanitizeHtml emits no clickable attribute for obfuscated or disallowed link schemes', async ({ page }) => {
  await page.goto('/novel-reader.html');
  const result = await page.evaluate(() => {
    const values = [
      'java\tscript:alert(1)', 'java\nscript:alert(1)', 'java\rscript:alert(1)',
      'JaVaScRiPt:alert(1)', 'data:text/html,hello', 'file:///tmp/private',
      '//attacker.invalid/profile'
    ];
    const host = document.createElement('div');
    host.appendChild(window.NovelSecurity.sanitizeHtml(values.map((value) =>
      `<a href="${value.replace(/\t/g, '&#9;').replace(/\n/g, '&#10;').replace(/\r/g, '&#13;')}">link</a>`
    ).join('') + '<a href="../chapter 2.html" title="Next">safe</a><a href="mailto:reader@example.invalid">mail</a>'));
    return Array.from(host.querySelectorAll('a')).map((anchor) => ({
      hrefAttribute: anchor.getAttribute('href'),
      target: anchor.getAttribute('target'),
      rel: anchor.getAttribute('rel'),
      title: anchor.getAttribute('title')
    }));
  });

  expect(result.slice(0, 7).every((anchor) => anchor.hrefAttribute === null)).toBe(true);
  expect(result[7].hrefAttribute).toBe(new URL('../chapter 2.html', page.url()).href);
  expect(result[7]).toMatchObject({ target: '_blank', rel: 'noopener noreferrer nofollow', title: 'Next' });
  expect(result[8].hrefAttribute).toBe('mailto:reader@example.invalid');
});

test('sanitizeHtml permits only HTTPS images and adds safe loading/referrer attributes', async ({ page }) => {
  await page.goto('/novel-reader.html');
  const result = await page.evaluate(() => {
    const host = document.createElement('div');
    host.appendChild(window.NovelSecurity.sanitizeHtml(
      '<img src="https://images.invalid/safe.png" alt="safe" width="640" onerror="window.__imageError = true">' +
      '<img src="http://images.invalid/insecure.png" alt="http">' +
      '<img src="data:image/png;base64,AA==" alt="data">' +
      '<img src="file:///tmp/private.png" alt="file">' +
      '<img src="//images.invalid/protocol-relative.png" alt="relative-protocol">'
    ));
    return Array.from(host.querySelectorAll('img')).map((image) => ({
      alt: image.getAttribute('alt'),
      src: image.getAttribute('src'),
      loading: image.getAttribute('loading'),
      referrerPolicy: image.getAttribute('referrerpolicy'),
      onerror: image.getAttribute('onerror'),
      width: image.getAttribute('width')
    }));
  });

  expect(result[0]).toEqual({
    alt: 'safe', src: 'https://images.invalid/safe.png', loading: 'lazy',
    referrerPolicy: 'no-referrer', onerror: null, width: '640'
  });
  expect(result.slice(1).every((image) => image.src === null)).toBe(true);
  expect(result.slice(1).every((image) => image.loading === 'lazy' && image.referrerPolicy === 'no-referrer')).toBe(true);
});

test('reader drops unsafe cover and author-homepage URLs but keeps safe ones', async ({ page }) => {
  await seedCredentials(page);
  await installApiMock(page, {
    '/t/4': hostileNovel({
      TopicInfo: { Background: 'java\nscript:window.__coverRan = true' },
      AuthorInfo: { UserHomepage: '//attacker.invalid/profile' }
    })
  });
  await page.goto('/novel-reader.html?id=4');
  await expect(page.locator('#novel-title')).toHaveText('Fixture Work');
  await expect(page.locator('#novel-meta a')).toHaveCount(0);
  const author = page.locator('#extra-info-section .extra-section').filter({ hasText: '作者 / Author' });
  await expect(author.locator('a')).toHaveCount(0);

  await page.evaluate(() => localStorage.clear());
  const safePage = await page.context().newPage();
  await seedCredentials(safePage);
  await installApiMock(safePage);
  await safePage.goto('/novel-reader.html?id=4');
  await expect(safePage.locator('#novel-meta a')).toHaveAttribute('href', 'https://example.com/fixture-cover.png');
  const safeAuthor = safePage.locator('#extra-info-section .extra-section').filter({ hasText: '作者 / Author' });
  await expect(safeAuthor.locator('a')).toHaveAttribute('href', 'https://example.com/fixture-author');
  await safePage.close();
});

test('reader routes remote introduction and author biography HTML through the shared sanitizer', async ({ page }) => {
  await seedCredentials(page);
  await installApiMock(page, {
    '/t/4': hostileNovel({
      TopicInfo: { Intro: '<strong>Safe intro</strong><script>window.__introRan = true;</script>' },
      AuthorInfo: { UserIntro: '<em>Safe biography</em><iframe>bio fallback</iframe>' }
    })
  });
  await page.goto('/novel-reader.html?id=4');
  const introduction = page.locator('#extra-info-section .extra-section').filter({ hasText: '简介 / Introduction' });
  const author = page.locator('#extra-info-section .extra-section').filter({ hasText: '作者 / Author' });
  await expect(introduction.locator('strong')).toHaveText('Safe intro');
  await expect(introduction.locator('script')).toHaveCount(0);
  await expect(author.locator('em')).toHaveText('Safe biography');
  await expect(author.locator('iframe')).toHaveCount(0);
  expect(await page.evaluate(() => window.__introRan)).toBeUndefined();
});

test('reader logs and visible API errors are redacted', async ({ page }) => {
  const consoleMessages = [];
  page.on('console', (message) => consoleMessages.push(message.text()));
  await seedCredentials(page);
  await installApiMock(page, {
    '/t/4': {
      status: 400,
      body: {
        ErrorCode: 400,
        ErrorMessage: `Synthetic failure ${FIXTURE_CREDENTIALS.apiKey} ${FIXTURE_CREDENTIALS.apiPass}`
      }
    }
  });
  await page.goto('/novel-reader.html?id=4');
  await expect(page.locator('#novel-body .novel-state-error')).toContainText('[redacted]');
  const visible = await page.locator('body').textContent();
  expect(visible).not.toContain(FIXTURE_CREDENTIALS.apiKey);
  expect(visible).not.toContain(FIXTURE_CREDENTIALS.apiPass);
  expect(consoleMessages.join('\n')).not.toContain(FIXTURE_CREDENTIALS.apiKey);
  expect(consoleMessages.join('\n')).not.toContain(FIXTURE_CREDENTIALS.apiPass);
  expect(consoleMessages.join('\n')).toContain('[redacted]');
});

test('active artifacts have strict script/connect CSP and static attribution', async ({ request }) => {
  for (const file of ACTIVE_PAGES) {
    const response = await request.get('/' + file);
    expect(response.ok(), file).toBeTruthy();
    const html = await response.text();
    const cspMatch = html.match(/<meta\s+http-equiv=["']Content-Security-Policy["']\s+content=(["'])(.*?)\1\s*\/?>/i);
    expect(cspMatch, `${file} CSP`).not.toBeNull();
    const csp = cspMatch[2];
    expect(csp).toContain("default-src 'self'");
    expect(csp).toMatch(/(?:^|;)\s*script-src 'self'\s*(?:;|$)/);
    expect(csp).toContain("connect-src 'self' https://fimtale.com");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/);
    expect(html).toMatch(/<meta\s+name=["']referrer["']\s+content=["']no-referrer["']/i);
    expect(html).toContain('with modifications.');
    expect(html).toMatch(/<footer\b/i);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).not.toMatch(/<script(?![^>]*\bsrc\s*=)[^>]*>/i);
  }
});

test('Chromium enforces the active page CSP without violations', async ({ page }) => {
  const violations = [];
  page.on('console', (message) => {
    if (/Content Security Policy|Refused to (?:load|execute|apply)/i.test(message.text())) {
      violations.push(message.text());
    }
  });

  for (const file of ['classic-standard.html', 'novel-reader.html?id=4', 'api-config.html', 'about.html']) {
    await page.goto('/' + file);
    await page.waitForTimeout(100);
    expect(await page.evaluate(() => document.querySelector('meta[http-equiv="Content-Security-Policy"]') !== null)).toBe(true);
  }
  expect(violations).toEqual([]);
});

test('apikey-login is only a static compatibility redirect', async ({ page, request }) => {
  const html = await (await request.get('/apikey-login.html')).text();
  expect(html).not.toMatch(/<(?:input|form|script)\b/i);
  expect(html).not.toContain('assets/novel-api.js');
  const api = await installApiMock(page);
  await page.goto('/apikey-login.html');
  await page.waitForURL('**/api-config.html');
  await expect(page.locator('#apiKey')).toBeVisible();
  expect(api.calls).toHaveLength(0);
});

test('configuration connection errors redact credentials from dialogs', async ({ page }) => {
  const dialogs = [];
  page.on('dialog', async (dialog) => {
    dialogs.push(dialog.message());
    await dialog.dismiss();
  });
  await seedCredentials(page);
  await installApiMock(page, {
    '/t/4': {
      status: 403,
      body: {
        ErrorCode: 403,
        ErrorMessage: `Synthetic denied ${FIXTURE_CREDENTIALS.apiKey} ${FIXTURE_CREDENTIALS.apiPass}`
      }
    }
  });
  await page.goto('/api-config.html');
  await page.locator('.test-btn').click();
  // Task 3 unifies failure text under the five-state machine.
  await expect(page.locator('#connectionStatus')).toHaveText('验证失败');
  expect(dialogs).toHaveLength(1);
  expect(dialogs[0]).toContain('[redacted]');
  expect(dialogs[0]).not.toContain(FIXTURE_CREDENTIALS.apiKey);
  expect(dialogs[0]).not.toContain(FIXTURE_CREDENTIALS.apiPass);
});

test('failure identifier UI and console diagnostics are fully redacted', async ({ page }) => {
  const consoleMessages = [];
  page.on('console', (message) => consoleMessages.push(message.text()));
  await seedCredentials(page);

  const malformedId = '4-' + FIXTURE_CREDENTIALS.apiKey + '-' + FIXTURE_CREDENTIALS.apiPass;
  await installApiMock(page, {
    ['/t/' + malformedId]: {
      status: 403,
      body: { ErrorCode: 403, ErrorMessage: 'Synthetic denied' }
    }
  });

  await page.goto('/novel-reader.html?id=' + encodeURIComponent(malformedId));

  // Task 7 no longer renders the raw failure id in the title at all; it shows
  // an honest error title, while the diagnostic readout and console keep the
  // redacted identifier.
  await expect(page.locator('#novel-title')).toHaveText('无法加载作品');
  await expect(page.locator('#novel-title')).not.toContainText(FIXTURE_CREDENTIALS.apiKey);
  await expect(page.locator('#novel-body')).not.toContainText(FIXTURE_CREDENTIALS.apiKey);
  await expect(page.locator('#novel-body')).not.toContainText(FIXTURE_CREDENTIALS.apiPass);
  await expect(page.locator('#dc-chap')).toContainText('[redacted]');
  await expect.poll(() => consoleMessages.join('\n')).toContain('Failed to load novel');
  expect(consoleMessages.join('\n')).toContain('[redacted]');

  const visible = await page.locator('body').innerText();
  const diagnostics = visible + '\n' + consoleMessages.join('\n');
  expect(diagnostics).not.toContain(FIXTURE_CREDENTIALS.apiKey);
  expect(diagnostics).not.toContain(FIXTURE_CREDENTIALS.apiPass);
});
