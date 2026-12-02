/**
 * Read-only account and taxonomy views.
 *
 * Favourites, history, tags, channels and users are unverified upstream
 * contracts; every response below is synthetic. These tests pin the honest
 * behaviour the UI must keep when the contract is missing, empty, malformed or
 * failing, and prove that nothing here performs a write.
 */
import { test, expect } from '@playwright/test';
import { installApiMock } from '../helpers/api-mock.mjs';
import { FIXTURE_CREDENTIALS, chapter5, commentsMainOnly, userPageWithWorks, userSimilarPage } from '../fixtures/api.mjs';

const READER = '/novel-reader.html';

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

async function expectSingleViewSection(page) {
  await expect(page.locator('#view-section')).toBeVisible();
  expect(await visibleSections(page)).toEqual(['view-section']);
}

const taggedWork = {
  TopicInfo: {
    ID: 301,
    Title: 'Fixture Tagged Work',
    UserName: 'Fixture Author A',
    IsChapter: false,
    WordCount: 900,
    Content: '<p>Tagged fixture body.</p>'
  },
  Menu: [],
  ParentInfo: { ID: 301 }
};

const taggedWork302 = clone(taggedWork);
taggedWork302.TopicInfo.ID = 302;
taggedWork302.ParentInfo.ID = 302;

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

test.describe('view navigation entries', () => {
  test('favourites, history, tags and channels are reachable; updates is not in navigation', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page);
    await page.goto(READER);
    await expect(page.locator('#default-hot-list .hot-item')).toHaveCount(3);

    for (const action of ['favorites', 'history', 'tags', 'channels']) {
      await expect(page.locator('[data-reader-action="' + action + '"]').first()).toBeVisible();
    }
    await expect(page.locator('[data-reader-action="updates"]')).toHaveCount(0);

    await page.locator('[data-reader-action="favorites"]').first().click();
    await expect(page).toHaveURL(/[?&]view=favorites(?:&|$)/);
    await expect(page.locator('#view-title')).toHaveText('我的收藏');
    await expectSingleViewSection(page);

    await page.locator('[data-reader-action="history"]').first().click();
    await expect(page).toHaveURL(/[?&]view=history(?:&|$)/);
    await expect(page.locator('#view-title')).toHaveText('阅读历史（只读）');
    await expectSingleViewSection(page);

    await page.locator('[data-reader-action="tags"]').first().click();
    await expect(page).toHaveURL(/[?&]view=tags(?:&|$)/);
    await expect(page.locator('#view-title')).toHaveText('标签列表');
    await expectSingleViewSection(page);

    await page.locator('[data-reader-action="channels"]').first().click();
    await expect(page).toHaveURL(/[?&]view=channels(?:&|$)/);
    await expect(page.locator('#view-title')).toHaveText('频道列表');
    await expectSingleViewSection(page);
  });
});

