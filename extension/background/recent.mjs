import { httpHostname } from './policy.mjs';

const RECENT_ROUND_LIMIT = 5;

export function addClosedTab(batches, batch, tab) {
  const current = batches.find(item => item.id === batch.id);
  const next = { ...batch, tabs: [...(current?.tabs ?? []), tab] };
  return [next, ...batches.filter(item => item.id !== batch.id)].slice(0, RECENT_ROUND_LIMIT);
}

export async function restoreRecentTabs(batches, batchId, tabId, { open, save }) {
  const batch = batches.find(item => item.id === batchId);
  const pending = batch?.tabs.filter(tab => !tab.restored && (tabId === undefined || tab.id === tabId)) ?? [];
  let opened = 0;
  let failed = 0;
  let next = batches;

  for (const tab of pending) {
    try {
      if (!httpHostname(tab.url)) throw new Error('Unsupported URL');
      await open(tab.url);
    } catch {
      failed += 1;
      continue;
    }
    next = next.map(item => item.id === batchId
      ? { ...item, tabs: item.tabs.map(entry => entry.id === tab.id ? { ...entry, restored: true } : entry) }
      : item);
    await save(next);
    opened += 1;
  }
  return { opened, failed };
}
