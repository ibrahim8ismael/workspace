import { expect, test, type Page } from '@playwright/test';

const workspaceId = '7b839c68-a211-48f2-a38f-d15e7558a4ea';
const officeId = '0d6c9f3e-4a2f-46cc-a66a-5f10d61c72ea';
const owner = {
  id: 'cfd1f021-46b8-45f2-b6c8-a60e88d648f8',
  displayName: 'Workspace Owner',
  email: 'owner@example.test',
  verifiedAt: '2026-11-09T00:00:00.000Z',
};
const admin = {
  id: '0d6c9f3e-4a2f-46cc-a66a-5f10d61c72ea',
  displayName: 'Workspace Admin',
  email: 'admin@example.test',
  verifiedAt: '2026-11-09T00:00:00.000Z',
};
const member = {
  id: '99d7b0b0-d92c-4c30-b9ab-15df31ee6699',
  displayName: 'Workspace Member',
  email: 'member@example.test',
  verifiedAt: '2026-11-09T00:00:00.000Z',
};
const date = '2026-11-09T00:00:00.000Z';

async function mockWorkspaceApi(page: Page) {
  let current = owner;
  let authenticated = false;
  let adminRole: 'admin' | 'member' = 'member';
  let memberActive = true;
  let deletionId = '';
  const generation = '6d840413-15ee-4d57-91ed-a8d667873bc6';
  let inviteLinkActive = false;
  await page.route('**/api/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    const method = route.request().method();
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (pathname === '/api/auth/csrf') return json({ csrfToken: 'A'.repeat(43) });
    if (pathname === '/api/auth/me')
      return authenticated
        ? json({ account: current })
        : json(
            { error: { code: 'unauthorized', message: 'unauthorized', requestId: workspaceId } },
            401,
          );
    if (pathname === '/api/auth/login' && method === 'POST') {
      const input = route.request().postDataJSON() as { email: string };
      current = input.email === admin.email ? admin : owner;
      authenticated = true;
      return json({ account: current, csrfToken: 'B'.repeat(43) });
    }
    if (pathname === '/api/auth/reauthenticate' && method === 'POST')
      return json({ account: current, csrfToken: 'C'.repeat(43) });
    if (pathname === '/api/auth/logout' && method === 'POST') {
      authenticated = false;
      return json({ message: 'Signed out.' });
    }
    if (pathname === '/api/auth/sessions')
      return json({
        sessions: [
          {
            id: officeId,
            current: true,
            createdAt: date,
            absoluteExpiresAt: new Date(Date.now() + 7_200_000).toISOString(),
            idleExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          },
        ],
      });
    if (pathname === '/api/workspaces')
      return json({
        workspaces: [
          {
            id: workspaceId,
            name: 'Gather Test Workspace',
            slug: 'gather-test-workspace',
            role: current.id === owner.id ? 'owner' : 'admin',
            memberCount: 3,
          },
        ],
      });
    if (pathname === '/api/workspaces/owned')
      return json({
        workspaces:
          current.id === owner.id
            ? [
                {
                  id: workspaceId,
                  name: 'Gather Test Workspace',
                  slug: 'gather-test-workspace',
                  role: 'owner',
                  memberCount: 3,
                },
              ]
            : [],
      });
    if (pathname === '/api/workspaces/deletions') return json({ deletions: [] });
    if (pathname === `/api/workspaces/${workspaceId}` && method === 'DELETE') {
      deletionId = 'de7e7100-0c9a-4f05-8f54-763431e1d1e1';
      return json({ deletionId, status: 'pending' }, 202);
    }
    if (pathname === `/api/workspaces/deletions/${deletionId}` && deletionId)
      return json({ deletionId, workspaceId, status: 'complete' });
    if (pathname === `/api/workspaces/${workspaceId}`)
      return json({
        workspace: {
          id: workspaceId,
          name: 'Gather Test Workspace',
          slug: 'gather-test-workspace',
          role: current.id === owner.id ? 'owner' : 'admin',
          memberCount: memberActive ? 3 : 2,
          officeId,
          revision: 0,
          roomCount: 5,
        },
      });
    if (pathname === `/api/workspaces/${workspaceId}/members`)
      return json({
        members: [
          { userId: owner.id, displayName: owner.displayName, role: 'owner', joinedAt: date },
          { userId: admin.id, displayName: admin.displayName, role: adminRole, joinedAt: date },
          ...(memberActive
            ? [
                {
                  userId: member.id,
                  displayName: member.displayName,
                  role: 'member',
                  joinedAt: date,
                },
              ]
            : []),
        ],
      });
    if (
      pathname === `/api/workspaces/${workspaceId}/members/${admin.id}/role` &&
      method === 'PATCH'
    ) {
      adminRole = (route.request().postDataJSON() as { role: 'admin' | 'member' }).role;
      return json({ member: { userId: admin.id, role: adminRole } });
    }
    if (pathname === `/api/workspaces/${workspaceId}/members/${member.id}` && method === 'DELETE') {
      memberActive = false;
      return json({ message: 'Membership removed.' });
    }
    if (
      pathname === `/api/workspaces/${workspaceId}/invite-link` &&
      ['GET', 'PUT'].includes(method)
    ) {
      if (method === 'PUT') {
        expect(route.request().postDataJSON()).toEqual({ expectedGeneration: null });
        inviteLinkActive = true;
      }
      return json(
        inviteLinkActive
          ? {
              status: 'active',
              generation,
              url: 'http://127.0.0.1:4175/invitations/join#token=' + 'A'.repeat(43),
              expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
            }
          : { status: 'inactive', generation: null },
      );
    }
    if (pathname === `/api/workspaces/${workspaceId}/removed-members`) {
      return json({
        members: memberActive ? [] : [{ userId: member.id, displayName: member.displayName }],
      });
    }
    if (
      pathname === `/api/workspaces/${workspaceId}/removed-members/${member.id}/restore` &&
      method === 'POST'
    ) {
      memberActive = true;
      return json({ message: 'Workspace access restored.' });
    }
    return json(
      { error: { code: 'not_found', message: 'not_found', requestId: workspaceId } },
      404,
    );
  });
}

