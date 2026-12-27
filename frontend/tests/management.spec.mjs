import { expect, test } from '@playwright/test';

async function seedAdminAuth(page) {
  await page.addInitScript(() => {
    const token = btoa(JSON.stringify({ userId: 'admin-1', role: 'admin', exp: Date.now() / 1000 + 3600 }));
    localStorage.setItem('token', 'mock.' + token + '.mock');
    localStorage.setItem('userRole', 'admin');
    localStorage.setItem('user', JSON.stringify({ _id: 'admin-1', username: 'admin', role: 'admin' }));
  });
}

test('Bug 2: ImageManagement clears stale data and displays retryable error when filter fetch fails', async ({ page }) => {
  await seedAdminAuth(page);
  let failP2 = true;

  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path.endsWith('/file')) {
      return route.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#888"/></svg>'
      });
    }
    if (path === '/api/projects') {
      return route.fulfill({
        json: [
          { _id: 'p1', name: 'Dataset One', labels: ['A'] },
          { _id: 'p2', name: 'Dataset Two', labels: ['B'] }
        ]
      });
    }
    if (path === '/api/images') {
      const pid = url.searchParams.get('projectId');
      if (pid === 'p2' && failP2) {
        return route.fulfill({ status: 500, json: { message: 'Lỗi truy vấn danh sách ảnh p2' } });
      }
      if (pid === 'p2') {
        return route.fulfill({
          json: {
            totalImages: 1,
            totalPages: 1,
            currentPage: 1,
            images: [{ _id: 'img-p2', filename: 'p2_scan.png', projectId: { _id: 'p2', name: 'Dataset Two' } }]
          }
        });
      }
      return route.fulfill({
        json: {
          totalImages: 1,
          totalPages: 1,
          currentPage: 1,
          images: [{ _id: 'img-p1', filename: 'p1_scan.png', projectId: { _id: 'p1', name: 'Dataset One' } }]
        }
      });
    }
    return route.fulfill({ json: {} });
  });

  await page.goto('/image-management');
  await expect(page.getByText('p1_scan.png')).toBeVisible();

  // Select the image first so we also verify selection resets when switching fails
  await page.getByLabel('Chọn p1_scan.png').check();
  await expect(page.getByRole('button', { name: 'Xóa (1)' })).toBeEnabled();

  // Switch to Dataset Two whose request fails with 500
  await page.getByLabel('Lọc theo dự án').selectOption('p2');

  await expect(page.getByRole('alert')).toContainText('Lỗi truy vấn danh sách ảnh p2');
  await expect(page.getByText('p1_scan.png')).toHaveCount(0);
  await expect(page.getByText('Không tìm thấy ảnh')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Xóa (0)' })).toBeDisabled();

  // Fix backend and click Retry
  failP2 = false;
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByText('p2_scan.png')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('Bug 5: ModelManagement shows retryable error on HTTP failure and preserves loaded data on refresh error', async ({ page }) => {
  await seedAdminAuth(page);
  let aiModelsStatus = 500;
  const mockModels = [{ _id: 'm1', name: 'YOLO-Test', dbVersion: '1.0.0', description: 'demo', minioPath: 'm1.pt' }];
  const mockProjects = [{ _id: 'p1', name: 'Project Alpha', labels: ['A'], aiModelId: null }];

  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/ai-models') {
      if (aiModelsStatus !== 200) {
        return route.fulfill({ status: aiModelsStatus, json: { message: 'Lỗi máy chủ AI Models' } });
      }
      return route.fulfill({ json: mockModels });
    }
    if (path === '/api/projects') {
      return route.fulfill({ json: mockProjects });
    }
    if (path === '/api/ai-models/m1/load') {
      return route.fulfill({ json: { message: 'ok' } });
    }
    return route.fulfill({ json: {} });
  });

  await page.goto('/model-management');

  // Initial load error must NOT show empty-list messages
  await expect(page.getByRole('alert')).toContainText('Lỗi máy chủ AI Models');
  await expect(page.getByText('Chưa có model nào trong hệ thống.')).toHaveCount(0);
  await expect(page.getByText('Chưa có dự án nào để gán model.')).toHaveCount(0);

  // Recover on retry
  aiModelsStatus = 200;
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByText('YOLO-Test', { exact: true })).toBeVisible();
  await expect(page.getByText('Project Alpha')).toBeVisible();

  // Trigger a refresh via delete failure? Better: update model succeeds then refresh fails with 500
  aiModelsStatus = 500;
  await page.route('**/api/ai-models/m1', async (route) => {
    if (route.request().method() === 'PUT') {
      return route.fulfill({ json: { message: 'ok' } });
    }
    return route.continue();
  });
  await page.getByTitle('Sửa thông tin model').click();
  await page.getByRole('button', { name: 'Lưu', exact: true }).click();

  // Refresh failed -> previously valid data must remain visible alongside an error banner + retry
  await expect(page.getByRole('alert')).toContainText('Lỗi máy chủ AI Models');
  await expect(page.getByText('YOLO-Test', { exact: true })).toBeVisible();
  await expect(page.getByText('Project Alpha')).toBeVisible();
});

