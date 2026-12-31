'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || randomBytes(32).toString('hex');
process.env.MINIO_ENDPOINT = process.env.MINIO_ENDPOINT || '127.0.0.1';
process.env.MINIO_ACCESS_KEY = process.env.MINIO_ACCESS_KEY || 'local-test';
process.env.MINIO_SECRET_KEY = process.env.MINIO_SECRET_KEY || randomBytes(16).toString('hex');

const Project = require('../models/Project');
const Segmentation = require('../models/Segmentation');
const FinalMask = require('../models/FinalMask');
const AnnotationJob = require('../models/AnnotationJob');
const User = require('../models/User');
const Image = require('../models/Image');
const {
  DEFAULT_NEW_PROJECT_TASK_TYPES,
  normalizeStoredTaskTypes,
  validateTaskTypes,
  resolveProjectTaskTypes,
  resolveTaskTypesForProjects
} = require('../utils/projectTaskTypes');
const projectService = require('../services/project/projectService');
const projectRepository = require('../services/project/projectRepository');

test('Project schema defines taskTypes enum with default undefined to distinguish legacy docs', () => {
  const path = Project.schema.path('taskTypes');
  assert.ok(path, 'taskTypes schema path must exist');
  assert.equal(path.options.default, undefined);
  const casterEnum = path.caster?.enumValues || path.options.type?.[0]?.enum;
  assert.deepEqual(casterEnum, ['classification', 'segmentation']);
});

test('validateTaskTypes accepts valid arrays in canonical order and rejects malformed input', () => {
  assert.deepEqual(validateTaskTypes(['classification']), ['classification']);
  assert.deepEqual(validateTaskTypes(['segmentation']), ['segmentation']);
  assert.deepEqual(validateTaskTypes(['segmentation', 'classification', 'segmentation']), ['classification', 'segmentation']);
  assert.deepEqual(validateTaskTypes([' CLASSIFICATION ']), ['classification']);

  for (const bad of [
    [],
    null,
    undefined,
    'classification',
    123,
    true,
    {},
    ['detection'],
    ['classification', 'unknown'],
    ['classification', 1],
    [{}]
  ]) {
    assert.throws(() => validateTaskTypes(bad), { status: 400 });
  }
});

test('Legacy projects ignore segmentationClasses and infer Segmentation only from real data', async () => {
  const pClassesOnly = {
    _id: '607f1f77bcf86cd799439201',
    name: 'Old Cls With Classes',
    segmentationClasses: [{ id: 1, name: 'Lesion', active: true }]
  };
  const pWithSeg = { _id: '607f1f77bcf86cd799439202', name: 'Old Seg Annotation' };
  const pWithFinal = { _id: '607f1f77bcf86cd799439203', name: 'Old Final Mask' };
  const pWithJob = { _id: '607f1f77bcf86cd799439204', name: 'Old Seg Job' };
  const pConfiguredCls = {
    _id: '607f1f77bcf86cd799439205',
    name: 'Admin Forced Cls',
    taskTypes: ['classification']
  };
  const pConfiguredSeg = {
    _id: '607f1f77bcf86cd799439206',
    name: 'Admin Seg Only',
    taskTypes: ['segmentation']
  };

  assert.equal(normalizeStoredTaskTypes(pClassesOnly.taskTypes), null);
  assert.deepEqual(resolveProjectTaskTypes(pClassesOnly, { hasSegmentationData: false }), ['classification']);
  assert.deepEqual(resolveProjectTaskTypes(pConfiguredCls, { hasSegmentationData: true }), ['classification']);

  let segCalls = 0;
  let finalCalls = 0;
  let jobCalls = 0;
  const mockModels = {
    Segmentation: {
      distinct: async (field, filter) => {
        segCalls += 1;
        assert.equal(field, 'projectId');
        // Must only query legacy projects (no N+1, no userId filter).
        assert.equal(filter.userId, undefined);
        assert.deepEqual(filter.projectId.$in, [pClassesOnly._id, pWithSeg._id, pWithFinal._id, pWithJob._id]);
        return [pWithSeg._id, pConfiguredCls._id];
      }
    },
    FinalMask: {
      distinct: async (field, filter) => {
        finalCalls += 1;
        assert.equal(field, 'projectId');
        assert.equal(filter.userId, undefined);
        return [pWithFinal._id];
      }
    },
    AnnotationJob: {
      distinct: async (field, filter) => {
        jobCalls += 1;
        assert.equal(field, 'projectId');
        assert.equal(filter.mode, 'segmentation');
        assert.equal(filter.userId, undefined);
        return [pWithJob._id];
      }
    }
  };

  const map = await resolveTaskTypesForProjects(
    [pClassesOnly, pWithSeg, pWithFinal, pWithJob, pConfiguredCls, pConfiguredSeg],
    mockModels
  );

  assert.equal(segCalls, 1);
  assert.equal(finalCalls, 1);
  assert.equal(jobCalls, 1);
  assert.deepEqual(map.get(pClassesOnly._id), ['classification']);
  assert.deepEqual(map.get(pWithSeg._id), ['classification', 'segmentation']);
  assert.deepEqual(map.get(pWithFinal._id), ['classification', 'segmentation']);
  assert.deepEqual(map.get(pWithJob._id), ['classification', 'segmentation']);
  assert.deepEqual(map.get(pConfiguredCls._id), ['classification']);
  assert.deepEqual(map.get(pConfiguredSeg._id), ['segmentation']);
});

