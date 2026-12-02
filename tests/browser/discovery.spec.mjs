/**
 * Discovery, search, sorting, pagination and shared state components.
 *
 * Every request is answered by the synthetic interception layer; no test
 * touches FimTale. The fixtures below invent their own topic lists so paging,
 * filtering and page-size claims can be asserted exactly.
 */
import { test, expect } from '@playwright/test';
import { installApiMock } from '../helpers/api-mock.mjs';
import { FIXTURE_CREDENTIALS, homePage } from '../fixtures/api.mjs';

const READER = '/novel-reader.html';

const SECTION_IDS = [
  'novel-display',
  'novel-list-section',
  'hot-section',
  'latest-section',
  'default-section',
  'search-section',
  'view-section'
];

async function seedCredentials(page) {
  await page.addInitScript((credentials) => {
    sessionStorage.setItem('lcars_novel_api_key', credentials.apiKey);
    sessionStorage.setItem('lcars_novel_api_pass', credentials.apiPass);
  }, FIXTURE_CREDENTIALS);
}

function topic(id, title, extra = {}) {
  return Object.assign({
    ID: id,
    Title: title,
    UserName: 'Fixture Author ' + id,
    Views: 100 + id,
    WordCount: 1000 + id
  }, extra);
}

function pageItems(pageNumber, count, prefix = 'P') {
  return Array.from({ length: count }, (_, index) => topic(
    pageNumber * 1000 + index,
    prefix + pageNumber + '-' + (index + 1)
  ));
}

async function visibleSections(page) {
  return page.evaluate((ids) => ids.filter((id) => {
    const node = document.getElementById(id);
    return Boolean(node) && getComputedStyle(node).display !== 'none';
  }), SECTION_IDS);
}

test.describe('discovery listing', () => {
  test('pages through /topics and reports current-page counts, never a site total', async ({ page }) => {
    await seedCredentials(page);
    const api = await installApiMock(page, {
      '/topics': (request) => {
        const current = Number(request.query.page) || 1;
        return { TopicArray: pageItems(current, 5), Page: current, TotalPage: 3 };
      }
    });

    await page.goto(READER + '?view=topics');
    await expect(page.locator('#novel-list-section')).toBeVisible();
    expect(await visibleSections(page)).toEqual(['novel-list-section']);
    await expect(page.locator('#catalog-title')).toContainText('发现');
    await expect(page.locator('#catalog-title')).not.toContainText('Novel Catalog');

    await expect(page.locator('#catalog-list .novel-list-item')).toHaveCount(5);
    await expect(page.locator('#catalog-list')).toContainText('P1-1');
    await expect(page.locator('#catalog-summary')).toContainText('第 1 / 3 页');
    await expect(page.locator('#catalog-summary')).toContainText('本页 5 项');
    await expect(page.locator('#catalog-summary')).not.toContainText('共 ');

    await page.locator('#catalog-pagination button', { hasText: '后一页' }).click();
    await expect(page).toHaveURL(/[?&]view=topics&page=2/);
    await expect(page.locator('#catalog-list')).toContainText('P2-1');
    await expect(page.locator('#catalog-summary')).toContainText('第 2 / 3 页');
    await expect(page.locator('#catalog-summary')).toContainText('本页 5 项');

    await page.locator('#catalog-pagination button', { hasText: '上一页' }).click();
    await expect(page).toHaveURL(/[?&]view=topics$/);
    await expect(page.locator('#catalog-list')).toContainText('P1-1');

    // Returning to page 1 inside the TTL is a cache hit, not a third request.
    const calls = api.calls.filter((call) => call.path === '/topics');
    expect(calls.map((call) => call.query.page)).toEqual(['1', '2']);
    for (const call of calls) {
      expect(call.query.keyword).toBeUndefined();
      expect(call.query.sort).toBeUndefined();
      expect(call.query.order).toBeUndefined();
      expect(call.query.limit).toBeUndefined();
      expect(call.query.APIKey).toBe('[redacted]');
    }
  });

  test('a discovery failure is an error state, not a mislabeled latest fallback', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page, {
      '/topics': {
        status: 400,
        body: { Status: 0, ErrorCode: 400, ErrorMessage: 'synthetic topics failure' }
      }
    });

    await page.goto(READER + '?view=topics');

    await expect(page.locator('#novel-list-section .novel-state-error')).toBeVisible();
    await expect(page.locator('#catalog-title')).toContainText('发现');
    await expect(page.locator('#catalog-title')).not.toContainText('Catalog');
    await expect(page.locator('#catalog-list')).not.toContainText('Fixture Latest A');
    await expect(page.locator('#catalog-list .novel-list-item')).toHaveCount(0);
  });
});

