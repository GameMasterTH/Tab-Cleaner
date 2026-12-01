export async function archiveTab(tab, { save, inspect, mayClose, remove }, now) {
  const current = await inspect(tab.id);
  if (current?.url !== tab.url || !mayClose(current)) return false;
  await save({ title: current.title || current.url, url: current.url, archivedAt: now });
  const latest = await inspect(tab.id);
  if (latest?.url !== tab.url || !mayClose(latest)) return false;
  await remove(tab.id);
  return true;
}
