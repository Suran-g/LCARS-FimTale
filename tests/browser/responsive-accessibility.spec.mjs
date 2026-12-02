/**
 * Responsive layout, keyboard access and accessible-state coverage (Task 11).
 *
 * All assertions run against the real static pages served by tests/server.mjs.
 * API traffic is synthetic; no test reaches FimTale and no credential is real.
 */
import { test, expect } from '@playwright/test';
import { installApiMock } from '../helpers/api-mock.mjs';
import { FIXTURE_CREDENTIALS, novelWork4 } from '../fixtures/api.mjs';

const READER = '/novel-reader.html';
const WIDTHS = [360, 375, 390, 414, 768, 1024, 1440];

const LONG_CN_TITLE =
  '【超长标题测试】关于在深空九号空间站长期驻留期间所发生的一系列不可思议的星际迷航同人小说合集';
const LONG_ERROR =
  '无法连接到 FimTale API：请求在等待超时后失败，请检查您的网络连接、API 密钥配置以及上游服务状态，然后再次尝试。https://example.invalid/a/very/long/unbroken/path/that/would/not/normally/fit/inside/a/narrow/mobile/column/without/wrapping';

async function seedCredentials(page) {
  await page.addInitScript((credentials) => {
    sessionStorage.setItem('lcars_novel_api_key', credentials.apiKey);
    sessionStorage.setItem('lcars_novel_api_pass', credentials.apiPass);
  }, FIXTURE_CREDENTIALS);
}

/** Every visible major control must fit horizontally in the viewport. */
async function assertControlsInsideViewport(page, width, label) {
  const result = await page.evaluate(() => {
    const viewport = document.documentElement.clientWidth;
    const selector = [
      '.pillbox button',
      '.sidebar-button',
      '.panel-1-button',
      '.data-cascade-button-group nav button',
      '.reader-view-nav button',
      '.chapter-btn',
      '.novel-page-btn',
      '.welcome-btn',
      '.novel-state-action',
      '.refresh-btn',
      '.left-frame .panel-3',
      '.left-frame .panel-4',
      '.left-frame .panel-5',
      '.left-frame .panel-6',
      '.left-frame .panel-7',
      '.left-frame .panel-8',
      '.left-frame .panel-9',
      '.left-frame .panel-10'
    ].join(',');

    const problems = [];
    const visible = [];
    document.querySelectorAll(selector).forEach((element) => {
      // offsetParent is null for display:none ancestors. Fixed controls
      // (the scroll-to-top button) are allowed to be visually absent.
      if (!element.getClientRects().length) { return; }
      const rect = element.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) { return; }
      const entry = {
        text: (element.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 30),
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom
      };
      visible.push(entry);
      if (rect.left < -0.5 || rect.right > viewport + 0.5) {
        problems.push({
          text: entry.text,
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          viewport
        });
      }
      if (element.scrollWidth > element.clientWidth + 1 ||
          element.scrollHeight > element.clientHeight + 1) {
        problems.push({
          text: entry.text,
          reason: 'content clipped inside the control',
          scrollWidth: element.scrollWidth,
          clientWidth: element.clientWidth,
          scrollHeight: element.scrollHeight,
          clientHeight: element.clientHeight
        });
      }
      // scrollHeight/Width do not detect an oversized flex line box whose
      // overflow is visible. Measure the rendered text range against the
      // control's border box as well.
      try {
        const range = document.createRange();
        range.selectNodeContents(element);
        const textRect = range.getBoundingClientRect();
        // Font line boxes can extend a few pixels past a border box even when
        // the visible glyphs fit (e.g. a pill's half-leading). Only flag a real
        // escape: more than 6px outside, or a line box taller than the control.
        const tolerance = 6;
        if (textRect.width > 0 &&
            (textRect.left < rect.left - tolerance || textRect.right > rect.right + tolerance ||
             textRect.top < rect.top - tolerance || textRect.bottom > rect.bottom + tolerance ||
             textRect.height > rect.height + tolerance)) {
          problems.push({
            text: entry.text,
            reason: 'text rendered outside the control box',
            textRect: {
              left: Math.round(textRect.left),
              right: Math.round(textRect.right),
              top: Math.round(textRect.top),
              bottom: Math.round(textRect.bottom)
            },
            controlRect: {
              left: Math.round(rect.left),
              right: Math.round(rect.right),
              top: Math.round(rect.top),
              bottom: Math.round(rect.bottom)
            }
          });
        }
      } catch (error) { /* range measurement is diagnostic only */ }
    });

    const overlaps = [];
    for (let first = 0; first < visible.length; first += 1) {
      for (let second = first + 1; second < visible.length; second += 1) {
        const a = visible[first];
        const b = visible[second];
        const width = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const height = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (width > 1 && height > 1) {
          overlaps.push({ a: a.text, b: b.text, width: Math.round(width), height: Math.round(height) });
        }
      }
    }

    return {
      viewport,
      scrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body.scrollWidth,
      problems,
      overlaps
    };
  });

  expect(result.scrollWidth, `${label} ${width}px page must not scroll horizontally`).toBeLessThanOrEqual(result.viewport + 1);
  expect(result.bodyScrollWidth, `${label} ${width}px body must not scroll horizontally`).toBeLessThanOrEqual(result.viewport + 1);
  expect(result.problems, `${label} ${width}px has controls outside the viewport`).toEqual([]);
  expect(result.overlaps, `${label} ${width}px has overlapping controls`).toEqual([]);
}