test.describe('search, sorting and pagination', () => {
  test('sends q/sortby/page, resets paging on sort and distinguishes empty results', async ({ page }) => {
    await seedCredentials(page);
    const api = await installApiMock(page, {
      '/topics': (request) => {
        const keyword = request.query.q || '';
        const current = Number(request.query.page) || 1;
        if (keyword === 'nothing') {
          return { TopicArray: [], Page: 1, TotalPage: 1 };
        }
        if (keyword === 'dragon') {
          return {
            TopicArray: pageItems(current, current === 1 ? 2 : 1, 'DRAGON'),
            Page: current,
            TotalPage: 2
          };
        }
        return { TopicArray: pageItems(1, 3), Page: 1, TotalPage: 1 };
      }
    });

    await page.goto(READER + '?view=search&q=dragon&sortby=views');
    await expect(page.locator('#search-section')).toBeVisible();
    await expect(page.locator('#search-input')).toHaveValue('dragon');
    await expect(page.locator('#search-sortby')).toHaveValue('views');
    await expect(page.locator('#search-results .novel-list-item')).toHaveCount(2);
    await expect(page.locator('#search-summary')).toContainText('第 1 / 2 页');
    await expect(page.locator('#search-summary')).toContainText('本页 2 项');
    await expect(page.locator('#search-summary')).not.toContainText('共 ');

    await page.locator('#search-pagination button', { hasText: '后一页' }).click();
    await expect(page).toHaveURL(/[?&]view=search&q=dragon&sortby=views&page=2/);
    await expect(page.locator('#search-results')).toContainText('DRAGON2-1');
    await expect(page.locator('#search-summary')).toContainText('第 2 / 2 页');

    await page.locator('#search-sortby').selectOption('wordcount');
    await expect(page).toHaveURL(/sortby=wordcount/);
    await expect(page).not.toHaveURL(/page=2/);
    await expect(page.locator('#search-sortby')).toHaveValue('wordcount');
    await expect(page.locator('#search-section .sort-note')).toContainText('未核对');
    await expect.poll(() => api.calls.some(
      (call) => call.query.q === 'dragon' && call.query.sortby === 'wordcount'
    )).toBe(true);

    await page.goto(READER + '?view=search&q=nothing');
    await expect(page.locator('#search-results .novel-state-empty')).toBeVisible();
    await expect(page.locator('#search-results')).toContainText('没有找到');
    await expect(page.locator('#search-results .novel-list-item')).toHaveCount(0);
    await expect(page.locator('#search-results')).not.toContainText('Mock Data');

    const calls = api.calls.filter((call) => call.path === '/topics');
    expect(calls[0].query.q).toBe('dragon');
    expect(calls[0].query.sortby).toBe('views');
    expect(calls[0].query.page).toBe('1');
    expect(calls.some((call) => call.query.q === 'dragon' && call.query.page === '2')).toBe(true);
    expect(calls.some((call) => call.query.q === 'dragon' && call.query.sortby === 'wordcount')).toBe(true);
    expect(calls.some((call) => call.query.q === 'nothing')).toBe(true);
    for (const call of calls) {
      expect(call.query.keyword).toBeUndefined();
      expect(call.query.sort).toBeUndefined();
      expect(call.query.order).toBeUndefined();
      expect(call.query.limit).toBeUndefined();
    }
  });

  test('request failures render a retryable error state distinct from empty', async ({ page }) => {
    await seedCredentials(page);
    let failing = true;
    const api = await installApiMock(page, {
      '/topics': () => failing
        ? { status: 400, body: { Status: 0, ErrorCode: 400, ErrorMessage: 'synthetic boom' } }
        : { TopicArray: pageItems(1, 2), Page: 1, TotalPage: 1 }
    });

    await page.goto(READER + '?view=search&q=dragon');

    const errorState = page.locator('#search-results .novel-state-error');
    await expect(errorState).toBeVisible();
    await expect(errorState).toHaveAttribute('role', 'alert');
    await expect(errorState).toContainText('加载失败');
    await expect(page.locator('#search-results .novel-state-empty')).toHaveCount(0);

    failing = false;
    await errorState.getByRole('button', { name: '重试' }).click();

    await expect(page.locator('#search-results .novel-list-item')).toHaveCount(2);
    await expect(page.locator('#search-results .novel-state-error')).toHaveCount(0);
    expect(api.calls.filter((call) => call.path === '/topics').length).toBeGreaterThanOrEqual(2);
  });

  test('a derived LCARS Score is labelled and shown only when engagement data exists', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page, {
      '/topics': {
        TopicArray: [
          { ID: 701, Title: 'No engagement data', UserName: 'Fixture Author X' },
          {
            ID: 702,
            Title: 'With engagement',
            UserName: 'Fixture Author Y',
            Views: 100,
            Upvotes: 5,
            Followers: 2,
            Comments: 1
          }
        ],
        Page: 1,
        TotalPage: 1
      }
    });

    await page.goto(READER + '?view=topics');

    const cards = page.locator('#catalog-list .novel-topic-card');
    await expect(cards).toHaveCount(2);
    await expect(cards.nth(0).locator('.novel-topic-score')).toHaveCount(0);
    await expect(cards.nth(1).locator('.novel-topic-score')).toHaveText(/^LCARS Score \d+(\.\d+)?$/);
  });

  test('returns to the first page when an unknown page has no items', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page, {
      '/topics': (request) => {
        const current = Number(request.query.page) || 1;
        return {
          TopicArray: current > 2 ? [] : pageItems(current, 2),
          Page: current,
          TotalPage: 2
        };
      }
    });

    await page.goto(READER + '?view=search&q=dragon&page=3');

    const empty = page.locator('#search-results .novel-state-empty');
    await expect(empty).toBeVisible();
    await expect(empty).toContainText('第 3 页');
    await empty.getByRole('button', { name: '返回第 1 页' }).click();
    await expect(page).toHaveURL(/[?&]view=search&q=dragon$/);
    await expect(page.locator('#search-results .novel-list-item')).toHaveCount(2);
  });
});