async function openSettings(page: Page) {
  await page.getByRole('link', { name: 'Company details' }).click();
  await expect(
    page.getByRole('heading', { name: 'Gather Test Workspace', exact: true }),
  ).toBeVisible();
  await page.getByRole('link', { name: 'Space settings' }).click();
  await expect(
    page.getByRole('heading', { name: 'Gather Test Workspace', exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Members' })).toBeVisible();
}

test('approved login design renders on direct navigation and survives refresh', async ({
  page,
}) => {
  await mockWorkspaceApi(page);
  await page.goto('/login');
  await expect(page.getByText('Private team workspace')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
  await expect(page.getByText('Sign in to open your team’s shared workspace.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  await expect(
    page.getByRole('complementary', { name: 'A shared office for your team' }),
  ).toBeVisible();
  await page.screenshot({ path: '/tmp/gather-login-ui.png', fullPage: true });
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
});

test('Owner promotes a Member, then the Admin manages invites and removes a Member', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.clipboard, 'writeText', {
      value: async (value: string) => sessionStorage.setItem('test:copiedInviteLink', value),
    });
  });
  await mockWorkspaceApi(page);
  await page.goto('/login');
  await page.getByLabel('Email', { exact: true }).fill(owner.email);
  await page.getByLabel('Password', { exact: true }).fill('valid test password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL('/companies');
  await openSettings(page);
  await expect(page.getByText('Member of this space')).toHaveCount(2);

  const promotionTrace: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path.includes('/api/auth/') || path.endsWith('/role'))
      promotionTrace.push(`${request.method()} ${path}`);
  });
  page.on('dialog', async (dialog) => {
    const type = dialog.type();
    promotionTrace.push(`dialog:${type}`);
    if (type === 'prompt') await dialog.accept('valid test password');
    else await dialog.accept();
  });
  await page.getByRole('button', { name: 'Promote to Admin' }).first().click();
  try {
    await expect(page.locator('.space-settings-feedback[role="status"]')).toContainText(
      'Workspace Admin is now Admin.',
    );
  } catch (caught) {
    throw new Error(`${String(caught)}\nPromotion trace: ${promotionTrace.join(' | ')}`, {
      cause: caught,
    });
  }
  await expect(page.getByText('Admin of this space')).toBeVisible();

  await page.goto('/companies');
  await page.getByRole('link', { name: 'Profile', exact: true }).click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login(?:\?.*)?$/);
  await page.getByLabel('Email', { exact: true }).fill(admin.email);
  await page.getByLabel('Password', { exact: true }).fill('valid test password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL('/companies');
  await page.getByRole('link', { name: 'Profile', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Your profile' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Delete workspace' })).toHaveCount(0);
  await page.goto('/companies');
  await openSettings(page);
  await expect(page.getByText('Admin access', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Promote to Admin' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Transfer ownership' })).toHaveCount(0);
  await expect(page.getByLabel('Display name')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Workspace invitation link' })).toBeVisible();

  await page.getByRole('button', { name: 'Create link', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Invitation link', exact: true })).toHaveValue(
    /#token=/,
  );
  await page.getByRole('button', { name: 'Copy link', exact: true }).click();
  await expect(page.getByText('Invitation link copied.', { exact: true })).toBeVisible();
  const copied = await page.evaluate(() => sessionStorage.getItem('test:copiedInviteLink'));
  await expect(page.getByRole('textbox', { name: 'Invitation link', exact: true })).toHaveValue(
    copied!,
  );
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm remove' }).click();
  await expect(page.locator('.space-settings-feedback[role="status"]')).toContainText(
    'Workspace Member was removed.',
  );
  await expect(page.locator('.space-member-list').getByText('Workspace Member')).toHaveCount(0);
  await page.getByRole('button', { name: 'Manage removed members' }).click();
  await page.getByRole('button', { name: 'Restore access for Workspace Member' }).click();
  await page.getByRole('button', { name: 'Confirm restore' }).click();
  await expect(page.getByText('Workspace Member can access the workspace again.')).toBeVisible();
  await expect(page.locator('.space-member-list').getByText('Workspace Member')).toBeVisible();
  await page.screenshot({ path: '/tmp/gather-admin-settings.png', fullPage: true });
});