test.describe('favourites', () => {
  test('loads only on demand, renders the array and links management to the official site', async ({ page }) => {
    await seedCredentials(page);
    const api = await installApiMock(page);

    await page.goto(READER);
    await expect(page.locator('#default-hot-list .hot-item')).toHaveCount(3);
    expect(api.calls.filter((call) => call.path === '/favorites')).toHaveLength(0);

    await page.locator('[data-reader-action="favorites"]').first().click();
    await expect(page.locator('#view-list .novel-list-item')).toHaveCount(2);
    await expect(page.locator('#view-list')).toContainText('Fixture Work');
    await expect(page.locator('#view-external .comments-external-link'))
      .toHaveAttribute('href', 'https://fimtale.com/');
    await expect(page.locator('#view-external')).toContainText('FimTale');

    const calls = api.calls.filter((call) => call.path === '/favorites');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: 'GET', path: '/favorites', hasCredentials: true });
    expect(calls[0].query.page).toBeUndefined();
    expect(calls[0].query.APIKey).toBe('[redacted]');

    // A work row must open its own id, not route home with an object id.
    await page.locator('#view-list .novel-list-item').first().click();
    await expect(page).toHaveURL(/[?&]view=read&id=4(?:&|$)/);
    await expect(page.locator('#novel-title')).toHaveText('Fixture Work');
  });

  test('empty array is an empty state, and a missing or wrong-shaped array is unsupported', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page, {
      '/favorites': { FavoriteArray: [], Page: 1, TotalPage: 1 }
    });
    await page.goto(READER + '?view=favorites');
    await expect(page.locator('#view-state .novel-state-empty')).toBeVisible();
    await expect(page.locator('#view-list .novel-list-item')).toHaveCount(0);
    await expect(page.locator('#view-external .comments-external-link'))
      .toHaveAttribute('href', 'https://fimtale.com/');

    // The unverified endpoint does not render an internal pager even when the
    // response reports more pages; the official management link is the path.
    await installApiMock(page, {
      '/favorites': { FavoriteArray: [], Page: 1, TotalPage: 2 }
    });
    await page.goto(READER + '?view=favorites');
    await expect(page.locator('#view-state .novel-state-empty')).toBeVisible();
    await expect(page.locator('#view-pagination .novel-page-indicator')).toHaveCount(0);
    await expect(page.locator('#view-external .comments-external-link')).toBeVisible();

    await installApiMock(page, { '/favorites': { FavoriteArray: 'not-an-array' } });
    await page.goto(READER + '?view=favorites');
    await expect(page.locator('#view-state .novel-state-unsupported')).toBeVisible();
    await expect(page.locator('#view-state .novel-state-empty')).toHaveCount(0);

    await installApiMock(page, { '/favorites': { Page: 1, TotalPage: 1 } });
    await page.goto(READER + '?view=favorites');
    await expect(page.locator('#view-state .novel-state-unsupported')).toBeVisible();
    await expect(page.locator('#view-list .novel-list-item')).toHaveCount(0);
  });

  test('honors an explicit URL page but never renders an unverified pager, and keeps failures unsupported', async ({ page }) => {
    await seedCredentials(page);
    const api = await installApiMock(page, {
      '/favorites': (request) => {
        const current = Number(request.query.page) || 1;
        return {
          FavoriteArray: [{ ID: 300 + current, Title: 'Fixture Favourite ' + current }],
          Page: current,
          TotalPage: 2
        };
      }
    });

    await page.goto(READER + '?view=favorites');
    await expect(page.locator('#view-list')).toContainText('Fixture Favourite 1');
    await expect(page.locator('#view-pagination .novel-page-indicator')).toHaveCount(0);
    expect(api.calls.filter((call) => call.path === '/favorites').map((call) => call.query.page))
      .toEqual([undefined]);

    await page.goto(READER + '?view=favorites&page=2');
    await expect(page.locator('#view-list')).toContainText('Fixture Favourite 2');
    await expect(page.locator('#view-pagination .novel-page-indicator')).toHaveCount(0);
    expect(api.calls.filter((call) => call.path === '/favorites').map((call) => call.query.page))
      .toEqual([undefined, '2']);

    await installApiMock(page, {
      '/favorites': { status: 400, body: { Status: 0, ErrorMessage: 'synthetic favourites failure' } }
    });
    await page.goto(READER + '?view=favorites');
    await expect(page.locator('#view-state .novel-state-unsupported')).toBeVisible();
    await expect(page.locator('#view-state')).toContainText('FimTale');
    await expect(page.locator('#view-list .novel-list-item')).toHaveCount(0);
  });
});

