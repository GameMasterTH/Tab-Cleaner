import assert from 'node:assert/strict';
import test from 'node:test';
import { addClosedTab, restoreRecentTabs } from '../extension/background/recent.mjs';

const first = { id: 10, url: 'https://example.com/first', title: 'First' };
const second = { id: 11, url: first.url, title: 'Second with the same URL' };
const third = { id: 12, url: 'https://example.com/remaining', title: 'Remaining' };
const round = { id: 'round-1', startedAt: 300 };
let fixture = addClosedTab([], round, first);
fixture = addClosedTab(fixture, round, second);
fixture = addClosedTab(fixture, round, third);

test('groups actual tab instances in a cleanup round and retains the latest five rounds', () => {
  assert.deepEqual(fixture[0].tabs.map(tab => tab.id), [10, 11, 12]);
  let rounds = fixture;
  for (let index = 2; index <= 6; index++) {
    rounds = addClosedTab(rounds, { id: 'round-' + index, startedAt: index * 300 }, first);
  }
  assert.deepEqual(rounds.map(({ id }) => id), ['round-6', 'round-5', 'round-4', 'round-3', 'round-2']);
});

test('opens one tab, then only the remaining tabs in the same round', async () => {
  let batches = fixture;
  const opened = [];
  const io = { open: async url => opened.push(url), save: async value => { batches = value; } };
  assert.deepEqual(await restoreRecentTabs(batches, round.id, first.id, io), { opened: 1, failed: 0 });
  assert.deepEqual(await restoreRecentTabs(batches, round.id, undefined, io), { opened: 2, failed: 0 });
  assert.deepEqual(await restoreRecentTabs(batches, round.id, undefined, io), { opened: 0, failed: 0 });
  assert.deepEqual(opened, [first.url, second.url, third.url]);
  assert.equal(batches[0].tabs.filter(tab => tab.restored).length, 3);
});

test('keeps failed restores available without reopening successful tabs on retry', async () => {
  let batches = fixture;
  const io = {
    open: async url => { if (url === third.url) throw Error('window closed'); },
    save: async value => { batches = value; },
  };
  assert.deepEqual(await restoreRecentTabs(batches, round.id, undefined, io), { opened: 2, failed: 1 });
  const retried = [];
  assert.deepEqual(await restoreRecentTabs(batches, round.id, undefined, {
    open: async url => retried.push(url), save: async () => {},
  }), { opened: 1, failed: 0 });
  assert.deepEqual(retried, [third.url]);
});
