import { withTheme } from '../theme.mjs';
import { archiveTab } from './archive.mjs';
import {
  archiveLink, moveLinksToTrash, planAutomaticTrash, restoreTrashedLink, setLinkStar, TRASH_RETENTION_MS, unexpiredTrash,
} from './library.mjs';
import { buildManualCleanup } from './manual-cleanup.mjs';
import { DAY_MS, httpHostname, listUpcomingTabs, shouldClose } from './policy.mjs';
import { addClosedTab, restoreRecentTabs } from './recent.mjs';
import { reconcileAges } from './tab-age.mjs';

const CLEANUP_ALARM = 'cleanup';
const STARTUP_SETTLE_MS = 4_000;
const STARTUP_RECHECK_MS = 3_000;
const DEFAULT_SETTINGS = { days: 7, excludedHosts: [], theme: 'system', autoTrashOldLinks: false };
let queue = Promise.resolve();
let initialization;
let trackingScheduled = false;

function serialize(operation) {
  const result = queue.then(operation);
  queue = result.catch(error => console.error('Tab Cleaner:', error));
  return result;
}

function ready() {
  initialization ??= initialize().catch(error => {
    initialization = undefined;
    throw error;
  });
  return initialization;
}

async function initialize() {
  const existing = await chrome.storage.local.get(['installedAt', 'settings']);
  if (!existing.installedAt) {
    await chrome.storage.local.set({
      installedAt: Date.now(), settings: existing.settings ?? DEFAULT_SETTINGS,
    });
  }
  if (!await chrome.alarms.get(CLEANUP_ALARM)) {
    await chrome.alarms.create(CLEANUP_ALARM, { periodInMinutes: 15 });
  }

  const { trackingStarted } = await chrome.storage.session.get('trackingStarted');
  if (!trackingStarted) {
    await new Promise(resolve => setTimeout(resolve, STARTUP_SETTLE_MS));
    const snapshot = await recordTabs(true, !existing.installedAt);
    await cleanupTabs(snapshot);
    if (existing.installedAt) {
      setTimeout(() => void serialize(sweep), STARTUP_RECHECK_MS);
    }
  }
}

async function recordTabs(restoring = false, firstInstall = false) {
  const tabs = (await chrome.tabs.query({ windowType: 'normal' }))
    .filter(tab => !tab.incognito && Number.isInteger(tab.id));
  const { ageRecords = {}, installedAt } = await chrome.storage.local.get(['ageRecords', 'installedAt']);
  if (!tabs.length) return { tabs, records: {} };

  const records = reconcileAges(tabs, ageRecords, Date.now(), {
    restoring, firstSeenAt: firstInstall ? installedAt : undefined,
  });
  if (JSON.stringify(records) !== JSON.stringify(ageRecords)) {
    await chrome.storage.local.set({ ageRecords: records });
  }
  if (restoring) await chrome.storage.session.set({ trackingStarted: true });
  return { tabs, records };
}

function scheduleTracking() {
  if (trackingScheduled) return;
  trackingScheduled = true;
  void serialize(async () => {
    try {
      await ready();
    } finally {
      trackingScheduled = false;
    }
    const { trackingStarted } = await chrome.storage.session.get('trackingStarted');
    await recordTabs(!trackingStarted);
  });
}

async function sweep() {
  await ready();
  const { trackingStarted } = await chrome.storage.session.get('trackingStarted');
  await cleanupTabs(await recordTabs(!trackingStarted));
}

async function cleanupTabs({ tabs, records }, settingsOverride) {
  const { settings = DEFAULT_SETTINGS, recentBatches = [] } =
    await chrome.storage.local.get(['settings', 'recentBatches']);
  const batch = { id: crypto.randomUUID(), startedAt: Date.now() };
  let recent = recentBatches;
  let library = await readArchiveLibrary();
  let archivedCount = 0;
  for (const tab of tabs) {
    const mayClose = candidate => shouldClose(candidate, records[tab.id], settingsOverride ?? settings, Date.now());
    if (!mayClose(tab)) continue;
    try {
      const closed = await archiveTab(tab, {
        save: async entry => {
          const next = archiveLink(library, entry);
          await writeArchiveLibrary(next);
          library = next;
        },
        inspect: id => chrome.tabs.get(id),
        mayClose,
        remove: id => chrome.tabs.remove(id),
      }, Date.now());
      if (closed) {
        archivedCount += 1;
        recent = addClosedTab(recent, batch, { id: tab.id, title: tab.title || tab.url, url: tab.url });
        await chrome.storage.local.set({ recentBatches: recent });
      }
    } catch (error) {
      console.error('Tab Cleaner could not finish archiving tab', tab.id, error);
    }
  }
  if (!settingsOverride) {
    const trashPlan = planAutomaticTrash(library, settings, Date.now());
    if (trashPlan) await saveTrashMove(trashPlan, recent);
  }
  return archivedCount;
}

