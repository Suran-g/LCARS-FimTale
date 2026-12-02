/**
 * Reading, read-only comments and local continue-reading.
 *
 * Every request is answered from the synthetic interception layer. The
 * fixtures are invented; no test contacts FimTale or uses real credentials.
 */
import { test, expect } from '@playwright/test';
import { installApiMock } from '../helpers/api-mock.mjs';
import { FIXTURE_CREDENTIALS, novelWork4, chapter5 } from '../fixtures/api.mjs';

const READER = '/novel-reader.html';
const PROGRESS_KEY = 'lcars_reading_progress_v1';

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

/** Click a home control without Playwright auto-scrolling the page first. */
async function clickHome(page) {
  await page.evaluate(() => {
    const candidates = Array.from(document.querySelectorAll('[data-reader-action="home"]'));
    const target = candidates.find((node) => node.getClientRects().length > 0) || candidates[0];
    if (target) { target.click(); }
  });
}

async function visibleSections(page) {
  return page.evaluate((ids) => ids.filter((id) => {
    const node = document.getElementById(id);
    return Boolean(node) && getComputedStyle(node).display !== 'none';
  }), SECTION_IDS);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function tallChapter(paragraphs = 160) {
  const fixture = clone(chapter5);
  fixture.TopicInfo.Content = Array.from({ length: paragraphs }, (_, index) =>
    '<p>Fixture paragraph ' + index + ' with enough prose to make the chapter scrollable.</p>'
  ).join('');
  return fixture;
}

async function storedEntries(page) {
  return page.evaluate((key) => {
    const raw = localStorage.getItem(key);
    if (!raw) { return null; }
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : parsed.entries;
  }, PROGRESS_KEY);
}

test.describe('read view score and home list state', () => {
  test('derived score is labelled LCARS Score and shown when engagement data exists', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page);

    await page.goto(READER + '?view=read&id=4');
    await expect(page.locator('#novel-title')).toHaveText('Fixture Work');
    await expect(page.locator('.score-box .label')).toHaveText('LCARS Score');
    await expect(page.locator('.score-box .label')).not.toHaveText('Score');
    await expect(page.locator('#novel-score')).not.toHaveText('--');
  });

  test('derived score shows -- when the response carries no engagement data', async ({ page }) => {
    await seedCredentials(page);
    const withoutEngagement = clone(novelWork4);
    delete withoutEngagement.TopicInfo.Views;
    delete withoutEngagement.TopicInfo.Upvotes;
    delete withoutEngagement.TopicInfo.Followers;
    delete withoutEngagement.TopicInfo.Comments;
    delete withoutEngagement.TopicInfo.Downvotes;
    await installApiMock(page, { '/t/4': withoutEngagement });

    await page.goto(READER + '?view=read&id=4');
    await expect(page.locator('#novel-title')).toHaveText('Fixture Work');
    await expect(page.locator('.score-box .label')).toHaveText('LCARS Score');
    await expect(page.locator('#novel-score')).toHaveText('--');
  });

  test('home list hosts reset aria-busy after the loading state', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page);

    await page.goto(READER);
    await expect(page.locator('#default-hot-list .hot-item')).toHaveCount(3);
    await expect(page.locator('#default-latest-list .novel-list-item')).toHaveCount(2);
    await expect(page.locator('#default-hot-list')).toHaveAttribute('aria-busy', 'false');
    await expect(page.locator('#default-latest-list')).toHaveAttribute('aria-busy', 'false');
  });
});


