import { expect, test } from '@playwright/test';

const hour = 60 * 60_000;
const signedInAt = Date.parse('2026-12-07T08:00:00Z');
const account = {
  id: 'cfd1f021-46b8-45f2-b6c8-a60e88d648f8',
  displayName: 'Session Test',
  email: 'session-test@example.test',
  verifiedAt: new Date(signedInAt).toISOString(),
};

test('renews during activity and keeps another tab signed in past the old deadline', async ({
  context,
  page,
}) => {
  const otherTab = await context.newPage();
  await page.clock.install({ time: signedInAt });
  const absolute = signedInAt + 12 * hour;
  let idle = signedInAt + hour;
  let now = signedInAt;
  let renewals = 0;
  await context.route('**/api/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/api/auth/csrf')
      return route.fulfill({ json: { csrfToken: 'A'.repeat(43) } });
    if (now >= idle)
      return route.fulfill({
        status: 401,
        json: { error: { code: 'unauthorized', message: 'unauthorized', requestId: account.id } },
      });
    if (pathname === '/api/auth/me') return route.fulfill({ json: { account } });
    if (pathname === '/api/auth/sessions')
      return route.fulfill({
        json: {
          sessions: [
            {
              id: account.id,
              current: true,
              createdAt: new Date(signedInAt).toISOString(),
              absoluteExpiresAt: new Date(absolute).toISOString(),
              idleExpiresAt: new Date(idle).toISOString(),
            },
          ],
        },
      });
    if (pathname === '/api/auth/session/extend') {
      renewals += 1;
      idle = Math.min(absolute, now + hour);
      return route.fulfill({ json: { idleExpiresAt: new Date(idle).toISOString() } });
    }
    if (pathname === '/api/workspaces') return route.fulfill({ json: { workspaces: [] } });
    throw new Error(`Unexpected API request: ${pathname}`);
  });

  for (const tab of [page, otherTab]) {
    const sessions = tab.waitForResponse('**/api/auth/sessions');
    await tab.goto('/companies');
    await sessions;
    await expect(tab.getByRole('heading', { name: 'Your companies' })).toBeVisible();
  }

  now = signedInAt + 55 * 60_000;
  await page.clock.fastForward(now - signedInAt);
  expect(renewals).toBe(0);
  const extended = page.waitForResponse('**/api/auth/session/extend');
  await page.keyboard.press('Tab');
  expect((await extended).ok()).toBe(true);
  expect(idle).toBe(now + hour);

  const checkedOtherTab = otherTab.waitForResponse('**/api/auth/sessions');
  now = signedInAt + hour + 1000;
  await page.clock.fastForward(5 * 60_000 + 1000);
  expect((await checkedOtherTab).ok()).toBe(true);
  await expect(otherTab.getByRole('heading', { name: 'Your companies' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Your companies' })).toBeVisible();
  expect(renewals).toBe(1);

  const untilIdle = idle - now + 1000;
  now += untilIdle;
  await page.clock.fastForward(untilIdle);
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  expect(renewals).toBe(1);
});
