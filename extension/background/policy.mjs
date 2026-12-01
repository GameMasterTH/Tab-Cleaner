export const DAY_MS = 86_400_000;

export function httpHostname(value) {
  try {
    const { protocol, hostname } = new URL(value);
    return protocol === 'https:' || protocol === 'http:' ? hostname : '';
  } catch {
    return '';
  }
}

function closeDueAt(tab, record, settings, now) {
  if (!record || record.keepUntil > now || !Number.isFinite(record.lastUseAt) || !Number.isInteger(tab.id)
    || tab.active || tab.pinned || tab.incognito || (tab.pendingUrl && tab.pendingUrl !== tab.url)) {
    return null;
  }
  const hostname = httpHostname(tab.url);
  if (!hostname || settings.excludedHosts.includes(hostname)) return null;
  const reportedUse = Number.isFinite(tab.lastAccessed) && tab.lastAccessed <= now ? tab.lastAccessed : 0;
  const lastUseAt = Math.max(record.lastUseAt, reportedUse);
  return lastUseAt + settings.days * DAY_MS;
}

export function shouldClose(tab, record, settings, now) {
  const dueAt = closeDueAt(tab, record, settings, now);
  return dueAt !== null && now >= dueAt;
}

export function listUpcomingTabs(tabs, records, settings, now) {
  return tabs.flatMap(tab => {
    const dueAt = closeDueAt(tab, records[tab.id], settings, now);
    return dueAt === null ? [] : [{ title: tab.title || httpHostname(tab.url), dueAt }];
  }).sort((a, b) => a.dueAt - b.dueAt).slice(0, 3);
}
