import { test, expect } from '@playwright/test';
import { installApiMock } from '../helpers/api-mock.mjs';
import { FIXTURE_CREDENTIALS, novelWork4 } from '../fixtures/api.mjs';

const SECTION_IDS = [
  'novel-display',
  'novel-list-section',
  'hot-section',
  'latest-section',
  'default-section',
  'search-section',
  'comments-section',
  'view-section'
];

async function seedCredentials(page) {
  await page.addInitScript((credentials) => {
    sessionStorage.setItem('lcars_novel_api_key', credentials.apiKey);
    sessionStorage.setItem('lcars_novel_api_pass', credentials.apiPass);
  }, FIXTURE_CREDENTIALS);
}

async function visibleSections(page) {
  return page.evaluate((ids) => ids.filter((id) => {
    const node = document.getElementById(id);
    return Boolean(node) && getComputedStyle(node).display !== 'none';
  }), SECTION_IDS);
}

async function installScrollCounter(page) {
  await page.addInitScript(() => {
    window.__scrollCalls = 0;
    window.scrollTo = function () { window.__scrollCalls += 1; };
  });
}

test.describe('query-string routing', () => {
  test('every approved view restores exactly one active section', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page);

    const cases = [
      ['?view=home', 'default-section', '#default-hot-list .hot-item'],
      ['?view=topics', 'novel-list-section', '#catalog-list .novel-list-item'],
      ['?view=hot', 'hot-section', '#hot-list .hot-item'],
      ['?view=latest', 'latest-section', '#latest-list .novel-list-item'],
      ['?view=search', 'search-section', '#search-results .novel-state-empty'],
      ['?view=read&id=4', 'novel-display', '#novel-title'],
      ['?view=comments&id=4', 'comments-section', '#comments-section'],
      ['?view=favorites', 'view-section', '#view-list .novel-list-item'],
      ['?view=history', 'view-section', '#view-list .novel-list-item'],
      ['?view=tags', 'view-section', '#view-list .tag-button'],
      ['?view=tag&id=FixtureTag', 'view-section', '#view-state .novel-state-unsupported'],
      ['?view=channels', 'view-section', '#view-list .channel-card'],
      ['?view=channel&id=900', 'view-section', '#view-list .novel-list-item'],
      ['?view=user&id=FixtureUser', 'view-section', '#view-profile .profile-name'],
      ['?view=updates&id=FixtureTag', 'view-section', '#view-state .novel-state-unsupported']
    ];

    for (const [query, section, selector] of cases) {
      await page.goto('/novel-reader.html' + query);
      await expect(page.locator(selector).first(), query).toBeVisible();
      expect(await visibleSections(page), query).toEqual([section]);
    }
  });

  test('legacy id, novel and chapter deep links canonicalise and survive reload', async ({ page }) => {
    await seedCredentials(page);
    const api = await installApiMock(page);

    await page.goto('/novel-reader.html?id=4');
    await expect(page.locator('#novel-title')).toHaveText('Fixture Work');
    await expect(page).toHaveURL(/[?&]view=read&id=4(?:&|$)/);
    await expect(page).not.toHaveURL(/[?&]view=home/);

    await page.reload();
    await expect(page.locator('#novel-title')).toHaveText('Fixture Work');
    await expect(page).toHaveURL(/[?&]view=read&id=4(?:&|$)/);

    await page.goto('/novel-reader.html?novel=4');
    await expect(page.locator('#novel-title')).toHaveText('Fixture Work');
    await expect(page).toHaveURL(/[?&]view=read&id=4(?:&|$)/);

    await page.goto('/novel-reader.html?chapter=5');
    await expect(page.locator('#novel-title')).toHaveText('Fixture Chapter Two');
    await expect(page).toHaveURL(/[?&]view=read&id=5&chapter=5/);
    expect(api.calls.filter((call) => call.path === '/t/5')).toHaveLength(1);

    // Chapter navigation is routed too: Next pushes id=main work + chapter id.
    await page.goto('/novel-reader.html?id=4');
    await expect(page.locator('#novel-title')).toHaveText('Fixture Work');
    await page.locator('#next-btn').click();
    await expect(page.locator('#novel-title')).toHaveText('Fixture Chapter Two');
    await expect(page).toHaveURL(/[?&]view=read&id=4&chapter=5/);
  });

  test('invalid routes fall back to a usable view with a corrected URL', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page);

    await page.goto('/novel-reader.html?view=bogus&id=4');
    await expect(page.locator('#default-section')).toBeVisible();
    await expect(page).toHaveURL(/novel-reader\.html$/);
    expect(await visibleSections(page)).toEqual(['default-section']);

    await page.goto('/novel-reader.html?view=read&id=abc');
    await expect(page.locator('#default-section')).toBeVisible();
    await expect(page).toHaveURL(/novel-reader\.html$/);

    await page.goto('/novel-reader.html?view=comments');
    await expect(page.locator('#default-section')).toBeVisible();
    await expect(page).toHaveURL(/novel-reader\.html$/);

    await page.goto('/novel-reader.html?view=topics&page=0&sortby=evil');
    await expect(page.locator('#novel-list-section')).toBeVisible();
    await expect(page).toHaveURL(/[?&]view=topics$/);
    expect(await visibleSections(page)).toEqual(['novel-list-section']);
  });

  test('route query values are inert text, never markup', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page);

    const hostile = '<img src=x onerror=window.__routeXss=1>';
    await page.goto('/novel-reader.html?view=search&q=' + encodeURIComponent(hostile));

    await expect(page.locator('#search-input')).toHaveValue(hostile);
    await expect(page.locator('#search-section img')).toHaveCount(0);
    expect(await page.evaluate(() => window.__routeXss)).toBeUndefined();
    expect(page.url()).not.toContain('<');
  });
});

