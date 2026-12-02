/**
 * FimTale API interception for browser tests.
 *
 * No test ever reaches the real FimTale API. Every request under
 * `https://fimtale.com/api/v1/**` is answered from `tests/fixtures/api.mjs`
 * (or from an explicit override), and only sanitized request metadata is
 * recorded:
 *
 *   { method, path, query, body, hasCredentials }
 *
 * `path` is relative to the `/api/v1` base (`/`, `/t/4`, `/topics`, ...).
 * Credential values in `query` and in an urlencoded POST body are replaced with
 * `[redacted]`; the actual values are never stored in the call log or written
 * to a report. `hasCredentials` is true when either placement carries the pair.
 */
import { apiFixtures } from '../fixtures/api.mjs';

const API_BASE = '/api/v1';
const SECRET_PARAM = /^(api_?key|api_?pass|token|secret|password)$/i;

function apiPath(pathname) {
  let value = pathname;
  if (value.startsWith(API_BASE)) {
    value = value.slice(API_BASE.length);
  }
  return value || '/';
}

function redactedQuery(searchParams) {
  const query = {};
  for (const [name, value] of searchParams.entries()) {
    query[name] = SECRET_PARAM.test(name) ? '[redacted]' : value;
  }
  return query;
}

function fixtureFor(path) {
  if (Object.prototype.hasOwnProperty.call(apiFixtures, path)) {
    return apiFixtures[path];
  }
  return {
    Status: 0,
    ErrorCode: 404,
    ErrorMessage: 'Synthetic fixture not found for ' + path
  };
}

function normaliseResponse(value, fallbackStatus) {
  if (value === undefined || value === null) {
    return { status: fallbackStatus, body: null };
  }
  if (typeof value === 'function') {
    return { status: fallbackStatus, body: value };
  }
  if (typeof value === 'object' && !Array.isArray(value) &&
      ('body' in value || 'status' in value || 'headers' in value || 'delay' in value)) {
    return {
      status: value.status === undefined ? fallbackStatus : value.status,
      body: value.body,
      headers: value.headers,
      delay: value.delay
    };
  }
  return { status: fallbackStatus, body: value };
}

/**
 * Install the API mock on a Playwright page.
 *
 * @param {import('@playwright/test').Page} page
 * @param {Record<string, *>} overrides
 *   Keys may be an endpoint path (`'/t/4'`) or `'METHOD /path'`. A value may be
 *   the response body, `{ status, body, headers, delay }`, or a function
 *   `(requestInfo) => body | {status, body, headers, delay}`.
 * @returns {Promise<{calls: Array<{method: string, path: string, query: Object, body: Object, hasCredentials: boolean}>}>}
 */
export async function installApiMock(page, overrides = {}) {
  const calls = [];

  await page.route(/^https:\/\/fimtale\.com\/api\/v1(?:\/|$)/, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method().toUpperCase();
    const path = apiPath(url.pathname);
    const searchParams = url.searchParams;
    const query = redactedQuery(searchParams);

    // Only an urlencoded simple body is parsed. Anything else is treated as
    // opaque so a malformed/unsupported body can never leak into the call log.
    const rawBody = request.postData();
    const contentType = (request.headers()['content-type'] || '').toLowerCase();
    let requestBody = {};
    if (rawBody && contentType.includes('application/x-www-form-urlencoded')) {
      requestBody = redactedQuery(new URLSearchParams(rawBody));
    }

    const hasCredentials =
      (query.APIKey === '[redacted]' && query.APIPass === '[redacted]') ||
      (requestBody.APIKey === '[redacted]' && requestBody.APIPass === '[redacted]');

    calls.push({
      method,
      path,
      query,
      body: requestBody,
      hasCredentials
    });

    const requestInfo = {
      method,
      path,
      query: { ...query },
      body: { ...requestBody },
      hasCredentials
    };
    const overrideKey = method + ' ' + path;
    let selected;
    if (Object.prototype.hasOwnProperty.call(overrides, overrideKey)) {
      selected = overrides[overrideKey];
    } else if (Object.prototype.hasOwnProperty.call(overrides, path)) {
      selected = overrides[path];
    } else {
      selected = fixtureFor(path);
    }

    const selectedValue = typeof selected === 'function' ? await selected(requestInfo) : selected;
    const response = normaliseResponse(
      selectedValue,
      Object.prototype.hasOwnProperty.call(apiFixtures, path) ? 200 : 404
    );

    if (response.delay) {
      await new Promise((resolve) => setTimeout(resolve, response.delay));
    }

    const body = response.body === undefined || response.body === null
      ? ''
      : (typeof response.body === 'string' ? response.body : JSON.stringify(response.body));

    await route.fulfill({
      status: response.status || 200,
      headers: {
        'access-control-allow-origin': '*',
        'content-type': 'application/json; charset=utf-8',
        ...(response.headers || {})
      },
      body
    });
  });

  return { calls };
}
