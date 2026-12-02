import { test, expect } from '@playwright/test';
import { installApiMock } from '../helpers/api-mock.mjs';
import { apiFixtures, FIXTURE_CREDENTIALS } from '../fixtures/api.mjs';

const KEYS = Object.freeze({
  apiKey: 'lcars_novel_api_key',
  apiPass: 'lcars_novel_api_pass',
  endpoint: 'lcars_novel_api_endpoint',
  remember: 'lcars_novel_api_remember',
  authState: 'lcars_novel_auth_state',
  authMode: 'lcars_novel_auth_mode'
});

const FIXED_ENDPOINT = 'https://fimtale.com/api/v1';
const ALT_CREDENTIALS = Object.freeze({ apiKey: '89abcdef', apiPass: 'abcdef012345' });

function collectDialogs(page) {
  const messages = [];
  page.on('dialog', async (dialog) => {
    messages.push(dialog.message());
    await dialog.dismiss();
  });
  return messages;
}

async function loadContractCredentials(page) {
  await page.locator('#contractKey').fill(FIXTURE_CREDENTIALS.apiKey);
  await page.locator('#contractPass').fill(FIXTURE_CREDENTIALS.apiPass);
  await page.locator('[data-contract-action="load"]').click();
  await expect(page.locator('#contract-status')).toContainText('sessionStorage');
}

async function runContractTopicsCheck(page) {
  await loadContractCredentials(page);
  await page.locator('[data-contract-check="topics"]').click();
  const item = page.locator('#contract-results li');
  await expect(item).toHaveCount(1);
  return item;
}

async function seedAuthMode(page, mode) {
  await page.addInitScript((value) => {
    localStorage.setItem('lcars_novel_auth_mode', value);
  }, mode);
}

async function runContractComparison(page, timeout = 7000) {
  await loadContractCredentials(page);
  await page.locator('[data-contract-check="post-get"]').click();
  const item = page.locator('#contract-results li');
  await expect(item).toHaveCount(1, { timeout });
  return item;
}

function callKey(call) {
  return `${call.method} ${call.path}`;
}

async function seedLegacyLocal(page, credentials = FIXTURE_CREDENTIALS, endpoint = null) {
  await page.addInitScript(({ keys, creds, legacyEndpoint }) => {
    if (sessionStorage.getItem('__fixture_seeded') === '1') { return; }
    localStorage.setItem(keys.apiKey, creds.apiKey);
    localStorage.setItem(keys.apiPass, creds.apiPass);
    if (legacyEndpoint) { localStorage.setItem(keys.endpoint, legacyEndpoint); }
    sessionStorage.setItem('__fixture_seeded', '1');
  }, { keys: KEYS, creds: credentials, legacyEndpoint: endpoint });
}

async function seedSession(page, credentials = FIXTURE_CREDENTIALS) {
  await page.addInitScript(({ keys, creds }) => {
    sessionStorage.setItem(keys.apiKey, creds.apiKey);
    sessionStorage.setItem(keys.apiPass, creds.apiPass);
  }, { keys: KEYS, creds: credentials });
}

async function seedRememberedLocal(page, credentials = FIXTURE_CREDENTIALS) {
  await page.addInitScript(({ keys, creds }) => {
    localStorage.setItem(keys.apiKey, creds.apiKey);
    localStorage.setItem(keys.apiPass, creds.apiPass);
    localStorage.setItem(keys.remember, '1');
  }, { keys: KEYS, creds: credentials });
}

async function seedBothStorages(page, credentials = FIXTURE_CREDENTIALS) {
  await page.addInitScript(({ keys, creds }) => {
    sessionStorage.setItem(keys.apiKey, creds.apiKey);
    sessionStorage.setItem(keys.apiPass, creds.apiPass);
    localStorage.setItem(keys.apiKey, creds.apiKey);
    localStorage.setItem(keys.apiPass, creds.apiPass);
    localStorage.setItem(keys.remember, '1');
  }, { keys: KEYS, creds: credentials });
}

async function fillCredentials(page, credentials = FIXTURE_CREDENTIALS) {
  await page.locator('#apiKey').fill(credentials.apiKey);
  await page.locator('#apiPass').fill(credentials.apiPass);
}

