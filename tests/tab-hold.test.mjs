import test from 'node:test';
import assert from 'node:assert/strict';
import { DAY_MS, shouldClose } from '../extension/background/policy.mjs';
import { reconcileAges } from '../extension/background/tab-age.mjs';

const now = 100 * DAY_MS;
const first = { id: 1, windowId: 3, lastAccessed: now - 9 * DAY_MS, url: 'https://example.com' };
const duplicate = { ...first, id: 2 };
const settings = { days: 1, excludedHosts: [] };
const keepUntil = now + 7 * DAY_MS;
const previous = {
  1: { windowId: 3, url: first.url, lastUseAt: first.lastAccessed, keepUntil },
  2: { windowId: 3, url: duplicate.url, lastUseAt: duplicate.lastAccessed },
};

test('protects only the selected tab through the end of the seven-day hold', () => {
  assert.equal(shouldClose(first, previous[1], settings, keepUntil - 1), false);
  assert.equal(shouldClose(duplicate, previous[2], settings, now), true);
  assert.equal(shouldClose(first, previous[1], settings, keepUntil), true);
});

test('retains an unexpired hold when the same tab is restored in a new window', () => {
  const restored = [{ ...first, windowId: 10 }, { ...duplicate, windowId: 10 }];
  const records = reconcileAges(restored, previous, now + DAY_MS, { restoring: true });
  assert.equal(records[1].keepUntil, keepUntil);
  assert.equal(records[2].keepUntil, undefined);
  const missingWitness = reconcileAges([restored[0]], previous, now + DAY_MS, { restoring: true });
  assert.equal(missingWitness[1].keepUntil, keepUntil);
});

test('drops expired holds and avoids applying a restored hold to a different URL or tab', () => {
  assert.equal(reconcileAges([first], previous, keepUntil)[1].keepUntil, undefined);
  const changed = reconcileAges([
    { ...first, url: 'https://different.example' }, { ...duplicate, id: 5 },
  ], previous, now, { restoring: true });
  assert.equal(changed[1].keepUntil, undefined);
  assert.equal(changed[5].keepUntil, undefined);
});
