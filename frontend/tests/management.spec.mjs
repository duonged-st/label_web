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
    if (path.endsWith('/lock') || path.endsWith('/revoke-sessions')) {
      const locked = req.postDataJSON()?.locked ?? false;
      changes.push([path, req.method(), locked]);
      return route.fulfill({ json: { locked, message: 'OK' } });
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

test('UserManagement preserves legacy single-part on role edit and requires explicit part selection or confirm-all on multi-part projects', async ({ page }) => {
  await seedAdminAuth(page);
  const savedPayloads = [];
  const p1 = '607f1f77bcf86cd799439101';
  const p2 = '607f1f77bcf86cd799439102';

  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname === '/api/projects') {
      return route.fulfill({
        json: [
          { _id: p1, name: 'Dataset One', splitRatios: [100], splitPercent: 100, imagesPerPart: null, partCounts: { 1: 3 } },
          { _id: p2, name: 'Dataset Two', splitRatios: [50, 50], splitPercent: 50, imagesPerPart: null, partCounts: { 1: 2, 2: 2 } }
        ]
      });
    }
    if (url.pathname === '/api/users' && req.method() === 'GET') {
      return route.fulfill({
        json: [
          {
            _id: 'u-legacy',
            username: 'legacyUser',
            role: 'user',
            allowedProjects: [{ _id: p1, name: 'Dataset One' }, { _id: p2, name: 'Dataset Two' }],
            // Dataset One is a genuine legacy single-part grant (no projectPermissions entry).
            // Dataset Two has an explicitly revoked empty entry.
            projectPermissions: [
              { projectId: { _id: p2, name: 'Dataset Two' }, partIds: [] }
            ]
          }
        ]
      });
    }
    if (url.pathname === '/api/users/u-legacy' && req.method() === 'PUT') {
      savedPayloads.push(req.postDataJSON());
      return route.fulfill({ json: { message: 'ok' } });
    }
    return route.fulfill({ json: {} });
  });

  await page.goto('/user-management');
  const row = page.locator('tbody tr', { hasText: 'legacyUser' });
  await expect(row).toContainText('Dataset One');
  await expect(row).not.toContainText('Dataset Two');

  // Open edit modal: Dataset One checked (legacy single-part), Dataset Two unchecked (empty partIds)
  await row.getByRole('button', { name: 'Sửa' }).click();
  await expect(page.getByLabel('Dataset One')).toBeChecked();
  await expect(page.getByLabel('Dataset Two')).not.toBeChecked();

  // Save role change without ticking Dataset Two -> preserves Dataset One, excludes Dataset Two
  await page.locator('select').nth(1).selectOption('reviewer');
  await page.getByRole('button', { name: 'Cập nhật' }).click();
  await expect.poll(() => savedPayloads.length).toBe(1);
  expect(savedPayloads[0]).toEqual({ role: 'reviewer', allowedProjects: [p1] });

  // Re-open and tick Dataset Two -> shows part checkboxes & confirm-all, all unchecked by default
  await row.getByRole('button', { name: 'Sửa' }).click();
  await page.getByLabel('Dataset Two').check();
  const partsGroup = page.getByRole('group', { name: 'Chọn phần cho Dataset Two' });
  await expect(partsGroup).toBeVisible();
  await expect(partsGroup.getByLabel('Phần 1')).not.toBeChecked();
  await expect(partsGroup.getByLabel('Phần 2')).not.toBeChecked();
  await expect(partsGroup.getByLabel('Xác nhận cấp toàn bộ (2 phần)')).not.toBeChecked();

  // Saving without choosing a part or confirming all must be blocked client-side
  await page.getByRole('button', { name: 'Cập nhật' }).click();
  await expect(page.getByRole('alert')).toContainText('Dataset Two');
  expect(savedPayloads).toHaveLength(1);

  // Pick ONLY Phần 2 -> sends explicit projectPermissions without confirmAllPartsProjectIds
  await partsGroup.getByLabel('Phần 2').check();
  await page.getByRole('button', { name: 'Cập nhật' }).click();
  await expect.poll(() => savedPayloads.length).toBe(2);
  expect(savedPayloads[1]).toEqual({
    role: 'user',
    allowedProjects: [p1, p2],
    projectPermissions: [{ projectId: p2, partIds: ['2'] }]
  });

  // Re-open, tick Dataset Two, check confirm-all -> sends confirmAllPartsProjectIds: [p2]
  await row.getByRole('button', { name: 'Sửa' }).click();
  await page.getByLabel('Dataset Two').check();
  await page.getByRole('group', { name: 'Chọn phần cho Dataset Two' }).getByLabel('Xác nhận cấp toàn bộ (2 phần)').check();
  await page.getByRole('button', { name: 'Cập nhật' }).click();
  await expect.poll(() => savedPayloads.length).toBe(3);
  expect(savedPayloads[2]).toEqual({
    role: 'user',
    allowedProjects: [p1, p2],
    confirmAllPartsProjectIds: [p2]
  });
});

