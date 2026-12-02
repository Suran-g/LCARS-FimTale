import { test, expect } from '@playwright/test';
import { installApiMock } from '../helpers/api-mock.mjs';
import { apiFixtures, FIXTURE_CREDENTIALS } from '../fixtures/api.mjs';

const STORAGE_KEYS = {
  apiKey: 'lcars_novel_api_key',
  apiPass: 'lcars_novel_api_pass',
  endpoint: 'lcars_novel_api_endpoint'
};

/**
 * Seed credentials before the page's own scripts run.
 *
 * Task 3 changed the default store from localStorage to sessionStorage, so the
 * baseline seeds the new session-only location. Legacy-local migration has its
 * own regression coverage in config.spec.mjs. Values are synthetic fixtures,
 * never real FimTale keys.
 */
async function seedCredentials(page, credentials = FIXTURE_CREDENTIALS) {
  await page.addInitScript((creds) => {
    sessionStorage.setItem('lcars_novel_api_key', creds.apiKey);
    sessionStorage.setItem('lcars_novel_api_pass', creds.apiPass);
  }, credentials);
}

function collectDialogs(page) {
  const messages = [];
  page.on('dialog', async (dialog) => {
    messages.push(dialog.message());
    await dialog.dismiss();
  });
  return messages;
}

