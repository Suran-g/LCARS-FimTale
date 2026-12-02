/**
 * Request budget and cross-view cache regressions.
 *
 * All traffic is answered by the synthetic interception layer. Timing
 * assertions stay deliberately loose (>= 300ms) because they observe the
 * production 350ms serial gate through a real browser; exact retry spacing is
 * pinned with the synthetic clock in the unit transport tests.
 */
import { test, expect } from '@playwright/test';
import { installApiMock } from '../helpers/api-mock.mjs';
import { FIXTURE_CREDENTIALS, homePage } from '../fixtures/api.mjs';

const READER = '/novel-reader.html';

async function seedCredentials(page) {
  await page.addInitScript((credentials) => {
    sessionStorage.setItem('lcars_novel_api_key', credentials.apiKey);
    sessionStorage.setItem('lcars_novel_api_pass', credentials.apiPass);
  }, FIXTURE_CREDENTIALS);
}

function topic(id, title) {
  return { ID: id, Title: title, UserName: 'Fixture Author ' + id, Views: 100, WordCount: 1000 };
}

function callsTo(api, path) {
  return api.calls.filter((call) => call.path === path);
}

test.describe('home snapshot reuse', () => {
  test('HOME, HOT and LATEST share one home request inside the cache TTL', async ({ page }) => {
    await seedCredentials(page);
    const api = await installApiMock(page);

    await page.goto(READER);
    await expect(page.locator('#default-hot-list .hot-item')).toHaveCount(3);

    await page.locator('[data-reader-action="hot"]').first().click();
    await expect(page.locator('#hot-section')).toBeVisible();
    await expect(page.locator('#hot-list .hot-item')).toHaveCount(3);

    await page.locator('[data-reader-action="latest"]').first().click();
    await expect(page.locator('#latest-section')).toBeVisible();
    await expect(page.locator('#latest-list .novel-list-item')).toHaveCount(2);

    await page.locator('[data-reader-action="home"]:visible').first().click();
    await expect(page.locator('#default-section')).toBeVisible();
    await expect(page.locator('#default-hot-list .hot-item')).toHaveCount(3);

    expect(callsTo(api, '/')).toHaveLength(1);
    expect(callsTo(api, '/').every((call) => call.hasCredentials)).toBe(true);
  });

  test('manual refresh bypasses the cache but still waits on the serial gate', async ({ page }) => {
    await seedCredentials(page);
    const starts = [];
    const api = await installApiMock(page, {
      '/topics': () => {
        starts.push(Date.now());
        return { TopicArray: [topic(1, 'P1'), topic(2, 'P2'), topic(3, 'P3')], Page: 1, TotalPage: 1 };
      }
    });

    await page.goto(READER + '?view=topics');
    await expect(page.locator('#catalog-list .novel-list-item')).toHaveCount(3);

    const refresh = page.locator('#catalog-refresh');
    await expect(refresh).toBeVisible();
    await refresh.click();
    await refresh.click();

    await expect.poll(
      () => callsTo(api, '/topics').length,
      { timeout: 6000 }
    ).toBe(3);
    expect(starts).toHaveLength(3);
    for (let index = 1; index < starts.length; index += 1) {
      expect(starts[index] - starts[index - 1]).toBeGreaterThanOrEqual(300);
    }
  });
});

