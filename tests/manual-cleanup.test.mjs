import assert from 'node:assert/strict';
import test from 'node:test';
import { buildManualCleanup } from '../extension/background/manual-cleanup.mjs';
import { DAY_MS } from '../extension/background/policy.mjs';

const now = 20 * DAY_MS;
const settings = { days: 15, excludedHosts: ['excluded.example'], theme: 'dark' };
const tab = (id, fields = {}) => ({ id, url: 'https://example.com/' + id, ...fields });
const record = (days, fields = {}) => ({ lastUseAt: now - days * DAY_MS, ...fields });
const snapshot = {
  tabs: [tab(1), tab(2), tab(7), tab(10, { pinned: true }), tab(11, { active: true }),
    tab(12, { url: 'https://excluded.example/notes' }), tab(13),
    tab(14, { pendingUrl: 'https://other.example' }), tab(15, { incognito: true }),
    tab(16), tab(17, { lastAccessed: now - DAY_MS / 2 })],
  records: {
    1: record(1), 2: record(3), 7: record(7), 10: record(9), 11: record(9), 12: record(9),
    13: record(9, { keepUntil: now + DAY_MS }), 14: record(9), 15: record(9), 17: record(9),
  },
};

test('previews eligible tabs oldest first at 1, 3 and 7 days using existing protections', () => {
  for (const [days, ids] of [[1, [7, 2, 1]], [3, [7, 2]], [7, [7]]]) {
    const preview = buildManualCleanup(snapshot, settings, days, now);
    assert.deepEqual(preview.tabs.map(candidate => candidate.id), ids);
    assert.deepEqual(preview.settings, { ...settings, days });
  }
  assert.equal(settings.days, 15);
});

test('confirmation requires the selected ID and URL and applies the current eligibility', () => {
  const selected = [
    tab(1, { url: 'https://old.example/' }), tab(2), tab(2),
    tab(11), tab(13), tab(99),
  ];
  const plan = buildManualCleanup(snapshot, settings, 1, now, selected);
  assert.deepEqual(plan.tabs.map(candidate => candidate.id), [2]);
  assert.equal(plan.selectedCount, 5);
  const none = buildManualCleanup(snapshot, settings, 1, now, []);
  assert.deepEqual(none.tabs, []);
  assert.equal(none.selectedCount, 0);
});

test('distinguishes two tabs with the same URL', () => {
  const pair = { tabs: [tab(1), tab(2, { url: tab(1).url })], records: snapshot.records };
  const plan = buildManualCleanup(pair, settings, 1, now, [tab(2, { url: tab(1).url })]);
  assert.deepEqual(plan.tabs.map(candidate => candidate.id), [2]);
});

test('rejects unsupported thresholds and missing tab identity', () => {
  for (const days of [0, 2, 4, 10, '7', undefined]) {
    assert.throws(() => buildManualCleanup(snapshot, settings, days, now), /1, 3 หรือ 7/);
  }
  for (const invalid of [null, 'all', [{ id: 2 }], [null]]) {
    assert.throws(() => buildManualCleanup(snapshot, settings, 3, now, invalid), /รายการแท็บ/);
  }
});
