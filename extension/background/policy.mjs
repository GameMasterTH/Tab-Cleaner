export const DAY_MS = 86_400_000;

export function httpHostname(value) {
  try {
    const { protocol, hostname } = new URL(value);
    return protocol === 'https:' || protocol === 'http:' ? hostname : '';
  } catch {
    return '';
  }
}

export function shouldClose(tab, record, settings, now) {
  if (!record || record.keepUntil > now || !Number.isFinite(record.lastUseAt) || !Number.isInteger(tab.id)
    || tab.active || tab.pinned || tab.incognito || (tab.pendingUrl && tab.pendingUrl !== tab.url)) {
    return false;
  }
  const hostname = httpHostname(tab.url);
  if (!hostname || settings.excludedHosts.includes(hostname)) return false;
  const reportedUse = Number.isFinite(tab.lastAccessed) && tab.lastAccessed <= now ? tab.lastAccessed : 0;
  const lastUseAt = Math.max(record.lastUseAt, reportedUse);
  return now - lastUseAt >= settings.days * DAY_MS;
}
