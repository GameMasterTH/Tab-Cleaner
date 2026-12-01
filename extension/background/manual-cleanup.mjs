import { shouldClose } from './policy.mjs';

export function buildManualCleanup({ tabs, records }, settings, days, now, selection) {
  if (![1, 3, 7].includes(days)) throw new Error('เลือก 1, 3 หรือ 7 วัน');

  const selected = selection === undefined ? null : selectedTabs(selection);
  const manualSettings = { ...settings, days };
  const eligible = tabs.filter(tab =>
    (!selected || selected.get(tab.id) === tab.url) &&
    shouldClose(tab, records[tab.id], manualSettings, now),
  );
  eligible.sort((a, b) => records[a.id].lastUseAt - records[b.id].lastUseAt);
  return { tabs: eligible, records, settings: manualSettings, selectedCount: selected?.size };
}

function selectedTabs(selection) {
  if (!Array.isArray(selection) || selection.some(tab =>
    !Number.isInteger(tab?.id) || typeof tab.url !== 'string' || !tab.url
  )) throw new Error('รายการแท็บที่เลือกไม่ถูกต้อง');

  return new Map(selection.map(tab => [tab.id, tab.url]));
}
