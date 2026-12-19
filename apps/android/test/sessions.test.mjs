import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sessionGroups } from '../assets/app/sessions.js';

const DAY = 86_400_000;

const session = (modified) => ({ modified, title: 't', id: 's', cwd: '/p', live: false });

test('sessions group into Today, Yesterday, Previous 7 days, Older', () => {
  const now = new Date(2026, 11, 19, 15, 0).getTime();
  const midnight = new Date(2026, 11, 19, 0, 0).getTime();
  const groups = sessionGroups(
    [
      session(now),
      session(midnight + 1000),
      session(midnight - DAY + 1000),
      session(midnight - 3 * DAY),
      session(midnight - 20 * DAY),
    ],
    now,
  );
  assert.deepEqual(
    groups.map((group) => group.label),
    ['Today', 'Yesterday', 'Previous 7 days', 'Older'],
  );
  assert.equal(groups[0].sessions.length, 2);
  assert.equal(groups[1].sessions.length, 1);
  assert.equal(groups[2].sessions.length, 1);
  assert.equal(groups[3].sessions.length, 1);
});

test('empty groups are left out', () => {
  const now = new Date(2026, 11, 19, 15, 0).getTime();
  const groups = sessionGroups([session(now)], now);
  assert.deepEqual(
    groups.map((group) => group.label),
    ['Today'],
  );
});

test('keeps each session in the group its day falls in, in the given order', () => {
  const now = Date.now();
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  // Callers pass sessions newest first (the bridge lists them that way); the
  // grouping keeps that order inside each group.
  const groups = sessionGroups([session(now), session(now - 2000), session(midnight - 1000)], now);
  assert.deepEqual(
    groups[0].sessions.map((s) => s.modified),
    [now, now - 2000],
  );
  assert.deepEqual(
    groups[1].sessions.map((s) => s.modified),
    [midnight - 1000],
  );
});