test.describe('history restoration', () => {
  test('Back, Forward and reload restore the same view', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page);

    await page.goto('/novel-reader.html');
    await expect(page.locator('#default-section')).toBeVisible();

    await page.locator('[data-reader-action="hot"]').click();
    await expect(page).toHaveURL(/[?&]view=hot(?:&|$)/);
    await expect(page.locator('#hot-list .hot-item')).toHaveCount(3);

    await page.locator('[data-reader-action="latest"]').click();
    await expect(page).toHaveURL(/[?&]view=latest(?:&|$)/);
    await expect(page.locator('#latest-list .novel-list-item')).toHaveCount(2);

    await page.goBack();
    await expect(page).toHaveURL(/[?&]view=hot(?:&|$)/);
    await expect(page.locator('#hot-list .hot-item')).toHaveCount(3);
    expect(await visibleSections(page)).toEqual(['hot-section']);

    await page.goForward();
    await expect(page).toHaveURL(/[?&]view=latest(?:&|$)/);
    await expect(page.locator('#latest-list .novel-list-item')).toHaveCount(2);
    expect(await visibleSections(page)).toEqual(['latest-section']);

    await page.reload();
    await expect(page.locator('#latest-list .novel-list-item')).toHaveCount(2);
    expect(await visibleSections(page)).toEqual(['latest-section']);
  });

  test('search query is restored on Back and Forward', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page);

    await page.goto('/novel-reader.html');
    await page.locator('[data-reader-action="search-page"]').click();
    await expect(page).toHaveURL(/[?&]view=search(?:&|$)/);

    await page.locator('#search-input').fill('dragon');
    await page.locator('#search-input').press('Enter');
    await expect(page.locator('#search-results .novel-topic-card')).toHaveCount(2);
    await expect(page).toHaveURL(/[?&]view=search&q=dragon/);

    await page.goBack();
    await expect(page).toHaveURL(/[?&]view=search(?:&|$)/);
    await expect(page.locator('#search-input')).toHaveValue('');
    await expect(page.locator('#search-results .novel-state-empty')).toBeVisible();

    await page.goForward();
    await expect(page).toHaveURL(/[?&]view=search&q=dragon/);
    await expect(page.locator('#search-results .novel-topic-card')).toHaveCount(2);
  });

  test('list cards navigate through the router instead of mutating the view directly', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page);

    await page.goto('/novel-reader.html');
    await expect(page.locator('#default-hot-list .hot-item')).toHaveCount(3);

    await page.locator('#default-hot-list .hot-item').first().click();
    await expect(page).toHaveURL(/[?&]view=read&id=301(?:&|$)/);
    await expect(page.locator('#novel-display')).toBeVisible();
    expect(await visibleSections(page)).toEqual(['novel-display']);
  });
});

