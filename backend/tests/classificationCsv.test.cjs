const assert = require('node:assert/strict');
const test = require('node:test');
const { classificationCsv } = require('../utils/classificationCsv');
const image = (_id, filename = 'ảnh.png') => ({ _id, filename, storageKey: `storage-${_id}` });
const evaluation = (imageId, userId, finalLabels, evaluatedAt = '2026-01-01') => ({ imageId, userId, finalLabels, evaluatedAt });
const names = new Map([['a', 'An'], ['b', 'Bình'], ['c', 'Chi']]);

test('each image-label row includes distinct image raters, label votes and percentage', () => {
  const im = image('im');
  const { header, rows } = classificationCsv([
    evaluation(im, 'a', ['Viêm', 'U']), evaluation(im, 'b', ['Viêm']), evaluation(im, 'c', ['U'])
  ], names);
  assert.deepEqual(header, ['image', 'label', 'image_id', 'image_annotator_count', 'label_annotator_count', 'label_vote_percent', 'An', 'Bình', 'Chi']);
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.deepEqual(row.slice(2, 6), ['im', 3, 2, 66.7]);
    assert.equal(row.slice(6).filter((cell) => cell === 'x').length, row[4]);
  }
  assert.deepEqual(rows.find((row) => row[1] === 'Viêm').slice(6), ['x', 'x', '']);
});

test('same filename on different image IDs never combines counts', () => {
  const { rows } = classificationCsv([
    evaluation(image('one'), 'a', ['U']), evaluation(image('one'), 'b', ['U']), evaluation(image('two'), 'a', ['U'])
  ], names);
  assert.equal(rows.length, 2);
  assert.equal(rows.find((row) => row[2] === 'one')[3], 2);
  assert.equal(rows.find((row) => row[2] === 'two')[3], 1);
});

test('duplicate labels and legacy duplicate evaluations count the latest user annotation once', () => {
  const im = image('im');
  const { rows } = classificationCsv([
    evaluation(im, 'a', ['Cũ'], '2026-01-01'), evaluation(im, 'a', ['U', 'U', ' U '], '2026-01-02'),
    evaluation(im, 'b', ['U', 'U'], '2026-01-01')
  ], names);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].slice(1, 6), ['U', 'im', 2, 2, 100]);
});

test('deleted users and equal display names are counted by account ID', () => {
  const im = image('im');
  const { header, rows } = classificationCsv([
    evaluation(im, 'a', ['U']), evaluation(im, 'b', ['U']), evaluation(im, 'deleted', ['U'])
  ], new Map([['a', 'An'], ['b', 'An']]));
  assert(header.includes('An (a)'));
  assert(header.includes('An (b)'));
  assert(header.includes('Người dùng đã xóa (deleted)'));
  assert.deepEqual(rows[0].slice(3, 6), [3, 3, 100]);
});

test('orphan images, pending deletions, empty labels and missing users do not inflate counts', () => {
  const im = image('im');
  const { rows } = classificationCsv([
    evaluation(null, 'a', ['U']), evaluation({ ...im, deletionPending: true }, 'a', ['U']),
    evaluation(im, null, ['U']), evaluation(im, 'a', ['', ' ']), evaluation(im, 'b', ['U'])
  ], names);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].slice(3, 6), [1, 1, 100]);
});

test('CSV uses BOM/CRLF and quotes Vietnamese, commas, double quotes and newlines', () => {
  const filename = 'ảnh, "một"\nhai.png';
  const label = 'Viêm, "nhẹ"';
  const { csv, rows } = classificationCsv([evaluation(image('im', filename), 'a', [label])], names);
  assert(csv.startsWith('\uFEFF"image","label"'));
  assert(csv.includes('\r\n'));
  assert(csv.includes('"ảnh, ""một""\nhai.png"'));
  assert(csv.includes('"Viêm, ""nhẹ"""'));
  assert.equal(rows[0][0], filename);
});

test('Excel formulas in image names, labels or usernames remain text', () => {
  const { csv } = classificationCsv([evaluation(image('im', '=SUM(1,2).png'), 'a', ['+DDE'])], new Map([['a', '@An']]));
  assert(csv.includes('"\'@An"'));
  assert(csv.includes('"\'=SUM(1,2).png"'));
  assert(csv.includes('"\'+DDE"'));
});

test('legacy UUID filename is cleaned; current original filename is preserved', () => {
  const prefixed = '123e4567-e89b-12d3-a456-426614174000-ảnh.png';
  assert.equal(classificationCsv([evaluation({ _id: 'old', filename: prefixed }, 'a', ['U'])], names).rows[0][0], 'ảnh.png');
  assert.equal(classificationCsv([evaluation(image('new', prefixed), 'a', ['U'])], names).rows[0][0], prefixed);
});