test.describe('cache key separation', () => {
  test('q, sortby and page never share a cached list response', async ({ page }) => {
    await seedCredentials(page);
    const api = await installApiMock(page, {
      '/topics': (request) => {
        const current = Number(request.query.page) || 1;
        const keyword = request.query.q || 'all';
        const sortby = request.query.sortby || 'default';
        return {
          TopicArray: [topic(current * 100, 'P' + current + ' ' + keyword + ' ' + sortby)],
          Page: current,
          TotalPage: 2
        };
      }
    });

    await page.goto(READER + '?view=search&q=dragon&sortby=views');
    await expect(page.locator('#search-results')).toContainText('P1 dragon views');

    await page.locator('#search-pagination button', { hasText: '后一页' }).click();
    await expect(page).toHaveURL(/[?&]view=search&q=dragon&sortby=views&page=2/);
    await expect(page.locator('#search-results')).toContainText('P2 dragon views');

    await page.locator('#search-pagination button', { hasText: '上一页' }).click();
    await expect(page.locator('#search-results')).toContainText('P1 dragon views');

    await page.locator('#search-sortby').selectOption('wordcount');
    await expect(page).toHaveURL(/sortby=wordcount/);
    await expect(page.locator('#search-results')).toContainText('P1 dragon wordcount');

    await page.locator('#search-input').fill('another');
    await page.locator('#search-input').press('Enter');
    await expect(page).toHaveURL(/[?&]q=another/);
    await expect(page.locator('#search-results')).toContainText('P1 another wordcount');

    const keys = callsTo(api, '/topics').map(
      (call) => (call.query.q || '') + '|' + (call.query.sortby || 'default') + '|' + call.query.page
    );
    expect(keys).toEqual([
      'dragon|views|1',
      'dragon|views|2',
      'dragon|wordcount|1',
      'another|wordcount|1'
    ]);
  });
});

test.describe('cache invalidation', () => {
  test('changing the credential pair drops previously cached reads', async ({ page }) => {
    await seedCredentials(page);
    const api = await installApiMock(page);

    await page.goto(READER);
    await expect(page.locator('#default-hot-list .hot-item')).toHaveCount(3);
    expect(callsTo(api, '/')).toHaveLength(1);

    await page.evaluate(() => {
      window.NovelStore.saveCredentials('89abcdef', 'abcdef012345');
    });
    await page.locator('[data-reader-action="hot"]').first().click();
    await expect(page.locator('#hot-list .hot-item')).toHaveCount(3);

    await expect.poll(() => callsTo(api, '/').length).toBe(2);
    expect(callsTo(api, '/')[1].hasCredentials).toBe(true);
  });

  test('changing the auth mode drops the POST-home cache and uses GET', async ({ page }) => {
    await seedCredentials(page);
    const api = await installApiMock(page);

    await page.goto(READER);
    await expect(page.locator('#default-hot-list .hot-item')).toHaveCount(3);
    expect(callsTo(api, '/')).toHaveLength(1);
    expect(callsTo(api, '/')[0].method).toBe('POST');

    await page.evaluate(() => {
      window.NovelStore.setAuthMode('get');
    });
    await page.locator('[data-reader-action="latest"]').first().click();
    await expect(page.locator('#latest-list .novel-list-item')).toHaveCount(2);

    await expect.poll(() => callsTo(api, '/').length).toBe(2);
    expect(callsTo(api, '/')[1].method).toBe('GET');

    await page.locator('[data-reader-action="hot"]').first().click();
    await expect(page.locator('#hot-list .hot-item')).toHaveCount(3);
    expect(callsTo(api, '/')).toHaveLength(2, 'the GET-mode entry is reused');
  });

  test('a 403 response clears the cache for the whole request scope', async ({ page }) => {
    await seedCredentials(page);
    const state = { deny: false };
    const api = await installApiMock(page, {
      '/topics': () => (state.deny
        ? { status: 403, body: { Status: 0, ErrorCode: 403, ErrorMessage: 'synthetic forbidden' } }
        : { TopicArray: [topic(1, 'P1')], Page: 1, TotalPage: 1 })
    });

    await page.goto(READER);
    await expect(page.locator('#default-hot-list .hot-item')).toHaveCount(3);
    expect(callsTo(api, '/')).toHaveLength(1);

    state.deny = true;
    await page.locator('[data-reader-action="list"]').first().click();
    await expect(page.locator('#catalog-list .novel-state-error')).toBeVisible();

    await page.locator('[data-reader-action="home"]:visible').first().click();
    await expect(page.locator('#default-hot-list .hot-item')).toHaveCount(3);

    await expect.poll(() => callsTo(api, '/').length).toBe(2);
    expect(callsTo(api, '/topics')).toHaveLength(1);
  });

  test('a failed home read is not cached as a success', async ({ page }) => {
    await seedCredentials(page);
    const state = { fail: true };
    const api = await installApiMock(page, {
      '/': () => (state.fail
        ? { status: 400, body: { Status: 0, ErrorCode: 400, ErrorMessage: 'synthetic home failure' } }
        : homePage)
    });

    await page.goto(READER);
    await expect(page.locator('#default-hot-list .novel-state-error')).toBeVisible();
    expect(callsTo(api, '/')).toHaveLength(1, 'a 400 is not retried');

    state.fail = false;
    await page.locator('[data-reader-action="hot"]').first().click();
    await expect(page.locator('#hot-list .hot-item')).toHaveCount(3);

    expect(callsTo(api, '/')).toHaveLength(2, 'the failure must not be served from cache');
  });
});