async function readArchiveLibrary(now = Date.now()) {
  const { archive = [], archiveTrash = [] } = await chrome.storage.local.get(['archive', 'archiveTrash']);
  const trash = unexpiredTrash(archiveTrash, now);
  if (trash.length !== archiveTrash.length) await chrome.storage.local.set({ archiveTrash: trash });
  return { archive, trash };
}

async function writeArchiveLibrary({ archive, trash }, fields = {}) {
  await chrome.storage.local.set({ archive, archiveTrash: trash, ...fields });
}

function archiveLibraryResponse({ archive, trash }) {
  return {
    archive,
    trash: trash.map(entry => ({ ...entry, expiresAt: entry.trashedAt + TRASH_RETENTION_MS })),
  };
}

async function saveTrashMove(next, recentBatches) {
  const moved = new Set(next.movedUrls);
  if (!moved.size) return 0;

  const recent = recentBatches.map(batch => ({
    ...batch, tabs: batch.tabs.filter(tab => !moved.has(tab.url)),
  })).filter(batch => batch.tabs.length);
  await writeArchiveLibrary(next, { recentBatches: recent });
  return moved.size;
}

async function trashArchiveEntries(urls, oldOnly) {
  const now = Date.now();
  const library = await readArchiveLibrary(now);
  const next = moveLinksToTrash(library, urls, oldOnly, now);
  const { recentBatches = [] } = await chrome.storage.local.get('recentBatches');
  const moved = await saveTrashMove(next, recentBatches);
  return { ...archiveLibraryResponse(next), moved };
}

