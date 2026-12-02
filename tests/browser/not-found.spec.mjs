/**
 * Nested-path 404 behaviour.
 *
 * GitHub Pages serves 404.html for missing paths at any depth. Relative links
 * would then resolve against the missing nested directory, so the page must use
 * absolute project-base URLs. This test serves the page from a missing nested
 * path under the known project base and verifies the CSS and recovery links.
 */
import { test, expect } from '@playwright/test';

const PROJECT_BASE = '/LCARS-FimTale';

test('nested 404 loads CSS and recovery links from the project base, not the missing path', async ({ page, request }) => {
  const response = await page.goto(PROJECT_BASE + '/missing/deep/path');

  expect(response.status()).toBe(404);
  await expect(page.locator('h1')).toHaveText('航向偏离');

  const stylesheet = page.locator('link[rel="stylesheet"]');
  await expect(stylesheet).toHaveAttribute('href', PROJECT_BASE + '/assets/classic.css');
  const cssResponse = await request.get(PROJECT_BASE + '/assets/classic.css');
  expect(cssResponse.ok()).toBe(true);

  const loadedSheets = await page.evaluate(() => Array.from(document.styleSheets)
    .map((sheet) => sheet.href)
    .filter(Boolean));
  expect(loadedSheets.some((href) => new URL(href).pathname === PROJECT_BASE + '/assets/classic.css')).toBe(true);

  const links = page.locator('.error-actions a');
  await expect(links).toHaveCount(3);
  expect(await links.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('href')))).toEqual([
    PROJECT_BASE + '/classic-standard.html',
    PROJECT_BASE + '/novel-reader.html',
    PROJECT_BASE + '/api-config.html'
  ]);
  expect(await links.evaluateAll((nodes) => nodes.map((node) => new URL(node.href).pathname))).toEqual([
    PROJECT_BASE + '/classic-standard.html',
    PROJECT_BASE + '/novel-reader.html',
    PROJECT_BASE + '/api-config.html'
  ]);

  await links.first().click();
  await page.waitForURL('**' + PROJECT_BASE + '/classic-standard.html');
  await expect(page.locator('#api-status')).toHaveText('API 状态: 未配置');
});