test.describe('credential storage and fixed endpoint', () => {
  test('config page uses the fixed FimTale endpoint and explains credential requirements', async ({ page }) => {
    const api = await installApiMock(page);

    await page.goto('/api-config.html');

    expect(await page.locator('#apiEndpoint').count()).toBe(0);
    await expect(page.locator('#fixedEndpoint')).toHaveText(FIXED_ENDPOINT);
    await expect(page.locator('a[href="https://fimtale.com/settings"]')).toHaveCount(1);
    await expect(page.locator('a[href="https://fimtale.com/settings"]'))
      .toHaveAttribute('rel', /noopener noreferrer/);

    const main = page.locator('main');
    await expect(main).toContainText('APIPermission');
    await expect(main).toContainText('最多 3 对');
    await expect(page.locator('#rememberCredentials')).not.toBeChecked();
    await expect(page.locator('#authMode')).toHaveValue('post');
    await expect(page.locator('#authModeRisk')).toBeHidden();

    await expect(page.locator('#connectionStatus')).toHaveText('未配置');
    await expect(page.locator('#storageState')).toHaveText('未保存');
    expect(api.calls).toHaveLength(0);
  });

  test('config page states the endpoint-level read policy without claiming POST is safe everywhere', async ({ page }) => {
    await installApiMock(page);
    await page.goto('/api-config.html');

    const hint = page.locator('#authModeHint');
    await expect(hint).toBeVisible();
    await expect(hint).toContainText('首页');
    await expect(hint).toContainText('/t/{id}');
    await expect(hint).toContainText('/topics');
    await expect(hint).toContainText('GET');
    await expect(hint).toContainText('请求 URL');
    await expect(page.locator('label[for="authMode"]')).toContainText('首页');

    // The copy must not claim the URL-credential risk is removed globally.
    const main = page.locator('main');
    await expect(main).not.toContainText('所有读取都不含凭据');
  });

  test('active pages load novel-store before novel-api and the page entry module', async ({ request }) => {
    const pages = {
      'api-config.html': 'assets/page-api-config.js',
      'classic-standard.html': 'assets/page-home.js',
      'novel-reader.html': 'assets/novel-reader.js'
    };

    for (const [file, entry] of Object.entries(pages)) {
      const html = await (await request.get('/' + file)).text();
      const storeAt = html.indexOf('assets/novel-store.js');
      const apiAt = html.indexOf('assets/novel-api.js');
      const entryAt = html.indexOf(entry);
      expect(storeAt, `${file} must load novel-store.js`).toBeGreaterThanOrEqual(0);
      expect(apiAt, `${file} must load novel-api.js`).toBeGreaterThan(storeAt);
      expect(entryAt, `${file} must load ${entry} after novel-api.js`).toBeGreaterThan(apiAt);
    }
  });

  test('NovelAPI credential compatibility methods delegate to NovelStore and ignore the legacy endpoint', async ({ page }) => {
    await installApiMock(page);
    await page.goto('/api-config.html');

    const result = await page.evaluate(({ keys, creds }) => {
      window.NovelStore.saveCredentials(creds.apiKey, creds.apiPass);
      const stored = window.NovelAPI.getStoredCredentials();
      const hasCredentials = window.NovelAPI.hasCredentials();
      const endpoint = window.NovelAPI.getAPIEndpoint();
      const legacySave = window.NovelAPI.saveCredentials(
        creds.apiKey, creds.apiPass, 'https://mirror.invalid/api/v1');
      const cleared = window.NovelAPI.clearCredentials();
      return {
        stored,
        hasCredentials,
        endpoint,
        legacySave,
        clearedOk: Boolean(cleared && cleared.ok),
        localEndpoint: localStorage.getItem(keys.endpoint),
        sessionEndpoint: sessionStorage.getItem(keys.endpoint),
        afterClear: window.NovelStore.getCredentials(),
        stateAfterClear: window.NovelStore.getAuthState()
      };
    }, { keys: KEYS, creds: FIXTURE_CREDENTIALS });

    expect(result.stored).toEqual({
      apiKey: FIXTURE_CREDENTIALS.apiKey,
      apiPass: FIXTURE_CREDENTIALS.apiPass
    });
    expect(result.hasCredentials).toBe(true);
    expect(result.endpoint).toBe(FIXED_ENDPOINT);
    expect(result.legacySave).toBe(true);
    expect(result.clearedOk).toBe(true);
    expect(result.localEndpoint).toBeNull();
    expect(result.sessionEndpoint).toBeNull();
    expect(result.afterClear).toMatchObject({ apiKey: null, apiPass: null, persistence: 'none' });
    expect(result.stateAfterClear).toBe('unconfigured');
  });

  test('save defaults to sessionStorage, never localStorage, and does not refill APIPass', async ({ page }) => {
    const api = await installApiMock(page);
    const dialogs = collectDialogs(page);

    await page.goto('/api-config.html');
    await fillCredentials(page);
    await page.locator('.submit-btn').click();

    await expect.poll(() => dialogs.length).toBe(1);
    expect(dialogs[0]).toContain('仅当前标签页会话');
    await expect(page.locator('#connectionStatus')).toHaveText('已保存（未验证）');
    await expect(page.locator('#storageState')).toHaveText('仅本标签页会话');
    await expect(page.locator('#currentPass')).toHaveText('已保存');

    const stored = await page.evaluate((keys) => ({
      sessionKey: sessionStorage.getItem(keys.apiKey),
      sessionPass: sessionStorage.getItem(keys.apiPass),
      localKey: localStorage.getItem(keys.apiKey),
      localPass: localStorage.getItem(keys.apiPass),
      remember: localStorage.getItem(keys.remember),
      endpoint: localStorage.getItem(keys.endpoint)
    }), KEYS);
    expect(stored).toEqual({
      sessionKey: FIXTURE_CREDENTIALS.apiKey,
      sessionPass: FIXTURE_CREDENTIALS.apiPass,
      localKey: null,
      localPass: null,
      remember: null,
      endpoint: null
    });

    await page.reload();
    await expect(page.locator('#apiKey')).toHaveValue(FIXTURE_CREDENTIALS.apiKey);
    await expect(page.locator('#apiPass')).toHaveValue('');
    await expect(page.locator('#currentPass')).toHaveText('已保存');
    await expect(page.locator('#connectionStatus')).toHaveText('已保存（未验证）');
    const body = await page.locator('body').innerText();
    expect(body).not.toContain(FIXTURE_CREDENTIALS.apiPass);
    expect(api.calls).toHaveLength(0);
  });

  test('explicit remember uses localStorage and a new tab sees saved, never verified', async ({ page, context }) => {
    await installApiMock(page);
    const dialogs = collectDialogs(page);

    await page.goto('/api-config.html');
    await fillCredentials(page);
    await page.locator('#rememberCredentials').check();
    await page.locator('.submit-btn').click();

    await expect.poll(() => dialogs.length).toBe(1);
    expect(dialogs[0]).toContain('已记住');
    const stored = await page.evaluate((keys) => ({
      localKey: localStorage.getItem(keys.apiKey),
      localPass: localStorage.getItem(keys.apiPass),
      remember: localStorage.getItem(keys.remember),
      sessionKey: sessionStorage.getItem(keys.apiKey),
      sessionPass: sessionStorage.getItem(keys.apiPass)
    }), KEYS);
    expect(stored).toEqual({
      localKey: FIXTURE_CREDENTIALS.apiKey,
      localPass: FIXTURE_CREDENTIALS.apiPass,
      remember: '1',
      sessionKey: null,
      sessionPass: null
    });

    await page.reload();
    await expect(page.locator('#apiPass')).toHaveValue('');
    await expect(page.locator('#storageState')).toHaveText('已记住（此浏览器）');
    await expect(page.locator('#connectionStatus')).toHaveText('已保存（未验证）');

    const newTab = await context.newPage();
    await newTab.goto('/api-config.html');
    await expect(newTab.locator('#apiKey')).toHaveValue(FIXTURE_CREDENTIALS.apiKey);
    await expect(newTab.locator('#apiPass')).toHaveValue('');
    await expect(newTab.locator('#storageState')).toHaveText('已记住（此浏览器）');
    await expect(newTab.locator('#connectionStatus')).toHaveText('已保存（未验证）');
    expect(await newTab.evaluate((keys) => sessionStorage.getItem(keys.apiKey), KEYS)).toBeNull();
    await newTab.close();
  });

  test('legacy localStorage credentials migrate into sessionStorage with a visible notice', async ({ page }) => {
    await seedLegacyLocal(page, FIXTURE_CREDENTIALS, 'https://mirror.invalid/api/v1');
    const api = await installApiMock(page);

    await page.goto('/api-config.html');

    await expect(page.locator('#auth-notice')).toBeVisible();
    await expect(page.locator('#auth-notice')).toContainText('迁移');
    await expect(page.locator('#auth-notice')).toContainText('端点');
    await expect(page.locator('#connectionStatus')).toHaveText('已保存（未验证）');
    await expect(page.locator('#storageState')).toHaveText('仅本标签页会话');
    await expect(page.locator('#apiPass')).toHaveValue('');

    const stored = await page.evaluate((keys) => ({
      sessionKey: sessionStorage.getItem(keys.apiKey),
      sessionPass: sessionStorage.getItem(keys.apiPass),
      localKey: localStorage.getItem(keys.apiKey),
      localPass: localStorage.getItem(keys.apiPass),
      localEndpoint: localStorage.getItem(keys.endpoint)
    }), KEYS);
    expect(stored).toEqual({
      sessionKey: FIXTURE_CREDENTIALS.apiKey,
      sessionPass: FIXTURE_CREDENTIALS.apiPass,
      localKey: null,
      localPass: null,
      localEndpoint: null
    });
    expect(api.calls).toHaveLength(0);
  });

  test('a legacy custom endpoint is discarded, never used, and never advertised as usable', async ({ page, context }) => {
    const externalRequests = [];
    await context.route('https://mirror.invalid/**', async (route) => {
      externalRequests.push(route.request().url());
      await route.abort();
    });
    await seedLegacyLocal(page, FIXTURE_CREDENTIALS, 'https://mirror.invalid/api/v1');
    const api = await installApiMock(page);
    const dialogs = collectDialogs(page);

    await page.goto('/api-config.html');
    await expect(page.locator('#fixedEndpoint')).toHaveText(FIXED_ENDPOINT);
    await expect(page.locator('#auth-notice')).toContainText('端点');
    expect(await page.locator('#apiEndpoint').count()).toBe(0);
    expect(await page.locator('body').innerText()).not.toContain('mirror.invalid');

    await page.locator('.test-btn').click();
    await expect(page.locator('#connectionStatus')).toHaveText('已验证');
    await expect.poll(() => api.calls.length).toBe(1);
    expect(api.calls[0]).toMatchObject({ method: 'GET', path: '/t/4', hasCredentials: true });
    expect(api.calls[0].query.APIKey).toBe('[redacted]');
    expect(api.calls[0].body.APIKey).toBeUndefined();
    expect(externalRequests).toEqual([]);
    expect(dialogs[0]).toContain(FIXED_ENDPOINT);
    expect(await page.evaluate((key) => localStorage.getItem(key), KEYS.endpoint)).toBeNull();
  });

  test('when storage refuses writes the save is reported as memory-only and lost on reload', async ({ page }) => {
    await page.addInitScript(() => {
      Storage.prototype.setItem = function fixtureBlockedWrite() {
        throw new DOMException('fixture storage refused', 'SecurityError');
      };
    });
    await installApiMock(page);
    const dialogs = collectDialogs(page);

    await page.goto('/api-config.html');
    await fillCredentials(page);
    await page.locator('.submit-btn').click();

    await expect.poll(() => dialogs.length).toBe(1);
    expect(dialogs[0]).toContain('内存');
    expect(dialogs[0]).toMatch(/刷新|关闭/);
    await expect(page.locator('#storageState')).toHaveText('仅内存（刷新丢失）');
    await expect(page.locator('#connectionStatus')).toHaveText('已保存（未验证）');

    const state = await page.evaluate(() => ({
      credentials: window.NovelStore.getCredentials(),
      auth: window.NovelStore.getAuthState(),
      sessionKey: sessionStorage.getItem('lcars_novel_api_key'),
      localKey: localStorage.getItem('lcars_novel_api_key')
    }));
    expect(state.credentials).toMatchObject({
      apiKey: FIXTURE_CREDENTIALS.apiKey,
      apiPass: FIXTURE_CREDENTIALS.apiPass,
      persistence: 'memory'
    });
    expect(state.auth).toBe('saved');
    expect(state.sessionKey).toBeNull();
    expect(state.localKey).toBeNull();

    await page.reload();
    await expect(page.locator('#connectionStatus')).toHaveText('未配置');
    await expect(page.locator('#storageState')).toHaveText('未保存');
    await expect(page.locator('#apiKey')).toHaveValue('');
  });

  test('invalid credential shapes cannot enter saved or verified', async ({ page }) => {
    await installApiMock(page);
    const dialogs = collectDialogs(page);

    await page.goto('/api-config.html');
    await page.locator('#apiKey').fill('zzzzzzzz');
    await page.locator('#apiPass').fill('zzzzzzzzzzzz');
    await page.locator('.submit-btn').click();

    await expect.poll(() => dialogs.length).toBe(1);
    expect(dialogs[0]).toContain('格式');
    await expect(page.locator('#connectionStatus')).toHaveText('未配置');
    await expect(page.locator('#storageState')).toHaveText('未保存');

    const state = await page.evaluate(() => ({
      auth: window.NovelStore.getAuthState(),
      forced: window.NovelStore.setAuthState('verified'),
      sessionKey: sessionStorage.getItem('lcars_novel_api_key'),
      localKey: localStorage.getItem('lcars_novel_api_key')
    }));
    expect(state).toEqual({ auth: 'unconfigured', forced: 'unconfigured', sessionKey: null, localKey: null });
  });
});