test.describe('list response shape boundaries', () => {
  test('a malformed list envelope is unsupported, never a fake empty page', async ({ page }) => {
    await seedCredentials(page);

    for (const body of [{}, [], { TopicArray: 'oops' }, { Status: 1, SomethingElse: 'synthetic' }]) {
      await installApiMock(page, { '/topics': body });
      await page.goto(READER + '?view=topics');
      const state = page.locator('#catalog-list .novel-state-unsupported');
      await expect(state).toBeVisible();
      await expect(state).toContainText('无法识别');
      await expect(page.locator('#catalog-list .novel-state-empty')).toHaveCount(0);
      await expect(page.locator('#catalog-list .novel-list-item')).toHaveCount(0);
    }
  });

  test('a non-empty array whose rows have no usable id is unsupported', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page, { '/topics': { TopicArray: [{}], Page: 1, TotalPage: 1 } });

    await page.goto(READER + '?view=topics');
    await expect(page.locator('#catalog-list .novel-state-unsupported')).toBeVisible();
    await expect(page.locator('#catalog-list .novel-state-empty')).toHaveCount(0);
    await expect(page.locator('#catalog-list .novel-list-item')).toHaveCount(0);
  });

  test('a valid empty array stays an honest empty state', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page, { '/topics': { TopicArray: [], Page: 1, TotalPage: 1 } });

    await page.goto(READER + '?view=topics');
    await expect(page.locator('#catalog-list .novel-state-empty')).toBeVisible();
    await expect(page.locator('#catalog-list .novel-state-unsupported')).toHaveCount(0);
    await expect(page.locator('#catalog-list .novel-list-item')).toHaveCount(0);
  });

  test('a search response missing its list field is unsupported with an official link', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page, { '/topics': { Status: 1, Page: 1, TotalPage: 1 } });

    await page.goto(READER + '?view=search&q=dragon');
    const state = page.locator('#search-results .novel-state-unsupported');
    await expect(state).toBeVisible();
    await expect(state).toContainText('无法识别');
    const link = state.getByRole('link');
    await expect(link).toHaveAttribute('href', 'https://fimtale.com/');
    await expect(page.locator('#search-results .novel-list-item')).toHaveCount(0);
  });
});

