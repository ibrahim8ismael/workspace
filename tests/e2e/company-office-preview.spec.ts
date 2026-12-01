  const signOutAndBackIn = async () => {
    await page.goto('/account/profile');
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await page.getByLabel('Email', { exact: true }).fill(signedInAccount.email);
    await page.getByLabel('Password', { exact: true }).fill('an accepted browser-test password');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page).toHaveURL('/companies');
  };
