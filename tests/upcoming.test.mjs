import assert from 'node:assert/strict';
import test from 'node:test';
import { DAY_MS, listUpcomingTabs, shouldClose } from '../extension/background/policy.mjs';

const now = 10 * DAY_MS;
const settings = { days: 3, excludedHosts: ['skip.example'] };

function tab(id, extra = {}) {
  return { id, title: 'Tab ' + id, url: 'https://example.com/' + id, ...extra };
}

test('shows the three closest deadlines across windows, including tabs already due', () => {
  const ages = [1, 4, 2, 3, 6];
  const tabs = ages.map((_, index) => tab(index + 1, { windowId: index % 2 }));
  const records = Object.fromEntries(ages.map((age, index) => [
    index + 1, { lastUseAt: now - age * DAY_MS },
  ]));
  const before = structuredClone(records);

  assert.deepEqual(listUpcomingTabs(tabs, records, settings, now), [
    { title: 'Tab 5', dueAt: now - 3 * DAY_MS },
    { title: 'Tab 2', dueAt: now - DAY_MS },
    { title: 'Tab 4', dueAt: now },
  ]);
  assert.equal(shouldClose(tabs[3], records[4], settings, now - 1), false);
  assert.equal(shouldClose(tabs[3], records[4], settings, now), true);
  assert.deepEqual(records, before);
});

test('uses configured days and browser activity, with the same exemptions as cleanup', () => {
  const tabs = [
    tab(1, { active: true }), tab(2, { pinned: true }), tab(3, { incognito: true }),
    tab(4, { url: 'https://skip.example/' }), tab(5),
    tab(6, { url: 'edge://settings/' }), tab(7, { pendingUrl: 'https://other.example/' }),
    tab(8), tab(9, { lastAccessed: now - DAY_MS / 2 }),
  ];
  const records = Object.fromEntries(tabs.filter(tab => tab.id !== 8).map(tab => [
    tab.id, { lastUseAt: now - 4 * DAY_MS },
  ]));
  records[5].keepUntil = now + 1;
  assert.deepEqual(listUpcomingTabs(tabs, records, { ...settings, days: 2 }, now), [
    { title: 'Tab 9', dueAt: now + 1.5 * DAY_MS },
  ]);
});
