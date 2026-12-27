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
  await page.getByLabel('Giao diện', { exact: true }).selectOption('dark');
  await expect(page.locator('#main-sidebar')).toHaveCSS('background-color', 'rgb(17, 24, 39)');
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

test('MedSAM precompute shows non-blocking status and cancels when switching tools or tabs', async ({ page }) => {
  const { errors } = await mockApp(page);
  await page.route('**/api/segmentation/images/scan', route => route.fulfill({ json: {
    projectId: 'demo', imageId: 'scan', userId: 'user', filename: 'scan.png', classes,
    revision: 0, width: 256, height: 256, regions: [], annotationState: 'unannotated'
  } }));

  await page.addInitScript(() => {
    const original = window.fetch;
    window.precomputeCalls = [];
    window.precomputeSignals = [];
    window.fetch = (url, options = {}) => {
      if (!String(url).endsWith('/sam/precompute')) return original(url, options);
      window.precomputeCalls.push(String(url));
      window.precomputeSignals.push(options.signal);
      if (window.precomputeCalls.length === 1) {
        return Promise.resolve(Response.json({ ready: true, embeddingCached: false }));
      }
      return new Promise((resolve, reject) => {
        options.signal?.addEventListener('abort', () => {
          reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
        });
      });
    };
  });

  await page.goto('/labeling?mode=segmentation&project=demo&image=scan');
  const editor = page.locator('#panel-segmentation');
  await editor.getByRole('button', { name: /SAM \(S\)/ }).click();
  await expect(editor.getByTestId('sam-precompute-status')).toContainText('SAM sẵn sàng');

  // Switch back to Brush -> badge hides; switch to SAM again -> triggers new pending precompute, then cancel on tool switch
  await editor.getByRole('button', { name: /Brush \(B\)/ }).click();
  await expect(editor.getByTestId('sam-precompute-status')).toBeHidden();

  await editor.getByRole('button', { name: /SAM \(S\)/ }).click();
  await expect(editor.getByTestId('sam-precompute-status')).toContainText('Đang chuẩn bị SAM…');
  await editor.getByRole('button', { name: /Brush \(B\)/ }).click();
  await expect(editor.getByTestId('sam-precompute-status')).toBeHidden();

  const aborted = await page.evaluate(() => window.precomputeSignals.at(-1)?.aborted);
  expect(aborted).toBe(true);

  await page.getByRole('tab', { name: /Classification/i }).click();
  await expect(page.locator('#tab-classification')).toHaveAttribute('aria-selected', 'true');
  expect(errors).toEqual([]);
});

// The viewport can start at a fractional CSS pixel. Compare canvas layers
// directly so a screenshot doesn't include a sliver of the surrounding toolbar.
async function captureLayers(viewport) {
  const layers = viewport.locator('canvas');
  await expect(layers.nth(1)).toBeVisible();
  const bounds = await viewport.boundingBox();
  const read = () => layers.evaluateAll(nodes => nodes.map(node => node.toDataURL()));
  const before = await read();
  return async () => {
    expect(await viewport.boundingBox()).toEqual(bounds);
    const after = await read();
    expect(after).toHaveLength(before.length);
    before.forEach((pixels, index) => {
      expect(after[index] === pixels, 'Canvas layer ' + index + ' changed').toBe(true);
    });
  };
}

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
  const viewport = editor.getByTestId('segmentation-viewport');
  await viewport.click();
  const undo = editor.getByRole('button', { name: 'Hoàn tác' });
  await expect(undo).toBeEnabled();
  await editor.getByRole('button', { name: 'Phóng to' }).click();
  const zoom = editor.getByRole('button', { name: 'Phóng to' }).locator('..').getByText(/^\d+%$/);
  await expect(zoom).toBeVisible();
  const expectSameLayers = await captureLayers(viewport);
  const percent = await zoom.textContent();
  await page.getByLabel('Giao diện', { exact: true }).selectOption('dark');
  await expect(zoom).toHaveText(percent);
  await expectSameLayers();
  await undo.click();
  await editor.getByRole('button', { name: 'Khôi phục' }).click();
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