test.describe('core response shape boundaries', () => {
  test('a home response without any documented list array is unsupported', async ({ page }) => {
    await seedCredentials(page);

    for (const body of [{}, [], { Status: 1, SomethingElse: [] }]) {
      await installApiMock(page, { '/': body });
      await page.goto(READER);
      await expect(page.locator('#default-hot-list .novel-state-unsupported')).toBeVisible();
      await expect(page.locator('#default-latest-list .novel-state-unsupported')).toBeVisible();
      await expect(page.locator('#default-hot-list .novel-state-empty')).toHaveCount(0);
    }
  });

  test('a home response with only editor and announcement arrays renders them and per-list empty states', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page, {
      '/': {
        EditorRecommendTopicArray: [{ ID: 101, Title: 'Fixture Editor Only' }],
        AnnouncementArray: [{ ID: 201, Title: 'Fixture Announcement Only' }]
      }
    });

    await page.goto(READER);
    await expect(page.locator('#default-recommend-section')).toBeVisible();
    await expect(page.locator('#default-recommend-list .recommend-card')).toHaveCount(1);
    await expect(page.locator('#default-announce-section')).toBeVisible();
    await expect(page.locator('#default-announce-list li')).toContainText('Fixture Announcement Only');
    await expect(page.locator('#default-hot-list .novel-state-empty')).toBeVisible();
    await expect(page.locator('#default-latest-list .novel-state-empty')).toBeVisible();
  });

  test('valid empty home arrays are per-list empty states, not a shape failure', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page, {
      '/': {
        EditorRecommendTopicArray: [],
        AnnouncementArray: [],
        NewlyPostTopicArray: [],
        NewlyUpdateTopicArray: []
      }
    });

    await page.goto(READER);
    await expect(page.locator('#default-recommend-list .novel-state-empty')).toBeVisible();
    await expect(page.locator('#default-announce-list .novel-state')).toContainText('公告');
    await expect(page.locator('#default-hot-list .novel-state-empty')).toBeVisible();
    await expect(page.locator('#default-latest-list .novel-state-empty')).toBeVisible();
    await expect(page.locator('#default-section .novel-state-unsupported')).toHaveCount(0);
  });

  test('a work response without TopicInfo or a usable flat map is unsupported, not Unknown Novel', async ({ page }) => {
    await seedCredentials(page);

    for (const body of [{}, [], { Status: 1 }, { TopicInfo: {} }, { TopicInfo: [] }]) {
      await installApiMock(page, { '/t/4': body });
      await page.goto(READER + '?view=read&id=4');
      await expect(page.locator('#novel-body .novel-state-unsupported')).toBeVisible();
      await expect(page.locator('#novel-body')).toContainText('无法识别');
      await expect(page.locator('#novel-title')).not.toHaveText('Unknown Novel');
      await expect(page.locator('#novel-body')).not.toContainText('No content available');
    }
  });
});

test.describe('direct chapter recovery', () => {
  test('a chapter response with Menu and ParentInfo recovers the main work for prev navigation', async ({ page }) => {
    await seedCredentials(page);
    const api = await installApiMock(page);

    await page.goto(READER + '?view=read&id=4&chapter=5');
    await expect(page.locator('#novel-title')).toHaveText('Fixture Chapter Two');
    await expect(page.locator('#prev-btn')).toBeEnabled();
    await expect(page.locator('#chapter-nav-note')).toBeHidden();

    await page.locator('#prev-btn').click();
    await expect(page).toHaveURL(/[?&]view=read&id=4(?:&|$)/);
    await expect(page.locator('#novel-title')).toHaveText('Fixture Work');
    expect(api.calls.filter((call) => call.path === '/t/4')).toHaveLength(1);
    expect(api.calls.filter((call) => call.path === '/t/5')).toHaveLength(1);
  });

  test('a chapter without Menu disables navigation with an explanation and never misroutes', async ({ page }) => {
    await seedCredentials(page);
    const withoutMenu = clone(chapter5);
    delete withoutMenu.Menu;
    const api = await installApiMock(page, {
      '/t/5': withoutMenu,
      '/t/4': novelWork4
    });

    await page.goto(READER + '?view=read&id=4&chapter=5');
    await expect(page.locator('#novel-title')).toHaveText('Fixture Chapter Two');
    await expect(page.locator('#prev-btn')).toBeDisabled();
    await expect(page.locator('#next-btn')).toBeDisabled();
    await expect(page.locator('#chapter-nav-note')).toBeVisible();
    await expect(page.locator('#chapter-nav-note')).toContainText('目录');
    // No automatic request may rewrite the chapter id into the main work id.
    expect(api.calls.map((call) => call.path)).toEqual(['/t/5']);

    // The explicit recovery action is allowed to open the work whose id was
    // recovered from ParentInfo.
    await page.locator('#chapter-nav-note .read-recover-btn').click();
    await expect(page).toHaveURL(/[?&]view=read&id=4(?:&|$)/);
    await expect(page.locator('#novel-title')).toHaveText('Fixture Work');
    expect(api.calls.filter((call) => call.path === '/t/4')).toHaveLength(1);
    await expect(page.locator('#next-btn')).toBeEnabled();
  });
});