test('Bug 5: ModelManagement still displays genuine empty state when backend returns 200 []', async ({ page }) => {
  await seedAdminAuth(page);
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/ai-models' || path === '/api/projects') {
      return route.fulfill({ json: [] });
    }
    return route.fulfill({ json: {} });
  });

  await page.goto('/model-management');
  await expect(page.getByText('Chưa có dự án nào để gán model.')).toBeVisible();
  await expect(page.getByText('Chưa có model nào trong hệ thống.')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

async function passwordPage(page) {
  await seedAdminAuth(page);
  const changes = [];
  await page.route('**/api/**', async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === '/api/users' && req.method() === 'GET') {
      return route.fulfill({ json: [
        { _id: 'admin-1', username: 'admin', role: 'admin' },
        { _id: 'r2', username: 'reviewerQA', role: 'reviewer' }
      ] });
    }
    if (path.endsWith('/password')) {
      changes.push([path, req.method(), req.postDataJSON()]);
      if (req.postDataJSON().currentPassword !== 'test-admin-password') {
        return route.fulfill({ status: 403, json: { message: 'Mật khẩu hiện tại của bạn không đúng.' } });
      }
      return route.fulfill({ json: { self: path.includes('/admin-1/'), message: 'Đã đổi mật khẩu.' } });
    }
    return route.fulfill({ json: path === '/api/projects' ? [] : {} });
  });
  await page.goto('/user-management');
  return changes;
}

test('Changing another account password validates fields and preserves the admin session', async ({ page }) => {
  const changes = await passwordPage(page);
  const open = page.getByRole('button', { name: 'Đổi mật khẩu cho reviewerQA' });
  const dialog = page.getByRole('dialog');
  await open.click();
  await expect(dialog).toContainText('reviewerQA');
  const save = dialog.getByRole('button', { name: 'Lưu mật khẩu' });
  const alert = dialog.getByRole('alert');
  await dialog.locator('#currentPassword').fill('wrong-password');
  await dialog.locator('#newPassword').fill('short');
  await dialog.locator('#confirmPassword').fill('other');
  await save.click();
  await expect(alert).toContainText('ít nhất 8');
  await dialog.locator('#newPassword').fill('ế'.repeat(25));
  await save.click();
  await expect(alert).toContainText('72 byte');
  await dialog.locator('#newPassword').fill('test-new-password');
  await save.click();
  await expect(alert).toContainText('không khớp');
  expect(changes).toHaveLength(0);
  await dialog.locator('#confirmPassword').fill('test-new-password');
  await save.click();
  await expect(alert).toContainText('không đúng');
  await dialog.locator('#currentPassword').fill('test-admin-password');
  await save.click();
  await expect(dialog).toHaveCount(0);
  expect(changes).toHaveLength(2);
  expect(changes[1]).toEqual(['/api/users/r2/password', 'PUT', {
    currentPassword: 'test-admin-password', newPassword: 'test-new-password'
  }]);
  await expect(page).toHaveURL(/user-management$/);
  await open.click();
  await expect(dialog.locator('input[type=password]')).toHaveCount(3);
  for (const field of await dialog.locator('input').all()) await expect(field).toHaveValue('');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(changes).toHaveLength(2);
});

test('Changing the signed-in admin password returns to login without resetting the theme', async ({ page }) => {
  const changes = await passwordPage(page);
  await page.getByLabel('Giao diện', { exact: true }).selectOption('dark');
  await page.getByRole('button', { name: 'Đổi mật khẩu cho admin' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('#currentPassword').fill('test-admin-password');
  await dialog.locator('#newPassword').fill('test-new-password');
  await dialog.locator('#confirmPassword').fill('test-new-password');
  await dialog.getByRole('button', { name: 'Lưu mật khẩu' }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect(changes).toHaveLength(1);
  expect(changes[0][0]).toBe('/api/users/admin-1/password');
  expect(await page.evaluate(() => ['token', 'user', 'userRole'].every(k => !localStorage.getItem(k)))).toBe(true);
  await expect(page.getByLabel('Giao diện', { exact: true })).toHaveValue('dark');
});

test('Statistics CSV dropdown exports default stats format and legacy 1.07 format', async ({ page }) => {
  await seedAdminAuth(page);
  const requests = [];

  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/statistics/dashboard') {
      return route.fulfill({
        json: {
          totalLabeledImages: 2,
          userStatistics: [
            { userId: 'u1', userName: 'An', totalLabeled: 2, totalAssigned: 2, productivityPercent: 100 }
          ],
          projectStatistics: [
            {
              _id: 'p1',
              name: 'ProjectAlpha',
              totalImages: 2,
              labeledImages: 2,
              unlabeledImages: 0,
              labelDistribution: [{ label: 'U', percentage: '100.0' }]
            }
          ]
        }
      });
    }
    if (url.pathname.startsWith('/api/export/')) {
      requests.push(url.pathname + url.search);
      return route.fulfill({
        status: 200,
        contentType: 'text/csv; charset=utf-8',
        body: '\uFEFF"image","label"\r\n"a.png","U"'
      });
    }
    return route.fulfill({ json: {} });
  });

  await page.goto('/statistics');
  const trigger = page.getByRole('button', { name: 'Xuất dữ liệu CSV' });
  await expect(trigger).toBeVisible();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');

  // Open and dismiss via Escape
  await trigger.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  const menu = page.getByRole('group', { name: 'Định dạng xuất CSV dự án ProjectAlpha' });
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');

  // Select default stats CSV
  await trigger.click();
  await menu.getByRole('button', { name: /CSV thống kê \(mặc định\)/ }).click();
  await expect.poll(() => requests).toEqual(['/api/export/p1']);
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');

  // Select legacy 1.07 CSV
  await trigger.click();
  await menu.getByRole('button', { name: /CSV tương thích 1\.07/ }).click();
  await expect.poll(() => requests).toEqual(['/api/export/p1', '/api/export/p1?format=legacy']);
});