test('Review defaults to All labels, highlights overlap/ties, and supports Final Mask 3-up to 1-up sync', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const twoClasses = [
    { id: 1, name: 'Gan', color: '#ef4444', active: true },
    { id: 2, name: 'U', color: '#22c55e', active: true }
  ];
  const multiAnns = [
    {
      userId: 'alice', username: 'alice', imageId: 'scan', projectId: 'demo', classes: twoClasses,
      revision: 1, annotationState: 'annotated', width: 256, height: 256,
      maskPixelCount: 10000, maskClassIds: [1],
      regions: [{ id: 'r1', classId: 1, type: 'polygon', visible: true, strokes: [], points: [{ x: 60, y: 60 }, { x: 196, y: 60 }, { x: 196, y: 196 }, { x: 60, y: 196 }] }]
    },
    {
      userId: 'bob', username: 'bob', imageId: 'scan', projectId: 'demo', classes: twoClasses,
      revision: 1, annotationState: 'annotated', width: 256, height: 256,
      maskPixelCount: 10000, maskClassIds: [2],
      regions: [{ id: 'r2', classId: 2, type: 'polygon', visible: true, strokes: [], points: [{ x: 60, y: 60 }, { x: 196, y: 60 }, { x: 196, y: 196 }, { x: 60, y: 196 }] }]
    }
  ];

  await page.addInitScript(() => {
    const token = btoa(JSON.stringify({ userId: 'user', role: 'admin', exp: Date.now() / 1000 + 3600 }));
    localStorage.setItem('token', 'mock.' + token + '.mock');
    localStorage.setItem('userRole', 'admin');
    localStorage.setItem('user', JSON.stringify({ username: 'reviewer', role: 'admin' }));
  });

  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/file') || path.includes('/thumbnail')) {
      return route.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#555"/></svg>'
      });
    }
    if (path === '/api/projects') return route.fulfill({ json: [{ _id: 'demo', name: 'Demo', labels: ['Gan', 'U'], minSegmentationRaters: 2 }] });
    if (path === '/api/segmentation/review/projects/demo') {
      return route.fulfill({ json: { minSegmentationRaters: 2, classes: twoClasses, images: [{ _id: 'scan', projectId: 'demo', filename: 'scan.png', raterIds: ['alice', 'bob'], validRaterCount: 2, reviewStatus: 'pending', snapshot: 's' }] } });
    }
    if (path === '/api/segmentation/review/images/scan') {
      return route.fulfill({ json: { classes: twoClasses, imageId: 'scan', minSegmentationRaters: 2, validRaterCount: 2, annotations: multiAnns, review: { status: 'pending', snapshot: 's', version: 0 } } });
    }
    return route.fulfill({ json: {} });
  });

  await page.goto('/segmentation-review?project=demo');
  await expect(page.locator('#review-label')).toHaveValue('all');
  // Deduplicated disagreement count across 2 overlapping classes must be 1, NOT 2!
  await expect(page.getByText('1 vùng bất đồng', { exact: true })).toBeVisible();
  const canvas = page.getByTestId('review-viewport');
  await expect(canvas.locator('canvas').nth(2)).toBeVisible();
  await canvas.hover();
  await expect(page.getByText('Bằng phiếu · xung đột nhãn')).toBeVisible();
  await expect(page.getByText('Gan').first()).toBeVisible();
  await expect(page.getByText('U').first()).toBeVisible();

  // Switch to Final Mask tab: verify 3-up, sync toggle, expand to 1-up, collapse back
  await page.getByRole('button', { name: 'Final Mask', exact: true }).click();
  await expect(page.getByTestId('final-mask-pane-original')).toBeVisible();
  await expect(page.getByTestId('final-mask-pane-overlay')).toBeVisible();
  await expect(page.getByTestId('final-mask-pane-mask')).toBeVisible();
  await page.getByRole('button', { name: 'Phóng to Ảnh có mask' }).click();
  await expect(page.getByTestId('final-mask-pane-original')).toBeHidden();
  await expect(page.getByTestId('final-mask-pane-overlay')).toBeVisible();
  await page.getByRole('button', { name: '3 ảnh', exact: true }).click();
  await expect(page.getByTestId('final-mask-pane-original')).toBeVisible();
  await page.getByRole('button', { name: 'Đồng bộ', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Đồng bộ', exact: true })).toHaveAttribute('aria-pressed', 'false');
  expect(errors).toEqual([]);
});

