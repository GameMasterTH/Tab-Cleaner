import assert from 'node:assert/strict';
import test from 'node:test';
import {
  archiveLink, listArchiveEntries, moveLinksToTrash, planAutomaticTrash, restoreTrashedLink,
  setLinkStar, unexpiredTrash,
} from '../extension/background/library.mjs';
import { DAY_MS } from '../extension/background/policy.mjs';

const now = 250 * DAY_MS;
const entry = (key, days, properties = {}) => ({
  title: key, url: 'https://example.com/' + key, archivedAt: now - days * DAY_MS, ...properties,
});
const recent = entry('Recent', 1);
const thirty = entry('Thirty', 30);
const ninety = entry('Ninety', 90);
const old = entry('Old notes', 105);
const starred = entry('Starred draft', 110, { starred: true });
const archive = [old, ninety, recent, starred, thirty];
const library = { archive, trash: [] };
const urls = entries => entries.map(link => link.url);

test('opens the last 30 days by default and searches older active entries across views', () => {
  assert.deepEqual(urls(listArchiveEntries(archive, 'recent', '', now)), [recent.url, thirty.url]);
  assert.deepEqual(urls(listArchiveEntries(archive, 'recent', '  old NOTES ', now)), [old.url]);
  assert.deepEqual(urls(listArchiveEntries(archive, 'starred', '/ninety', now)), [ninety.url]);
  assert.deepEqual(urls(listArchiveEntries(archive, 'starred', '', now)), [starred.url]);
});

test('the review includes only unstarred links strictly older than 90 days', () => {
  assert.deepEqual(urls(listArchiveEntries(archive, 'old', '', now)), [old.url]);
  const plusOne = { ...ninety, archivedAt: ninety.archivedAt - 1 };
  assert.deepEqual(urls(listArchiveEntries([plusOne, starred], 'old', '', now)), [plusOne.url]);
});

test('moving reviewed items rejects currently starred, recent, or missing links', () => {
  const plan = moveLinksToTrash(library, [old.url, old.url, starred.url, recent.url, ninety.url, 'missing'], true, now);
  assert.deepEqual(plan.movedUrls, [old.url]);
  assert.deepEqual(plan.trash, [{ ...old, trashedAt: now }]);
  assert.ok(plan.archive.includes(starred));
  assert.ok(library.archive.includes(old));
});

test('direct trashing and restoring keep link dates and stars, without duplicate URLs', () => {
  const moved = moveLinksToTrash(library, [starred.url], false, now);
  const restored = restoreTrashedLink(moved, starred.url, now + 13 * DAY_MS);
  assert.equal(restored.restored, true);
  assert.deepEqual(restored.archive.find(link => link.url === starred.url), { ...starred, restoredAt: now + 13 * DAY_MS });
  assert.equal(restored.trash.length, 0);

  const duplicate = { ...starred, title: 'New name', archivedAt: now };
  const recovered = restoreTrashedLink({ ...moved, archive: [...moved.archive, duplicate] },
    starred.url, now + 10 * DAY_MS);
  assert.deepEqual(recovered.archive.filter(link => link.url === starred.url), [{ ...duplicate, restoredAt: now + 10 * DAY_MS }]);
});

test('trash is recoverable until the instant 14 days are up', () => {
  const moved = moveLinksToTrash(library, [old.url], false, now);
  const limit = now + 14 * DAY_MS;
  assert.equal(unexpiredTrash(moved.trash, limit - 1).length, 1);
  assert.equal(unexpiredTrash(moved.trash, limit).length, 0);
  assert.equal(restoreTrashedLink(moved, old.url, limit - 1).restored, true);
  const expired = restoreTrashedLink(moved, old.url, limit);
  assert.equal(expired.restored, false);
  assert.deepEqual(expired.trash, []);
  assert.ok(!expired.archive.some(link => link.url === old.url));
});

test('a new archive event preserves a star and replaces an older trash copy of its URL', () => {
  const protectedLibrary = { archive: setLinkStar(archive, old.url, true), trash: [] };
  const newLink = { ...old, title: 'New title', archivedAt: now };
  assert.deepEqual(archiveLink(protectedLibrary, newLink).archive[0], { ...newLink, starred: true });

  const moved = moveLinksToTrash(protectedLibrary, [old.url], false, now);
  const reopened = archiveLink(moved, newLink);
  assert.deepEqual(reopened.archive[0], { ...newLink, starred: true });
  assert.equal(reopened.trash.length, 0);
  assert.ok(!setLinkStar(protectedLibrary.archive, old.url, false).find(link => link.url === old.url).starred);
});

test('automatic archive cleanup requires a saved boolean opt-in', () => {
  for (const settings of [undefined, {}, { autoTrashOldLinks: false }, { autoTrashOldLinks: 'true' }]) {
    assert.equal(planAutomaticTrash(library, settings, now), null);
  }
});

test('automatic cleanup sends only links over 90 days old and without a star to trash', () => {
  const plan = planAutomaticTrash(library, { autoTrashOldLinks: true }, now);
  assert.deepEqual(plan.movedUrls, [old.url]);
  assert.ok(plan.archive.includes(starred));
  assert.ok(plan.archive.includes(ninety));
  assert.deepEqual(plan.trash, [{ ...old, trashedAt: now }]);
  assert.deepEqual(unexpiredTrash(plan.trash, now + 14 * DAY_MS - 1), plan.trash);
  assert.deepEqual(unexpiredTrash(plan.trash, now + 14 * DAY_MS), []);
});

test('restoring a link restarts its automatic cleanup period and keeps its archive date', () => {
  const settings = { autoTrashOldLinks: true };
  const trashPlan = planAutomaticTrash(library, settings, now);
  const restoreTime = now + DAY_MS;
  const restored = restoreTrashedLink(trashPlan, old.url, restoreTime);
  const recovered = restored.archive.find(link => link.url === old.url);
  assert.equal(recovered.archivedAt, old.archivedAt);
  assert.equal(recovered.restoredAt, restoreTime);

  const isolated = { archive: [recovered], trash: [] };
  assert.equal(planAutomaticTrash(isolated, settings, restoreTime + 90 * DAY_MS), null);
  assert.deepEqual(planAutomaticTrash(isolated, settings, restoreTime + 90 * DAY_MS + 1).movedUrls, [old.url]);
});
