// Edge can restore a never-selected tab with a lastAccessed older than its creation.
function findRestoredWindows(tabs, previous) {
  const matches = new Map();
  for (const tab of tabs) {
    const record = previous[tab.id];
    if (!record || !tab.url || record.url !== tab.url) continue;

    const key = tab.windowId + '/' + record.windowId;
    matches.set(key, (matches.get(key) ?? 0) + 1);
  }
  return matches;
}

export function reconcileAges(tabs, previous, now, { restoring = false, firstSeenAt = now } = {}) {
  const windows = restoring ? findRestoredWindows(tabs, previous) : null;
  return Object.fromEntries(tabs.map(tab => {
    const record = previous[tab.id];
    // Require another matching tab from the same former window before using a saved age.
    const recoverable = record && (!restoring ||
      (tab.url === record.url && windows.get(tab.windowId + '/' + record.windowId) >= 2));
    const baseline = recoverable ? record.lastUseAt : firstSeenAt;
    const validAccess = Number.isFinite(tab.lastAccessed) && tab.lastAccessed <= now;
    const lastUseAt = validAccess ? Math.max(baseline, tab.lastAccessed) : baseline;
    const keepUntil = record?.keepUntil > now && (!restoring || (tab.url && tab.url === record.url))
      ? record.keepUntil
      : undefined;
    return [tab.id, { windowId: tab.windowId, url: tab.url, lastUseAt, keepUntil }];
  }));
}