test('ProjectManagement filters and updates taskTypes and Labeling keeps direct old-job links openable', async ({ page }) => {
  await seedAdminAuth(page);
  const clsId = '607f1f77bcf86cd799439301';
  const bothId = '607f1f77bcf86cd799439302';
  let projects = [
    { _id: clsId, name: 'Legacy Cls Study', labels: ['Normal'], taskTypes: ['classification'], splitRatios: [100], splitPercent: 100, imageCount: 2, partCounts: { 1: 2 }, minSegmentationRaters: 1 },
    { _id: bothId, name: 'Dual Study', labels: ['Lesion'], taskTypes: ['classification', 'segmentation'], splitRatios: [100], splitPercent: 100, imageCount: 1, partCounts: { 1: 1 }, minSegmentationRaters: 2 }
  ];
  const createPayloads = [];
  const updatePayloads = [];

  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname === '/api/projects' && req.method() === 'GET') {
      return route.fulfill({ json: projects });
    }
    if (url.pathname === '/api/projects' && req.method() === 'POST') {
      const body = req.postDataJSON();
      createPayloads.push(body);
      const created = { _id: '607f1f77bcf86cd799439303', ...body, imageCount: 0, partCounts: {} };
      projects = [...projects, created];
      return route.fulfill({ status: 201, json: { project: created } });
    }
    if (url.pathname === `/api/projects/${clsId}` && req.method() === 'PUT') {
      const body = req.postDataJSON();
      updatePayloads.push(body);
      projects = projects.map((p) => (p._id === clsId ? { ...p, ...body } : p));
      return route.fulfill({ json: { project: projects.find((p) => p._id === clsId), permissionsRevoked: false } });
    }
    if (url.pathname === '/api/users') {
      return route.fulfill({ json: [] });
    }
    if (url.pathname === '/api/users/me/shuffle-seed') {
      return route.fulfill({ json: { shuffleSeed: 'seed-1' } });
    }
    if (url.pathname === '/api/images') {
      return route.fulfill({ json: { images: [], totalImages: 0, totalPages: 1 } });
    }
    if (url.pathname.startsWith('/api/segmentation/projects/')) {
      return route.fulfill({ json: { images: [], classes: [{ id: 1, name: 'Normal', color: '#3b82f6', active: true }] } });
    }
    return route.fulfill({ json: {} });
  });

  await page.goto('/project-management');
  // Create card defaults to Classification and hides Tối thiểu (Seg) until Segmentation is checked
  await expect(page.getByText('Tối thiểu (Seg):')).toHaveCount(0);
  await page.getByPlaceholder('Nhập tên dự án mới...').fill('Only Cls New');
  await page.getByRole('button', { name: 'Thêm', exact: true }).click();
  await expect.poll(() => createPayloads.length).toBe(1);
  expect(createPayloads[0].taskTypes).toEqual(['classification']);

  // Filter list by Segmentation shows only Dual Study
  const filterGroup = page.getByRole('group', { name: 'Lọc dự án theo loại bài toán' });
  await filterGroup.getByRole('button', { name: /Segmentation/ }).click();
  await expect(page.getByText('Dual Study')).toBeVisible();
  await expect(page.getByText('Legacy Cls Study')).toHaveCount(0);
  await filterGroup.getByRole('button', { name: /Tất cả/ }).click();

  // Select Classification-only project -> hides Segmentation review config panel
  await page.getByText('Legacy Cls Study').click();
  await expect(page.getByText('Cấu hình duyệt Segmentation')).toHaveCount(0);

  // Enable Segmentation via ProjectTaskTypesPanel
  const taskPanel = page.locator('form', { has: page.getByRole('button', { name: 'Lưu loại dự án' }) });
  await taskPanel.getByLabel('Segmentation').check();
  await taskPanel.getByRole('button', { name: 'Lưu loại dự án' }).click();
  await expect.poll(() => updatePayloads.length).toBe(1);
  expect(updatePayloads[0]).toEqual({ taskTypes: ['classification', 'segmentation'] });

  // Direct link to segmentation mode on a classification-only project still opens with warning banner
  projects = projects.map((p) => (p._id === clsId ? { ...p, taskTypes: ['classification'] } : p));
  await page.goto(`/labeling?project=${clsId}&mode=segmentation`);
  await expect(page.getByRole('tab', { name: /Segmentation/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('status').filter({ hasText: 'không bật thẻ' })).toBeVisible();
});

