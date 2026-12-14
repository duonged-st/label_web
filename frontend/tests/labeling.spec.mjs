import { expect, test } from '@playwright/test';

const classes = [{ id: 1, name: 'A1', color: '#2563eb', active: true }];
const image = { _id: 'scan', projectId: 'demo', filename: 'scan.png' };
const raters = ['alice', 'bob', 'carol'];
const annotations = raters.map((userId, i) => ({
  userId, username: userId, imageId: image._id, projectId: image.projectId, classes,
  revision: 1, annotationState: 'annotated', width: 256, height: 256,
  maskPixelCount: 6400, maskClassIds: [1],
  regions: [{
    id: 'region', classId: 1, type: 'polygon', visible: true, strokes: [],
    points: [[80,80], [160,80], [160,160], [80,160]].map(([x, y]) => ({ x: x + i * 10, y }))
  }]
}));

async function mockApp(page) {
  const requests = [];
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    const token = btoa(JSON.stringify({ userId: 'user', role: 'admin', exp: Date.now() / 1000 + 3600 }));
    localStorage.setItem('token', 'mock.' + token + '.mock');
    localStorage.setItem('userRole', 'admin');
    localStorage.setItem('user', JSON.stringify({ username: 'reviewer', role: 'admin' }));
  });

  await page.route('**/api/**', async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    requests.push(path);
    if (path.endsWith('/file') || path.includes('/thumbnail')) {
      return route.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#999"/></svg>'
      });
    }
    let json = {};
    if (path === '/api/projects') json = [{ _id: 'demo', name: 'Demo', labels: ['A1'] }];
    if (path.endsWith('/shuffle-seed')) json = { shuffleSeed: 'test' };
    if (path === '/api/images') json = { images: [{ ...image, status: 'Chưa gán', finalLabels: [] }] };
    if (path === '/api/segmentation/projects/demo') json = { classes, annotations: [] };
    if (path === '/api/segmentation/review/projects/demo') {
      json = { classes, images: [{ ...image, raterIds: raters, reviewStatus: 'pending', snapshot: 's' }] };
    }
    if (path === '/api/segmentation/review/images/scan') {
      json = req.method() === 'PUT'
        ? { status: req.postDataJSON().status, snapshot: 's', version: 1 }
        : { classes, imageId: image._id, annotations, review: { status: 'pending', snapshot: 's', version: 0 } };
    }
    if (path.endsWith('/final-mask/draft')) json = { draftFinalMask: { version: 1, status: 'draft' } };
    return route.fulfill({ json });
  });
  return { requests, errors };
}

test('Classification saves the selected label without calling Segmentation', async ({ page }) => {
  const { requests, errors } = await mockApp(page);
  await page.goto('/labeling?project=demo');
  await expect(page.locator('#tab-classification')).toHaveAttribute('aria-selected', 'true');
  await page.getByText('A1', { exact: true }).first().click();
  const save = page.waitForRequest(req => req.url().endsWith('/api/evaluate') && req.method() === 'POST');
  await page.getByRole('button', { name: 'Lưu & ảnh tiếp' }).click();
  expect((await save).postDataJSON()).toEqual({ projectId: 'demo', imageId: 'scan', finalLabels: ['A1'] });
  await expect(page.getByText(/Đã lưu.*A1/).first()).toBeVisible();
  expect(requests.filter(path => path.startsWith('/api/segmentation'))).toEqual([]);
  expect(errors).toEqual([]);
});

test('MedSAM updates queue position, cancels and previews only the current suggestion', async ({ page }) => {
  const { errors } = await mockApp(page);
  await page.route('**/api/segmentation/images/scan', route => route.fulfill({ json: {
    projectId: 'demo', imageId: 'scan', userId: 'user', filename: 'scan.png', classes,
    revision: 0, width: 256, height: 256, regions: [], annotationState: 'unannotated'
  } }));
  // Playwright route.fulfill buffers entire responses. Deliver one stream event per UI step.
  await page.addInitScript(() => {
    const original = window.fetch;
    window.fetch = (url, options) => {
      if (!String(url).endsWith('/images/scan/sam')) return original(url, options);
      const stream = new ReadableStream({
        start(controller) {
          window.samSignal = options.signal;
          options.signal.addEventListener('abort', () => controller.error(options.signal.reason));
          window.pushSam = event => {
            const bytes = new TextEncoder().encode('\n' + JSON.stringify(event) + '\n');
            controller.enqueue(bytes.slice(0, 5));
            controller.enqueue(bytes.slice(5));
            if (event.state === 'done') controller.close();
          };
          window.pushSam({ state: 'queued', position: 2 });
        }
      });
      return Promise.resolve(new Response(stream, { headers: { 'Content-Type': 'application/x-ndjson' } }));
    };
  });
  await page.goto('/labeling?mode=segmentation&project=demo&image=scan');
  const editor = page.locator('#panel-segmentation');
  await editor.getByRole('button', { name: /^A1/ }).click();
  await editor.getByRole('button', { name: /SAM \(S\)/ }).click();
  const viewport = editor.getByTestId('segmentation-viewport');
  const draw = async () => {
    const { x, y, width, height } = await viewport.boundingBox();
    await page.mouse.move(x + width / 2 - 45, y + height / 2 - 45);
    await page.mouse.down();
    await page.mouse.move(x + width / 2 + 45, y + height / 2 + 45);
    await page.mouse.up();
    await expect(viewport).toContainText('Vị trí chờ 2');
  };
  await draw();
  await viewport.getByRole('button', { name: 'Hủy SAM' }).click();
  await expect(viewport).toHaveAttribute('aria-busy', 'false');
  expect(await page.evaluate(() => window.samSignal.aborted)).toBe(true);
  await draw();
  await page.evaluate(() => window.pushSam({ state: 'queued', position: 1 }));
  await expect(viewport).toContainText('Vị trí chờ 1');
  await page.evaluate(() => window.pushSam({ state: 'processing' }));
  await expect(viewport).toContainText('MedSAM đang tạo mask');
  await page.evaluate(() => window.pushSam({ state: 'done', result: {
    empty: false, baseShape: { type: 'rle', box: { x: 110, y: 110, width: 32, height: 32 }, runs: [0, 1024] }
  } }));
  const apply = editor.getByRole('button', { name: 'Áp dụng mask SAM' });
  await expect(apply).toBeVisible();
  await apply.click();
  await expect(apply).toBeHidden();
  await expect(editor.getByRole('button', { name: 'Lưu', exact: true })).toBeEnabled();
  expect(errors).toEqual([]);
});