test.describe('history', () => {
  test('renders read-only history, honors an explicit URL page without an internal pager, and opens a work chapter without writing upstream', async ({ page }) => {
    await seedCredentials(page);
    const api = await installApiMock(page, {
      '/history': (request) => {
        const current = Number(request.query.page) || 1;
        return {
          HistoryTopics: [{
            ID: 4,
            Title: 'Fixture Work',
            LastReadChapter: current === 1 ? 5 : 4
          }],
          Page: current,
          TotalPage: 2
        };
      }
    });

    await page.goto(READER + '?view=history');
    await expect(page.locator('#view-title')).toHaveText('阅读历史（只读）');
    await expect(page.locator('#view-list')).toContainText('Fixture Work');
    await expect(page.locator('#view-note')).toContainText('只读');
    await expect(page.locator('#view-external .comments-external-link'))
      .toHaveAttribute('href', 'https://fimtale.com/');
    await expect(page.locator('#view-pagination .novel-page-indicator')).toHaveCount(0);
    expect(api.calls.filter((call) => call.path === '/history').map((call) => call.query.page))
      .toEqual([undefined]);

    await page.goto(READER + '?view=history&page=2');
    await expect(page.locator('#view-list')).toContainText('Fixture Work');
    await expect(page.locator('#view-pagination .novel-page-indicator')).toHaveCount(0);
    expect(api.calls.filter((call) => call.path === '/history').map((call) => call.query.page))
      .toEqual([undefined, '2']);

    await page.locator('#view-list .novel-list-item').first().click();
    await expect(page).toHaveURL(/[?&]view=read&id=4&chapter=4(?:&|$)/);

    for (const call of api.calls) {
      expect(call.method).toBe('GET');
    }
    // No write endpoint is ever contacted for history.
    expect(api.calls.some((call) => /history|progress/i.test(call.path) && call.method !== 'GET'))
      .toBe(false);
  });

  test('empty and wrong-shaped history are distinct honest states', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page, { '/history': { HistoryTopics: [], Page: 1, TotalPage: 1 } });
    await page.goto(READER + '?view=history');
    await expect(page.locator('#view-state .novel-state-empty')).toBeVisible();

    await installApiMock(page, { '/history': { HistoryTopics: { bad: true } } });
    await page.goto(READER + '?view=history');
    await expect(page.locator('#view-state .novel-state-unsupported')).toBeVisible();
    await expect(page.locator('#view-state .novel-state-empty')).toHaveCount(0);
  });
});

test.describe('tags', () => {
  test('lists tag names and opens tag detail by name with an encoded route and page', async ({ page }) => {
    await seedCredentials(page);
    const api = await installApiMock(page, {
      '/tag/%E7%A7%91%E5%B9%BB': (request) => {
        const current = Number(request.query.page) || 1;
        return {
          TopicArray: [{ ID: 700 + current, Title: 'Fixture Tagged Page ' + current }],
          Page: current,
          TotalPage: 2
        };
      },
      '/tag/fixture-tag-a': {
        status: 200,
        body: {
          TopicArray: [{ ID: 301, Title: 'Fixture Tagged A', UserName: 'Fixture Author A' }],
          Page: 1,
          TotalPage: 1
        }
      },
      '/t/301': { status: 200, body: taggedWork }
    });

    await page.goto(READER + '?view=tags');
    await expect(page.locator('#view-title')).toHaveText('标签列表');
    await expect(page.locator('#view-list .tag-button')).toHaveCount(2);
    await expect(page.locator('#view-list')).toContainText('fixture-tag-a');
    await expect(page.locator('#view-list')).toContainText('12');

    await page.locator('#view-list .tag-button', { hasText: 'fixture-tag-a' }).click();
    await expect(page).toHaveURL(/[?&]view=tag&id=fixture-tag-a(?:&|$)/);
    await expect(page.locator('#view-title')).toHaveText('标签：fixture-tag-a');
    await expect(page.locator('#view-list .novel-list-item')).toHaveCount(1);
    expect(api.calls.some((call) => call.path === '/tag/fixture-tag-a')).toBe(true);

    await page.locator('#view-list .novel-list-item').first().click();
    await expect(page).toHaveURL(/[?&]view=read&id=301(?:&|$)/);
    await expect(page.locator('#novel-title')).toHaveText('Fixture Tagged Work');

    // The unverified detail view sends page only when it is explicit in the
    // URL, and never renders its own pager.
    await page.goto(READER + '?view=tag&id=' + encodeURIComponent('科幻'));
    await expect(page.locator('#view-title')).toHaveText('标签：科幻');
    await expect(page.locator('#view-external .comments-external-link')).toBeVisible();
    await expect(page.locator('#view-pagination .novel-page-indicator')).toHaveCount(0);
    expect(api.calls.filter((call) => call.path === '/tag/%E7%A7%91%E5%B9%BB').map((call) => call.query.page))
      .toEqual([undefined]);

    await page.goto(READER + '?view=tag&id=' + encodeURIComponent('科幻') + '&page=2');
    await expect(page.locator('#view-list')).toContainText('Fixture Tagged Page 2');
    await expect(page.locator('#view-pagination .novel-page-indicator')).toHaveCount(0);
    expect(api.calls.filter((call) => call.path === '/tag/%E7%A7%91%E5%B9%BB').map((call) => call.query.page))
      .toEqual([undefined, '2']);
  });

  test('never treats a numeric tag id as a tag name and keeps shape failures unsupported', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page, {
      '/tags': { TagArray: [{ ID: 123, Count: 9 }], Page: 1, TotalPage: 1 }
    });
    await page.goto(READER + '?view=tags');
    await expect(page.locator('#view-state .novel-state-unsupported')).toBeVisible();
    await expect(page.locator('#view-list .tag-button')).toHaveCount(0);
    await expect(page.locator('#view-list')).not.toContainText('123');

    await installApiMock(page, { '/tags': { TagArray: [] } });
    await page.goto(READER + '?view=tags');
    await expect(page.locator('#view-state .novel-state-empty')).toBeVisible();

    await installApiMock(page, { '/tags': { TagArray: 'oops' } });
    await page.goto(READER + '?view=tags');
    await expect(page.locator('#view-state .novel-state-unsupported')).toBeVisible();
  });
});