test('createProject defaults new projects to classification and updateProject toggles taskTypes without touching permissions or data', async (t) => {
  let capturedCreate = null;
  t.mock.method(projectRepository, 'findProjectByName', async () => null);
  t.mock.method(projectRepository, 'createProjectDoc', async (doc) => {
    capturedCreate = doc;
    return { _id: '607f1f77bcf86cd799439299', ...doc };
  });

  await projectService.createProject({ name: 'New Default Project' });
  assert.deepEqual(capturedCreate.taskTypes, [...DEFAULT_NEW_PROJECT_TASK_TYPES]);
  assert.deepEqual(capturedCreate.taskTypes, ['classification']);

  await projectService.createProject({ name: 'New Both Project', taskTypes: ['segmentation', 'classification'] });
  assert.deepEqual(capturedCreate.taskTypes, ['classification', 'segmentation']);

  await assert.rejects(
    () => projectService.createProject({ name: 'Invalid Task Project', taskTypes: [] }),
    { status: 400 }
  );

  const projectId = '607f1f77bcf86cd799439299';
  let capturedUpdate = null;
  t.mock.method(projectRepository, 'findProjectById', async () => ({
    _id: projectId,
    name: 'Existing',
    taskTypes: ['classification', 'segmentation'],
    labels: ['Normal'],
    splitPercent: 100,
    splitRatios: [100]
  }));
  t.mock.method(projectRepository, 'updateProjectById', async (id, body) => {
    capturedUpdate = body;
    return { _id: id, ...body };
  });
  const revokeMock = t.mock.method(User, 'updateMany', async () => {
    throw new Error('Must not revoke user permissions when toggling taskTypes');
  });
  const deleteImgMock = t.mock.method(Image, 'deleteMany', async () => {
    throw new Error('Must not delete images when toggling taskTypes');
  });
  const deleteSegMock = t.mock.method(Segmentation, 'deleteMany', async () => {
    throw new Error('Must not delete segmentations when toggling taskTypes');
  });
  const deleteFinalMock = t.mock.method(FinalMask, 'deleteMany', async () => {
    throw new Error('Must not delete final masks when toggling taskTypes');
  });
  const deleteJobMock = t.mock.method(AnnotationJob, 'deleteMany', async () => {
    throw new Error('Must not delete jobs when toggling taskTypes');
  });

  const updated = await projectService.updateProject(projectId, { taskTypes: ['classification'] });
  assert.equal(updated.permissionsRevoked, false);
  assert.deepEqual(capturedUpdate.taskTypes, ['classification']);
  assert.equal(revokeMock.mock.callCount(), 0);
  assert.equal(deleteImgMock.mock.callCount(), 0);
  assert.equal(deleteSegMock.mock.callCount(), 0);
  assert.equal(deleteFinalMock.mock.callCount(), 0);
  assert.equal(deleteJobMock.mock.callCount(), 0);
});