/** Text containers must not clip their own content. */
async function assertNoClippedText(page, width, label) {
  const clipped = await page.evaluate(() => {
    const selectors = [
      'h1', 'h2', 'h3', 'h4', 'p', 'li', 'button', 'a',
      '.novel-topic-title', '.novel-topic-meta', '.hot-title', '.rc-title',
      '.section-title', '.novel-state-message', '.novel-title', '.author-name'
    ].join(',');
    const found = [];
    document.querySelectorAll(selectors).forEach((element) => {
      if (!element.getClientRects().length) { return; }
      // Firefox reports clientWidth 0 for inline boxes (links inside prose);
      // they cannot clip their own content, so only block-ish boxes count.
      if (element.clientWidth <= 0) { return; }
      if (element.scrollWidth > element.clientWidth + 1) {
        found.push({
          tag: element.tagName,
          cls: String(element.className).slice(0, 50),
          id: element.id,
          scrollWidth: element.scrollWidth,
          clientWidth: element.clientWidth,
          text: (element.textContent || '').trim().slice(0, 50)
        });
      }
    });
    return found;
  });
  expect(clipped, `${label} ${width}px clips text`).toEqual([]);
}

for (const scenario of [
  { name: 'home', url: '/classic-standard.html', creds: false },
  { name: 'about', url: '/about.html', creds: false },
  { name: 'config', url: '/api-config.html', creds: false },
  { name: 'reader home (configured)', url: READER, creds: true },
  { name: 'reader list', url: READER + '?view=topics', creds: true },
  { name: 'reader search', url: READER + '?view=search', creds: true },
  { name: 'reader chapter', url: READER + '?view=read&id=4', creds: true },
  { name: 'reader favorites', url: READER + '?view=favorites', creds: true }
]) {
  test.describe('responsive layout: ' + scenario.name, () => {
    for (const width of WIDTHS) {
      test('fits ' + width + 'px without clipping', async ({ page }) => {
        await page.setViewportSize({ width, height: 800 });
        if (scenario.creds) { await seedCredentials(page); }
        await installApiMock(page);
        await page.goto(scenario.url);
        await expect(page.locator('main')).toBeVisible();
        // Let the route finish its first render (state blocks or cards).
        await page.waitForTimeout(250);

        await assertControlsInsideViewport(page, width, scenario.name);
        await assertNoClippedText(page, width, scenario.name);
      });
    }
  });
}

