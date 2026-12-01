import { DAY_MS, httpHostname } from '../background/policy.mjs';
import { element, reportError, request } from '../ui/shared.mjs';

const exclude = document.querySelector('#exclude');
const keep = document.querySelector('#keep');
const status = document.querySelector('#status');
const site = document.querySelector('#site');
const hold = document.querySelector('#hold');
const upcomingList = document.querySelector('#upcoming-tabs');
const upcomingStatus = document.querySelector('#upcoming-status');
const recentList = document.querySelector('#recent-rounds');
const recentStatus = document.querySelector('#recent-status');
const dateTime = new Intl.DateTimeFormat('th-TH', { dateStyle: 'medium', timeStyle: 'short' });
let windowId;
let restoring = false;

function showHold(until) {
  hold.textContent = until > Date.now() ? 'เก็บแท็บไว้ถึง ' + dateTime.format(until) : '';
}

async function setupTabActions(tab) {
  const host = httpHostname(tab?.url);
  if (!host || !Number.isInteger(tab.id)) {
    site.textContent = 'ใช้ได้กับหน้าเว็บ HTTP หรือ HTTPS';
    return;
  }

  site.textContent = host;
  const [settings, keepUntil] = await Promise.all([
    request('getSettings'), request('getTabHold', { tabId: tab.id }),
  ]);
  showHold(keepUntil);
  keep.disabled = false;
  exclude.disabled = settings.excludedHosts.includes(host);
  if (exclude.disabled) status.textContent = 'ยกเว้นเว็บไซต์นี้แล้ว';

  exclude.addEventListener('click', async () => {
    exclude.disabled = true;
    try {
      await request('addExcludedHost', { host });
      status.textContent = 'ยกเว้นเว็บไซต์นี้แล้ว';
      void loadUpcoming();
    } catch (error) {
      reportError(status, error);
      exclude.disabled = false;
    }
  });

  keep.addEventListener('click', async () => {
    keep.disabled = true;
    try {
      showHold(await request('keepTab', { tabId: tab.id }));
      status.textContent = 'บันทึกเวลาเก็บแท็บแล้ว';
    } catch (error) {
      reportError(status, error);
    } finally {
      keep.disabled = false;
    }
  });
}

function remainingTime(dueAt, now) {
  const remaining = dueAt - now;
  if (remaining <= 0) return 'ครบกำหนดแล้ว';
  const days = Math.floor(remaining / DAY_MS);
  const hours = Math.floor((remaining % DAY_MS) / 3_600_000);
  const minutes = Math.floor((remaining % 3_600_000) / 60_000);
  if (days) return hours ? days + ' วัน ' + hours + ' ชม.' : days + ' วัน';
  if (hours) return hours + ' ชม.';
  if (minutes) return minutes + ' นาที';
  return 'ไม่ถึง 1 นาที';
}

async function loadUpcoming() {
  try {
    const tabs = await request('getUpcomingTabs');
    const now = Date.now();
    upcomingList.replaceChildren(...tabs.map(tab => {
      const row = element('li');
      const title = element('span', { text: tab.title, className: 'upcoming-title' });
      title.title = tab.title;
      const time = element('span', { text: remainingTime(tab.dueAt, now), className: 'detail' });
      time.title = 'ครบกำหนด ' + dateTime.format(tab.dueAt);
      row.append(title, time);
      return row;
    }));
    upcomingStatus.textContent = tabs.length ? '' : 'ไม่มีแท็บเบื้องหลังที่รอปิดอัตโนมัติ';
  } catch (error) {
    upcomingList.replaceChildren();
    reportError(upcomingStatus, error);
  }
}

function recentButton(text, batchId, tabId) {
  const button = element('button', { text });
  button.type = 'button';
  button.addEventListener('click', () => void restore(batchId, tabId));
  return button;
}

function renderRound(batch, expanded) {
  const round = element('details', { className: 'recent-round' });
  round.dataset.batchId = batch.id;
  round.open = expanded;
  const summary = element('summary', {
    text: dateTime.format(batch.startedAt) + ' · ' + batch.tabs.length + ' แท็บ',
  });
  const restoreAll = recentButton('เปิดกลับทั้งรอบ', batch.id);
  restoreAll.disabled = batch.tabs.every(tab => tab.restored);
  const tabs = element('ul', { className: 'list' });

  for (const tab of batch.tabs) {
    const row = element('li');
    const content = element('div');
    const site = element('div', { text: httpHostname(tab.url) || tab.url, className: 'detail' });
    site.title = tab.url;
    content.append(element('div', { text: tab.title }), site);
    const reopen = recentButton(tab.restored ? 'เปิดแล้ว' : 'เปิดกลับ', batch.id, tab.id);
    reopen.disabled = Boolean(tab.restored);
    reopen.setAttribute('aria-label', (tab.restored ? 'เปิดแล้ว ' : 'เปิดกลับ ') + tab.title);
    row.append(content, reopen);
    tabs.append(row);
  }

  round.append(summary, restoreAll, tabs);
  return round;
}

function renderRecent(batches, expanded) {
  recentList.replaceChildren(...batches.map((batch, index) =>
    renderRound(batch, expanded ? expanded.has(batch.id) : index === 0)));
  recentStatus.textContent = batches.length ? '' : 'ยังไม่มีแท็บที่ Tab Cleaner ปิด';
}

async function restore(batchId, tabId) {
  if (restoring) return;
  restoring = true;
  const expanded = new Set(Array.from(recentList.querySelectorAll('[open]'), round => round.dataset.batchId));
  const enabled = [...recentList.querySelectorAll('button:enabled')];
  enabled.forEach(button => { button.disabled = true; });
  try {
    const { opened, failed } = await request('restoreRecent', { batchId, tabId, windowId });
    renderRecent(await request('getRecentBatches'), expanded);
    if (opened) recentStatus.textContent = 'เปิดกลับแล้ว ' + opened + ' แท็บ';
    if (failed) recentStatus.textContent += (opened ? ' · ' : '') + 'เปิดไม่ได้ ' + failed + ' แท็บ ลองอีกครั้งได้';
    const round = [...recentList.children].find(item => item.dataset.batchId === batchId);
    (round?.querySelector('button:enabled') ?? round?.querySelector('summary'))?.focus();
  } catch (error) {
    reportError(recentStatus, error);
    enabled.forEach(button => { button.disabled = false; });
  } finally {
    restoring = false;
  }
}

const manualCleanup = document.querySelector('#manual-cleanup');
manualCleanup.addEventListener('click', async () => {
  manualCleanup.disabled = true;
  try {
    await chrome.windows.create({ url: chrome.runtime.getURL('manual/index.html') });
  } catch (error) {
    reportError(status, error);
    manualCleanup.disabled = false;
  }
});

void loadUpcoming();

try {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  windowId = tab?.windowId;
  await setupTabActions(tab);
} catch (error) {
  reportError(status, error);
}

try {
  renderRecent(await request('getRecentBatches'));
} catch (error) {
  reportError(recentStatus, error);
}