test.describe('channels', () => {
  test('channel ids stay on the channel route and never enter /t/{id}', async ({ page }) => {
    await seedCredentials(page);
    const api = await installApiMock(page);

    await page.goto(READER + '?view=channels');
    await expect(page.locator('#view-title')).toHaveText('频道列表');
    await expect(page.locator('#view-list .channel-card')).toHaveCount(2);

    await page.locator('#view-list .channel-card', { hasText: 'Fixture Channel' }).first().click();
    await expect(page).toHaveURL(/[?&]view=channel&id=900(?:&|$)/);
    await expect(page.locator('#view-title')).toHaveText('Fixture Channel');

    expect(api.calls.some((call) => call.path === '/channel/900')).toBe(true);
    expect(api.calls.some((call) => call.path === '/t/900')).toBe(false);
    expect(api.calls.some((call) => call.path === '/t/901')).toBe(false);
  });

  test('channel detail renders info, works and collaborators, honoring only an explicit page', async ({ page }) => {
    await seedCredentials(page);
    const api = await installApiMock(page, {
      '/channel/900': (request) => {
        const current = Number(request.query.page) || 1;
        return {
          ChannelInfo: {
            ID: 900,
            Name: 'Fixture Channel',
            Intro: '<p>Synthetic <strong>channel</strong> introduction.</p>'
          },
          Collaborators: [{ UserName: 'Fixture Curator' }],
          TopicArray: [{ ID: 300 + current, Title: 'Fixture Channel Work ' + current }],
          Page: current,
          TotalPage: 2
        };
      },
      '/t/301': { status: 200, body: taggedWork },
      '/t/302': { status: 200, body: taggedWork302 }
    });

    await page.goto(READER + '?view=channel&id=900');
    await expect(page.locator('#view-title')).toHaveText('Fixture Channel');
    await expect(page.locator('#view-intro strong')).toHaveText('channel');
    await expect(page.locator('#view-list')).toContainText('Fixture Channel Work 1');
    await expect(page.locator('#view-collaborators')).toContainText('Fixture Curator');
    await expect(page.locator('#view-external .comments-external-link')).toBeVisible();
    await expect(page.locator('#view-pagination .novel-page-indicator')).toHaveCount(0);
    expect(api.calls.filter((call) => call.path === '/channel/900').map((call) => call.query.page))
      .toEqual([undefined]);

    await page.goto(READER + '?view=channel&id=900&page=2');
    await expect(page.locator('#view-list')).toContainText('Fixture Channel Work 2');
    await expect(page.locator('#view-pagination .novel-page-indicator')).toHaveCount(0);
    expect(api.calls.filter((call) => call.path === '/channel/900').map((call) => call.query.page))
      .toEqual([undefined, '2']);

    await page.locator('#view-list .novel-list-item').first().click();
    await expect(page).toHaveURL(/[?&]view=read&id=302(?:&|$)/);
    await expect(page.locator('#novel-title')).toHaveText('Fixture Tagged Work');
  });

  test('empty channel list and malformed channel detail are honest', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page, { '/channels': { ChannelArray: [], Page: 1, TotalPage: 1 } });
    await page.goto(READER + '?view=channels');
    await expect(page.locator('#view-state .novel-state-empty')).toBeVisible();

    await installApiMock(page, { '/channels': { ChannelArray: {} } });
    await page.goto(READER + '?view=channels');
    await expect(page.locator('#view-state .novel-state-unsupported')).toBeVisible();

    await installApiMock(page, {
      '/channel/900': { ChannelInfo: { ID: 900, Name: 'Fixture Channel' } }
    });
    await page.goto(READER + '?view=channel&id=900');
    await expect(page.locator('#view-state .novel-state-unsupported')).toBeVisible();
    await expect(page.locator('#view-list .novel-list-item')).toHaveCount(0);
  });
});