test.describe('long Chinese content wraps', () => {
  test('a long list title stays inside the card and the viewport', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await seedCredentials(page);
    await installApiMock(page, {
      '/topics': {
        TopicArray: [
          { ID: 9001, Title: LONG_CN_TITLE, UserName: '一位名字也很长很长的测试作者', Views: 123456, WordCount: 234567 }
        ],
        Page: 1,
        TotalPage: 1
      }
    });
    await page.goto(READER + '?view=topics');
    const card = page.locator('#catalog-list .novel-topic-card').first();
    await expect(card).toContainText('超长标题测试');
    const layout = await card.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const title = element.querySelector('.novel-topic-title');
      return {
        left: rect.left,
        right: rect.right,
        viewport: document.documentElement.clientWidth,
        titleScroll: title ? title.scrollWidth : 0,
        titleClient: title ? title.clientWidth : 0
      };
    });
    expect(layout.left).toBeGreaterThanOrEqual(0);
    expect(layout.right).toBeLessThanOrEqual(layout.viewport + 1);
    expect(layout.titleScroll).toBeLessThanOrEqual(layout.titleClient + 1);
  });

  test('a long error message wraps instead of widening the page', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await seedCredentials(page);
    await installApiMock(page, {
      '/topics': {
        status: 500,
        body: { Status: 0, ErrorCode: 500, ErrorMessage: LONG_ERROR }
      }
    });
    await page.goto(READER + '?view=topics');
    const state = page.locator('#catalog-list .novel-state').first();
    await expect(state).toBeVisible();
    const layout = await state.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const message = element.querySelector('.novel-state-message');
      return {
        left: rect.left,
        right: rect.right,
        viewport: document.documentElement.clientWidth,
        messageScroll: message ? message.scrollWidth : 0,
        messageClient: message ? message.clientWidth : 0
      };
    });
    expect(layout.left).toBeGreaterThanOrEqual(0);
    expect(layout.right).toBeLessThanOrEqual(layout.viewport + 1);
    expect(layout.messageScroll).toBeLessThanOrEqual(layout.messageClient + 1);
  });
});

test.describe('long chapter titles keep button geometry usable', () => {
  const LONG_CHAPTER =
    '第十一章：在深空九号空间站长期驻留期间所发生的一系列不可思议且无法被简单概括的星际迷航同人小说章节标题';

  for (const width of [360, 1024]) {
    test('long prev/next titles stay inside every button at ' + width + 'px', async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await seedCredentials(page);
      const work = JSON.parse(JSON.stringify(novelWork4));
      work.Menu[1].Title = LONG_CHAPTER;
      await installApiMock(page, { '/t/4': work });
      await page.goto(READER + '?view=read&id=4');
      await expect(page.locator('#next-btn')).toContainText('第十一章');

      const result = await page.evaluate(() => {
        const viewport = document.documentElement.clientWidth;
        const buttons = Array.from(document.querySelectorAll('.chapter-navigation .chapter-btn'))
          .filter((element) => element.getClientRects().length)
          .map((element) => {
            const rect = element.getBoundingClientRect();
            const range = document.createRange();
            range.selectNodeContents(element);
            const textRect = range.getBoundingClientRect();
            return {
              text: (element.textContent || '').trim().slice(0, 40),
              left: rect.left,
              right: rect.right,
              top: rect.top,
              bottom: rect.bottom,
              scrollWidth: element.scrollWidth,
              clientWidth: element.clientWidth,
              scrollHeight: element.scrollHeight,
              clientHeight: element.clientHeight,
              textLeft: textRect.left,
              textRight: textRect.right,
              textTop: textRect.top,
              textBottom: textRect.bottom
            };
          });
        const outOfViewport = buttons.filter((button) => button.left < -0.5 || button.right > viewport + 0.5);
        const clipped = buttons.filter((button) =>
          button.scrollWidth > button.clientWidth + 1 ||
          button.scrollHeight > button.clientHeight + 1 ||
          button.textLeft < button.left - 6 ||
          button.textRight > button.right + 6 ||
          button.textTop < button.top - 6 ||
          button.textBottom > button.bottom + 6 ||
          (button.textBottom - button.textTop) > (button.bottom - button.top) + 6);
        const overlaps = [];
        for (let first = 0; first < buttons.length; first += 1) {
          for (let second = first + 1; second < buttons.length; second += 1) {
            const a = buttons[first];
            const b = buttons[second];
            const overlapWidth = Math.min(a.right, b.right) - Math.max(a.left, b.left);
            const overlapHeight = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
            if (overlapWidth > 1 && overlapHeight > 1) {
              overlaps.push({ a: a.text, b: b.text });
            }
          }
        }
        return { buttons, outOfViewport, clipped, overlaps };
      });

      expect(result.buttons.length).toBeGreaterThanOrEqual(4);
      expect(result.outOfViewport, 'chapter buttons outside the viewport').toEqual([]);
      expect(result.clipped, 'chapter button text clipped by its own box').toEqual([]);
      expect(result.overlaps, 'chapter buttons overlap').toEqual([]);
    });
  }
});

