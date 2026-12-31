import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getDefaultTaskType,
  getProjectTaskTypes,
  hasTaskType,
  matchesTaskTypeFilter,
  toggleTaskTypeSelection
} from '../src/utils/projectTaskTypes.js';

test('getProjectTaskTypes orders canonically, filters invalid entries, and falls back to both for missing mocks', () => {
  assert.deepEqual(getProjectTaskTypes({ taskTypes: ['segmentation', 'classification', 'invalid'] }), [
    'classification',
    'segmentation'
  ]);
  assert.deepEqual(getProjectTaskTypes({ taskTypes: ['classification'] }), ['classification']);
  assert.deepEqual(getProjectTaskTypes({ taskTypes: ['segmentation'] }), ['segmentation']);
  assert.deepEqual(getProjectTaskTypes({}), ['classification', 'segmentation']);
  assert.deepEqual(getProjectTaskTypes({ taskTypes: [] }), ['classification', 'segmentation']);
});

test('hasTaskType, getDefaultTaskType, matchesTaskTypeFilter, and toggleTaskTypeSelection behave safely', () => {
  const clsOnly = { taskTypes: ['classification'] };
  const segOnly = { taskTypes: ['segmentation'] };
  const both = { taskTypes: ['classification', 'segmentation'] };

  assert.equal(hasTaskType(clsOnly, 'classification'), true);
  assert.equal(hasTaskType(clsOnly, 'segmentation'), false);
  assert.equal(getDefaultTaskType(clsOnly), 'classification');
  assert.equal(getDefaultTaskType(segOnly), 'segmentation');
  assert.equal(getDefaultTaskType(both), 'classification');

  assert.equal(matchesTaskTypeFilter(clsOnly, 'all'), true);
  assert.equal(matchesTaskTypeFilter(clsOnly, 'classification'), true);
  assert.equal(matchesTaskTypeFilter(clsOnly, 'segmentation'), false);
  assert.equal(matchesTaskTypeFilter(both, 'segmentation'), true);

  // Never allow unchecking the last remaining tag
  assert.deepEqual(toggleTaskTypeSelection(['classification'], 'classification'), ['classification']);
  assert.deepEqual(toggleTaskTypeSelection(['classification'], 'segmentation'), ['classification', 'segmentation']);
  assert.deepEqual(toggleTaskTypeSelection(['classification', 'segmentation'], 'classification'), ['segmentation']);
});
