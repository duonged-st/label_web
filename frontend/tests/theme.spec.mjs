import { expect, test } from '@playwright/test';

test('Theme defaults to light, follows the system on request and persists across tabs and reloads', async ({ page, context }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/login');
  const picker = page.getByLabel('Giao diện', { exact: true });
  const username = page.locator('input[name="username"]');
  await expect(picker).toHaveValue('light');
  await expect(username).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await username.fill('reviewer');
  await picker.selectOption('system');
  await expect(username).toHaveCSS('background-color', 'rgb(17, 24, 39)');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(username).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(username).toHaveValue('reviewer');

  const other = await context.newPage();
  await other.goto('/register');
  const otherPicker = other.getByLabel('Giao diện', { exact: true });
  await expect(otherPicker).toHaveValue('system');
  await picker.selectOption('dark');
  await expect(otherPicker).toHaveValue('dark');
  await page.locator('button[type="submit"]').click();
  await expect(page.locator('[data-sonner-toaster]')).toHaveAttribute('data-sonner-theme', 'dark');
  await other.close();
  await page.reload();
  await expect(picker).toHaveValue('dark');
  await expect(username).toHaveCSS('background-color', 'rgb(17, 24, 39)');

  // The head script should apply the theme even before the app bundle starts.
  await page.route('**/assets/index-*.js', route => route.abort());
  await page.reload();
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark');
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(17, 24, 39)');
});
