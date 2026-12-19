import assert from 'node:assert/strict';
import test from 'node:test';

import { PARITY_CHANNELS, parityRecord, repositoryPath, sha256 } from '../lib/parity.mjs';

const run = {
  bundleID: 'com.google.Chrome',
  variant: 'native',
  passed: true,
  completedAt: '2026-12-18T22:39:08.267Z',
  channels: [...PARITY_CHANNELS],
  fixtures: ['fixture-remove-icon', 'fixture-odds-cell', 'fixture-odds-cell'],
  report: 'var/matrix/chrome/native-2026-12-18T22-39-08-267Z.json',
  reportBytes: '{"passed":true}\n',
};

test('parityRecord writes version 2 with the report hash and the fixtures sorted once each', () => {
  const record = parityRecord(run);
  assert.deepEqual(record, {
    version: 2,
    bundleID: 'com.google.Chrome',
    variant: 'native',
    passed: true,
    completedAt: '2026-12-18T22:39:08.267Z',
    channels: ['ax-press', 'pointer', 'keyboard-space', 'keyboard-return'],
    fixtures: ['fixture-odds-cell', 'fixture-remove-icon'],
    report: 'var/matrix/chrome/native-2026-12-18T22-39-08-267Z.json',
    reportSHA256: sha256('{"passed":true}\n'),
  });
  assert.match(record.reportSHA256, /^[0-9a-f]{64}$/);
});

test('parityRecord keeps passed false and never invents a pass', () => {
  assert.equal(parityRecord({ ...run, passed: false }).passed, false);
  assert.equal(parityRecord({ ...run, passed: 'yes' }).passed, false);
});

test('parityRecord refuses a time without milliseconds, an absolute or climbing report path, and missing bytes', () => {
  for (const completedAt of ['2026-12-18T22:39:08Z', '2026-12-18 22:39:08.267Z', '']) {
    assert.throws(() => parityRecord({ ...run, completedAt }), TypeError, completedAt);
  }
  for (const report of ['/var/matrix/chrome/x.json', '../x.json', 'var//x.json', '']) {
    assert.throws(() => parityRecord({ ...run, report }), TypeError, report);
  }
  assert.throws(() => parityRecord({ ...run, reportBytes: undefined }), TypeError);
  assert.throws(() => parityRecord({ ...run, bundleID: '' }), TypeError);
});

test('repositoryPath is relative with forward slashes and refuses a file outside the root', () => {
  assert.equal(repositoryPath('/repo', '/repo/var/matrix/chrome/r.json'), 'var/matrix/chrome/r.json');
  assert.throws(() => repositoryPath('/repo', '/elsewhere/r.json'), RangeError);
  assert.throws(() => repositoryPath('/repo', '/repo'), RangeError);
});