test('ImageManagement filters images by part when a project is selected and resets on project switch', async ({ page }) => {
  await seedAdminAuth(page);
  const requestedQueries = [];
  const allImages = [
    { _id: 'i1', filename: 'part1_a.png', projectId: { _id: 'p-split', name: 'Split Study' }, partId: '1' },
    { _id: 'i2', filename: 'part2_b.png', projectId: { _id: 'p-split', name: 'Split Study' }, partId: '2' },
    { _id: 'i3', filename: 'other_c.png', projectId: { _id: 'p-other', name: 'Other Study' }, partId: '1' }
  ];

  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/file')) {
      return route.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#888"/></svg>'
      });
    }
    if (url.pathname === '/api/projects') {
      return route.fulfill({
        json: [
          { _id: 'p-split', name: 'Split Study', labels: ['A'], splitRatios: [50, 50], partCounts: { 1: 2, 2: 2 } },
          { _id: 'p-other', name: 'Other Study', labels: ['B'], splitRatios: [100], partCounts: { 1: 1 } }
        ]
      });
    }
    if (url.pathname === '/api/images') {
      const pid = url.searchParams.get('projectId');
      const partId = url.searchParams.get('partId');
      requestedQueries.push({ pid, partId });
      const filtered = allImages.filter((img) => {
        if (pid && img.projectId._id !== pid) return false;
        if (partId && img.partId !== partId) return false;
        return true;
      });
      return route.fulfill({
        json: { totalImages: filtered.length, totalPages: 1, currentPage: 1, images: filtered }
      });
    }
    return route.fulfill({ json: {} });
  });

  await page.goto('/image-management');
  await expect(page.getByText('part1_a.png')).toBeVisible();
  await expect(page.getByLabel('Lọc theo phần ảnh')).toHaveCount(0);

  await page.getByLabel('Lọc theo dự án').selectOption('p-split');
  const partSelect = page.getByLabel('Lọc theo phần ảnh');
  await expect(partSelect).toBeVisible();
  await expect(partSelect.locator('option', { hasText: 'Phần 1 (2 ảnh)' })).toHaveCount(1);
  await expect(partSelect.locator('option', { hasText: 'Phần 2 (2 ảnh)' })).toHaveCount(1);

  await partSelect.selectOption('2');
  await expect(page.getByText('part2_b.png')).toBeVisible();
  await expect(page.getByText('part1_a.png')).toHaveCount(0);
  await expect(page.getByText(/Split Study\s*·\s*Phần 2/)).toBeVisible();
  expect(requestedQueries.some((q) => q.pid === 'p-split' && q.partId === '2')).toBe(true);

  await page.getByLabel('Lọc theo dự án').selectOption('p-other');
  await expect(page.getByText('other_c.png')).toBeVisible();
  await expect(partSelect).toHaveValue('all');
  expect(requestedQueries.some((q) => q.pid === 'p-other' && q.partId === null)).toBe(true);
});

