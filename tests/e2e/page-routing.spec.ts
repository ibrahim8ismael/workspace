import { expect, test, type Page } from '@playwright/test';

test.use({
  launchOptions: {
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  },
});

const workspaceId = '7b839c68-a211-48f2-a38f-d15e7558a4ea';
const officeId = '0d6c9f3e-4a2f-46cc-a66a-5f10d61c72ea';
const entryPath = `/companies/${workspaceId}/offices/${officeId}/entry`;
const company = {
  id: workspaceId,
  name: 'Routing Company',
  slug: 'routing-company',
  role: 'owner',
  memberCount: 2,
};
const account = {
  id: 'cfd1f021-46b8-45f2-b6c8-a60e88d648f8',
  displayName: 'Routing Person',
  email: 'routing@example.test',
  verifiedAt: '2026-11-09T00:00:00.000Z',
};
async function mockApi(page: Page, signedIn = false) {
  let authenticated = signedIn;
  await page.route('**/api/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    const method = route.request().method();
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (pathname === '/api/auth/csrf') return json({ csrfToken: 'A'.repeat(43) });
    if (pathname === '/api/auth/me')
      return authenticated
        ? json({ account })
        : json(
            { error: { code: 'unauthorized', message: 'unauthorized', requestId: workspaceId } },
            401,
          );
    if (pathname === '/api/auth/logout' && method === 'POST') {
      authenticated = false;
      return json({ message: 'Signed out.' });
    }
    if (pathname === '/api/auth/login' && method === 'POST') {
      authenticated = true;
      return json({ account, csrfToken: 'B'.repeat(43) });
    }
    if (
      ['/api/auth/register', '/api/auth/forgot-password', '/api/auth/resend-verification'].includes(
        pathname,
      ) &&
      method === 'POST'
    )
      return json({ message: 'If the request is eligible, instructions will be sent.' }, 202);
    if (pathname === '/api/auth/verify-email' && method === 'POST') {
      const body = route.request().postDataJSON() as { email: string; token: string };
      expect(body).toMatchObject({ email: account.email });
      expect(body.token).toMatch(/^\d{6}$/);
      expect('password' in body).toBe(false);
      if (body.token === '000123')
        return json(
          { error: { code: 'invalid_token', message: 'invalid_token', requestId: workspaceId } },
          400,
        );
      authenticated = true;
      return json({ account, csrfToken: 'C'.repeat(43) });
    }
    if (pathname === '/api/auth/reset-password' && method === 'POST') {
      expect(route.request().postDataJSON()).toMatchObject({
        email: account.email,
      });
      expect((route.request().postDataJSON() as { token: string }).token).toMatch(
        /^(?:\d{6}|[A-Za-z0-9_-]{43})$/,
      );
      authenticated = false;
      return json({ message: 'Password changed. Sign in again.' });
    }
    if (pathname === '/api/invitations/accept' && method === 'POST') {
      expect(route.request().postDataJSON()).toMatchObject({ token: 'ABCDEFGH' });
      return json({ workspace: company });
    }
    if (pathname === '/api/auth/sessions')
      return json({
        sessions: [
          {
            id: officeId,
            current: true,
            createdAt: new Date().toISOString(),
            absoluteExpiresAt: new Date(Date.now() + 7_200_000).toISOString(),
            idleExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          },
        ],
      });
    if (pathname === '/api/workspaces') return json({ workspaces: [company] });
    if (pathname === `/api/workspaces/${workspaceId}`)
      return json({ workspace: { ...company, officeId, revision: 0, roomCount: 5 } });
    if (pathname === `/api/workspaces/${workspaceId}/members`) return json({ members: [] });
    if (pathname.endsWith('/messages')) return json({ messages: [] });
    return json(
      { error: { code: 'not_found', message: 'not found', requestId: workspaceId } },
      404,
    );
  });
}
async function login(page: Page) {
  await page.getByLabel('Email', { exact: true }).fill(account.email);
  await page.getByLabel('Password', { exact: true }).fill('a long routing password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

test('loads more companies without losing the current list after a page failure', async ({
  page,
}) => {
  await mockApi(page, true);
  const cursor = 'cGFnZS10d28';
  const laterCompany = {
    ...company,
    id: crypto.randomUUID(),
    name: 'Later Company',
    slug: 'later-company',
  };
  let retries = 0;
  await page.route(/\/api\/workspaces\?after=/, async (route) => {
    const after = new URL(route.request().url()).searchParams.get('after');
    if (after === 'first') {
      await route.fulfill({ json: { workspaces: [company], nextCursor: cursor } });
      return;
    }
    expect(after).toBe(cursor);
    if (++retries === 1) {
      await route.fulfill({
        status: 503,
        json: {
          error: { code: 'service_unavailable', message: 'Unavailable', requestId: workspaceId },
        },
      });
      return;
    }
    await route.fulfill({ json: { workspaces: [company, laterCompany] } });
  });
  await page.goto('/companies');
  await expect(page.getByText(company.name, { exact: true })).toBeVisible();
  const more = page.getByRole('button', { name: 'Load more companies' });
  await more.click();
  await expect(page.getByRole('alert')).toContainText('Try again', { ignoreCase: true });
  await expect(page.getByText(company.name, { exact: true })).toBeVisible();
  await more.click();
  const laterCard = page.locator(`[data-workspace-id="${laterCompany.id}"]`);
  await expect(laterCard.getByRole('link', { name: 'Open office' })).toBeVisible();
  await expect(page.getByText(company.name, { exact: true })).toHaveCount(1);
  await expect(more).toHaveCount(0);
});
test('auth destinations have distinct URLs, support history and preserve token links', async ({
  page,
}) => {
  await mockApi(page);
  await page.goto('/');
  await expect(page).toHaveURL(/\/login$/);
  await page.getByRole('link', { name: 'Create an account' }).click();
  await expect(page).toHaveURL(/\/register$/);
  await expect(page.getByRole('heading', { name: 'Create your account' })).toBeFocused();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
  await page.goForward();
  await expect(page).toHaveURL(/\/register$/);
  for (const [path, heading] of [
    ['/resend-verification', 'Resend verification'],
    ['/forgot-password', 'Reset your password'],
    ['/verify-email', 'Verify your email'],
    ['/reset-password', 'Choose a new password'],
  ]) {
    await page.goto(path!);
    await expect(page.getByRole('heading', { name: heading!, exact: true })).toBeVisible();
  }
  const code = '012345';
  await page.goto(`/auth/reset-password?token=${code}`);
  await expect(page).toHaveURL(`/reset-password?token=${code}`);
  await expect(page.getByLabel('Reset code', { exact: true })).toHaveValue(code);
  await page.reload();
  await expect(page.getByLabel('Reset code', { exact: true })).toHaveValue(code);
  await page.goto(`/verify-email?email=${encodeURIComponent(account.email)}&code=${code}`);
  await expect(page.getByLabel('Verification code', { exact: true })).toHaveValue(code);

  await page.goto(`/register?returnTo=${encodeURIComponent(entryPath)}`);
  await page.getByLabel('Name', { exact: true }).fill('Routing Person');
  await page.getByLabel('Email', { exact: true }).fill(account.email);
  await page.getByLabel('Password', { exact: true }).fill('a sufficiently long routing password');
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  const verificationQuery = new URLSearchParams({ returnTo: entryPath, email: account.email });
  await expect(page).toHaveURL(`/verify-email?${verificationQuery}`);
  await expect(page.getByLabel('Email', { exact: true })).toHaveCount(0);
  await page.getByLabel('Verification code', { exact: true }).fill('000123');
  await page.getByRole('button', { name: 'Verify email', exact: true }).click();
  const invalidCode = page.getByLabel('Verification code');
  await expect(invalidCode).toBeFocused();
  await expect(invalidCode).toHaveAttribute('aria-invalid', 'true');
  await expect(invalidCode).toHaveAccessibleDescription(
    /invalid, expired, or has already been used/,
  );
  await page.getByRole('link', { name: 'Request a new verification code' }).click();
  const resendQuery = new URLSearchParams({ returnTo: entryPath, email: account.email });
  await expect(page).toHaveURL(`/resend-verification?${resendQuery}`);
  await page.getByRole('button', { name: 'Resend code', exact: true }).click();
  await expect(page).toHaveURL(`/verify-email?${verificationQuery}`);
  await expect(page.getByRole('status')).toContainText('a new code will be sent');
  await page.getByLabel('Verification code', { exact: true }).fill('012345');
  await page.getByRole('button', { name: 'Verify email', exact: true }).click();
  await expect(page).toHaveURL(entryPath);
  await expect(page.getByRole('heading', { name: 'Routing Company' })).toBeVisible();
  await page.reload();
  await expect(page).toHaveURL(entryPath);

  await page.goto('/forgot-password');
  await page.getByLabel('Email', { exact: true }).fill(account.email);
  await page.getByRole('button', { name: 'Send reset code', exact: true }).click();
  await expect(page).toHaveURL(`/reset-password?email=${encodeURIComponent(account.email)}`);
  await expect(page.getByLabel('Email', { exact: true })).toHaveValue(account.email);
  await page.getByLabel('Reset code', { exact: true }).fill('000123');
  await page.getByLabel('New password', { exact: true }).fill('a new sufficiently long password');
  await page.getByRole('button', { name: 'Reset password', exact: true }).click();
  await expect(page).toHaveURL(`/login?email=${encodeURIComponent(account.email)}`);
});

test('legacy reset links preserve the token through alias navigation and submission', async ({
  page,
}) => {
  await mockApi(page);
  const token = 'A'.repeat(43);
  const query = new URLSearchParams({ email: account.email, token });
  await page.goto(`/auth/reset-password?${query}`);
  await expect(page).toHaveURL(`/reset-password?${query}`);
  await expect(page.getByLabel('Reset code', { exact: true })).toHaveValue(token);
  const submitted = page.waitForRequest(
    (request) => request.method() === 'POST' && request.url().endsWith('/api/auth/reset-password'),
  );
  await page.getByLabel('New password', { exact: true }).fill('a new sufficiently long password');
  await page.getByRole('button', { name: 'Reset password', exact: true }).click();
  expect((await submitted).postDataJSON()).toMatchObject({ email: account.email, token });
  await expect(page).toHaveURL(`/login?email=${encodeURIComponent(account.email)}`);
  await expect(page.getByRole('status')).toContainText('Your password has been reset.');
});

test('auth screens keep a responsive step hierarchy, keyboard order, and actionable errors', async ({
  page,
}) => {
  await mockApi(page);
  for (const viewport of [
    { width: 1280, height: 800 },
    { width: 375, height: 720 },
  ]) {
    await page.setViewportSize(viewport);
    for (const [path, stage, action, firstLabel, autocomplete] of [
      ['/login', null, 'Sign in', 'Email', 'email'],
      ['/register', 'Account setup · Step 1 of 2', 'Create account', 'Name', 'name'],
      [
        '/verify-email?email=routing%40example.test',
        'Account setup · Step 2 of 2',
        'Verify email',
        'Verification code',
        'one-time-code',
      ],
      ['/resend-verification', null, 'Resend code', 'Email', 'email'],
      ['/forgot-password', 'Password recovery · Step 1 of 2', 'Send reset code', 'Email', 'email'],
      ['/reset-password', 'Password recovery · Step 2 of 2', 'Reset password', 'Email', 'email'],
    ]) {
      await page.goto(path!);
      const card = page.locator('.auth-flow-card');
      await expect(card).toBeVisible();
      if (stage) await expect(card.getByText(stage, { exact: true })).toBeVisible();
      else await expect(card.getByText(/Step [12] of 2/)).toHaveCount(0);
      await expect(card.getByRole('heading', { level: 1 })).toBeFocused();
      const primary = card.getByRole('button', { name: action!, exact: true });
      await expect(primary).toBeVisible();
      await expect(primary).toHaveCSS('color', 'rgb(255, 255, 255)');
      await expect(card.locator('form')).toHaveAttribute('aria-labelledby', 'auth-title');
      await page.keyboard.press('Tab');
      const firstField = card.getByLabel(firstLabel!, { exact: true });
      await expect(firstField).toBeFocused();
      await expect(firstField).toHaveAttribute('aria-required', 'true');
      await expect(firstField).toHaveAttribute('autocomplete', autocomplete!);
      await expect(firstField).toHaveCSS('outline-style', 'solid');
      await expect(firstField).toHaveCSS('border-top-style', 'solid');
      const bounds = await card.boundingBox();
      expect(bounds).not.toBeNull();
      expect(bounds!.x).toBeGreaterThanOrEqual(0);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport.width);
      expect(bounds!.y).toBeGreaterThanOrEqual(0);
      expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewport.height);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        viewport.width,
      );
    }
  }

  await page.goto('/login');
  await page.getByRole('heading', { name: 'Welcome back' }).focus();
  await page.keyboard.press('Tab');
  const email = page.getByLabel('Email', { exact: true });
  await expect(email).toBeFocused();
  await expect(email).toHaveCSS('outline-style', 'solid');
  await page.route('**/api/auth/login', (route) =>
    route.fulfill({
      status: 401,
      contentType: 'application/json',
      body: JSON.stringify({
        error: {
          code: 'invalid_credentials',
          message: 'invalid_credentials',
          requestId: workspaceId,
        },
      }),
    }),
  );
  await page.getByLabel('Email', { exact: true }).fill(account.email);
  await page.getByLabel('Password', { exact: true }).fill('a sufficiently long routing password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('That email and password do not match.');
  await expect(page.locator('.auth-flow-card form')).toHaveAttribute(
    'aria-describedby',
    'auth-feedback',
  );
});
test('protected links return to the intended company, survive refresh, and support Back/Forward', async ({
  page,
}) => {
  await mockApi(page);
  await page.goto(entryPath);
  await expect(page).toHaveURL(new RegExp('/login\\?returnTo='));
  await login(page);
  await expect(page).toHaveURL(entryPath);
  await expect(page.getByText('Audio preview', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page).toHaveURL(entryPath);
  await expect(page.getByText('Audio preview', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Back to companies', exact: true }).click();
  await expect(page).toHaveURL('/companies');
  await page.getByRole('link', { name: 'Company details' }).click();
  await expect(page).toHaveURL(`/companies/${workspaceId}`);
  await expect(page.getByRole('heading', { name: 'Routing Company', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Account security' }).click();
  await expect(page).toHaveURL('/account/security');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Account security', exact: true })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(`/companies/${workspaceId}`);
  await page.goForward();
  await expect(page).toHaveURL('/account/security');
  await page.goto(`/companies/${workspaceId}/offices/11111111-1111-4111-8111-111111111111/entry`);
  await expect(
    page.getByRole('heading', { name: 'Office not found or access denied' }),
  ).toBeVisible();
  await expect(page.getByText('Audio preview', { exact: true })).toHaveCount(0);
  await page.goto('/companies/11111111-1111-4111-8111-111111111111');
  await expect(page.getByRole('alert')).toContainText('Company not found or access denied.');
});

test('company invitations can only be entered through a link', async ({ page }) => {
  await mockApi(page, true);
  await page.goto('/companies');
  await expect(page.getByRole('heading', { name: 'Your companies' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Join with invitation' })).toHaveCount(0);

  await page.goto('/invitations/accept');
  const dialog = page.getByRole('dialog', { name: 'Join a company' });
  await expect(dialog.getByText('This invitation link is invalid.')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Join company' })).toHaveCount(0);

  await page.goto('/invitations/accept?token=ABCDEFGH');
  await expect(dialog.getByRole('textbox')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.getByRole('button', { name: 'Join company', exact: true }).click();
  await expect(page).toHaveURL('/companies');
  await expect(page.getByRole('status')).toContainText('You joined Routing Company.');
});
test('invitation tokens survive login and unknown routes have a useful destination', async ({
  page,
}) => {
  await mockApi(page);
  const code = 'ABCDEFGH';
  await page.goto('/invitations/accept?token=' + code);
  await expect(page).toHaveURL(/\/login\?returnTo=/);
  await login(page);
  await expect(page).toHaveURL('/invitations/accept?token=' + code);
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByRole('dialog').getByRole('textbox')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL('/companies');
  await page.goto('/not-a-page');
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  await page.getByRole('link', { name: 'Return home' }).click();
  await expect(page).toHaveURL('/companies');
  await page.goto('/companies/invalid-id');
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
});

for (const auth of ['sign in', 'register']) {
  test(`shared invitation survives ${auth} and joins only after confirmation`, async ({ page }) => {
    await mockApi(page);
    const token = 'A'.repeat(43);
    let acceptCount = 0;
    await page.route('**/api/invite-links/preview', async (route) => {
      expect(route.request().postDataJSON()).toEqual({ token });
      await route.fulfill({ json: { workspaceName: company.name } });
    });
    await page.route('**/api/invite-links/accept', async (route) => {
      expect(route.request().postDataJSON()).toEqual({ token });
      expect(route.request().headers()['idempotency-key']).toBeTruthy();
      acceptCount += 1;
      await route.fulfill({ json: { workspace: { ...company, role: 'member' } } });
    });
    await page.goto(`/invitations/join#token=${token}`);
    await expect(page).toHaveURL('/login?returnTo=%2Finvitations%2Fjoin');
    if (auth === 'sign in') await login(page);
    else {
      await page.getByRole('link', { name: 'Create an account', exact: true }).click();
      await page.getByLabel('Name', { exact: true }).fill(account.displayName);
      await page.getByLabel('Email', { exact: true }).fill(account.email);
      await page.getByLabel('Password', { exact: true }).fill('a long routing password');
      await page.getByRole('button', { name: 'Create account', exact: true }).click();
      await page.getByLabel('Verification code', { exact: true }).fill('123456');
      await page.getByRole('button', { name: 'Verify email', exact: true }).click();
    }
    await expect(page).toHaveURL('/invitations/join');
    await expect(
      page.getByRole('heading', { name: 'Join Routing Company', exact: true }),
    ).toBeVisible();
    await page.reload();
    await expect(
      page.getByRole('heading', { name: 'Join Routing Company', exact: true }),
    ).toBeVisible();
    expect(acceptCount).toBe(0);
    await page.getByRole('button', { name: 'Join workspace', exact: true }).click();
    await expect(page).toHaveURL(entryPath);
    expect(acceptCount).toBe(1);
    await page.goto('/invitations/join');
    await expect(page.getByRole('alert')).toContainText('This invitation link is unavailable.');
  });
}

test('Back during an auth request does not let a stale response change the destination', async ({
  page,
}) => {
  await mockApi(page);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  let arrived!: () => void;
  const requestArrived = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  await page.route('**/api/auth/forgot-password', async (route) => {
    arrived();
    await pending;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ message: 'If an account exists, instructions will be sent.' }),
    });
  });
  await page.goto('/login');
  await page.getByRole('link', { name: 'Forgot password?' }).click();
  await expect(page).toHaveURL('/forgot-password');
  await expect(
    page.getByRole('heading', { name: 'Reset your password', exact: true }),
  ).toBeVisible();
  await page.getByLabel('Email').fill(account.email);
  await page.getByRole('button', { name: 'Send reset code' }).click();
  await requestArrived;
  const cancelled = page.waitForEvent('requestfailed', (request) =>
    request.url().endsWith('/api/auth/forgot-password'),
  );
  await page.goBack();
  await expect(page).toHaveURL('/login');
  try {
    await cancelled;
  } finally {
    release();
  }
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
  await expect(page).toHaveURL('/login');
});

test('legacy office invitation URLs hide settings from members and mismatched company responses stay hidden', async ({
  page,
}) => {
  await mockApi(page, true);
  await page.route(`**/api/workspaces/${workspaceId}`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        workspace: { ...company, role: 'member', officeId, revision: 0, roomCount: 5 },
      }),
    }),
  );
  const office = `/companies/${workspaceId}/offices/${officeId}`;
  await page.goto(`${office}/invitations`);
  await expect(page).toHaveURL(`${office}/entry?panel=profile`);
  await expect(page.getByRole('button', { name: 'Join', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Workspace invitation link' })).toHaveCount(0);
  await page.goto(`${office}/calendar`);
  await expect(page).toHaveURL(`${office}/entry`);
  await page.goto(`/companies/${workspaceId}/settings`);
  await expect(page.getByRole('heading', { name: 'Leave space', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Office rooms', exact: true })).toHaveCount(0);
  await page.route(`**/api/workspaces/${workspaceId}`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        workspace: {
          ...company,
          id: '11111111-1111-4111-8111-111111111111',
          name: 'Other Company Secret',
          officeId,
        },
      }),
    }),
  );
  await page.goto(`/companies/${workspaceId}`);
  await expect(page.getByRole('heading', { name: 'Could not open company' })).toBeVisible();
  await expect(page.getByText('Other Company Secret')).toHaveCount(0);
});

for (const signedIn of [true, false]) {
  test(`password reset returns to sign in when previously ${signedIn ? 'signed in' : 'signed out'}`, async ({
    page,
  }) => {
    await mockApi(page, signedIn);
    const code = '012345';
    await page.goto(
      '/reset-password?token=' +
        code +
        '&email=' +
        encodeURIComponent(account.email) +
        '&returnTo=%2Faccount%2Fsecurity',
    );
    await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
    await page.getByLabel('New password', { exact: true }).fill('a newly changed routing password');
    await page.getByRole('button', { name: 'Reset password', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
    await expect(page).toHaveURL(
      `/login?returnTo=%2Faccount%2Fsecurity&email=${encodeURIComponent(account.email)}`,
    );
    await expect(page.getByRole('status')).toContainText('Your password has been reset.');
    await expect(page.getByText('Routing Company', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Account security', exact: true })).toHaveCount(
      0,
    );
  });
}

for (const dismissal of ['Close dialog', 'Cancel', 'Escape', 'backdrop']) {
  test(`invitation dismissal via ${dismissal} leaves the invitation URL and stays closed on refresh`, async ({
    page,
  }) => {
    await mockApi(page, true);
    await page.goto('/invitations/accept?token=ABCDEFGH');
    await expect(page.getByRole('dialog')).toBeVisible();
    if (dismissal === 'Escape') await page.keyboard.press('Escape');
    else if (dismissal === 'backdrop') await page.mouse.click(4, 4);
    else await page.getByRole('button', { name: dismissal, exact: true }).click();
    await expect(page).toHaveURL('/companies');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Your companies', exact: true })).toBeVisible();
    await expect(page).toHaveURL('/companies');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
}

test('branded dashboard and company details handle navigation, keyboard dialogs, and retry', async ({
  page,
}) => {
  await mockApi(page);
  let failList = true;
  let emptyList = true;
  let failDetail = true;
  const unavailable = {
    error: { code: 'service_unavailable', message: 'Unavailable', requestId: workspaceId },
  };
  await page.route(/\/api\/workspaces\?after=/, (route) =>
    failList
      ? route.fulfill({ status: 503, json: unavailable })
      : route.fulfill({ json: { workspaces: emptyList ? [] : [company] } }),
  );
  await page.route(`**/api/workspaces/${workspaceId}`, (route) =>
    failDetail
      ? route.fulfill({ status: 503, json: unavailable })
      : route.fulfill({ json: { workspace: { ...company, officeId, revision: 0, roomCount: 5 } } }),
  );
  await page.goto('/login');
  await expect(page.locator('.auth-page')).toHaveCSS('background-color', 'rgb(255, 250, 240)');
  await login(page);
  await expect(page).toHaveURL('/companies');
  const retry = page.getByRole('button', { name: 'Retry loading companies' });
  await expect(retry).toBeVisible();
  failList = false;
  await retry.click();
  await expect(page.getByText('You have not joined a company yet.')).toBeVisible();
  const create = page.getByRole('button', { name: 'Create company', exact: true });
  await expect(create).toHaveCSS('background-color', 'rgb(10, 10, 10)');
  await create.focus();
  await page.keyboard.press('Enter');
  const createDialog = page.getByRole('dialog', { name: 'Create a company' });
  await expect(createDialog.getByRole('textbox', { name: 'Company name' })).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(createDialog.getByRole('combobox', { name: 'Office floor plan' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(create).toBeFocused();

  emptyList = false;
  await page.reload();
  await page.getByRole('link', { name: 'Company details' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  failDetail = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  const companyHeading = page.getByRole('heading', { name: company.name, exact: true });
  const open = page.getByRole('link', { name: 'Open office', exact: true });
  const settings = page.getByRole('link', { name: 'Space settings' });
  await expect(companyHeading).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(open).toBeFocused();
  await expect(open).toHaveCSS('outline-style', 'solid');
  await expect(open).toHaveAttribute('href', entryPath);
  await expect(settings).toHaveAttribute('href', `/companies/${workspaceId}/settings`);

  await page.setViewportSize({ width: 375, height: 720 });
  await expect(open).toBeVisible();
  await expect(settings).toBeVisible();
  expect(await page.locator('.dashboard').evaluate((node) => node.scrollWidth)).toBeLessThanOrEqual(
    375,
  );
  await page.getByRole('link', { name: 'Back to companies' }).click();
  await expect(page.getByRole('link', { name: 'Open office', exact: true })).toBeVisible();
  await create.click();
  await expect(createDialog.getByRole('textbox', { name: 'Company name' })).toBeFocused();
  expect(
    await createDialog.evaluate((node) => node.getBoundingClientRect().right),
  ).toBeLessThanOrEqual(375);
});

test('remembers microphone setup across offices and sign-in without enabling capture', async ({
  page,
  context,
}) => {
  await mockApi(page, true);
  await context.grantPermissions(['microphone']);
  await page.addInitScript(() => {
    const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    const requests: MediaStreamConstraints[] = [];
    Object.assign(window, { mediaSetupRequests: requests });
    navigator.mediaDevices.getUserMedia = (constraints) => {
      if (constraints) requests.push(constraints);
      return capture(constraints);
    };
  });
  const captureRequests = () =>
    page.evaluate(
      () =>
        (window as Window & { mediaSetupRequests: MediaStreamConstraints[] }).mediaSetupRequests,
    );
  const secondId = '2b139c68-a211-48f2-a38f-d15e7558a4ea';
  const secondOffice = '7d6c9f3e-4a2f-46cc-a66a-5f10d61c72ea';
  await page.route(`**/api/workspaces/${secondId}`, (route) =>
    route.fulfill({
      json: {
        workspace: {
          ...company,
          id: secondId,
          name: 'Second Office',
          officeId: secondOffice,
          revision: 0,
          roomCount: 5,
        },
      },
    }),
  );
  await page.goto(entryPath);
  const turnOn = page.getByRole('button', { name: 'Turn microphone on', exact: true });
  const turnOff = page.getByRole('button', { name: 'Turn microphone off', exact: true });
  await expect(turnOn).toBeVisible();
  expect(await captureRequests()).toEqual([]);
  expect(
    await page.evaluate(
      async () => (await navigator.permissions.query({ name: 'camera' as PermissionName })).state,
    ),
  ).toBe('denied');
  await turnOn.click();
  await expect(turnOff).toBeVisible();
  await turnOff.click();
  await expect(page.getByText('Your microphone setup is saved.')).toBeVisible();
  expect(await captureRequests()).toEqual([{ audio: true, video: false }]);
  await turnOn.click();
  await expect(turnOff).toBeVisible();
  await turnOff.click();
  expect(await captureRequests()).toEqual(Array(2).fill({ audio: true, video: false }));

  await page.goto(`/companies/${secondId}/offices/${secondOffice}/entry`);
  await expect(page.getByText('Your microphone setup is saved.')).toBeVisible();
  await expect(turnOn).toHaveAttribute('aria-pressed', 'false');
  expect(await captureRequests()).toEqual([]);
  await page.reload();
  await expect(page.getByText('Your microphone setup is saved.')).toBeVisible();
  expect(await captureRequests()).toEqual([]);

  await page.goto('/companies');
  await page.getByRole('link', { name: 'Profile', exact: true }).click();
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page).toHaveURL(/\/login/);
  await login(page);
  await expect(page).toHaveURL('/companies');
  await page.getByRole('link', { name: 'Open office', exact: true }).click();
  await expect(page.getByText('Your microphone setup is saved.')).toBeVisible();
  expect(await captureRequests()).toEqual([]);

  const secondAccount = { ...account, id: 'acd1f021-46b8-45f2-b6c8-a60e88d648f8' };
  await page.route('**/api/auth/me', (route) =>
    route.fulfill({ json: { account: secondAccount } }),
  );
  await page.reload();
  await expect(turnOn).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByText('Your microphone setup is saved.')).toHaveCount(0);
  expect(await captureRequests()).toEqual([]);
  await page.unroute('**/api/auth/me');
  await page.reload();
  await expect(page.getByText('Your microphone setup is saved.')).toBeVisible();

  await turnOn.click();
  await expect(turnOff).toBeVisible();
  await context.clearPermissions();
  await expect(turnOn).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByText('Browser microphone access is needed again.')).toBeVisible();
  await context.grantPermissions(['microphone']);
  await turnOn.click();
  await expect(turnOff).toBeVisible();
});

test('auth recovery associates field errors, prevents repeated submissions, and offers safe retries', async ({
  page,
}) => {
  await mockApi(page);
  let requests = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/auth/resend-verification', async (route) => {
    requests += 1;
    if (requests === 1) {
      await gate;
      return route.fulfill({
        status: 429,
        json: {
          error: { code: 'rate_limited', message: 'rate_limited', requestId: workspaceId },
        },
      });
    }
    if (requests === 2) return route.abort('failed');
    return route.fulfill({
      status: 202,
      json: { message: 'If the request is eligible, instructions will be sent.' },
    });
  });
  await page.goto('/verify-email');
  await expect(page.getByRole('link', { name: 'Create an account' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Verify email' })).toHaveCount(0);
  await page.goto('/resend-verification?returnTo=https%3A%2F%2Fexample.invalid%2Fprivate');
  await expect(page.getByText(/wait at least one minute/i)).toBeVisible();
  const submit = page.getByRole('button', { name: 'Resend code' });
  const emailField = page.getByLabel('Email', { exact: true });
  const form = page.getByRole('form', { name: 'Resend verification' });
  await submit.click();
  await expect(emailField).toBeFocused();
  await expect(emailField).toHaveAccessibleDescription('Enter a valid email address.');
  expect(requests).toBe(0);
  await emailField.fill(account.email);
  await expect(emailField).not.toHaveAttribute('aria-invalid', 'true');
  await emailField.press('Enter');
  try {
    await expect(form).toHaveAttribute('aria-busy', 'true');
    await expect(page.getByRole('button', { name: 'Requesting code…' })).toBeDisabled();
    await form.evaluate((element) => (element as HTMLFormElement).requestSubmit());
    await expect.poll(() => requests).toBe(1);
  } finally {
    release();
  }
  await expect(page.getByRole('alert')).toContainText('Too many attempts');
  await expect(emailField).toHaveValue(account.email);
  await submit.click();
  await expect(page.getByRole('alert')).toContainText('try this submission');
  await submit.click();
  await expect(page).toHaveURL(
    `/verify-email?returnTo=%2Fcompanies&email=${encodeURIComponent(account.email)}`,
  );
  await expect(page.getByRole('status')).toContainText('If the address can be verified');
  expect(requests).toBe(3);
});