test.describe('states and credentials', () => {
  test('no credentials render one configuration CTA and send zero requests', async ({ page }) => {
    const api = await installApiMock(page);

    await page.goto(READER + '?view=search&q=dragon');
    const searchState = page.locator('#search-section .novel-state-no-credentials');
    await expect(searchState).toBeVisible();
    await expect(page.locator('#search-results .novel-state')).toHaveCount(1);
    await expect(searchState.getByRole('link')).toHaveAttribute('href', 'api-config.html');
    await expect(page.locator('#search-results')).toContainText('API 配置页');

    await page.goto(READER);
    await expect(page.locator('#default-section .novel-state-no-credentials')).toHaveCount(1);
    await expect(page.locator('#default-hot-list .novel-state')).toHaveCount(0);
    await expect(page.locator('#default-latest-list .novel-state')).toHaveCount(0);

    await page.goto(READER + '?view=read&id=4');
    await expect(page.locator('#novel-body .novel-state-no-credentials')).toBeVisible();
    await expect(page.locator('#novel-display')).not.toContainText('Mock Data');
    await expect(page.locator('#novel-display')).not.toContainText('示例数据');

    expect(api.calls).toHaveLength(0);
  });

  test('unsupported search links to FimTale and never filters the current page', async ({ page }) => {
    await seedCredentials(page);
    const api = await installApiMock(page);

    await page.goto(READER + '?view=search');
    await page.evaluate(() => window.NovelAPI.setSearchSupport('unsupported'));
    await page.locator('#search-input').fill('dragon');
    await page.locator('#search-input').press('Enter');

    const state = page.locator('#search-results .novel-state-unsupported');
    await expect(state).toBeVisible();
    await expect(state).toContainText('主站');
    const link = state.getByRole('link');
    await expect(link).toHaveAttribute('href', 'https://fimtale.com/');
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', /noopener/);
    await expect(page.locator('#search-results .novel-list-item')).toHaveCount(0);
    expect(api.calls.filter((call) => call.path === '/topics')).toHaveLength(0);
  });

  test('an empty search uses inline validation instead of a blocking alert', async ({ page }) => {
    await seedCredentials(page);
    const api = await installApiMock(page);
    const dialogs = [];
    page.on('dialog', async (dialog) => {
      dialogs.push(dialog.message());
      await dialog.dismiss();
    });

    await page.goto(READER + '?view=search');
    await page.locator('#search-input').fill('   ');
    await page.locator('#search-input').press('Enter');

    await expect(page.locator('#search-validation')).toBeVisible();
    await expect(page.locator('#search-validation')).toContainText('请输入搜索关键词');
    await expect(page.locator('#search-input')).toBeFocused();
    await expect(page).toHaveURL(/[?&]view=search$/);
    await expect(page.locator('#search-results .novel-list-item')).toHaveCount(0);

    expect(dialogs).toEqual([]);
    expect(api.calls.filter((call) => call.path === '/topics')).toHaveLength(0);
  });
});

test.describe('input method editing', () => {
  test('Enter during Chinese IME composition is prevented and does not submit', async ({ page }) => {
    await seedCredentials(page);
    const api = await installApiMock(page);

    await page.goto(READER + '?view=search');

    const prevented = await page.locator('#search-input').evaluate((input) => {
      input.focus();
      input.value = '龙';
      const composing = new KeyboardEvent('keydown', {
        key: 'Enter', code: 'Enter', bubbles: true, cancelable: true, isComposing: true
      });
      input.dispatchEvent(composing);
      const legacy = new KeyboardEvent('keydown', {
        key: 'Enter', code: 'Enter', bubbles: true, cancelable: true
      });
      Object.defineProperty(legacy, 'keyCode', { value: 229 });
      input.dispatchEvent(legacy);
      return { composing: composing.defaultPrevented, legacy: legacy.defaultPrevented };
    });

    expect(prevented).toEqual({ composing: true, legacy: true });
    await page.waitForTimeout(150);
    await expect(page).toHaveURL(/[?&]view=search$/);
    expect(api.calls.filter((call) => call.path === '/topics')).toHaveLength(0);

    await page.locator('#search-input').press('Enter');
    await expect.poll(() => api.calls.filter((call) => call.path === '/topics').length).toBe(1);
    await expect(page).toHaveURL(/q=%E9%BE%99/);
    await expect(page.locator('#search-results .novel-list-item').first()).toBeVisible();
  });
});