async function handleMessage(message) {
  switch (message?.type) {
    case 'getSettings': {
      const { settings = DEFAULT_SETTINGS } = await chrome.storage.local.get('settings');
      return settings;
    }
    case 'setAutoTrashOldLinks': {
      if (typeof message.enabled !== 'boolean') throw new Error('เลือกเปิดหรือปิดการย้ายลิงก์เก่าอัตโนมัติ');
      const { settings = DEFAULT_SETTINGS } = await chrome.storage.local.get('settings');
      const next = { ...settings, autoTrashOldLinks: message.enabled };
      await chrome.storage.local.set({ settings: next });
      return next;
    }
    case 'setTheme': {
      const { settings = DEFAULT_SETTINGS } = await chrome.storage.local.get('settings');
      const next = withTheme(settings, message.theme);
      await chrome.storage.local.set({ settings: next });
      return next;
    }
    case 'setDays': {
      if (!Number.isSafeInteger(message.days) || message.days < 1) {
        throw new Error('ระบุจำนวนวันเป็นจำนวนเต็มตั้งแต่ 1 ขึ้นไป');
      }
      const { settings = DEFAULT_SETTINGS } = await chrome.storage.local.get('settings');
      const next = { ...settings, days: message.days };
      await chrome.storage.local.set({ settings: next });
      return next;
    }
    case 'addExcludedHost':
    case 'removeExcludedHost': {
      const host = httpHostname('https://' + message.host);
      if (!host || host !== message.host) throw new Error('เพิ่มเว็บไซต์นี้ไม่ได้');
      const { settings = DEFAULT_SETTINGS } = await chrome.storage.local.get('settings');
      const excludedHosts = message.type === 'addExcludedHost'
        ? [...new Set([...settings.excludedHosts, host])].sort()
        : settings.excludedHosts.filter(item => item !== host);
      const next = { ...settings, excludedHosts };
      await chrome.storage.local.set({ settings: next });
      return next;
    }
    case 'getUpcomingTabs': {
      const [tabs, { ageRecords = {}, settings = DEFAULT_SETTINGS }] = await Promise.all([
        chrome.tabs.query({ windowType: 'normal' }),
        chrome.storage.local.get(['ageRecords', 'settings']),
      ]);
      return listUpcomingTabs(tabs, ageRecords, settings, Date.now());
    }
    case 'getRecentBatches': {
      const { recentBatches = [] } = await chrome.storage.local.get('recentBatches');
      return recentBatches;
    }
    case 'restoreRecent': {
      const { recentBatches = [] } = await chrome.storage.local.get('recentBatches');
      const windowOptions = Number.isInteger(message.windowId) ? { windowId: message.windowId } : {};
      return restoreRecentTabs(recentBatches, message.batchId, message.tabId, {
        open: url => chrome.tabs.create({ ...windowOptions, url, active: false }),
        save: batches => chrome.storage.local.set({ recentBatches: batches }),
      });
    }
    case 'getTabHold': {
      const { ageRecords = {} } = await chrome.storage.local.get('ageRecords');
      return ageRecords[message.tabId]?.keepUntil ?? null;
    }
    case 'keepTab': {
      const { tabs, records } = await recordTabs();
      const tab = tabs.find(candidate => candidate.id === message.tabId);
      if (!httpHostname(tab?.url)) throw new Error('เก็บแท็บนี้ไว้ไม่ได้');
      const keepUntil = Date.now() + 7 * DAY_MS;
      records[tab.id].keepUntil = keepUntil;
      await chrome.storage.local.set({ ageRecords: records });
      return keepUntil;
    }
    case 'previewManualCleanup':
    case 'runManualCleanup': {
      const isPreview = message.type === 'previewManualCleanup';
      if (!isPreview && !Array.isArray(message.tabs)) throw new Error('เลือกรายการแท็บก่อนยืนยัน');
      const { settings = DEFAULT_SETTINGS } = await chrome.storage.local.get('settings');
      const snapshot = await recordTabs();
      const plan = buildManualCleanup(snapshot, settings, message.days, Date.now(), isPreview ? undefined : message.tabs);
      if (isPreview) {
        return plan.tabs.map(({ id, url, title }) => ({
          id, url, title: title || url, lastUseAt: plan.records[id].lastUseAt,
        }));
      }
      const closed = await cleanupTabs(plan, plan.settings);
      return { closed, skipped: plan.selectedCount - closed };
    }
    case 'getArchive': {
      const { archive = [] } = await chrome.storage.local.get('archive');
      return archive;
    }
    case 'getArchiveLibrary':
      return archiveLibraryResponse(await readArchiveLibrary());
    case 'setArchiveStar': {
      if (!httpHostname(message.url) || typeof message.starred !== 'boolean') {
        throw new Error('เปลี่ยนสถานะดาวของลิงก์นี้ไม่ได้');
      }
      const library = await readArchiveLibrary();
      library.archive = setLinkStar(library.archive, message.url, message.starred);
      await writeArchiveLibrary(library);
      return archiveLibraryResponse(library);
    }
    case 'trashArchiveEntries': {
      if (!Array.isArray(message.urls) || message.urls.some(url => typeof url !== 'string')
        || typeof message.oldOnly !== 'boolean') {
        throw new Error('รายการลิงก์ที่เลือกไม่ถูกต้อง');
      }
      return trashArchiveEntries(message.urls, message.oldOnly);
    }
    case 'restoreArchiveEntry': {
      const now = Date.now();
      const library = await readArchiveLibrary(now);
      const next = restoreTrashedLink(library, message.url, now);
      if (next.restored) await writeArchiveLibrary(next);
      return { ...archiveLibraryResponse(next), restored: next.restored };
    }
    case 'deleteArchiveEntry': {
      const { archive } = await trashArchiveEntries([message.url], false);
      return archive;
    }
    default:
      throw new Error('ไม่รู้จักคำสั่งนี้');
  }
}

chrome.runtime.onInstalled.addListener(() => void serialize(ready));
chrome.runtime.onStartup.addListener(() => void serialize(ready));
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === CLEANUP_ALARM) void serialize(sweep);
});
chrome.tabs.onCreated.addListener(scheduleTracking);
chrome.tabs.onActivated.addListener(scheduleTracking);
chrome.tabs.onAttached.addListener(scheduleTracking);
chrome.tabs.onUpdated.addListener((id, changes) => {
  if (changes.url || changes.status === 'complete') scheduleTracking();
});
chrome.tabs.onRemoved.addListener((id, info) => {
  if (!info.isWindowClosing) scheduleTracking();
});
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return false;
  serialize(async () => {
    await ready();
    return handleMessage(message);
  }).then(value => respond({ value }), error => respond({ error: error.message }));
  return true;
});