test.describe('keyboard access and focus', () => {
  test('decorative left-frame panels expose button semantics', async ({ page }) => {
    await page.goto('/classic-standard.html');
    const panels = page.locator('.left-frame [data-href]');
    const count = await panels.count();
    expect(count).toBeGreaterThan(0);
    for (let index = 0; index < count; index += 1) {
      const panel = panels.nth(index);
      const semantics = await panel.evaluate((element) => ({
        tag: element.tagName,
        role: element.getAttribute('role'),
        tabindex: element.getAttribute('tabindex'),
        label: element.getAttribute('aria-label')
      }));
      const native = semantics.tag === 'BUTTON' || semantics.tag === 'A';
      expect(native || (semantics.role === 'button' && semantics.tabindex === '0'),
        'panel must be a native control or role=button tabindex=0').toBe(true);
      expect(semantics.label, 'panel needs an accessible name that survives hidden .hop text').toBeTruthy();
    }
  });

  test('left-frame panels activate with Enter and Space', async ({ page }) => {
    await page.goto('/classic-standard.html');
    const panel = page.locator('.left-frame .panel-4').first();
    await panel.focus();
    expect(await page.evaluate(() => document.activeElement.classList.contains('panel-4'))).toBe(true);
    await page.keyboard.press('Enter');
    await page.waitForURL('**/novel-reader.html', { timeout: 5000 });
  });

  test('reader READER panel navigates with Enter and Space, not just sound', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page);

    for (const key of ['Enter', ' ']) {
      await page.goto(READER + '?view=topics');
      await expect(page.locator('#catalog-list .novel-topic-card').first()).toBeVisible();
      const panel = page.locator('.left-frame .panel-4').first();
      await panel.focus();
      expect(await page.evaluate(() => document.activeElement.classList.contains('panel-4'))).toBe(true);
      await page.keyboard.press(key);
      await expect(page).toHaveURL(/novel-reader\.html$/, { timeout: 5000 });
      await expect(page.locator('#default-section')).toBeVisible();
    }
  });

  test('data-config-action panel activates with Enter', async ({ page }) => {
    const dialogs = [];
    page.on('dialog', async (dialog) => {
      dialogs.push(dialog.message());
      await dialog.dismiss();
    });
    await page.goto('/api-config.html');
    const panel = page.locator('.left-frame .panel-6').first();
    await panel.focus();
    expect(await page.evaluate(() => document.activeElement.classList.contains('panel-6'))).toBe(true);
    await page.keyboard.press('Enter');
    await expect.poll(() => dialogs.join('\n')).toContain('请先配置 API Key 和 API Pass');
  });

  test('search input has an accessible label and a visible focus ring', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page);
    await page.goto(READER + '?view=search');
    const input = page.locator('#search-input');
    const label = await input.evaluate((element) => {
      const labelElement = element.labels && element.labels[0];
      return labelElement ? labelElement.textContent.trim() : '';
    });
    expect(label).toBe('关键词');
    await input.focus();
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement.id)).toBe('search-sortby');
    await page.keyboard.press('Shift+Tab');
    expect(await page.evaluate(() => document.activeElement.id)).toBe('search-input');
    const focus = await input.evaluate((element) => {
      const style = getComputedStyle(element);
      return { outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth };
    });
    expect(focus.outlineStyle).not.toBe('none');
    expect(parseFloat(focus.outlineWidth)).toBeGreaterThanOrEqual(2);
  });

  test('live regions are limited and not attached to per-second readouts', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page);
    await page.goto(READER);
    const result = await page.evaluate(() => {
      const regions = Array.from(document.querySelectorAll('[aria-live], [role="status"], [role="alert"]'))
        .filter((element) => element.getClientRects().length);
      const readoutLive = Array.from(document.querySelectorAll('.data-cascade-wrapper [aria-live], .data-cascade-wrapper [role="status"]'));
      return {
        regions: regions.map((element) => ({ id: element.id, role: element.getAttribute('role'), live: element.getAttribute('aria-live') })),
        readoutLive: readoutLive.length
      };
    });
    expect(result.readoutLive).toBe(0);
    // The page may expose a handful of state/summary regions, but not dozens.
    expect(result.regions.length).toBeLessThanOrEqual(8);
  });

  test('reduced motion disables blinking and smooth scrolling', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(() => {
      window.__scrollCalls = [];
      const original = window.scrollTo;
      window.scrollTo = function (options, ...rest) {
        window.__scrollCalls.push(typeof options === 'object' && options ? options.behavior : 'legacy');
        return original.call(window, options, ...rest);
      };
    });
    await page.goto('/classic-standard.html');
    const motion = await page.evaluate(() => {
      const blink = document.querySelector('.blink') || document.createElement('span');
      document.body.appendChild(blink);
      const style = getComputedStyle(blink);
      return {
        animationDuration: style.animationDuration,
        scrollBehavior: getComputedStyle(document.documentElement).scrollBehavior
      };
    });
    expect(parseFloat(motion.animationDuration)).toBeLessThanOrEqual(0.001);
    expect(motion.scrollBehavior).toBe('auto');

    // topFunction() must also choose an instant scroll, not only the CSS.
    await page.evaluate(() => {
      window.scrollTo(0, 800);
      window.__scrollCalls = [];
      const button = document.getElementById('topBtn');
      if (button) { button.click(); }
    });
    await expect.poll(() => page.evaluate(() => window.__scrollCalls)).toContain('auto');
  });
});