test.describe('request generation guards', () => {
  for (const target of ['hot', 'latest']) {
    test('a delayed chapter response cannot overwrite ' + target.toUpperCase(), async ({ page }) => {
      await seedCredentials(page);
      await installScrollCounter(page);
      await installApiMock(page, {
        '/t/4': { delay: 1200, body: novelWork4 }
      });

      await page.goto('/novel-reader.html?id=4');
      await expect(page.locator('#loading-indicator')).toBeVisible();

      await page.locator('[data-reader-action="' + target + '"]').click();
      const section = target === 'hot' ? '#hot-section' : '#latest-section';
      const rows = target === 'hot' ? '#hot-list .hot-item' : '#latest-list .novel-list-item';
      await expect(page.locator(section)).toBeVisible();
      await expect(page.locator(rows)).toHaveCount(target === 'hot' ? 3 : 2);
      await expect(page).toHaveURL(new RegExp('[?&]view=' + target + '(?:&|$)'));
      await expect(page.locator('#loading-indicator')).toBeHidden();

      // Give the stale chapter promise time to resolve after the new view.
      await page.waitForTimeout(1400);

      await expect(page.locator(section)).toBeVisible();
      await expect(page.locator(rows)).toHaveCount(target === 'hot' ? 3 : 2);
      await expect(page.locator('#novel-display')).toBeHidden();
      await expect(page.locator('#loading-indicator')).toBeHidden();
      expect(await visibleSections(page)).toEqual([target === 'hot' ? 'hot-section' : 'latest-section']);
      expect(await page.evaluate(() => window.__scrollCalls)).toBe(0);
    });
  }

  test('a stale chapter finally cannot change loading or scroll after two navigations', async ({ page }) => {
    await seedCredentials(page);
    await installScrollCounter(page);
    await installApiMock(page, {
      '/t/4': { delay: 1000, body: novelWork4 }
    });

    await page.goto('/novel-reader.html?id=4');
    await expect(page.locator('#loading-indicator')).toBeVisible();

    await page.locator('[data-reader-action="hot"]').click();
    await page.locator('[data-reader-action="latest"]').click();
    await expect(page.locator('#latest-list .novel-list-item')).toHaveCount(2);

    await page.waitForTimeout(1200);
    await expect(page.locator('#latest-list .novel-list-item')).toHaveCount(2);
    await expect(page.locator('#novel-display')).toBeHidden();
    expect(await visibleSections(page)).toEqual(['latest-section']);
    expect(await page.evaluate(() => window.__scrollCalls)).toBe(0);
  });
});

test.describe('reader initialisation', () => {
  test('repeated NovelReader.init does not duplicate listeners or API work', async ({ page }) => {
    await page.addInitScript(() => {
      window.__listenerAdds = [];
      const original = EventTarget.prototype.addEventListener;
      EventTarget.prototype.addEventListener = function (type, listener, options) {
        window.__listenerAdds.push(type);
        return original.call(this, type, listener, options);
      };
    });
    await seedCredentials(page);
    const api = await installApiMock(page);

    await page.goto('/novel-reader.html');
    await expect(page.locator('#default-hot-list .hot-item')).toHaveCount(3);
    await expect.poll(() => api.calls.length).toBe(1);
    await page.waitForTimeout(200);

    const before = await page.evaluate(() => window.__listenerAdds.length);
    await page.evaluate(() => {
      window.NovelReader.init();
      window.NovelReader.init();
    });
    await page.waitForTimeout(100);

    expect(await page.evaluate(() => window.__listenerAdds.length)).toBe(before);
    expect(api.calls).toHaveLength(1);
    expect(await visibleSections(page)).toEqual(['default-section']);
  });
});
