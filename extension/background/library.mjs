import { DAY_MS } from './policy.mjs';

const RECENT_DAYS = 30;
const OLD_DAYS = 90;
export const TRASH_RETENTION_MS = 14 * DAY_MS;

export function listArchiveEntries(entries, view, query = '', now = Date.now()) {
  const search = query.trim().toLocaleLowerCase();
  return entries.filter(entry => {
    if (search) return [entry.title ?? '', entry.url].some(value => value.toLocaleLowerCase().includes(search));
    if (view === 'recent') return now - entry.archivedAt <= RECENT_DAYS * DAY_MS;
    if (view === 'starred') return entry.starred === true;
    if (view === 'old') return isOldUnstarred(entry, now);
    return true;
  }).sort((a, b) => b.archivedAt - a.archivedAt);
}

export function unexpiredTrash(trash, now) {
  return trash.filter(entry => Number.isFinite(entry.trashedAt) &&
    now < entry.trashedAt + TRASH_RETENTION_MS);
}

export function setLinkStar(archive, url, starred) {
  return archive.map(entry => entry.url === url ? { ...entry, starred } : entry);
}

export function archiveLink({ archive, trash }, entry) {
  const previous = archive.find(item => item.url === entry.url) ??
    trash.find(item => item.url === entry.url);
  const saved = previous?.starred ? { ...entry, starred: true } : entry;
  return {
    archive: [saved, ...archive.filter(item => item.url !== entry.url)],
    trash: trash.filter(item => item.url !== entry.url),
  };
}

function isOldUnstarred(entry, now, since = entry.archivedAt) {
  return !entry.starred && now - since > OLD_DAYS * DAY_MS;
}

export function moveLinksToTrash(library, urls, oldOnly, now) {
  const selected = new Set(urls);
  const moved = library.archive.filter(entry =>
    selected.has(entry.url) && (!oldOnly || isOldUnstarred(entry, now)));
  return moveEntries(library, moved, now);
}

export function planAutomaticTrash(library, settings, now) {
  if (settings?.autoTrashOldLinks !== true) return null;

  const moved = library.archive.filter(entry => isOldUnstarred(entry, now,
    Math.max(entry.archivedAt, entry.restoredAt ?? entry.archivedAt)));
  return moved.length ? moveEntries(library, moved, now) : null;
}

function moveEntries({ archive, trash }, moved, now) {
  const movedUrls = new Set(moved.map(entry => entry.url));
  return {
    archive: archive.filter(entry => !movedUrls.has(entry.url)),
    trash: [
      ...moved.map(entry => ({ ...entry, trashedAt: now })),
      ...unexpiredTrash(trash, now).filter(entry => !movedUrls.has(entry.url)),
    ],
    movedUrls: [...movedUrls],
  };
}

export function restoreTrashedLink({ archive, trash }, url, now) {
  const remaining = unexpiredTrash(trash, now);
  const match = remaining.find(entry => entry.url === url);
  if (!match) return { archive, trash: remaining, restored: false };

  const { trashedAt, ...entry } = match;
  const existing = archive.find(item => item.url === url);
  const newer = existing?.archivedAt >= entry.archivedAt ? existing : entry;
  const link = { ...newer, restoredAt: now };
  if (existing?.starred || entry.starred) link.starred = true;
  return {
    archive: [link, ...archive.filter(item => item.url !== url)],
    trash: remaining.filter(item => item.url !== url),
    restored: true,
  };
}