test('Review enforces minSegmentationRaters, 6 statuses, synchronized counts, and lazy conflict checks', async ({ page }) => {
  const errors = [];
  const detailRequests = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const items = Array.from({ length: 40 }, (_, i) => {
    const id = `img${i}`;
    if (i === 0) return { _id: id, projectId: 'demo', filename: 'img_00_partial_2of3.png', raterIds: ['a', 'b'], validRaterCount: 2, reviewStatus: 'pending', snapshot: 's0' };
    if (i === 1) return { _id: id, projectId: 'demo', filename: 'img_01_ready_3of3.png', raterIds: ['a', 'b', 'c'], validRaterCount: 3, reviewStatus: 'pending', snapshot: 's1' };
    if (i === 2) return { _id: id, projectId: 'demo', filename: 'img_02_inprog_1of3.png', raterIds: ['a'], validRaterCount: 1, reviewStatus: 'pending', snapshot: 's2' };
    if (i === 3) return { _id: id, projectId: 'demo', filename: 'img_03_changes.png', raterIds: ['a'], validRaterCount: 1, reviewStatus: 'changes_requested', snapshot: 's3' };
    if (i === 4) return { _id: id, projectId: 'demo', filename: 'img_04_approved.png', raterIds: ['a'], validRaterCount: 1, reviewStatus: 'approved', snapshot: 's4', finalMaskVersion: 1 };
    return { _id: id, projectId: 'demo', filename: `img_${String(i).padStart(2, '0')}.png`, raterIds: i > 20 ? ['a', 'b'] : [], validRaterCount: i > 20 ? 2 : 0, reviewStatus: i > 20 ? 'pending' : 'unlabeled', snapshot: `s${i}` };
  });

  await page.addInitScript(() => {
    const token = btoa(JSON.stringify({ userId: 'user', role: 'admin', exp: Date.now() / 1000 + 3600 }));
    localStorage.setItem('token', 'mock.' + token + '.mock');
    localStorage.setItem('userRole', 'admin');
    localStorage.setItem('user', JSON.stringify({ username: 'reviewer', role: 'admin' }));
  });

  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/file') || path.includes('/thumbnail')) {
      return route.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#777"/></svg>'
      });
    }
    if (path === '/api/projects') return route.fulfill({ json: [{ _id: 'demo', name: 'Demo', labels: ['A1'], minSegmentationRaters: 3 }] });
    if (path === '/api/segmentation/review/projects/demo') {
      return route.fulfill({ json: { minSegmentationRaters: 3, classes, images: items } });
    }
    if (path.startsWith('/api/segmentation/review/images/')) {
      const id = path.split('/').pop();
      detailRequests.push(id);
      const count = items.find((item) => item._id === id)?.validRaterCount || 0;
      const anns = Array.from({ length: count }, (_, idx) => ({
        userId: ['a', 'b', 'c'][idx], username: ['alice', 'bob', 'carol'][idx],
        imageId: id, projectId: 'demo', classes, revision: 1, annotationState: 'annotated',
        width: 256, height: 256, maskPixelCount: 6400, maskClassIds: [1],
        regions: [{ id: `r${idx}`, classId: 1, type: 'polygon', visible: true, strokes: [], points: [{ x: 40 + idx * 15, y: 40 }, { x: 120 + idx * 15, y: 40 }, { x: 120 + idx * 15, y: 120 }, { x: 40 + idx * 15, y: 120 }] }]
      }));
      return route.fulfill({ json: { classes, imageId: id, minSegmentationRaters: 3, validRaterCount: count, annotations: anns, review: { status: items.find((i) => i._id === id)?.reviewStatus || 'pending', snapshot: `s${id.replace('img', '')}`, version: 0 } } });
    }
    return route.fulfill({ json: {} });
  });

  await page.goto('/segmentation-review?project=demo&image=img0');
  await expect(page.getByText('Có bất đồng (2/3)')).toBeVisible();
  // Approve MUST be disabled when 2/3 even though conflict exists!
  await expect(page.getByRole('button', { name: /Duyệt/ })).toBeDisabled();
  // Request changes remains enabled!
  await expect(page.getByRole('button', { name: 'Yêu cầu sửa', exact: true })).toBeEnabled();
  // Off-viewport images (img21..img39) MUST NOT be eagerly fetched on page open!
  await page.waitForTimeout(400);
  expect(detailRequests.filter((id) => Number(id.replace('img', '')) > 20)).toEqual([]);

  // Check synchronized filter pills exist with total = 40
  const filterGroup = page.getByRole('group', { name: 'Lọc theo trạng thái ảnh' });
  await expect(filterGroup.getByRole('button', { name: /Tất cả \(40\)/ })).toBeVisible();
  await expect(filterGroup.getByRole('button', { name: /Đã duyệt \(1\)/ })).toBeVisible();
  await expect(filterGroup.getByRole('button', { name: /Yêu cầu sửa \(1\)/ })).toBeVisible();
  expect(errors).toEqual([]);
});