test.describe('characterization baseline', () => {
  test('index.html redirects to classic-standard.html without an API request', async ({ page }) => {
    const api = await installApiMock(page);

    await page.goto('/index.html');
    await page.waitForURL('**/classic-standard.html');
    await expect(page).toHaveURL(/classic-standard\.html$/);

    expect(api.calls).toHaveLength(0);
  });

  test('classic-standard home shows the unconfigured status without an API request', async ({ page }) => {
    const api = await installApiMock(page);

    await page.goto('/classic-standard.html');

    // Task 3 replaced the contradictory 访客/已登录/离线 labels with the
    // unified unconfigured/saved/validating/verified/failed state.
    await expect(page.locator('#api-status')).toHaveText('API 状态: 未配置');
    await expect(page.locator('#user-status')).toHaveText('认证: 未配置');
    await expect(page.locator('#connection-status')).toHaveText('验证: 未验证');

    expect(api.calls).toHaveLength(0);
  });

  test('reader without credentials shows one honest configuration state and sends zero FimTale requests', async ({ page }) => {
    const api = await installApiMock(page);

    await page.goto('/novel-reader.html?id=4');

    await expect(page.locator('#novel-display')).toBeVisible();
    await expect(page.locator('#novel-body .novel-state-no-credentials')).toBeVisible();
    await expect(page.locator('#novel-body')).toContainText('API 配置页');
    // Task 7 removed the production "Mock Data" marker: non-API content is
    // never labelled as API data and no placeholder novel is fabricated.
    await expect(page.locator('#source-indicator')).toBeHidden();
    await expect(page.locator('#novel-display')).not.toContainText('Mock Data');
    await expect(page.locator('#novel-display')).not.toContainText('示例数据');
    await expect(page.locator('#api-status-text')).toHaveText('API: Unconfigured');

    expect(api.calls).toHaveLength(0);
  });

  test('reader home without credentials shows one CTA instead of repeating a list error', async ({ page }) => {
    const api = await installApiMock(page);

    await page.goto('/novel-reader.html');

    await expect(page.locator('#default-section')).toBeVisible();
    await expect(page.locator('#default-section .novel-state-no-credentials')).toHaveCount(1);
    await expect(page.locator('#default-state')).toContainText('API 配置页');
    await expect(page.locator('#default-hot-list .novel-state')).toHaveCount(0);
    await expect(page.locator('#default-latest-list .novel-state')).toHaveCount(0);

    expect(api.calls).toHaveLength(0);
  });

  test('home view renders editor picks, announcements, hot and latest from fixtures', async ({ page }) => {
    await seedCredentials(page);
    const api = await installApiMock(page);

    await page.goto('/novel-reader.html');

    await expect(page.locator('#default-section')).toBeVisible();
    await expect(page.locator('#default-recommend-section')).toBeVisible();
    await expect(page.locator('#default-recommend-list .recommend-card')).toHaveCount(2);
    await expect(page.locator('#default-announce-list li')).toHaveCount(2);
    await expect(page.locator('#default-hot-list .hot-item')).toHaveCount(3);
    await expect(page.locator('#default-latest-list .novel-list-item')).toHaveCount(2);

    await expect.poll(() => api.calls.length).toBe(1);
    expect(api.calls[0]).toMatchObject({ method: 'POST', path: '/', hasCredentials: true });
    expect(api.calls[0].body.APIKey).toBe('[redacted]');
    expect(api.calls[0].query.APIKey).toBeUndefined();
  });

  test('chapter deep link ?id=4 renders the fixture work, safe body and chapter navigation', async ({ page }) => {
    await seedCredentials(page);
    const api = await installApiMock(page);

    await page.goto('/novel-reader.html?id=4');

    await expect(page.locator('#novel-title')).toHaveText('Fixture Work');
    await expect(page.locator('#author-name')).toHaveText('by Fixture Author');
    await expect(page.locator('#novel-words')).toHaveText('1234');
    await expect(page.locator('#novel-views')).toHaveText('5678');
    await expect(page.locator('#novel-chapters')).toHaveText('2');

    await expect(page.locator('#novel-body')).toContainText('First fixture paragraph.');
    await expect(page.locator('#novel-body')).toContainText('Second fixture paragraph.');
    await expect(page.locator('#novel-body script')).toHaveCount(0);
    expect(await page.evaluate(() => window.__fixtureScriptRan)).toBeUndefined();

    await expect(page.locator('#novel-tags .tag')).toHaveCount(7);
    await expect(page.locator('#extra-info-section .extra-section')).toHaveCount(5);
    await expect(page.locator('#extra-info-section')).toContainText('Table of Contents (2)');
    await expect(page.locator('#extra-info-section')).toContainText('Fixture Author');

    await expect(page.locator('#prev-btn')).toBeDisabled();
    await expect(page.locator('#prev-btn')).toContainText('已是第一章');
    await expect(page.locator('#next-btn')).toBeEnabled();
    await expect(page.locator('#next-btn')).toContainText('Fixture Chapter Two');

    await expect.poll(() => api.calls.length).toBe(1);
    expect(api.calls[0]).toMatchObject({ method: 'GET', path: '/t/4', hasCredentials: true });
    expect(api.calls[0].query.APIKey).toBe('[redacted]');
    expect(api.calls[0].body.APIKey).toBeUndefined();
  });

  test('Next loads the next chapter fixture from the table of contents', async ({ page }) => {
    await seedCredentials(page);
    const api = await installApiMock(page);

    await page.goto('/novel-reader.html?id=4');
    await expect(page.locator('#novel-title')).toHaveText('Fixture Work');

    await page.locator('#next-btn').click();

    await expect(page.locator('#novel-title')).toHaveText('Fixture Chapter Two');
    await expect(page.locator('#novel-body')).toContainText('Second fixture chapter body.');
    await expect(page.locator('#next-btn')).toBeDisabled();
    await expect(page.locator('#next-btn')).toContainText('已是最后一章');
    await expect(page.locator('#prev-btn')).toBeEnabled();
    await expect(page.locator('#prev-btn')).toContainText('Fixture Chapter One');

    await expect.poll(() => api.calls.length).toBe(2);
    expect(api.calls.map((call) => call.path)).toEqual(['/t/4', '/t/5']);
  });

  test('search with Enter sends q to /topics and renders fixture results', async ({ page }) => {
    await seedCredentials(page);
    const api = await installApiMock(page);

    await page.goto('/novel-reader.html');
    await page.locator('[data-reader-action="search-page"]').click();
    await expect(page.locator('#search-section')).toBeVisible();

    await page.locator('#search-input').fill('dragon');
    await page.locator('#search-input').press('Enter');

    await expect(page.locator('#search-results .novel-topic-card')).toHaveCount(2);
    await expect(page.locator('#search-results')).toContainText('Fixture Search Result A');
    await expect(page.locator('#search-summary')).toContainText('第 1 / 2 页');
    await expect(page.locator('#search-summary')).toContainText('本页 2 项');

    await expect.poll(() => api.calls.filter((call) => call.path === '/topics').length).toBe(1);
    const searchCall = api.calls.find((call) => call.path === '/topics');
    expect(searchCall).toMatchObject({ method: 'GET', path: '/topics', hasCredentials: true });
    expect(searchCall.query.q).toBe('dragon');
    expect(searchCall.query.page).toBe('1');
    expect(searchCall.query.APIKey).toBe('[redacted]');
    expect(searchCall.query.keyword).toBeUndefined();
    expect(searchCall.query.sort).toBeUndefined();
    expect(searchCall.query.order).toBeUndefined();
    expect(searchCall.query.limit).toBeUndefined();
    expect(searchCall.body).toEqual({}, 'verified /topics reads must not carry a POST body');

    const serializedCalls = JSON.stringify(api.calls);
    expect(serializedCalls).not.toContain(FIXTURE_CREDENTIALS.apiKey);
    expect(serializedCalls).not.toContain(FIXTURE_CREDENTIALS.apiPass);
  });

  test('search button runs the same search path as Enter', async ({ page }) => {
    await seedCredentials(page);
    const api = await installApiMock(page);

    await page.goto('/novel-reader.html');
    await page.locator('[data-reader-action="search-page"]').click();
    await page.locator('#search-input').fill('dragon');
    await page.locator('#search-section .search-btn').click();

    await expect(page.locator('#search-results .novel-topic-card')).toHaveCount(2);
    await expect.poll(() => api.calls.filter((call) => call.path === '/topics').length).toBe(1);
    const searchCall = api.calls.find((call) => call.path === '/topics');
    expect(searchCall.path).toBe('/topics');
  });

  test('search without credentials shows configuration guidance and sends no request', async ({ page }) => {
    const api = await installApiMock(page);

    await page.goto('/novel-reader.html');
    await page.locator('[data-reader-action="search-page"]').click();
    await page.locator('#search-input').fill('dragon');
    await page.locator('#search-input').press('Enter');

    await expect(page.locator('#search-results')).toContainText('请先在 API 配置页填写 API 凭据后再搜索');

    expect(api.calls).toHaveLength(0);
  });

  test('api-config loads stored credentials into the form without contacting FimTale', async ({ page }) => {
    await seedCredentials(page);
    const api = await installApiMock(page);

    await page.goto('/api-config.html');

    await expect(page.locator('#apiKey')).toHaveValue(FIXTURE_CREDENTIALS.apiKey);
    // Task 3 policy: a saved APIPass is never refilled into the password input.
    await expect(page.locator('#apiPass')).toHaveValue('');
    await expect(page.locator('#currentKey')).toHaveText('已配置');
    await expect(page.locator('#currentPass')).toHaveText('已保存');
    // A stored key is 'saved', not verified, and the endpoint is fixed UI text.
    await expect(page.locator('#connectionStatus')).toHaveText('已保存（未验证）');
    await expect(page.locator('#storageState')).toHaveText('仅本标签页会话');
    await expect(page.locator('#fixedEndpoint')).toHaveText('https://fimtale.com/api/v1');
    await expect(page.locator('#apiEndpoint')).toHaveCount(0);

    expect(api.calls).toHaveLength(0);
  });

  // Task 3 intentionally reverses the old "always localStorage" default:
  // a save without the explicit remember opt-in goes to sessionStorage only.
  test('api-config save stores the credentials in sessionStorage without contacting FimTale', async ({ page }) => {
    const api = await installApiMock(page);
    const dialogs = collectDialogs(page);

    await page.goto('/api-config.html');
    await page.locator('#apiKey').fill(FIXTURE_CREDENTIALS.apiKey);
    await page.locator('#apiPass').fill(FIXTURE_CREDENTIALS.apiPass);
    await page.locator('.submit-btn').click();

    await expect.poll(() => dialogs.length).toBe(1);
    expect(dialogs[0]).toContain('仅当前标签页会话');
    await expect(page.locator('#currentKey')).toHaveText('已配置');
    await expect(page.locator('#currentPass')).toHaveText('已保存');
    await expect(page.locator('#connectionStatus')).toHaveText('已保存（未验证）');
    await expect(page.locator('#storageState')).toHaveText('仅本标签页会话');

    const stored = await page.evaluate((keys) => ({
      sessionKey: sessionStorage.getItem(keys.apiKey),
      sessionPass: sessionStorage.getItem(keys.apiPass),
      localKey: localStorage.getItem(keys.apiKey),
      localPass: localStorage.getItem(keys.apiPass)
    }), STORAGE_KEYS);
    expect(stored).toEqual({
      sessionKey: FIXTURE_CREDENTIALS.apiKey,
      sessionPass: FIXTURE_CREDENTIALS.apiPass,
      localKey: null,
      localPass: null
    });

    expect(api.calls).toHaveLength(0);
  });

  test('api-config clear removes stored credentials without contacting FimTale', async ({ page }) => {
    await seedCredentials(page);
    const api = await installApiMock(page);
    const dialogs = collectDialogs(page);

    await page.goto('/api-config.html');
    await expect(page.locator('#currentKey')).toHaveText('已配置');

    await page.locator('nav button', { hasText: 'CLEAR' }).click();

    await expect.poll(() => dialogs.length).toBe(1);
    expect(dialogs[0]).toContain('API 配置已清除');
    await expect(page.locator('#currentKey')).toHaveText('未配置');
    await expect(page.locator('#currentPass')).toHaveText('未配置');
    await expect(page.locator('#connectionStatus')).toHaveText('未配置');
    await expect(page.locator('#storageState')).toHaveText('未保存');

    const stored = await page.evaluate((keys) => ({
      sessionKey: sessionStorage.getItem(keys.apiKey),
      sessionPass: sessionStorage.getItem(keys.apiPass),
      localKey: localStorage.getItem(keys.apiKey),
      localPass: localStorage.getItem(keys.apiPass),
      endpoint: localStorage.getItem(keys.endpoint)
    }), STORAGE_KEYS);
    expect(stored).toEqual({
      sessionKey: null, sessionPass: null, localKey: null, localPass: null, endpoint: null
    });

    expect(api.calls).toHaveLength(0);
  });

  test('api-config connection test uses the fixture and does not expose credentials', async ({ page }) => {
    await seedCredentials(page);
    const api = await installApiMock(page);
    const dialogs = collectDialogs(page);

    await page.goto('/api-config.html');
    await page.locator('.test-btn').click();

    await expect(page.locator('#connectionStatus')).toHaveText('已验证');
    await expect.poll(() => dialogs.length).toBe(1);
    expect(dialogs[0]).toContain('API 连接测试成功');
    expect(dialogs[0]).toContain('Fixture Work');

    await expect.poll(() => api.calls.length).toBe(1);
    expect(api.calls[0]).toMatchObject({ method: 'GET', path: '/t/4', hasCredentials: true });
    expect(api.calls[0].query.APIKey).toBe('[redacted]');
    expect(api.calls[0].body.APIKey).toBeUndefined();
    expect(dialogs[0]).toContain('GET /t/4');

    const serializedCalls = JSON.stringify(api.calls);
    expect(serializedCalls).not.toContain(FIXTURE_CREDENTIALS.apiKey);
    expect(serializedCalls).not.toContain(FIXTURE_CREDENTIALS.apiPass);
  });

  test('fixtures used by this baseline stay synthetic', () => {
    const serialized = JSON.stringify(apiFixtures);
    expect(serialized).not.toContain(FIXTURE_CREDENTIALS.apiKey);
    expect(serialized).not.toContain(FIXTURE_CREDENTIALS.apiPass);
    expect(serialized).toContain('Fixture Work');
  });
});

