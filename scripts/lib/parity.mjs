// The fixture parity record the probe requires before any input on a live
// subject in one browser: `var/matrix/<chrome|safari>/parity.json`.
//
// Pure: it takes the facts of one finished matrix run and the exact bytes of
// the report it wrote, and returns the record. scripts/matrix.mjs writes it;
// probe/Sources/Kit/LiveRun.swift (ParityCheck) reads it.
import { createHash } from 'node:crypto';
import path from 'node:path';

export const PARITY_VERSION = 2;
export const PARITY_CHANNELS = Object.freeze(['ax-press', 'pointer', 'keyboard-space', 'keyboard-return']);

const ISO_MILLISECONDS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

/** A path under `root`, written with forward slashes. Throws for one outside it. */
export function repositoryPath(root, file) {
  const relative = path.relative(root, file);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new RangeError(`${file} is not inside ${root}`);
  }
  return relative.split(path.sep).join('/');
}

/**
 * @param {object} run
 * @param {string} run.bundleID      the browser's bundle ID
 * @param {string} run.variant       native, repaired, or barrier
 * @param {boolean} run.passed       the matrix's own verdict
 * @param {string} run.completedAt   ISO 8601 with milliseconds, as Date#toISOString writes it
 * @param {string[]} run.channels    the channels that ran, keyboard already split in two
 * @param {string[]} run.fixtures    the fixture id of every row that ran
 * @param {string} run.report        the report's repository-relative path
 * @param {string|Uint8Array} run.reportBytes  the report file's exact bytes
 */
export function parityRecord({ bundleID, variant, passed, completedAt, channels, fixtures, report, reportBytes }) {
  if (typeof bundleID !== 'string' || !bundleID) throw new TypeError('bundleID is required');
  if (typeof variant !== 'string' || !variant) throw new TypeError('variant is required');
  if (typeof completedAt !== 'string' || !ISO_MILLISECONDS.test(completedAt)) {
    throw new TypeError('completedAt must be ISO 8601 with milliseconds');
  }
  if (!Array.isArray(channels) || !channels.every((c) => typeof c === 'string')) throw new TypeError('channels must be strings');
  if (!Array.isArray(fixtures) || !fixtures.every((f) => typeof f === 'string')) throw new TypeError('fixtures must be strings');
  if (typeof report !== 'string' || !report || report.startsWith('/') || report.split('/').some((p) => p === '..' || p === '')) {
    throw new TypeError('report must be a repository-relative path');
  }
  if (reportBytes === undefined || reportBytes === null) throw new TypeError('reportBytes is required');
  return {
    version: PARITY_VERSION,
    bundleID,
    variant,
    passed: passed === true,
    completedAt,
    channels: [...channels],
    fixtures: [...new Set(fixtures)].sort(),
    report,
    reportSHA256: sha256(reportBytes),
  };
}
