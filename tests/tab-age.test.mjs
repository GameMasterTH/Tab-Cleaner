import test from 'node:test';
import assert from 'node:assert/strict';
import { reconcileAges } from '../extension/background/tab-age.mjs';

const day = 86_400_000;
const now = 100 * day;
const tab = (id, url = 'https://example.com', extra = {}) =>
  ({ id, windowId: 11, url, lastAccessed: now, ...extra });
const before = reconcileAges([tab(21), tab(22)], {}, now);
const restored = (id, extra = {}) => tab(id, 'https://example.com',
  { windowId: 42, lastAccessed: now - 23 * day, ...extra });

test('retains separate ages for identical URLs across a confirmed window restore', () => {
  const secondSeen = now + day;
  const snapshot = reconcileAges([tab(21), tab(22, undefined, { lastAccessed: secondSeen })],
    before, secondSeen);
  const result = reconcileAges([restored(21), restored(22)], snapshot, now + 7 * day,
    { restoring: true });
  assert.equal(result[21].lastUseAt, now);
  assert.equal(result[22].lastUseAt, secondSeen);
});

test('rejects an isolated identity match and starts unknown restored tabs fresh', () => {
  const result = reconcileAges([restored(21), restored(23)], before, now + day,
    { restoring: true });
  assert.equal(result[21].lastUseAt, now + day);
  assert.equal(result[23].lastUseAt, now + day);
});

test('advances time on use and preserves it if the browser clock value moves backward', () => {
  const used = reconcileAges([tab(21, undefined, { lastAccessed: now + day })], before, now + day);
  const later = reconcileAges([tab(21, undefined, { lastAccessed: now - 30 * day })],
    used, now + 2 * day);
  assert.equal(later[21].lastUseAt, now + day);
});

test('starts tracking on the first observation and ignores future or invalid values', () => {
  const result = reconcileAges([tab(21, undefined, { lastAccessed: now - 30 * day }),
    tab(22, undefined, { lastAccessed: now + day })], {}, now);
  assert.equal(result[21].lastUseAt, now);
  assert.equal(result[22].lastUseAt, now);
});

test('a tab can navigate or move windows during the same session', () => {
  const result = reconcileAges([tab(21, 'https://example.org', { windowId: 12 })],
    before, now + day);
  assert.equal(result[21].lastUseAt, now);
  assert.equal(result[21].url, 'https://example.org');
});

test('does not attach a changed URL to a saved tab during restore', () => {
  const result = reconcileAges([restored(21, { url: 'https://new.example' }), restored(22),
    restored(24)], before, now + day, { restoring: true });
  assert.equal(result[21].lastUseAt, now + day);
  assert.equal(result[22].lastUseAt, now + day);
});