test('Profile lists owned workspaces and confirms complete workspace deletion', async ({
  page,
}) => {
  await mockWorkspaceApi(page);
  await page.goto('/login');
  await page.getByLabel('Email', { exact: true }).fill(owner.email);
  await page.getByLabel('Password', { exact: true }).fill('valid test password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL('/companies');
  await page.getByRole('link', { name: 'Profile', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Your profile' })).toBeVisible();
  await expect(page.getByText('Gather Test Workspace')).toBeVisible();

  let deleteRequests = 0;
  page.on('request', (request) => {
    if (request.url().endsWith(`/api/workspaces/${workspaceId}`) && request.method() === 'DELETE')
      deleteRequests += 1;
  });
  const remove = page.getByRole('button', { name: 'Delete office', exact: true });
  const confirmation = page.getByRole('dialog', { name: 'Delete Gather Test Workspace?' });
  await remove.click();
  await expect(confirmation.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await expect(confirmation).toContainText('Everyone loses access');
  await confirmation.getByRole('button', { name: 'Cancel' }).click();
  await expect(remove).toBeFocused();
  expect(deleteRequests).toBe(0);

  await remove.click();
  await confirmation.getByRole('button', { name: 'Delete office and workspace' }).click();
  await expect(
    page.getByText('Gather Test Workspace and its workspace data were deleted.'),
  ).toBeVisible();
  await expect(page.locator(`[data-workspace-id="${workspaceId}"]`)).toHaveCount(0);
  expect(deleteRequests).toBe(1);
});
