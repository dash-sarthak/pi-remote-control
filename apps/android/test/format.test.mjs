import { test } from 'node:test';
import assert from 'node:assert/strict';
import { relativeTime } from '../assets/app/format.js';

test('ages compress into few characters', () => {
  const now = 1_800_000_000_000;
  assert.equal(relativeTime(now - 30_000, now), 'now');
  assert.equal(relativeTime(now - 5 * 60_000, now), '5m');
  assert.equal(relativeTime(now - 3 * 3_600_000, now), '3h');
  assert.equal(relativeTime(now - 2 * 86_400_000, now), '2d');
  assert.equal(relativeTime(now - 14 * 86_400_000, now), '2w');
});