test('Opening 2/3-agree image below threshold stays Chờ duyệt, reviewer keeps 1-vote freedom, and draft syncs Đang gán (0/3)', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const poly = {
    id: 'p1', classId: 1, type: 'polygon', visible: true, strokes: [],
    points: [{ x: 40, y: 40 }, { x: 120, y: 40 }, { x: 120, y: 120 }, { x: 40, y: 120 }]
  };
  const imgReady = { _id: 'ready', projectId: 'demo', filename: 'ready_2of3_agree.png', raterIds: ['a', 'b', 'c'], validRaterCount: 3, incompleteRaterCount: 0, reviewStatus: 'pending', snapshot: 'sr' };
  const imgDraft = { _id: 'draft', projectId: 'demo', filename: 'draft_only.png', raterIds: [], validRaterCount: 0, incompleteRaterCount: 0, reviewStatus: 'unlabeled', snapshot: 'sd' };

  await page.addInitScript(() => {
    const token = btoa(JSON.stringify({ userId: 'user', role: 'admin', exp: Date.now() / 1000 + 3600 }));
    localStorage.setItem('token', 'mock.' + token + '.mock');
    localStorage.setItem('userRole', 'admin');
    localStorage.setItem('user', JSON.stringify({ username: 'reviewer', role: 'admin' }));
  });

  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path.endsWith('/file') || path.includes('/thumbnail')) {
      return route.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#666"/></svg>'
      });
    }
    if (path === '/api/projects') return route.fulfill({ json: [{ _id: 'demo', name: 'Demo', labels: ['A1'], minSegmentationRaters: 3 }] });
    if (path === '/api/segmentation/review/projects/demo') {
      return route.fulfill({ json: { minSegmentationRaters: 3, classes, images: [imgReady, imgDraft] } });
    }
    if (path === '/api/segmentation/review/images/ready') {
      if (req.method() === 'PUT') return route.fulfill({ json: { status: 'approved', snapshot: 'sr', version: 1 } });
      return route.fulfill({
        json: {
          classes, imageId: 'ready', minSegmentationRaters: 3, validRaterCount: 3, incompleteRaterCount: 0,
          annotations: [
            { userId: 'a', username: 'alice', imageId: 'ready', projectId: 'demo', classes, revision: 1, annotationState: 'annotated', width: 256, height: 256, maskPixelCount: 6400, maskClassIds: [1], regions: [poly] },
            { userId: 'b', username: 'bob', imageId: 'ready', projectId: 'demo', classes, revision: 1, annotationState: 'annotated', width: 256, height: 256, maskPixelCount: 6400, maskClassIds: [1], regions: [poly] },
            { userId: 'c', username: 'carol', imageId: 'ready', projectId: 'demo', classes, revision: 1, annotationState: 'negative', width: 256, height: 256, maskPixelCount: 0, maskClassIds: [], regions: [] }
          ],
          review: { status: 'pending', snapshot: 'sr', version: 0 }
        }
      });
    }
    if (path === '/api/segmentation/review/images/draft') {
      return route.fulfill({
        json: {
          classes, imageId: 'draft', minSegmentationRaters: 3, validRaterCount: 0, incompleteRaterCount: 1,
          annotations: [],
          incompleteAnnotations: [{ userId: 'a', username: 'alice', revision: 1, annotationState: 'unannotated', regionCount: 1, roiCount: 1 }],
          review: { status: 'unlabeled', snapshot: 'sd', version: 0 }
        }
      });
    }
    return route.fulfill({ json: {} });
  });

  await page.goto('/segmentation-review?project=demo&image=ready');
  const filterGroup = page.getByRole('group', { name: 'Lọc theo trạng thái ảnh' });
  const list = page.getByTestId('review-image-list');

  // Lower warning threshold to 60%: 2/3 (66.7%) >= 60% -> MUST remain Chờ duyệt · 3 người gán, NOT flip to Có bất đồng!
  await page.getByText('Cảnh báo và thống kê theo nhãn').click();
  await page.locator('input[type="range"][min="0.5"][max="1.0"]').fill('0.6');
  await page.waitForTimeout(300);
  await expect(list.getByText('Chờ duyệt · 3 người gán')).toBeVisible();
  await expect(filterGroup.getByRole('button', { name: /Chờ duyệt \(1\)/ })).toBeVisible();
  await expect(filterGroup.getByRole('button', { name: /Có bất đồng \(0\)/ })).toBeVisible();

  // Reviewer unchecks 2 raters (keeps only 1 vote selected) -> STILL allowed to approve because image has 3/3 valid raters!
  await page.getByLabel('Tính phiếu bob').uncheck();
  await page.getByLabel('Tính phiếu carol').uncheck();
  await expect(page.getByRole('button', { name: /Duyệt/ })).toBeEnabled();
  const saveReq = page.waitForRequest((req) => req.method() === 'PUT' && req.url().endsWith('/review/images/ready'));
  await page.getByRole('button', { name: /Duyệt/ }).click();
  expect((await saveReq).postDataJSON().raterIds).toEqual(['a']);

  // Opening draft/ROI-only image syncs incompleteRaterCount -> Đang gán (0/3), updating filter counts!
  await list.getByText('draft_only.png').click();
  await expect(list.getByText('Đang gán (0/3)')).toBeVisible();
  await expect(filterGroup.getByRole('button', { name: /Đang gán \(1\)/ })).toBeVisible();
  await expect(filterGroup.getByRole('button', { name: /Chưa gán \(0\)/ })).toBeVisible();
  expect(errors).toEqual([]);
});