test.describe('keyboard access', () => {
  test('topic cards and pagination are native controls operable with Enter', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page, {
      '/topics': (request) => {
        const current = Number(request.query.page) || 1;
        return { TopicArray: pageItems(current, 2), Page: current, TotalPage: 2 };
      }
    });

    await page.goto(READER + '?view=topics');

    const firstCard = page.locator('#catalog-list .novel-topic-card').first();
    await expect(firstCard).toHaveJSProperty('tagName', 'BUTTON');
    await firstCard.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/[?&]view=read&id=/);
    await expect(page.locator('#novel-display')).toBeVisible();

    await page.goBack();
    const nextButton = page.locator('#catalog-pagination button', { hasText: '后一页' });
    await expect(nextButton).toBeVisible();
    await nextButton.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/[?&]view=topics&page=2/);
    await expect(page.locator('#catalog-list')).toContainText('P2-1');

    await page.locator('#catalog-list .novel-topic-card').first().focus();
    await page.keyboard.press('Tab');
    const focus = await page.evaluate(() => {
      const active = document.activeElement;
      const style = getComputedStyle(active);
      return {
        tag: active ? active.tagName : '',
        outlineStyle: style.outlineStyle,
        outlineWidth: style.outlineWidth
      };
    });
    expect(['BUTTON', 'A']).toContain(focus.tag);
    expect(focus.outlineStyle).not.toBe('none');
    expect(parseFloat(focus.outlineWidth)).toBeGreaterThan(0);
  });
});

test.describe('refresh and generation guards', () => {
  test('manual refresh bypasses dedupe but still waits on the request gate', async ({ page }) => {
    await seedCredentials(page);
    const starts = [];
    const api = await installApiMock(page, {
      '/topics': () => {
        starts.push(Date.now());
        return {
          delay: 900,
          body: { TopicArray: pageItems(1, 3), Page: 1, TotalPage: 1 }
        };
      }
    });

    await page.goto(READER + '?view=topics');
    const refresh = page.locator('#catalog-refresh');
    await expect(refresh).toBeVisible();
    await refresh.click();
    await refresh.click();

    await expect.poll(
      () => api.calls.filter((call) => call.path === '/topics').length,
      { timeout: 6000 }
    ).toBe(3);
    await expect(page.locator('#catalog-list .novel-list-item')).toHaveCount(3);

    const gaps = starts.slice(1).map((value, index) => value - starts[index]);
    expect(gaps.length).toBe(2);
    for (const gap of gaps) {
      expect(gap).toBeGreaterThanOrEqual(250);
    }
  });

  test('a delayed discovery response cannot overwrite a later view', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page, {
      '/topics': { delay: 1000, body: { TopicArray: pageItems(1, 3), Page: 1, TotalPage: 1 } },
      '/': homePage
    });

    await page.goto(READER + '?view=topics');
    await expect(page.locator('#novel-list-section')).toBeVisible();
    await page.locator('[data-reader-action="hot"]').click();
    await expect(page.locator('#hot-list .hot-item')).toHaveCount(3);

    await page.waitForTimeout(1200);

    await expect(page.locator('#hot-section')).toBeVisible();
    await expect(page.locator('#novel-list-section')).toBeHidden();
    expect(await visibleSections(page)).toEqual(['hot-section']);
    await expect(page.locator('#catalog-list')).not.toContainText('P1-1');
  });
});