test('ProjectManagement supports even-parts 1,000/7 split, separates actual vs projected preview, and shows splitPending recovery banner', async ({ page }) => {
  await seedAdminAuth(page);
  const putPayloads = [];
  const pSkewed = '607f1f77bcf86cd799439501';
  const pPending = '607f1f77bcf86cd799439502';
  const projects = [
    {
      _id: pSkewed,
      name: 'Thousand Study',
      labels: ['A'],
      taskTypes: ['classification'],
      splitRatios: [50, 50],
      splitPercent: 50,
      imagesPerPart: null,
      evenPartCount: null,
      imageCount: 1000,
      partCounts: { 1: 600, 2: 400 },
      splitPending: false
    },
    {
      _id: pPending,
      name: 'Interrupted Study',
      labels: ['B'],
      taskTypes: ['classification'],
      splitRatios: [50, 50],
      splitPercent: 50,
      imagesPerPart: null,
      evenPartCount: null,
      imageCount: 4,
      partCounts: { 1: 2, 2: 2 },
      splitPending: true
    }
  ];

  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname === '/api/projects' && req.method() === 'GET') {
      return route.fulfill({ json: projects });
    }
    if (url.pathname === '/api/users' && req.method() === 'GET') {
      return route.fulfill({ json: [{ _id: 'u1', username: 'rater1', role: 'user', projectPermissions: [] }] });
    }
    if (url.pathname === `/api/projects/${pSkewed}` && req.method() === 'PUT') {
      putPayloads.push(req.postDataJSON());
      return route.fulfill({ json: { project: projects[0], permissionsRevoked: true } });
    }
    return route.fulfill({ json: {} });
  });

  await page.goto('/project-management');
  await expect(page.getByText('Chờ chia lại')).toBeVisible();

  // Separate actual vs projected boxes for skewed percentage project
  const actualBox = page.getByRole('region', { name: 'Phân bố hiện tại (đã lưu)' });
  const projectedBox = page.getByRole('region', { name: 'Dự kiến sau khi chia lại' });
  await expect(actualBox).toContainText('Phần 1: 600 ảnh');
  await expect(actualBox).toContainText('Phần 2: 400 ảnh');
  await expect(projectedBox).toContainText('Phần 1 (500 ảnh, 50%): 1-500');
  await expect(projectedBox).toContainText('giữ nguyên phần khi upload thêm');

  // Switch to evenParts mode and enter 7 parts for 1,000 images
  await page.getByRole('button', { name: 'Chia đều theo số phần' }).click();
  await page.getByLabel('Số phần muốn chia đều (1–100)').fill('7');
  await expect(projectedBox).toContainText('Phần 1 (143 ảnh): 1-143');
  await expect(projectedBox).toContainText('Phần 7 (142 ảnh): 859-1000');
  await expect(projectedBox).toContainText('thu hồi quyền phần cũ');

  await page.getByRole('button', { name: 'Lưu cấu hình chia' }).click();
  await expect.poll(() => putPayloads.length).toBe(1);
  expect(putPayloads[0]).toEqual({ evenPartCount: 7, imagesPerPart: null, splitRatios: [] });

  // Select splitPending project -> recovery banner visible & grant button disabled
  await page.getByText('Interrupted Study').click();
  await expect(page.getByText('Dự án đang chờ khôi phục chia phần')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Lưu quyền user' })).toBeDisabled();
});

test('Admin can cancel, revoke and lock/unlock another account only', async ({ page }) => {
  const changes = await passwordPage(page);
  const button = name => page.getByRole('button', { name, exact: true });
  const click = async (name, cancel = false) => {
    page.once('dialog', dialog => cancel ? dialog.dismiss() : dialog.accept());
    await button(name).click();
  };
  await expect(button('Khóa reviewerQA')).toBeVisible();
  await expect(button('Khóa admin')).toHaveCount(0);
  await expect(button('Thu hồi phiên của admin')).toHaveCount(0);
  await click('Khóa reviewerQA', true);
  expect(changes).toHaveLength(0);
  await click('Thu hồi phiên của reviewerQA');
  await expect.poll(() => changes.length).toBe(1);
  await click('Khóa reviewerQA');
  await expect(page.getByText('Đã khóa', { exact: true })).toBeVisible();
  await expect(button('Thu hồi phiên của reviewerQA')).toBeDisabled();
  await click('Mở khóa reviewerQA');
  await expect(button('Khóa reviewerQA')).toBeVisible();
  expect(changes).toEqual([
    ['/api/users/r2/revoke-sessions', 'POST', false],
    ['/api/users/r2/lock', 'PATCH', true],
    ['/api/users/r2/lock', 'PATCH', false]
  ]);
});
