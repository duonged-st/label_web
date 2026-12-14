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