test.describe('per-view manual refresh', () => {
  test('HOME exposes a refresh control that forces a new request behind the gate', async ({ page }) => {
    await seedCredentials(page);
    const starts = [];
    const api = await installApiMock(page, {
      '/': () => {
        starts.push(Date.now());
        return homePage;
      }
    });

    await page.goto(READER);
    await expect(page.locator('#default-hot-list .hot-item')).toHaveCount(3);
    expect(callsTo(api, '/')).toHaveLength(1);

    const refresh = page.locator('#home-refresh');
    await expect(refresh).toBeVisible();
    await refresh.click();

    await expect.poll(() => callsTo(api, '/').length).toBe(2);
    expect(starts).toHaveLength(2);
    expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(300);
    await expect(page.locator('#default-hot-list .hot-item')).toHaveCount(3);
  });

  test('FAVORITES exposes a refresh control that forces a new request', async ({ page }) => {
    await seedCredentials(page);
    const starts = [];
    const api = await installApiMock(page, {
      '/favorites': () => {
        starts.push(Date.now());
        return {
          FavoriteArray: [
            { ID: 4, Title: 'Fixture Work' },
            { ID: 5, Title: 'Fixture Chapter Two' }
          ],
          Page: 1,
          TotalPage: 1
        };
      }
    });

    await page.goto(READER + '?view=favorites');
    await expect(page.locator('#view-list .novel-list-item')).toHaveCount(2);
    expect(callsTo(api, '/favorites')).toHaveLength(1);

    const refresh = page.locator('#view-refresh');
    await expect(refresh).toBeVisible();
    await refresh.click();

    await expect.poll(() => callsTo(api, '/favorites').length).toBe(2);
    expect(starts).toHaveLength(2);
    expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(300);
    await expect(page.locator('#view-list .novel-list-item')).toHaveCount(2);
  });

  test('tags, channels, user and comments refresh controls force fresh reads', async ({ page }) => {
    await seedCredentials(page);
    const api = await installApiMock(page);

    const cases = [
      { url: '?view=tags', path: '/tags', ready: '#view-list .tag-button', refresh: '#view-refresh' },
      { url: '?view=channels', path: '/channels', ready: '#view-list .channel-card', refresh: '#view-refresh' },
      { url: '?view=user&id=FixtureUser', path: '/u/FixtureUser', ready: '#view-profile .profile-name', refresh: '#view-refresh' },
      { url: '?view=comments&type=topic&id=4', path: '/comments/topic/4', ready: '#comments-list .comment-item', refresh: '#comments-refresh' }
    ];

    for (const current of cases) {
      await page.goto(READER + current.url);
      await expect(page.locator(current.ready).first()).toBeVisible();
      expect(callsTo(api, current.path), current.path + ' initial read').toHaveLength(1);

      const refresh = page.locator(current.refresh);
      await expect(refresh).toBeVisible();
      await refresh.click();

      await expect.poll(
        () => callsTo(api, current.path).length,
        { message: current.path + ' must be fetched again on refresh' }
      ).toBe(2);
    }
  });
});