test.describe('external scripts and data-action binding', () => {
  const ACTIVE_PAGES = [
    'index.html',
    'classic-standard.html',
    'novel-reader.html',
    'api-config.html',
    'about.html'
  ];

  test('active pages contain no inline onclick handlers or inline script blocks', async ({ request }) => {
    for (const file of ACTIVE_PAGES) {
      const response = await request.get('/' + file);
      expect(response.ok(), `${file} should be served`).toBeTruthy();
      const html = await response.text();

      expect(html, `${file} must not use inline onclick`).not.toMatch(/\sonclick\s*=/i);
      expect(html, `${file} must not use inline onkeydown`).not.toMatch(/\sonkeydown\s*=/i);
      expect(html, `${file} must not carry an inline script block`)
        .not.toMatch(/<script(?![^>]*\bsrc\s*=)[^>]*>/i);
    }
  });

  test('active pages load their external page entry modules', async ({ request }) => {
    const expectations = {
      'classic-standard.html': 'assets/page-home.js',
      'novel-reader.html': 'assets/novel-reader.js',
      'api-config.html': 'assets/page-api-config.js',
      'about.html': 'assets/lcars-ui.js'
    };

    for (const [file, asset] of Object.entries(expectations)) {
      const html = await (await request.get('/' + file)).text();
      expect(html, `${file} should load ${asset}`).toContain(asset);
    }

    const indexHtml = await (await request.get('/index.html')).text();
    expect(indexHtml).not.toContain('<script');
  });

  test('LCARSUI.bindActions handles data-href and data-action="top"', async ({ page }) => {
    await page.goto('/about.html');

    expect(await page.evaluate(() => typeof window.LCARSUI?.bindActions)).toBe('function');

    await page.evaluate(() => {
      window.__fixtureScrollCalls = 0;
      window.scrollTo = () => { window.__fixtureScrollCalls += 1; };

      const host = document.createElement('div');
      host.innerHTML =
        '<button id="fixture-href" data-href="#fixture-anchor">go</button>' +
        '<button id="fixture-top" data-action="top">top</button>';
      document.body.appendChild(host);
      window.LCARSUI.bindActions(host);
    });

    await page.evaluate(() => document.getElementById('fixture-href').click());
    await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#fixture-anchor');

    await page.evaluate(() => document.getElementById('fixture-top').click());
    expect(await page.evaluate(() => window.__fixtureScrollCalls)).toBeGreaterThan(0);
  });

  test('classic-standard navigation follows data-href to the reader', async ({ page }) => {
    await page.goto('/classic-standard.html');

    await page.locator('nav button', { hasText: 'READER' }).click();

    await page.waitForURL('**/novel-reader.html');
    await expect(page).toHaveURL(/novel-reader\.html$/);
  });

  test('data-sound home CTA plays its sound and navigates to About', async ({ page }) => {
    await page.addInitScript(() => {
      if (!sessionStorage.getItem('__fixturePlayedAudio')) {
        sessionStorage.setItem('__fixturePlayedAudio', '[]');
      }
      HTMLMediaElement.prototype.play = function () {
        const played = JSON.parse(sessionStorage.getItem('__fixturePlayedAudio') || '[]');
        played.push(this.id);
        sessionStorage.setItem('__fixturePlayedAudio', JSON.stringify(played));
        return Promise.resolve();
      };
    });

    await page.goto('/classic-standard.html');
    await page.locator('.welcome-btn-outline').click();

    await page.waitForURL('**/about.html');
    await expect(page).toHaveURL(/about\.html$/);
    const played = await page.evaluate(() => JSON.parse(sessionStorage.getItem('__fixturePlayedAudio') || '[]'));
    expect(played).toContain('audio3');
  });

  test('visible non-decorative home welcome CTAs navigate to their pages', async ({ page }) => {
    const targets = [
      ['开始阅读', 'novel-reader.html'],
      ['配置 API', 'api-config.html'],
      ['了解更多', 'about.html']
    ];

    for (const [label, target] of targets) {
      await page.goto('/classic-standard.html');
      const control = page.locator('.welcome-btn', { hasText: label });
      await expect(control).toBeVisible();
      await control.click();
      await page.waitForURL('**/' + target);
      await expect(page).toHaveURL(new RegExp(target.replace('.', '\\.') + '$'));
    }
  });

  test('active pages expose data attributes instead of onclick', async ({ request }) => {
    const expectations = {
      'classic-standard.html': ['data-href=', 'data-sound='],
      'novel-reader.html': ['data-reader-action=', 'data-sound='],
      'api-config.html': ['data-config-action=', 'data-href='],
      'about.html': ['data-href=', 'data-sound=']
    };

    for (const [file, attributes] of Object.entries(expectations)) {
      const html = await (await request.get('/' + file)).text();
      for (const attribute of attributes) {
        expect(html, `${file} should use ${attribute}`).toContain(attribute);
      }
    }
  });
});