test.describe('view content safety', () => {
  test('remote channel and user introductions are sanitized, never executable markup', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page, {
      '/channel/900': {
        ChannelInfo: {
          ID: 900,
          Name: 'Fixture Channel',
          Intro: '<p>Safe intro.</p><script>window.__channelIntroScript=1;</script>' +
            '<img src=x onerror="window.__channelIntroImg=1" alt="">'
        },
        TopicArray: [{ ID: 301, Title: 'Fixture Hot A' }],
        Page: 1,
        TotalPage: 1
      },
      '/u/FixtureUser': {
        IsUser: true,
        UserInfo: {
          UserName: 'FixtureUser',
          UserIntro: '<p>Safe profile.</p><script>window.__userIntroScript=1;</script>' +
            '<img src=x onerror="window.__userIntroImg=1" alt="">'
        }
      }
    });

    await page.goto(READER + '?view=channel&id=900');
    await expect(page.locator('#view-intro')).toContainText('Safe intro.');
    await expect(page.locator('#view-intro script')).toHaveCount(0);
    await expect(page.locator('#view-intro [onerror]')).toHaveCount(0);
    expect(await page.evaluate(() => window.__channelIntroScript)).toBeUndefined();
    expect(await page.evaluate(() => window.__channelIntroImg)).toBeUndefined();

    await page.goto(READER + '?view=user&id=FixtureUser');
    await expect(page.locator('#view-profile .profile-intro')).toContainText('Safe profile.');
    await expect(page.locator('#view-profile script')).toHaveCount(0);
    await expect(page.locator('#view-profile [onerror]')).toHaveCount(0);
    expect(await page.evaluate(() => window.__userIntroScript)).toBeUndefined();
    expect(await page.evaluate(() => window.__userIntroImg)).toBeUndefined();
  });
});