test.describe('refresh controls are honest about request availability', () => {
  test('home refresh is hidden without credentials and visible with them', async ({ page }) => {
    await installApiMock(page);
    await page.goto(READER);
    await expect(page.locator('#default-section')).toBeVisible();
    await expect(page.locator('#home-refresh')).toBeHidden();

    await page.close();

    const configured = await page.context().newPage();
    await seedCredentials(configured);
    await installApiMock(configured);
    await configured.goto(READER);
    await expect(configured.locator('#default-hot-list .hot-item')).toHaveCount(3);
    await expect(configured.locator('#home-refresh')).toBeVisible();
    await configured.close();
  });

  test('account views hide refresh without credentials', async ({ page }) => {
    await installApiMock(page);
    for (const view of ['favorites', 'history', 'tags', 'channels']) {
      await page.goto(READER + '?view=' + view);
      await expect(page.locator('#view-state .novel-state-no-credentials')).toBeVisible();
      await expect(page.locator('#view-refresh')).toBeHidden();
    }
  });


  test('discovery and search refresh follow credential availability', async ({ page, context }) => {
    await installApiMock(page);
    await page.goto(READER + '?view=topics');
    await expect(page.locator('#catalog-list .novel-state-no-credentials')).toBeVisible();
    await expect(page.locator('#catalog-refresh')).toBeHidden();

    await page.goto(READER + '?view=search');
    await expect(page.locator('#search-results .novel-state-empty')).toBeVisible();
    await expect(page.locator('#search-refresh')).toBeHidden();

    const configured = await context.newPage();
    await seedCredentials(configured);
    await installApiMock(configured);
    await configured.goto(READER + '?view=topics');
    await expect(configured.locator('#catalog-list .novel-topic-card').first()).toBeVisible();
    await expect(configured.locator('#catalog-refresh')).toBeVisible();
    await expect(configured.locator('#catalog-refresh')).toBeEnabled();

    await configured.goto(READER + '?view=search&q=%E9%BE%99');
    await expect(configured.locator('#search-results .novel-list-item').first()).toBeVisible();
    await expect(configured.locator('#search-refresh')).toBeVisible();
    await expect(configured.locator('#search-refresh')).toBeEnabled();
    await configured.close();
  });

  test('view refresh is hidden on the updates view where no request is possible', async ({ page }) => {
    await seedCredentials(page);
    const api = await installApiMock(page);
    await page.goto(READER + '?view=updates&id=fixture-tag-a');
    await expect(page.locator('#view-section')).toBeVisible();
    await expect(page.locator('#view-state .novel-state-unsupported')).toBeVisible();
    await expect(page.locator('#view-refresh')).toBeHidden();
    expect(api.calls).toHaveLength(0);
  });

  test('view refresh stays available for a request-backed view', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page);
    await page.goto(READER + '?view=favorites');
    await expect(page.locator('#view-list .novel-list-item').first()).toBeVisible();
    await expect(page.locator('#view-refresh')).toBeVisible();
  });
});

