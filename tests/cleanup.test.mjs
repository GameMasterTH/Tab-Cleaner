import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldClose } from '../extension/background/policy.mjs';
import { archiveTab } from '../extension/background/archive.mjs';

const day = 86_400_000;
const now = 10 * day;
const settings = { days: 7, excludedHosts: ['mail.example.com'] };
const tab = { id: 5, url: 'https://example.com/page#notes', title: 'Notes' };
const eligible = candidate => shouldClose(candidate, { lastUseAt: 3 * day }, settings, now);

test('closes exactly at seven days and responds to the configured limit', () => {
  assert.equal(eligible(tab), true);
  assert.equal(shouldClose(tab, { lastUseAt: 3 * day + 1 }, settings, now), false);
  assert.equal(shouldClose(tab, { lastUseAt: 3 * day + 1 }, { ...settings, days: 3 }, now), true);
});

test('protects active, pinned, private, pending and excluded tabs', () => {
  for (const protection of [{ active: true }, { pinned: true }, { incognito: true },
    { pendingUrl: 'https://example.net' }, { url: 'https://mail.example.com/a' },
    { url: 'edge://settings' }, { url: undefined }]) {
    assert.equal(eligible({ ...tab, ...protection }), false);
  }
  assert.equal(eligible({ ...tab, url: 'https://docs.mail.example.com' }), true);
  assert.equal(shouldClose(tab, undefined, settings, now), false);
});

test('writes the complete link before closing the tab', async () => {
  const effects = [];
  await archiveTab(tab, {
    save: async entry => effects.push(entry),
    inspect: async () => tab,
    mayClose: eligible,
    remove: async id => effects.push(id),
  }, now);
  assert.deepEqual(effects, [{ title: 'Notes', url: tab.url, archivedAt: now }, 5]);
});

test('keeps a tab open when saving fails', async () => {
  let removed = false;
  await assert.rejects(archiveTab(tab, {
    save: async () => { throw new Error('write failed'); },
    inspect: async () => tab,
    mayClose: eligible,
    remove: async () => { removed = true; },
  }, now), /write failed/);
  assert.equal(removed, false);
});

test('rechecks activation, pin and navigation before removing', async () => {
  for (const changed of [{ active: true }, { pinned: true }, { url: 'https://example.com/other' }]) {
    let removed = false;
    let check = 0;
    await archiveTab(tab, {
      save: async () => {},
      inspect: async () => check++ === 0 ? tab : { ...tab, ...changed },
      mayClose: eligible,
      remove: async () => { removed = true; },
    }, now);
    assert.equal(removed, false);
  }
});