test.describe('user profiles', () => {
  test('IsUser UserInfo renders a public profile with an official follow link and no write controls', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page);

    await page.goto(READER + '?view=user&id=FixtureUser');
    await expect(page.locator('#view-title')).toHaveText('FixtureUser');
    await expect(page.locator('#view-profile .profile-name')).toHaveText('FixtureUser');
    await expect(page.locator('#view-profile .profile-intro')).toContainText('Synthetic public profile.');
    await expect(page.locator('#view-profile .profile-stats')).toContainText('3 作品');
    await expect(page.locator('#view-profile .profile-stats')).toContainText('11 关注者');
    await expect(page.locator('#view-profile .profile-link'))
      .toHaveAttribute('href', 'https://fimtale.com/u/FixtureUser');
    await expect(page.locator('#view-section form, #view-section input, #view-section textarea')).toHaveCount(0);
    await expect(page.locator('#view-section button.follow, #view-section .follow-button')).toHaveCount(0);
  });

  test('IsUser false renders the similar-name UserArray as routed user entries', async ({ page }) => {
    await seedCredentials(page);
    const api = await installApiMock(page, {
      '/u/FixtureUser': userSimilarPage,
      '/u/FixtureUser2': {
        status: 200,
        body: {
          IsUser: true,
          UserInfo: { UserName: 'FixtureUser2', UserIntro: 'Second synthetic profile.', Topics: 1 }
        }
      }
    });

    await page.goto(READER + '?view=user&id=FixtureUser');
    await expect(page.locator('#view-list .user-similar-item')).toHaveCount(2);
    await page.locator('#view-list .user-similar-item', { hasText: 'FixtureUser2' }).click();
    await expect(page).toHaveURL(/[?&]view=user&id=FixtureUser2(?:&|$)/);
    await expect(page.locator('#view-profile .profile-name')).toHaveText('FixtureUser2');
    expect(api.calls.some((call) => call.path === '/u/FixtureUser2')).toBe(true);
  });

  test('a public works array is rendered as safe topic cards and opens its topic', async ({ page }) => {
    await seedCredentials(page);
    const api = await installApiMock(page, { '/u/FixtureUser': userPageWithWorks });
    await page.goto(READER + '?view=user&id=FixtureUser');

    await expect(page.locator('#view-profile .profile-name')).toHaveText('FixtureUser');
    const works = page.locator('#view-profile .novel-list-item');
    await expect(works).toHaveCount(2);
    await expect(works.first()).toContainText('Fixture Work');
    await expect(page.locator('#view-state')).not.toContainText('公开作品需前往');
    await expect(page.locator('#view-external .comments-external-link'))
      .toHaveAttribute('href', 'https://fimtale.com/u/FixtureUser');

    await works.first().click();
    await expect(page).toHaveURL(/[?&]view=read&id=4(?:&|$)/);
    expect(api.calls.some((call) => call.path === '/u/FixtureUser')).toBe(true);
  });

  test('a user response without a works array states that works are on FimTale', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page);
    await page.goto(READER + '?view=user&id=FixtureUser');

    await expect(page.locator('#view-profile .profile-name')).toHaveText('FixtureUser');
    await expect(page.locator('#view-state .novel-state-empty')).toBeVisible();
    await expect(page.locator('#view-state')).toContainText('公开作品需前往 FimTale 查看');
    await expect(page.locator('#view-external .comments-external-link'))
      .toHaveAttribute('href', 'https://fimtale.com/u/FixtureUser');
    await expect(page.locator('#view-profile .novel-list-item')).toHaveCount(0);
  });

  test('a malformed public works array is unsupported, not silently omitted', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page, {
      '/u/FixtureUser': Object.assign({}, userPageWithWorks, { TopicArray: 'oops' })
    });
    await page.goto(READER + '?view=user&id=FixtureUser');

    await expect(page.locator('#view-profile .profile-name')).toHaveText('FixtureUser');
    await expect(page.locator('#view-state .novel-state-unsupported')).toBeVisible();
    await expect(page.locator('#view-state')).toContainText('公开作品');
    await expect(page.locator('#view-profile .novel-list-item')).toHaveCount(0);
  });

  test('a missing or invalid IsUser shape is unsupported, not an empty profile', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page, { '/u/FixtureUser': {} });
    await page.goto(READER + '?view=user&id=FixtureUser');
    await expect(page.locator('#view-state .novel-state-unsupported')).toBeVisible();
    await expect(page.locator('#view-profile')).toHaveCount(0);

    await installApiMock(page, { '/u/FixtureUser': { IsUser: true } });
    await page.goto(READER + '?view=user&id=FixtureUser');
    await expect(page.locator('#view-state .novel-state-unsupported')).toBeVisible();
  });

  test('the read view exposes its author as a routed public-profile entry', async ({ page }) => {
    await seedCredentials(page);
    const api = await installApiMock(page, {
      '/u/Fixture%20Author': {
        status: 200,
        body: {
          IsUser: true,
          UserInfo: { UserName: 'Fixture Author', UserIntro: 'Synthetic author profile.' }
        }
      }
    });

    await page.goto(READER + '?view=read&id=4');
    await expect(page.locator('#novel-title')).toHaveText('Fixture Work');
    const entry = page.locator('#extra-info-section [data-reader-action="user"]').first();
    await expect(entry).toBeVisible();
    await entry.click();
    await expect(page).toHaveURL(/[?&]view=user&id=Fixture(?:%20|\+)Author(?:&|$)/);
    await expect(page.locator('#view-profile .profile-name')).toHaveText('Fixture Author');
    expect(api.calls.some((call) => call.path === '/u/Fixture%20Author')).toBe(true);
  });
});

test.describe('conditional updates', () => {
  test('an unverified updates contract shows unsupported, links to FimTale and sends no request', async ({ page }) => {
    await seedCredentials(page);
    const api = await installApiMock(page);

    await page.goto(READER + '?view=updates&id=FixtureTag');
    await expect(page.locator('#view-title')).toContainText('动态');
    await expect(page.locator('#view-state .novel-state-unsupported')).toBeVisible();
    await expect(page.locator('#view-state')).toContainText('FimTale');
    await expect(page.locator('#view-external .comments-external-link'))
      .toHaveAttribute('href', 'https://fimtale.com/');
    expect(api.calls.filter((call) => call.path.startsWith('/updates')).length).toBe(0);
    await expect(page.locator('[data-reader-action="updates"]')).toHaveCount(0);
  });
});

