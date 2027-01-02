import test from 'node:test';
import assert from 'node:assert/strict';
import { buildImagesQueryString, collectPartOptions } from '../src/features/images/utils/imageStatus.js';

test('collectPartOptions resolves counts for admin, accessiblePartIds for non-admin, and empty for all projects', () => {
  const projects = [
    {
      _id: 'p-split',
      splitRatios: [50, 50],
      partCounts: { 2: 4, 1: 6, null: 1 },
      accessiblePartIds: ['3', '1']
    },
    {
      _id: 'p-no-counts',
      splitRatios: [40, 60]
    }
  ];

  assert.deepEqual(collectPartOptions(projects, 'all', true), []);
  assert.deepEqual(collectPartOptions(projects, 'missing', true), []);

  assert.deepEqual(collectPartOptions(projects, 'p-split', true), [
    { value: '1', label: 'Phần 1 (6 ảnh)' },
    { value: '2', label: 'Phần 2 (4 ảnh)' }
  ]);

  assert.deepEqual(collectPartOptions(projects, 'p-no-counts', true), [
    { value: '1', label: 'Phần 1' },
    { value: '2', label: 'Phần 2' }
  ]);

  assert.deepEqual(collectPartOptions(projects, 'p-split', false), [
    { value: '1', label: 'Phần 1' },
    { value: '3', label: 'Phần 3' }
  ]);
});

test('buildImagesQueryString includes partId only when both project and part are selected', () => {
  const withPart = buildImagesQueryString({
    page: 1,
    filterAnnotationType: 'all',
    filterStatus: 'all',
    filterCategory: 'p1',
    filterPart: '2',
    filterLabel: 'all',
    debouncedSearch: '',
    isAdmin: true
  });
  assert.equal(new URLSearchParams(withPart).get('projectId'), 'p1');
  assert.equal(new URLSearchParams(withPart).get('partId'), '2');

  const noProject = buildImagesQueryString({
    page: 1,
    filterAnnotationType: 'all',
    filterStatus: 'all',
    filterCategory: 'all',
    filterPart: '2',
    filterLabel: 'all',
    debouncedSearch: '',
    isAdmin: true
  });
  assert.equal(new URLSearchParams(noProject).get('partId'), null);

  const allParts = buildImagesQueryString({
    page: 1,
    filterAnnotationType: 'all',
    filterStatus: 'all',
    filterCategory: 'p1',
    filterPart: 'all',
    filterLabel: 'all',
    debouncedSearch: '',
    isAdmin: false
  });
  assert.equal(new URLSearchParams(allParts).get('partId'), null);
});