test.describe('unified authentication state', () => {
  test('saved is not verified; an active test verifies; changing credentials resets verification', async ({ page }) => {
    const api = await installApiMock(page);
    const dialogs = collectDialogs(page);

    await page.goto('/api-config.html');
    await fillCredentials(page);
    await page.locator('.submit-btn').click();
    await expect.poll(() => dialogs.length).toBe(1);
    await expect(page.locator('#connectionStatus')).toHaveText('已保存（未验证）');
    expect(await page.evaluate(() => window.NovelStore.getAuthState())).toBe('saved');

    await page.locator('.test-btn').click();
    await expect(page.locator('#connectionStatus')).toHaveText('已验证');
    await expect.poll(() => dialogs.length).toBe(2);
    expect(dialogs[1]).toContain('API 连接测试成功');
    expect(await page.evaluate(() => window.NovelStore.getAuthState())).toBe('verified');
    expect(api.calls).toHaveLength(1);

    await fillCredentials(page, ALT_CREDENTIALS);
    await page.locator('.submit-btn').click();
    await expect.poll(() => dialogs.length).toBe(3);
    await expect(page.locator('#connectionStatus')).toHaveText('已保存（未验证）');
    expect(await page.evaluate(() => window.NovelStore.getAuthState())).toBe('saved');
    expect(api.calls).toHaveLength(1);

    const serializedCalls = JSON.stringify(api.calls);
    for (const credential of [FIXTURE_CREDENTIALS, ALT_CREDENTIALS]) {
      expect(serializedCalls).not.toContain(credential.apiKey);
      expect(serializedCalls).not.toContain(credential.apiPass);
    }
  });

  test('a 403 connection test marks failure and redacts credentials', async ({ page }) => {
    const consoleMessages = [];
    page.on('console', (message) => consoleMessages.push(message.text()));
    await seedSession(page);
    await installApiMock(page, {
      '/t/4': {
        status: 403,
        body: {
          ErrorCode: 403,
          ErrorMessage: `Synthetic denied ${FIXTURE_CREDENTIALS.apiKey} ${FIXTURE_CREDENTIALS.apiPass}`
        }
      }
    });
    const dialogs = collectDialogs(page);

    await page.goto('/api-config.html');
    await page.locator('.test-btn').click();

    await expect(page.locator('#connectionStatus')).toHaveText('验证失败');
    await expect.poll(() => dialogs.length).toBe(1);
    expect(dialogs[0]).toContain('[redacted]');
    expect(dialogs[0]).not.toContain(FIXTURE_CREDENTIALS.apiKey);
    expect(dialogs[0]).not.toContain(FIXTURE_CREDENTIALS.apiPass);
    expect(await page.evaluate(() => window.NovelStore.getAuthState())).toBe('failed');
    expect(consoleMessages.join('\n')).not.toContain(FIXTURE_CREDENTIALS.apiKey);
    expect(consoleMessages.join('\n')).not.toContain(FIXTURE_CREDENTIALS.apiPass);
  });

  test('a delayed old-key failure stays redacted after CLEAR while the test is pending', async ({ page }) => {
    const consoleMessages = [];
    page.on('console', (message) => consoleMessages.push(message.text()));
    await seedSession(page);
    const api = await installApiMock(page, {
      '/t/4': {
        status: 403,
        delay: 700,
        body: {
          ErrorCode: 403,
          ErrorMessage: `Synthetic delayed denial ${FIXTURE_CREDENTIALS.apiKey} ${FIXTURE_CREDENTIALS.apiPass}`
        }
      }
    });
    const dialogs = collectDialogs(page);

    await page.goto('/api-config.html');
    await page.locator('.test-btn').click();
    await expect.poll(() => api.calls.length).toBe(1);

    // Clear every stored credential while the request built with the OLD key is
    // still in flight. Redaction must use the request-start snapshot.
    await page.locator('nav button', { hasText: 'CLEAR' }).click();
    await expect.poll(() => dialogs.length).toBe(2);

    const diagnostics = dialogs.join('\n') + '\n' + consoleMessages.join('\n');
    expect(diagnostics).toContain('[redacted]');
    expect(diagnostics).not.toContain(FIXTURE_CREDENTIALS.apiKey);
    expect(diagnostics).not.toContain(FIXTURE_CREDENTIALS.apiPass);
  });

  test('delayed success during credential replacement does not verify the new pair', async ({ page }) => {
    await seedSession(page);
    const api = await installApiMock(page, {
      '/t/4': { body: apiFixtures['/t/4'], delay: 1200 }
    });
    const dialogs = collectDialogs(page);

    await page.goto('/api-config.html');
    await page.locator('.test-btn').click();
    await expect.poll(() => api.calls.length).toBe(1);

    // Replace the credentials while the request built with the OLD pair is
    // still in flight.
    await fillCredentials(page, ALT_CREDENTIALS);
    await page.locator('.submit-btn').click();

    await expect.poll(() => dialogs.length).toBe(2);
    await expect(page.locator('#connectionStatus')).toHaveText('已保存（未验证）');
    expect(await page.evaluate(() => window.NovelStore.getAuthState())).toBe('saved');
    expect(await page.evaluate(() => window.NovelStore.getCredentials())).toMatchObject({
      apiKey: ALT_CREDENTIALS.apiKey,
      apiPass: ALT_CREDENTIALS.apiPass
    });
    expect(dialogs.join('\n')).toContain('未应用到当前凭据');
    expect(api.calls).toHaveLength(1);
  });

  test('delayed 403 during credential replacement does not fail the new pair', async ({ page }) => {
    await seedSession(page);
    const api = await installApiMock(page, {
      '/t/4': {
        status: 403,
        delay: 1200,
        body: {
          ErrorCode: 403,
          ErrorMessage: `Synthetic replaced denial ${FIXTURE_CREDENTIALS.apiKey} ${FIXTURE_CREDENTIALS.apiPass}`
        }
      }
    });
    const consoleMessages = [];
    page.on('console', (message) => consoleMessages.push(message.text()));
    const dialogs = collectDialogs(page);

    await page.goto('/api-config.html');
    await page.locator('.test-btn').click();
    await expect.poll(() => api.calls.length).toBe(1);

    await fillCredentials(page, ALT_CREDENTIALS);
    await page.locator('.submit-btn').click();

    await expect.poll(() => dialogs.length).toBe(2);
    await expect(page.locator('#connectionStatus')).toHaveText('已保存（未验证）');
    expect(await page.evaluate(() => window.NovelStore.getAuthState())).toBe('saved');
    expect(await page.evaluate(() => window.NovelStore.getCredentials())).toMatchObject({
      apiKey: ALT_CREDENTIALS.apiKey,
      apiPass: ALT_CREDENTIALS.apiPass
    });
    expect(dialogs.join('\n')).toContain('未应用到当前凭据');
    const diagnostics = dialogs.join('\n') + '\n' + consoleMessages.join('\n');
    expect(diagnostics).toContain('[redacted]');
    expect(diagnostics).not.toContain(FIXTURE_CREDENTIALS.apiKey);
    expect(diagnostics).not.toContain(FIXTURE_CREDENTIALS.apiPass);
    expect(api.calls).toHaveLength(1);
  });

  test('home static sidebar never contradicts the unified auth state', async ({ page }) => {
    await installApiMock(page);
    collectDialogs(page);

    async function expectNoStaticAuthClaims() {
      const text = await page.locator('#column-1 .lcars-list-2').innerText();
      expect(text).not.toMatch(/System:\s*Online/i);
      expect(text).not.toMatch(/API:\s*Config/i);
      expect(text).not.toMatch(/User:\s*Guest/i);
      expect(text).not.toMatch(/已登录|在线|离线|访客/);
    }

    await page.goto('/classic-standard.html');
    await expect(page.locator('#api-status')).toHaveText('API 状态: 未配置');
    await expect(page.locator('#user-status')).toHaveText('认证: 未配置');
    await expect(page.locator('#connection-status')).toHaveText('验证: 未验证');
    await expectNoStaticAuthClaims();

    await page.goto('/api-config.html');
    await fillCredentials(page);
    await page.locator('.submit-btn').click();
    await expect(page.locator('#connectionStatus')).toHaveText('已保存（未验证）');

    await page.goto('/classic-standard.html');
    await expect(page.locator('#api-status')).toHaveText('API 状态: 已保存');
    await expect(page.locator('#user-status')).toHaveText('认证: 已保存（未验证）');
    await expect(page.locator('#connection-status')).toHaveText('验证: 未验证');
    await expectNoStaticAuthClaims();

    await page.goto('/api-config.html');
    await page.locator('.test-btn').click();
    await expect(page.locator('#connectionStatus')).toHaveText('已验证');

    await page.goto('/classic-standard.html');
    await expect(page.locator('#api-status')).toHaveText('API 状态: 已验证');
    await expect(page.locator('#user-status')).toHaveText('认证: 已验证');
    await expect(page.locator('#connection-status')).toHaveText('验证: 已验证');
    await expectNoStaticAuthClaims();
  });

  test('reader auth readout survives telemetry refreshes, visibility and a second API call', async ({ page }) => {
    await seedSession(page);
    const api = await installApiMock(page);

    await page.goto('/novel-reader.html');
    await expect(page.locator('#api-status-text')).toHaveText('API: Verified');
    await expect(page.locator('#user-text')).toHaveText('User: Verified');
    await expect(page.locator('#dc-auth')).toHaveText('VERIFIED');
    await expect.poll(() => api.calls.length).toBe(1);

    await page.evaluate(() => {
      window.LCARSUI.refreshReadouts();
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await expect(page.locator('#api-status-text')).toHaveText('API: Verified');
    await expect(page.locator('#user-text')).toHaveText('User: Verified');
    await expect(page.locator('#dc-auth')).toHaveText('VERIFIED');
    // Telemetry owns DC-SYS/DC-API and must not be used as the auth readout.
    await expect(page.locator('#dc-api')).toContainText('Calls:');

    // A list view is a different endpoint, so this is a real second network
    // call; HOT/LATEST now reuse the cached home snapshot instead.
    await page.locator('[data-reader-action="list"]').first().click();
    await expect(page.locator('#catalog-list .novel-list-item')).toHaveCount(2);
    await expect.poll(() => api.calls.length).toBe(2);
    // DC-API is telemetry and moves on its own; auth must not live there.
    await expect(page.locator('#dc-api')).toHaveText('Calls: 2');
    await expect(page.locator('#api-status-text')).toHaveText('API: Verified');
    await expect(page.locator('#user-text')).toHaveText('User: Verified');
    await expect(page.locator('#dc-auth')).toHaveText('VERIFIED');
  });

  test('GET mode exposes the credential-in-URL risk and the choice survives reload', async ({ page }) => {
    await installApiMock(page);

    await page.goto('/api-config.html');
    await expect(page.locator('#authModeRisk')).toBeHidden();

    await page.locator('#authMode').selectOption('get');
    await expect(page.locator('#authModeRisk')).toBeVisible();
    await expect(page.locator('#authModeRisk')).toContainText('请求 URL');
    await expect(page.locator('#authModeRisk')).toContainText('APIKey');
    expect(await page.evaluate(() => window.NovelStore.getAuthMode())).toBe('get');
    expect(await page.evaluate((key) => localStorage.getItem(key), KEYS.authMode)).toBe('get');

    await page.reload();
    await expect(page.locator('#authMode')).toHaveValue('get');
    await expect(page.locator('#authModeRisk')).toBeVisible();

    await page.locator('#authMode').selectOption('post');
    await expect(page.locator('#authModeRisk')).toBeHidden();
    expect(await page.evaluate(() => window.NovelStore.getAuthMode())).toBe('post');
  });

  test('clear removes credentials from both storages and resets verification state', async ({ page }) => {
    await seedBothStorages(page);
    const api = await installApiMock(page);
    const dialogs = collectDialogs(page);

    await page.goto('/api-config.html');
    await expect(page.locator('#connectionStatus')).toHaveText('已保存（未验证）');
    await page.evaluate((keys) => localStorage.setItem(keys.endpoint, 'https://mirror.invalid/api/v1'), KEYS);

    await page.locator('nav button', { hasText: 'CLEAR' }).click();

    await expect.poll(() => dialogs.length).toBe(1);
    expect(dialogs[0]).toContain('已清除');
    await expect(page.locator('#connectionStatus')).toHaveText('未配置');
    await expect(page.locator('#storageState')).toHaveText('未保存');
    await expect(page.locator('#currentPass')).toHaveText('未配置');

    const stored = await page.evaluate((keys) => ({
      sessionKey: sessionStorage.getItem(keys.apiKey),
      sessionPass: sessionStorage.getItem(keys.apiPass),
      sessionAuth: sessionStorage.getItem(keys.authState),
      localKey: localStorage.getItem(keys.apiKey),
      localPass: localStorage.getItem(keys.apiPass),
      localRemember: localStorage.getItem(keys.remember),
      localEndpoint: localStorage.getItem(keys.endpoint)
    }), KEYS);
    expect(stored).toEqual({
      sessionKey: null,
      sessionPass: null,
      sessionAuth: null,
      localKey: null,
      localPass: null,
      localRemember: null,
      localEndpoint: null
    });
    expect(await page.evaluate(() => window.NovelStore.getCredentials()))
      .toMatchObject({ apiKey: null, apiPass: null, persistence: 'none' });
    expect(api.calls).toHaveLength(0);
  });

  test('home and config share one verified state within a tab but not in a new tab', async ({ page, context }) => {
    await installApiMock(page);

    await page.goto('/api-config.html');
    await fillCredentials(page);
    await page.locator('.submit-btn').click();
    await page.locator('.test-btn').click();
    await expect(page.locator('#connectionStatus')).toHaveText('已验证');

    await page.goto('/classic-standard.html');
    await expect(page.locator('#api-status')).toHaveText('API 状态: 已验证');
    await expect(page.locator('#user-status')).toHaveText('认证: 已验证');
    await expect(page.locator('#connection-status')).toHaveText('验证: 已验证');

    const newTab = await context.newPage();
    await newTab.goto('/classic-standard.html');
    await expect(newTab.locator('#api-status')).toHaveText('API 状态: 未配置');
    await expect(newTab.locator('#user-status')).toHaveText('认证: 未配置');
    await expect(newTab.locator('#connection-status')).toHaveText('验证: 未验证');
    await newTab.close();
  });

  test('a successful real API response on the reader is shown as verified', async ({ page }) => {
    await seedSession(page);
    const api = await installApiMock(page);

    await page.goto('/novel-reader.html');

    await expect(page.locator('#default-section')).toBeVisible();
    await expect(page.locator('#api-status-text')).toHaveText('API: Verified');
    await expect(page.locator('#user-text')).toHaveText('User: Verified');
    await expect(page.locator('#dc-auth')).toHaveText('VERIFIED');
    await expect.poll(() => api.calls.length).toBe(1);
  });
});

test.describe('page initialization is idempotent', () => {
  test('HomePage.init is a function and repeated initialization does no API work', async ({ page }) => {
    const api = await installApiMock(page);
    await page.goto('/classic-standard.html');

    expect(await page.evaluate(() => typeof window.HomePage?.init)).toBe('function');
    const before = await page.locator('#connection-status').innerText();
    await page.evaluate(() => { window.HomePage.init(); window.HomePage.init(); });
    await expect(page.locator('#connection-status')).toHaveText(before);
    expect(api.calls).toHaveLength(0);
  });

  test('ApiConfigPage.init is a function and repeated initialization does not duplicate test or clear actions', async ({ page }) => {
    await seedSession(page);
    const api = await installApiMock(page);
    const dialogs = collectDialogs(page);

    await page.goto('/api-config.html');
    expect(await page.evaluate(() => typeof window.ApiConfigPage?.init)).toBe('function');
    await page.evaluate(() => { window.ApiConfigPage.init(); window.ApiConfigPage.init(); });

    await page.locator('.test-btn').click();
    await expect(page.locator('#connectionStatus')).toHaveText('已验证');
    await expect.poll(() => api.calls.length).toBe(1);
    expect(dialogs).toHaveLength(1);

    await page.locator('nav button', { hasText: 'CLEAR' }).click();
    await expect.poll(() => dialogs.length).toBe(2);
    await expect(page.locator('#connectionStatus')).toHaveText('未配置');
    expect(api.calls).toHaveLength(1);
  });
});

test.describe('auth-mode transport truthfulness', () => {
  test('default POST home mode still probes /t/4 with verified GET and its URL credential', async ({ page }) => {
    await seedSession(page);
    const api = await installApiMock(page);
    const dialogs = collectDialogs(page);

    await page.goto('/api-config.html');
    await page.locator('.test-btn').click();
    await expect(page.locator('#connectionStatus')).toHaveText('已验证');
    await expect.poll(() => api.calls.length).toBe(1);

    const call = api.calls[0];
    expect(call).toMatchObject({ method: 'GET', path: '/t/4', hasCredentials: true });
    expect(call.query.APIKey).toBe('[redacted]');
    expect(call.query.APIPass).toBe('[redacted]');
    expect(call.body).toEqual({});
    expect(dialogs[0]).toContain('GET /t/4');
    expect(JSON.stringify(call)).not.toContain(FIXTURE_CREDENTIALS.apiKey);
    expect(JSON.stringify(call)).not.toContain(FIXTURE_CREDENTIALS.apiPass);
  });

  test('GET home mode keeps the verified GET chapter probe and is labelled as risky', async ({ page }) => {
    await seedSession(page);
    const api = await installApiMock(page);

    await page.goto('/api-config.html');
    await page.locator('#authMode').selectOption('get');
    await expect(page.locator('#authModeRisk')).toBeVisible();
    await page.locator('.test-btn').click();
    await expect(page.locator('#connectionStatus')).toHaveText('已验证');
    await expect.poll(() => api.calls.length).toBe(1);

    const call = api.calls[0];
    expect(call).toMatchObject({ method: 'GET', path: '/t/4', hasCredentials: true });
    expect(call.query.APIKey).toBe('[redacted]');
    expect(call.query.APIPass).toBe('[redacted]');
    expect(call.body.APIKey).toBeUndefined();
  });

  test('the manual contract tool is inert on load and exposes no write action', async ({ page, request }) => {
    const api = await installApiMock(page);

    const html = await (await request.get('/tests/manual/contract.html')).text();
    expect(html).toContain("connect-src 'self' https://fimtale.com");
    expect(html).not.toContain('onclick=');

    const source = await (await request.get('/tests/manual/contract.js')).text();
    expect(source).not.toMatch(/settingsAction|updateUserInfo|setBlackList|formPost|Action\s*:/);
    expect(source).not.toContain('innerHTML');
    expect(source).not.toMatch(/Promise\.all\([^)]*check/);

    await page.goto('/tests/manual/contract.html');
    await expect(page.locator('[data-contract-check]')).toHaveCount(10);
    await expect(page.locator('#contract-results li')).toHaveCount(0);
    expect(api.calls).toHaveLength(0);

    // Clicking a check without credentials reports a failure and sends nothing.
    await page.locator('[data-contract-check="core-cors"]').click();
    await expect(page.locator('#contract-results li')).toHaveCount(1);
    await expect(page.locator('#contract-results li')).toContainText('FAIL');
    await expect(page.locator('#contract-status')).toContainText('尚未载入凭据');
    expect(api.calls).toHaveLength(0);
  });
});

test.describe('manual contract tool honesty', () => {
  test('reports memory-only persistence instead of falsely claiming sessionStorage', async ({ page }) => {
    await page.addInitScript(() => {
      Storage.prototype.setItem = function fixtureBlockedWrite() {
        throw new DOMException('fixture storage refused', 'SecurityError');
      };
    });
    await installApiMock(page);

    await page.goto('/tests/manual/contract.html');
    await page.locator('#contractKey').fill(FIXTURE_CREDENTIALS.apiKey);
    await page.locator('#contractPass').fill(FIXTURE_CREDENTIALS.apiPass);
    await page.locator('[data-contract-action="load"]').click();

    const status = page.locator('#contract-status');
    await expect(status).toContainText('内存');
    await expect(status).toContainText(/刷新|关闭/);
    await expect(status).not.toContainText('sessionStorage');
  });

  test('topics check sends only q/page/candidate sortby through the production adapter', async ({ page }) => {
    const api = await installApiMock(page);

    await page.goto('/tests/manual/contract.html');
    await page.locator('#contractKey').fill(FIXTURE_CREDENTIALS.apiKey);
    await page.locator('#contractPass').fill(FIXTURE_CREDENTIALS.apiPass);
    await page.locator('[data-contract-action="load"]').click();
    await expect(page.locator('#contract-status')).toContainText('sessionStorage');

    await page.locator('[data-contract-check="topics"]').click();
    await expect(page.locator('#contract-results li')).toHaveCount(1);
    await expect(page.locator('#contract-results li')).toContainText('PASS');
    await expect(page.locator('#contract-results li')).toContainText('q(无匹配词)');
    await expect(page.locator('#contract-results li')).toContainText('sortby 被接受');
    await expect(page.locator('#contract-results li')).toContainText('有效方法：GET /topics');

    const topicCalls = api.calls.filter((call) => call.path === '/topics');
    expect(topicCalls.length).toBeGreaterThanOrEqual(10);
    expect(topicCalls.every((call) => call.method === 'GET' && call.hasCredentials)).toBe(true);
    expect(topicCalls.every((call) => Object.keys(call.body).length === 0)).toBe(true);

    const queries = topicCalls.map((call) => call.query);
    expect(queries.some((query) => typeof query.q === 'string' && query.q.length > 0)).toBe(true);
    expect(queries.some((query) => query.page === '2')).toBe(true);
    for (const sortby of ['publish', 'update', 'lasttime', 'wordcount', 'replies', 'views', 'rating']) {
      expect(queries.some((query) => query.sortby === sortby)).toBe(true);
    }
    for (const query of queries) {
      expect(query.keyword).toBeUndefined();
      expect(query.sort).toBeUndefined();
      expect(query.order).toBeUndefined();
      expect(query.limit).toBeUndefined();
    }

    const serialized = JSON.stringify(api.calls) + await page.locator('#contract-export').inputValue();
    expect(serialized).not.toContain(FIXTURE_CREDENTIALS.apiKey);
    expect(serialized).not.toContain(FIXTURE_CREDENTIALS.apiPass);
  });

  test('topics check fails when the response has no topics array', async ({ page }) => {
    await installApiMock(page, { '/topics': { Status: 1 } });
    await page.goto('/tests/manual/contract.html');

    const item = await runContractTopicsCheck(page);
    await expect(item).toContainText('FAIL');
    await expect(item).toContainText('topics-field-missing');
    await expect(item).not.toContainText('topics-read-ok');
  });

  test('topics check fails for an array-less or nested response shape', async ({ page }) => {
    await installApiMock(page, {
      '/topics': { Status: 1, Page: 1, TotalPage: 1, Data: { TopicArray: [] } }
    });
    await page.goto('/tests/manual/contract.html');

    const item = await runContractTopicsCheck(page);
    await expect(item).toContainText('FAIL');
    await expect(item).toContainText('topics-field-missing');
    await expect(item).not.toContainText('topics-read-ok');
  });

  test('topics check passes a genuinely empty topics array with a zero count', async ({ page }) => {
    await installApiMock(page, {
      '/topics': { TopicArray: [], Page: 1, TotalPage: 1 }
    });
    await page.goto('/tests/manual/contract.html');

    const item = await runContractTopicsCheck(page);
    await expect(item).toContainText('PASS');
    await expect(item).toContainText('topics-read-ok');
    await expect(item).toContainText('0 条');
  });

  test('surfaces storage removal problems even when session persistence works', async ({ page }) => {
    await page.addInitScript(() => {
      Storage.prototype.removeItem = function fixtureBlockedRemove() {
        throw new DOMException('fixture remove refused', 'SecurityError');
      };
    });
    await installApiMock(page);

    await page.goto('/tests/manual/contract.html');
    await page.locator('#contractKey').fill(FIXTURE_CREDENTIALS.apiKey);
    await page.locator('#contractPass').fill(FIXTURE_CREDENTIALS.apiPass);
    await page.locator('[data-contract-action="load"]').click();

    const status = page.locator('#contract-status');
    await expect(status).toContainText('sessionStorage');
    await expect(status).toContainText('无法从 localStorage 删除');
  });
});

test.describe('manual contract tool effective methods', () => {
  test('labels the home preference separately from the fixed GET read policy', async ({ page }) => {
    const api = await installApiMock(page);

    await page.goto('/tests/manual/contract.html');
    const mode = page.locator('#contract-auth-mode');
    await expect(mode).toContainText('首页认证模式：POST');
    await expect(mode).toContainText('固定使用 GET');

    await loadContractCredentials(page);
    await page.locator('[data-contract-check="core-cors"]').click();
    const item = page.locator('#contract-results li');
    await expect(item).toHaveCount(1);
    await expect(item).toContainText('有效方法：POST /');
    expect(api.calls[0]).toMatchObject({ method: 'POST', path: '/' });
  });
});

test.describe('manual contract tool POST/GET diagnostic', () => {
  test('displays the production home mode and refreshes it without reload', async ({ page }) => {
    await seedAuthMode(page, 'post');

    await page.goto('/tests/manual/contract.html');
    const mode = page.locator('#contract-auth-mode');
    await expect(mode).toContainText('认证模式：POST');

    // The tool must read the store live, not a cached snapshot.
    await page.evaluate(() => window.NovelStore.setAuthMode('get'));
    await page.locator('[data-contract-action="copy"]').click();
    await expect(mode).toContainText('认证模式：GET');
    await expect(mode).not.toContainText('认证模式：POST');
  });

  test('runs six explicit method/endpoint combinations and passes only when all succeed', async ({ page }) => {
    const api = await installApiMock(page);

    await page.goto('/tests/manual/contract.html');
    const item = await runContractComparison(page);

    await expect(item).toContainText('PASS');
    await expect(item).toContainText('comparison-ok');
    await expect(item).toContainText('首页模式=POST');
    await expect(item).toContainText('固定 GET');
    expect(api.calls).toHaveLength(6);

    const byKey = new Map(api.calls.map((call) => [callKey(call), call]));
    expect([...byKey.keys()].sort()).toEqual([
      'GET /',
      'GET /t/4',
      'GET /topics',
      'POST /',
      'POST /t/4',
      'POST /topics'
    ]);
    expect(api.calls.every((call) => call.hasCredentials)).toBe(true);

    for (const method of ['POST', 'GET']) {
      for (const path of ['/', '/topics', '/t/4']) {
        expect(byKey.has(`${method} ${path}`), `${method} ${path} missing`).toBe(true);
      }
    }

    for (const method of ['POST']) {
      for (const path of ['/', '/topics', '/t/4']) {
        const call = byKey.get(`${method} ${path}`);
        expect(Object.keys(call.query), `${method} ${path} must not put anything in the URL`).toEqual([]);
        expect(call.body.APIKey).toBe('[redacted]');
        expect(call.body.APIPass).toBe('[redacted]');
      }
    }
    expect(byKey.get('POST /topics').body.page).toBe('1');

    for (const path of ['/', '/topics', '/t/4']) {
      const call = byKey.get(`GET ${path}`);
      expect(call.body).toEqual({});
      expect(call.query.APIKey).toBe('[redacted]');
      expect(call.query.APIPass).toBe('[redacted]');
    }
    expect(byKey.get('GET /topics').query.page).toBe('1');

    const exportText = await page.locator('#contract-export').inputValue();
    const visible = await item.innerText();
    for (const text of [exportText, visible]) {
      expect(text).not.toContain(FIXTURE_CREDENTIALS.apiKey);
      expect(text).not.toContain(FIXTURE_CREDENTIALS.apiPass);
      expect(text).not.toContain('https://fimtale.com');
    }
  });

  test('a POST failure with GET success is partial and names the failing combination', async ({ page }) => {
    const api = await installApiMock(page, {
      'POST /topics': {
        status: 403,
        body: { Status: 0, ErrorCode: 403, ErrorMessage: 'synthetic contract rejection' }
      }
    });

    await page.goto('/tests/manual/contract.html');
    const item = await runContractComparison(page);

    await expect(item).toContainText('FAIL');
    await expect(item).toContainText('comparison-partial');
    await expect(item).toContainText('POST /topics page=1: 失败 (HTTP 403)');
    await expect(item).toContainText('GET /topics page=1: ');
    await expect(item).not.toContainText('GET /topics page=1: 失败');
    await expect(item).not.toContainText('synthetic contract rejection');

    expect(api.calls).toHaveLength(6);
    expect(api.calls.map(callKey)).toContain('GET /topics');

    const exportText = await page.locator('#contract-export').inputValue();
    expect(exportText).not.toContain('synthetic contract rejection');
    expect(exportText).not.toContain(FIXTURE_CREDENTIALS.apiKey);
    expect(exportText).not.toContain(FIXTURE_CREDENTIALS.apiPass);
    expect(exportText).not.toContain('https://fimtale.com');
  });

  test('a thrown network failure is classified and the remaining combinations still run', async ({ page }) => {
    const api = await installApiMock(page);

    // Registered after installApiMock, so it runs first for the matching call.
    await page.route(/^https:\/\/fimtale\.com\/api\/v1(?:\/|$)/, async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname.replace(/^\/api\/v1/, '') || '/';
      if (request.method().toUpperCase() === 'POST' && path === '/t/4') {
        await route.abort('failed');
        return;
      }
      await route.fallback();
    });

    await page.goto('/tests/manual/contract.html');
    const item = await runContractComparison(page, 15000);

    await expect(item).toContainText('FAIL');
    await expect(item).toContainText('comparison-partial');
    await expect(item).toContainText('POST /t/4: 失败 (ERR_NETWORK)');
    await expect(item).toContainText('GET /t/4: ');

    expect(api.calls.map(callKey)).toContain('GET /t/4');
    expect(api.calls.map(callKey)).toContain('POST /');
    expect(api.calls.map(callKey)).toContain('POST /topics');
    expect(api.calls.map(callKey)).toContain('GET /topics');
  });
});