test.describe('no credentials', () => {
  test('every ancillary view shows one configuration CTA and sends no FimTale request', async ({ page }) => {
    const api = await installApiMock(page);

    const routes = [
      '?view=favorites',
      '?view=history',
      '?view=tags',
      '?view=tag&id=FixtureTag',
      '?view=channels',
      '?view=channel&id=900',
      '?view=user&id=FixtureUser'
    ];

    for (const query of routes) {
      await page.goto(READER + query);
      await expect(page.locator('#view-state .novel-state-no-credentials'), query).toBeVisible();
      await expect(page.locator('#view-state .novel-state-action'), query).toHaveAttribute('href', 'api-config.html');
    }

    expect(api.calls).toHaveLength(0);
  });
});

test.describe('comments shape and entry', () => {
  test('MainComment is rendered when CommentArray is empty, without an unverified pager', async ({ page }) => {
    await seedCredentials(page);
    const api = await installApiMock(page, {
      '/comments/topic/4': (request) => {
        const current = Number(request.query.page) || 1;
        return Object.assign({}, commentsMainOnly, { Page: current });
      }
    });

    await page.goto(READER + '?view=comments&type=topic&id=4');
    await expect(page.locator('#comments-list .comment-main')).toBeVisible();
    await expect(page.locator('#comments-list .comment-main')).toContainText('Fixture OP');
    await expect(page.locator('#comments-list .comment-main')).toContainText('Main topic post.');
    await expect(page.locator('#comments-list .novel-state-empty')).toBeVisible();
    await expect(page.locator('#comments-list .novel-page-indicator')).toHaveCount(0);
    await expect(page.locator('#comments-list .comments-external-link'))
      .toHaveAttribute('href', 'https://fimtale.com/t/4');
    expect(api.calls.filter((call) => call.path === '/comments/topic/4').map((call) => call.query.page))
      .toEqual([undefined]);
  });

  test('a comment envelope whose list is not an array is unsupported', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page, {
      '/comments/topic/4': { MainComment: null, CommentArray: { bad: true }, Page: 1, TotalPage: 1 }
    });
    await page.goto(READER + '?view=comments&type=topic&id=4');
    await expect(page.locator('#comments-state .novel-state-unsupported')).toBeVisible();
    await expect(page.locator('#comments-list .comment-item')).toHaveCount(0);
    await expect(page.locator('#comments-list')).not.toContainText('bad');
  });

  test('the read view offers a native in-app comments entry for the main work', async ({ page }) => {
    await seedCredentials(page);
    const api = await installApiMock(page);

    await page.goto(READER + '?view=read&id=4');
    await expect(page.locator('#novel-title')).toHaveText('Fixture Work');
    const entry = page.locator('#comments-btn');
    await expect(entry).toBeVisible();
    await expect(entry).toHaveJSProperty('tagName', 'BUTTON');
    await entry.click();
    await expect(page).toHaveURL(/[?&]view=comments&id=4&type=topic(?:&|$)/);
    await expect(page.locator('#comments-list .comment-item')).toHaveCount(2);
    expect(api.calls.filter((call) => call.path === '/comments/topic/4')).toHaveLength(1);

    // A chapter routes to its main work's comments, never to the chapter id.
    await page.goto(READER + '?view=read&id=4&chapter=5');
    await expect(page.locator('#novel-title')).toHaveText('Fixture Chapter Two');
    await page.locator('#comments-btn').click();
    await expect(page).toHaveURL(/[?&]view=comments&id=4&type=topic(?:&|$)/);
  });

  test('a chapter without ParentInfo cannot route comments to its chapter id', async ({ page }) => {
    await seedCredentials(page);
    const orphanChapter = clone(chapter5);
    delete orphanChapter.ParentInfo;
    const api = await installApiMock(page, { '/t/5': orphanChapter });

    await page.goto(READER + '?view=read&id=5&chapter=5');
    await expect(page.locator('#novel-title')).toHaveText('Fixture Chapter Two');
    await expect(page.locator('#comments-btn')).toBeDisabled();
    await expect(page.locator('#comments-entry-note')).toBeVisible();
    await expect(page.locator('#comments-entry-note')).toContainText('所属作品');

    // Even a programmatic click must not navigate or request comments.
    await page.evaluate(() => document.getElementById('comments-btn').click());
    await page.waitForTimeout(150);
    await expect(page).toHaveURL(/[?&]view=read&id=5&chapter=5(?:&|$)/);
    expect(api.calls.filter((call) => call.path.startsWith('/comments/'))).toHaveLength(0);
  });
});