test('Segmentation keeps the exact brush stroke across a failed save and reload', async ({ page }) => {
  const { errors } = await mockApp(page);
  const attempts = [];
  let saved = {
    projectId: 'demo', imageId: 'scan', userId: 'user', filename: 'scan.png', classes,
    revision: 0, width: 256, height: 256, regions: [], annotationState: 'unannotated'
  };
  await page.route('**/api/segmentation/images/scan', route => {
    if (route.request().method() === 'PUT') {
      const payload = route.request().postDataJSON();
      attempts.push(payload);
      if (attempts.length === 1) return route.abort('connectionfailed');
      saved = { ...saved, ...payload, revision: 1 };
    }
    return route.fulfill({ json: saved });
  });
  await page.goto('/labeling?mode=segmentation&project=demo&image=scan');
  const editor = page.locator('#panel-segmentation');
  await editor.getByRole('button', { name: /^A1/ }).click();
  await editor.getByRole('button', { name: /Brush \(B\)/ }).click();
  await editor.getByTestId('segmentation-viewport').click();
  const save = editor.getByRole('button', { name: 'Lưu', exact: true });
  await save.click();
  await expect(editor.locator('footer')).toContainText('Cần xử lý lỗi');
  expect(attempts[0].regions).toMatchObject([{ type: 'brush', classId: 1 }]);
  page.once('dialog', dialog => dialog.accept());
  await page.reload();
  await expect(editor.locator('footer')).toContainText('Đã khôi phục bản nháp');
  await save.click();
  await expect(editor.locator('footer')).toContainText('Đã lưu · v1');
  expect(attempts).toHaveLength(2);
  expect(attempts[1]).toEqual(attempts[0]);
  expect(errors).toEqual([]);
});

async function openReview(page) {
  const { errors } = await mockApp(page);
  await page.goto('/segmentation-review?project=demo');
  await expect(page.getByRole('button', { name: 'Chồng mask' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('2 vùng bất đồng', { exact: true })).toBeVisible();
  return errors;
}

test('Hiding a mask changes the overlay but keeps all votes on approval', async ({ page }) => {
  const errors = await openReview(page);
  const canvas = page.getByTestId('review-viewport');
  await expect(canvas.locator('canvas').nth(1)).toBeVisible();
  await canvas.hover();
  await expect(page.getByText('3/3 người', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Ẩn mask carol' }).click();
  await expect(page.getByText(/Đang hiện 2\/3/)).toBeVisible();
  await canvas.hover();
  await expect(page.getByText('2/2 người', { exact: false })).toBeVisible();
  const save = page.waitForRequest(req => req.method() === 'PUT' && req.url().endsWith('/review/images/scan'));
  await page.getByRole('button', { name: 'Duyệt', exact: true }).click();
  expect((await save).postDataJSON()).toMatchObject({
    status: 'approved', raterIds: raters, snapshot: 's', version: 0, sourceType: 'consensus'
  });
  expect(errors).toEqual([]);
});

test('Empty selection blocks approval and drafts use only checked voters', async ({ page }) => {
  const errors = await openReview(page);
  await page.getByRole('button', { name: 'Bỏ chọn' }).click();
  await expect(page.getByRole('button', { name: 'Duyệt', exact: true })).toBeDisabled();
  await page.getByLabel('Tính phiếu alice').check();
  await page.getByLabel('Tính phiếu bob').check();
  const save = page.waitForRequest(req => req.method() === 'PUT' && req.url().endsWith('/final-mask/draft'));
  await page.getByRole('button', { name: 'Lưu nháp' }).click();
  const body = (await save).postDataJSON();
  expect(body.raterIds).toEqual(['alice', 'bob']);
  expect(body.regions).toHaveLength(1);
  await expect(page.getByText('Nháp v1', { exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});