test.describe('failed read retry', () => {
  test('retry preserves the original main-work and chapter route', async ({ page }) => {
    await seedCredentials(page);
    let attempts = 0;
    const api = await installApiMock(page, {
      '/t/5': () => {
        attempts += 1;
        if (attempts === 1) {
          return { status: 400, body: { Status: 0, ErrorCode: 400, ErrorMessage: 'synthetic chapter failure' } };
        }
        return chapter5;
      }
    });

    await page.goto(READER + '?view=read&id=4&chapter=5');
    await expect(page.locator('#novel-body .novel-state-error')).toBeVisible();
    await expect(page).toHaveURL(/[?&]view=read&id=4&chapter=5/);

    await page.locator('#novel-body .novel-state-action').click();
    await expect(page.locator('#novel-title')).toHaveText('Fixture Chapter Two');
    await expect(page).toHaveURL(/[?&]view=read&id=4&chapter=5/);
    expect(api.calls.filter((call) => call.path === '/t/5')).toHaveLength(2);
    expect(api.calls.filter((call) => call.path === '/t/4')).toHaveLength(0);
  });
});

test.describe('local reading progress', () => {
  test('scroll position is saved, shown on home and restored after content renders', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page, { '/t/5': tallChapter() });

    await page.goto(READER + '?view=read&id=4&chapter=5');
    await expect(page.locator('#novel-title')).toHaveText('Fixture Chapter Two');
    await page.evaluate(() => window.scrollTo(0, 2500));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(1000);

    // Firefox/WebKit lay out the same fixture at different heights, so a fixed
    // ratio threshold encoded Chromium geometry instead of the save/restore
    // contract. Measure the ratio with the same formula the reader uses.
    const expectedScrollRatio = await page.evaluate(() => {
      const doc = document.documentElement;
      const viewport = window.innerHeight || doc.clientHeight || 0;
      const maximum = Math.max(0, doc.scrollHeight - viewport);
      if (maximum <= 0) { return 0; }
      return Math.max(0, Math.min(1, (window.scrollY || window.pageYOffset || 0) / maximum));
    });
    expect(expectedScrollRatio).toBeGreaterThan(0.1);

    await clickHome(page);
    await expect(page.locator('#default-section')).toBeVisible();
    await expect(page.locator('#home-progress')).toBeVisible();
    await expect(page.locator('#home-progress .progress-item')).toHaveCount(1);
    await expect(page.locator('#home-progress')).toContainText('Fixture Chapter Two');

    const entries = await storedEntries(page);
    expect(entries).toHaveLength(1);
    expect(String(entries[0].mainId)).toBe('4');
    expect(String(entries[0].chapterId)).toBe('5');
    expect(entries[0].scrollRatio).toBeGreaterThan(0.1);
    expect(Math.abs(entries[0].scrollRatio - expectedScrollRatio)).toBeLessThan(0.05);

    await page.locator('#home-progress .progress-open').click();
    await expect(page).toHaveURL(/[?&]view=read&id=4&chapter=5/);
    await expect(page.locator('#novel-title')).toHaveText('Fixture Chapter Two');
    await expect.poll(() => page.evaluate(() => window.scrollY), { timeout: 7000 }).toBeGreaterThan(1000);
  });

  test('Continue Reading is also shown on the catalog view and can remove or clear entries', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page);

    // Seed local progress after the first load so the later reload observes it;
    // an addInitScript would re-seed on every navigation, hiding a clear bug.
    await page.goto(READER);
    await page.evaluate((payload) => {
      localStorage.setItem('lcars_reading_progress_v1', JSON.stringify({
        version: 1,
        entries: payload
      }));
    }, [
      { mainId: 4, chapterId: 5, title: 'Fixture Chapter Two', scrollRatio: 0.4, updatedAt: 200 },
      { mainId: 7, chapterId: 7, title: 'Fixture Other Work', scrollRatio: 0.15, updatedAt: 100 }
    ]);
    await page.reload();
    await expect(page.locator('#home-progress .progress-item')).toHaveCount(2);

    await page.goto(READER + '?view=topics');
    await expect(page.locator('#catalog-progress')).toBeVisible();
    await expect(page.locator('#catalog-progress .progress-item')).toHaveCount(2);

    await page.locator('#catalog-progress .progress-remove').first().click();
    await expect(page.locator('#catalog-progress .progress-item')).toHaveCount(1);
    await expect(page.locator('#catalog-progress')).not.toContainText('Fixture Chapter Two');

    await page.locator('#catalog-progress .progress-clear').click();
    await expect(page.locator('#catalog-progress')).toBeHidden();
    expect(await storedEntries(page)).toBeNull();

    await page.reload();
    await expect(page.locator('#catalog-progress')).toBeHidden();
  });

  test('a stale read navigation never restores scroll or writes progress', async ({ page }) => {
    await page.addInitScript(() => {
      window.__scrollCalls = 0;
      const original = window.scrollTo;
      window.scrollTo = function () {
        window.__scrollCalls += 1;
        return original.apply(window, arguments);
      };
    });
    await seedCredentials(page);
    await installApiMock(page, { '/t/5': { delay: 1000, body: tallChapter() } });

    await page.goto(READER + '?view=read&id=4&chapter=5');
    await expect(page.locator('#loading-indicator')).toBeVisible();
    await clickHome(page);
    await expect(page.locator('#default-hot-list .hot-item')).toHaveCount(3);

    await page.waitForTimeout(1300);
    expect(await page.evaluate(() => window.__scrollCalls)).toBe(0);
    expect(await storedEntries(page)).toBeNull();
  });

  test('storage refusal is visible while the chapter still renders', async ({ page }) => {
    await page.addInitScript(() => {
      const proto = Storage.prototype;
      const original = proto.setItem;
      proto.setItem = function (key, value) {
        if (this === window.localStorage) {
          throw new DOMException('storage blocked for test', 'QuotaExceededError');
        }
        return original.call(this, key, value);
      };
    });
    await seedCredentials(page);
    await installApiMock(page);

    await page.goto(READER + '?view=read&id=4');
    await expect(page.locator('#novel-title')).toHaveText('Fixture Work');
    await expect(page.locator('#novel-body')).toContainText('First fixture paragraph.');
    await expect(page.locator('#progress-status')).toBeVisible();
    await expect(page.locator('#progress-status')).toContainText('无法保存本地阅读进度');
  });
});