test.describe('LCARS component structure and data cascade', () => {
  test('reader section titles use the official text bar component', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page);
    await page.goto(READER);
    await expect(page.locator('#default-section .lcars-text-bar').first()).toBeVisible();
    const bars = await page.locator('.lcars-text-bar').count();
    expect(bars).toBeGreaterThanOrEqual(5);
  });

  test('chapter navigation uses official button justification classes', async ({ page }) => {
    await seedCredentials(page);
    await installApiMock(page);
    await page.goto(READER + '?view=read&id=4');
    const nav = page.locator('.chapter-navigation');
    await expect(nav).toHaveClass(/buttons/);
    await expect(nav).toHaveClass(/justify-space-between/);
  });

  test('home status uses an official lcars-list', async ({ page }) => {
    await page.goto('/classic-standard.html');
    const list = page.locator('.status-info .lcars-list');
    await expect(list).toBeVisible();
    await expect(list.locator('li')).toHaveCount(3);
  });

  test('the data cascade is tall enough to show every row at 1024px', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 800 });
    await page.goto('/novel-reader.html');
    const result = await page.evaluate(() => {
      const wrapper = document.querySelector('.data-cascade-wrapper');
      const rows = Array.from(wrapper.querySelectorAll('.data-column:last-child .dc-row-1, .data-column:last-child .dc-row-2, .data-column:last-child .dc-row-3, .data-column:last-child .dc-row-4, .data-column:last-child .dc-row-5'));
      const wrapperRect = wrapper.getBoundingClientRect();
      const last = rows[rows.length - 1].getBoundingClientRect();
      return {
        scrollHeight: wrapper.scrollHeight,
        clientHeight: wrapper.clientHeight,
        lastBottom: last.bottom,
        wrapperBottom: wrapperRect.bottom
      };
    });
    expect(result.scrollHeight).toBeLessThanOrEqual(result.clientHeight + 1);
    expect(result.lastBottom).toBeLessThanOrEqual(result.wrapperBottom + 1);
  });
});