test.describe('local progress storage warnings', () => {
  test('a refused storage read is surfaced on home and catalog progress hosts', async ({ page }) => {
    await page.addInitScript(() => {
      const proto = Storage.prototype;
      const original = proto.getItem;
      proto.getItem = function (key) {
        if (this === window.localStorage) {
          throw new DOMException('fixture read refused', 'SecurityError');
        }
        return original.call(this, key);
      };
    });
    await seedCredentials(page);
    await installApiMock(page);

    await page.goto(READER);
    await expect(page.locator('#home-progress')).toBeVisible();
    await expect(page.locator('#home-progress')).toContainText('无法读取本地阅读进度');

    await page.goto(READER + '?view=topics');
    await expect(page.locator('#catalog-progress')).toBeVisible();
    await expect(page.locator('#catalog-progress')).toContainText('无法读取本地阅读进度');
  });

  test('a refused remove or clear is surfaced instead of silently doing nothing', async ({ page }) => {
    await page.addInitScript(() => {
      const payload = JSON.stringify({
        version: 1,
        entries: [
          { mainId: 4, chapterId: 5, title: 'Fixture Chapter Two', scrollRatio: 0.4, updatedAt: 200 },
          { mainId: 7, chapterId: 7, title: 'Fixture Other Work', scrollRatio: 0.15, updatedAt: 100 }
        ]
      });
      localStorage.setItem('lcars_reading_progress_v1', payload);
      const proto = Storage.prototype;
      const originalSet = proto.setItem;
      const originalRemove = proto.removeItem;
      proto.setItem = function (key, value) {
        if (this === window.localStorage && key === 'lcars_reading_progress_v1') {
          throw new DOMException('fixture write refused', 'QuotaExceededError');
        }
        return originalSet.call(this, key, value);
      };
      proto.removeItem = function (key) {
        if (this === window.localStorage && key === 'lcars_reading_progress_v1') {
          throw new DOMException('fixture removal refused', 'SecurityError');
        }
        return originalRemove.call(this, key);
      };
    });
    await seedCredentials(page);
    await installApiMock(page);

    await page.goto(READER + '?view=topics');
    await expect(page.locator('#catalog-progress .progress-item')).toHaveCount(2);
    await page.locator('#catalog-progress .progress-remove').first().click();
    await expect(page.locator('#catalog-progress')).toContainText('无法更新本地阅读进度');
    await expect(page.locator('#catalog-progress .progress-item')).toHaveCount(2);

    await page.locator('#catalog-progress .progress-clear').click();
    await expect(page.locator('#catalog-progress')).toContainText('无法更新本地阅读进度');
    await expect(page.locator('#catalog-progress .progress-item')).toHaveCount(2);
  });

  test('an unavailable localStorage accessor is surfaced on home and catalog hosts', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, 'localStorage', {
        configurable: true,
        get() {
          throw new DOMException('fixture localStorage blocked', 'SecurityError');
        }
      });
    });
    await seedCredentials(page);
    await installApiMock(page);

    await page.goto(READER);
    await expect(page.locator('#home-progress')).toBeVisible();
    await expect(page.locator('#home-progress')).toContainText('无法读取本地阅读进度');
    await expect(page.locator('#home-progress .progress-item')).toHaveCount(0);

    await page.goto(READER + '?view=topics');
    await expect(page.locator('#catalog-progress')).toBeVisible();
    await expect(page.locator('#catalog-progress')).toContainText('无法读取本地阅读进度');
    await expect(page.locator('#catalog-progress .progress-item')).toHaveCount(0);
  });
});