test('Review shows disagreement area ratio %, filters small regions without changing totals, and formats 3/1 as 3 người gán', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const big = { id: 'big', classId: 1, type: 'polygon', visible: true, strokes: [], points: [{ x: 20, y: 20 }, { x: 100, y: 20 }, { x: 100, y: 100 }, { x: 20, y: 100 }] };
  const smallA = { id: 'sa', classId: 1, type: 'polygon', visible: true, strokes: [], points: [{ x: 150, y: 150 }, { x: 154, y: 150 }, { x: 154, y: 154 }, { x: 150, y: 154 }] };
  const medB = { id: 'mb', classId: 1, type: 'polygon', visible: true, strokes: [], points: [{ x: 180, y: 40 }, { x: 200, y: 40 }, { x: 200, y: 60 }, { x: 180, y: 60 }] };
  const imgDiff = { _id: 'diff', projectId: 'demo', filename: 'diff_3of1.png', raterIds: ['a', 'b', 'c'], validRaterCount: 3, reviewStatus: 'pending', snapshot: 'sd1' };
  const imgSame = { _id: 'same', projectId: 'demo', filename: 'agree_100.png', raterIds: ['a', 'b', 'c'], validRaterCount: 3, reviewStatus: 'pending', snapshot: 'ss1' };

  await page.addInitScript(() => {
    const token = btoa(JSON.stringify({ userId: 'user', role: 'admin', exp: Date.now() / 1000 + 3600 }));
    localStorage.setItem('token', 'mock.' + token + '.mock');
    localStorage.setItem('userRole', 'admin');
    localStorage.setItem('user', JSON.stringify({ username: 'reviewer', role: 'admin' }));
  });

  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/file') || path.includes('/thumbnail')) {
      return route.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#555"/></svg>'
      });
    }
    if (path === '/api/projects') return route.fulfill({ json: [{ _id: 'demo', name: 'Demo', labels: ['A1'], minSegmentationRaters: 1 }] });
    if (path === '/api/segmentation/review/projects/demo') {
      return route.fulfill({ json: { minSegmentationRaters: 1, classes, images: [imgDiff, imgSame] } });
    }
    if (path === '/api/segmentation/review/images/diff') {
      return route.fulfill({
        json: {
          classes, imageId: 'diff', minSegmentationRaters: 1, validRaterCount: 3, incompleteRaterCount: 0,
          annotations: [
            { userId: 'a', username: 'alice', imageId: 'diff', projectId: 'demo', classes, revision: 1, annotationState: 'annotated', width: 256, height: 256, maskPixelCount: 6416, maskClassIds: [1], regions: [big, smallA] },
            { userId: 'b', username: 'bob', imageId: 'diff', projectId: 'demo', classes, revision: 1, annotationState: 'annotated', width: 256, height: 256, maskPixelCount: 6800, maskClassIds: [1], regions: [big, medB] },
            { userId: 'c', username: 'carol', imageId: 'diff', projectId: 'demo', classes, revision: 1, annotationState: 'annotated', width: 256, height: 256, maskPixelCount: 6400, maskClassIds: [1], regions: [big] }
          ],
          review: { status: 'pending', snapshot: 'sd1', version: 0 }
        }
      });
    }
    if (path === '/api/segmentation/review/images/same') {
      return route.fulfill({
        json: {
          classes, imageId: 'same', minSegmentationRaters: 1, validRaterCount: 3, incompleteRaterCount: 0,
          annotations: ['a', 'b', 'c'].map((uid) => ({
            userId: uid, username: uid, imageId: 'same', projectId: 'demo', classes, revision: 1, annotationState: 'annotated', width: 256, height: 256, maskPixelCount: 6400, maskClassIds: [1], regions: [big]
          })),
          review: { status: 'pending', snapshot: 'ss1', version: 0 }
        }
      });
    }
    return route.fulfill({ json: {} });
  });

  await page.goto('/segmentation-review?project=demo&image=diff');
  const list = page.getByTestId('review-image-list');
  const ratioBox = page.getByTestId('disagreement-area-ratio');
  const regionList = page.getByTestId('disagreement-region-list');

  // 3/1 MUST display as "Có bất đồng · 3 người gán" / "Chờ duyệt · 3 người gán", NEVER "3/1"!
  await expect(list.getByText('Có bất đồng · 3 người gán')).toBeVisible();
  await expect(list.getByText('Chờ duyệt · 3 người gán')).toBeVisible();
  await expect(list).not.toContainText('3/1');

  // Ratio & both regions visible by default (filter OFF)
  await expect(regionList.getByRole('button')).toHaveCount(2);
  const ratioValue = ratioBox.locator('strong');
  const ratioBefore = await ratioValue.textContent();
  expect(ratioBefore).toMatch(/%$/);
  expect(ratioBefore).not.toBe('0%');

  // Turn ON small-region filter (default 25 px²) -> hides 16 px² region, keeps total=2 and ratio unchanged!
  await page.getByLabel('Lọc vùng bất đồng nhỏ').check();
  await expect(regionList.getByRole('button')).toHaveCount(1);
  await expect(page.getByRole('heading', { name: /Vùng bất đồng\s+2$/ })).toBeVisible();
  await expect(ratioValue).toHaveText(ratioBefore);
  await expect(page.getByText('2 vùng bất đồng', { exact: true })).toBeVisible();

  // Navigate next visible region button works
  await page.getByRole('button', { name: 'Vùng bất đồng tiếp' }).click();

  // Single-label mode also shows ratio
  await page.locator('#review-label').selectOption('1');
  await expect(ratioValue).toHaveText(ratioBefore);

  // 100% consensus image shows 0%
  await list.getByText('agree_100.png').click();
  await expect(ratioValue).toHaveText('0%');
  expect(errors).toEqual([]);
});

test('Review follows the sidebar theme and keeps the same overlay and disagreement counts', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  const errors = await openReview(page);
  const viewport = page.getByTestId('review-viewport');
  const toolbar = page.getByTitle('Thu nhỏ', { exact: true }).locator('../..');
  const sidebar = page.locator('#main-sidebar');
  for (const surface of [toolbar, sidebar]) {
    await expect(surface).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  }
  const expectSameLayers = await captureLayers(viewport);
  await sidebar.getByLabel('Giao diện', { exact: true }).selectOption('dark');
  for (const surface of [toolbar, sidebar]) {
    await expect(surface).toHaveCSS('background-color', 'rgb(17, 24, 39)');
  }
  await expect(page.getByText('2 vùng bất đồng', { exact: true })).toBeVisible();
  await expectSameLayers();
  expect(errors).toEqual([]);
});