test.describe('read-only comments', () => {
  const hostileComment =
    '<p>Safe <strong>comment</strong></p>' +
    '<script>window.__commentScriptRan = true;</script>' +
    '<img src="x" onerror="window.__commentImgRan = true" alt="fixture">';

  test('renders authors, time, sanitized content and an official reply link without an unverified pager', async ({ page }) => {
    await seedCredentials(page);
    const api = await installApiMock(page, {
      '/comments/topic/4': (request) => {
        const current = Number(request.query.page) || 1;
        return {
          MainComment: null,
          CommentArray: [{
            ID: 600 + current,
            UserName: 'Fixture Reader ' + current,
            Content: current === 1 ? hostileComment : '<p>Second page comment.</p>',
            DateCreated: 1700000000,
            Upvotes: 3,
            Downvotes: 1
          }],
          Page: current,
          TotalPage: 2
        };
      }
    });

    await page.goto(READER + '?view=comments&type=topic&id=4');
    await expect(page.locator('#comments-section')).toBeVisible();
    expect(await visibleSections(page)).toEqual(['comments-section']);

    await expect(page.locator('#comments-list .comment-author')).toHaveText('Fixture Reader 1');
    await expect(page.locator('#comments-list .comment-time')).not.toHaveText('');
    await expect(page.locator('#comments-list .comment-content strong')).toHaveText('comment');
    await expect(page.locator('#comments-list script')).toHaveCount(0);
    await expect(page.locator('#comments-list [onerror]')).toHaveCount(0);
    expect(await page.evaluate(() => window.__commentScriptRan)).toBeUndefined();
    expect(await page.evaluate(() => window.__commentImgRan)).toBeUndefined();
    await expect(page.locator('#comments-list .comment-stats')).toContainText('赞 3');
    await expect(page.locator('#comments-list .comment-stats')).toContainText('踩 1');

    // Read-only: no form, input, textarea or fake write button.
    await expect(page.locator('#comments-section form, #comments-section input, #comments-section textarea')).toHaveCount(0);
    await expect(page.locator('#comments-section .comment-reply-button')).toHaveCount(0);

    const reply = page.locator('#comments-list .comments-external-link');
    await expect(reply).toHaveAttribute('href', 'https://fimtale.com/t/4');
    await expect(reply).toHaveAttribute('target', '_blank');
    await expect(reply).toHaveAttribute('rel', /noopener/);
    await expect(reply).toHaveAttribute('rel', /noreferrer/);

    // The unverified comments endpoint never renders an internal pager.
    await expect(page.locator('#comments-list .novel-page-indicator')).toHaveCount(0);

    // An explicit page in the URL is still sent; the UI does not fabricate it.
    await page.goto(READER + '?view=comments&type=topic&id=4&page=2');
    await expect(page.locator('#comments-list .comment-author')).toHaveText('Fixture Reader 2');
    await expect(page.locator('#comments-list')).toContainText('Second page comment.');
    await expect(page.locator('#comments-list .novel-page-indicator')).toHaveCount(0);

    const calls = api.calls.filter((call) => call.path === '/comments/topic/4');
    expect(calls.map((call) => call.query.page)).toEqual([undefined, '2']);
    for (const call of calls) {
      expect(call.method).toBe('GET');
      expect(call.query.APIKey).toBe('[redacted]');
    }
  });

  test('an unavailable comment endpoint degrades honestly without breaking reading', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page, {
      '/comments/topic/4': {
        status: 400,
        body: { Status: 0, ErrorCode: 400, ErrorMessage: 'synthetic comments failure' }
      }
    });

    await page.goto(READER + '?view=comments&type=topic&id=4');
    await expect(page.locator('#comments-state .novel-state-unsupported')).toBeVisible();
    await expect(page.locator('#comments-state')).toContainText('评论接口');
    await expect(page.locator('#comments-state')).toContainText('FimTale');
    await expect(page.locator('#comments-external a')).toHaveAttribute('href', 'https://fimtale.com/t/4');
    await expect(page.locator('#comments-list')).not.toContainText('synthetic comments failure');

    await page.goto(READER + '?view=read&id=4');
    await expect(page.locator('#novel-title')).toHaveText('Fixture Work');
    await expect(page.locator('#novel-body')).toContainText('First fixture paragraph.');
  });

  test('comments are requested only when the user opens the comments view', async ({ page }) => {
    await seedCredentials(page);
    const api = await installApiMock(page);

    await page.goto(READER);
    await expect(page.locator('#default-hot-list .hot-item')).toHaveCount(3);
    expect(api.calls.filter((call) => call.path.startsWith('/comments/'))).toHaveLength(0);

    await page.goto(READER + '?view=comments&type=topic&id=4');
    await expect(page.locator('#comments-list .comment-item')).toHaveCount(2);
    expect(api.calls.filter((call) => call.path === '/comments/topic/4')).toHaveLength(1);
  });

  test('an empty comment page is an honest empty state with the official entry', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page, {
      '/comments/topic/4': { MainComment: null, CommentArray: [], Page: 1, TotalPage: 1 }
    });

    await page.goto(READER + '?view=comments&type=topic&id=4');
    await expect(page.locator('#comments-list .novel-state-empty')).toBeVisible();
    await expect(page.locator('#comments-list .comments-external-link'))
      .toHaveAttribute('href', 'https://fimtale.com/t/4');
  });
});