test.describe('history restoration', () => {
  test('discovery q/sort/page survive Back, Forward and reload', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page, {
      '/topics': (request) => {
        const keyword = request.query.q || '';
        const current = Number(request.query.page) || 1;
        return {
          TopicArray: pageItems(current, 2, keyword ? 'Q' : 'B'),
          Page: current,
          TotalPage: 2
        };
      }
    });

    await page.goto(READER + '?view=topics&sortby=views&page=2');
    await expect(page.locator('#discovery-sortby')).toHaveValue('views');
    await expect(page.locator('#catalog-list')).toContainText('B2-1');

    await page.locator('#discovery-input').fill('dragon');
    await page.locator('#discovery-form .search-btn').click();
    await expect(page).toHaveURL(/[?&]view=topics&q=dragon&sortby=views$/);
    await expect(page.locator('#catalog-list')).toContainText('Q1-1');
    await expect(page.locator('#catalog-list .novel-list-item')).toHaveCount(2);

    await page.goBack();
    await expect(page).toHaveURL(/[?&]view=topics&sortby=views&page=2$/);
    await expect(page.locator('#discovery-input')).toHaveValue('');
    await expect(page.locator('#catalog-list')).toContainText('B2-1');

    await page.reload();
    await expect(page.locator('#discovery-input')).toHaveValue('');
    await expect(page.locator('#catalog-list')).toContainText('B2-1');

    await page.goForward();
    await expect(page).toHaveURL(/[?&]view=topics&q=dragon&sortby=views$/);
    await expect(page.locator('#discovery-input')).toHaveValue('dragon');
    await expect(page.locator('#catalog-list')).toContainText('Q1-1');
  });
});

test.describe('hot and latest semantics', () => {
  test('hot/latest reject page>1 instead of rendering page one under a stale URL', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page);

    for (const view of ['hot', 'latest']) {
      await page.goto(READER + '?view=' + view + '&page=2');
      const section = view === 'hot' ? '#hot-section' : '#latest-section';
      const rows = view === 'hot' ? '#hot-list .hot-item' : '#latest-list .novel-list-item';

      await expect(page.locator(section)).toBeVisible();
      await expect(page).not.toHaveURL(/page=/);
      const notice = page.locator(section + ' .page-notice');
      await expect(notice).toBeVisible();
      await expect(notice).toContainText('不支持');
      await expect(page.locator(rows)).toHaveCount(view === 'hot' ? 3 : 2);
    }
  });

  test('home keeps the official NewlyPostTopicArray order and labels derived scores', async ({ page }) => {
    await seedCredentials(page);
    const officialOrder = Object.assign({}, homePage, {
      NewlyPostTopicArray: [
        {
          ID: 301, Title: 'Fixture Hot Low', UserName: 'Fixture Author A',
          Views: 1, Upvotes: 0, Followers: 0, Comments: 0, Downvotes: 0, WordCount: 100
        },
        {
          ID: 302, Title: 'Fixture Hot High', UserName: 'Fixture Author B',
          Views: 99999, Upvotes: 500, Followers: 400, Comments: 200, Downvotes: 0, WordCount: 9000
        },
        {
          ID: 303, Title: 'Fixture Hot Mid', UserName: 'Fixture Author C',
          Views: 500, Upvotes: 5, Followers: 2, Comments: 1, Downvotes: 1, WordCount: 300
        }
      ]
    });
    await installApiMock(page, { '/': officialOrder });

    await page.goto(READER);
    await expect(page.locator('#default-section')).toBeVisible();

    const hotTitles = await page.locator('#default-hot-list .hot-item .hot-title').allTextContents();
    expect(hotTitles).toEqual(['Fixture Hot Low', 'Fixture Hot High', 'Fixture Hot Mid']);

    await expect(page.locator('#default-section')).toContainText('近日热门');
    await expect(page.locator('#default-section')).not.toContainText('Recent 7 Days');

    const scores = await page.locator('#default-hot-list .novel-score-badge').allTextContents();
    expect(scores).toHaveLength(3);
    for (const score of scores) {
      expect(score).toMatch(/^LCARS Score \d+(\.\d+)?$/);
    }

    const latestTitles = await page.locator('#default-latest-list .novel-list-item .title').allTextContents();
    expect(latestTitles).toEqual(['Fixture Latest A', 'Fixture Latest B']);
  });
});
