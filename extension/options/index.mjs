import { readTheme } from '../theme.mjs';
import { element, reportError, request } from '../ui/shared.mjs';

const form = document.querySelector('#settings');
const input = document.querySelector('#days');
const save = document.querySelector('#save');
const status = document.querySelector('#status');
const empty = document.querySelector('#empty');
const excluded = document.querySelector('#excluded');
const theme = document.querySelector('#theme');
const themeStatus = document.querySelector('#theme-status');
const autoTrash = document.querySelector('#auto-trash-old-links');
const autoTrashStatus = document.querySelector('#auto-trash-status');
let savedTheme = 'system';
let themeRequest = 0;
let savingTheme = false;
let savedAutoTrash = false;
let autoTrashRequest;

function updateTheme(settings) {
  savedTheme = readTheme(settings);
  if (!savingTheme) theme.value = savedTheme;
}

function updateAutoTrash(settings) {
  savedAutoTrash = settings?.autoTrashOldLinks === true;
  if (!autoTrashRequest) autoTrash.checked = savedAutoTrash;
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.settings) return;
  updateTheme(changes.settings.newValue);
  updateAutoTrash(changes.settings.newValue);
});

autoTrash.addEventListener('change', async () => {
  const operation = request('setAutoTrashOldLinks', { enabled: autoTrash.checked });
  autoTrashRequest = operation;
  autoTrashStatus.textContent = 'กำลังบันทึก';
  try {
    const next = await operation;
    if (autoTrashRequest !== operation) return;
    updateAutoTrash(next);
    autoTrashStatus.textContent = savedAutoTrash
      ? 'เปิดแล้ว ระบบจะตรวจในรอบถัดไป'
      : 'ปิดการย้ายลิงก์เก่าอัตโนมัติแล้ว';
  } catch (error) {
    if (autoTrashRequest === operation) reportError(autoTrashStatus, error);
  } finally {
    if (autoTrashRequest === operation) {
      autoTrashRequest = undefined;
      autoTrash.checked = savedAutoTrash;
    }
  }
});

theme.addEventListener('change', async () => {
  const id = ++themeRequest;
  savingTheme = true;
  themeStatus.textContent = 'กำลังบันทึกธีม';
  try {
    const next = await request('setTheme', { theme: theme.value });
    if (id !== themeRequest) return;
    updateTheme(next);
    themeStatus.textContent = 'บันทึกธีมแล้ว';
  } catch (error) {
    if (id === themeRequest) reportError(themeStatus, error);
  } finally {
    if (id === themeRequest) {
      savingTheme = false;
      theme.value = savedTheme;
    }
  }
});

function renderHosts(hosts) {
  empty.textContent = hosts.length ? '' : 'ยังไม่มีเว็บไซต์ในรายการยกเว้น';
  excluded.replaceChildren(...hosts.map(host => {
    const row = element('li');
    const name = element('div', { text: host, className: 'detail' });
    const remove = element('button', { text: 'เอาออก' });
    remove.type = 'button';
    remove.setAttribute('aria-label', 'เอา ' + host + ' ออกจากรายการยกเว้น');
    remove.addEventListener('click', async () => {
      remove.disabled = true;
      try {
        const next = await request('removeExcludedHost', { host });
        renderHosts(next.excludedHosts);
        status.textContent = 'เอาเว็บไซต์ออกจากรายการแล้ว';
        (excluded.querySelector('button') ?? input).focus();
      } catch (error) {
        reportError(status, error);
        remove.disabled = false;
      }
    });
    row.append(name, remove);
    return row;
  }));
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  save.disabled = true;
  try {
    const next = await request('setDays', { days: input.valueAsNumber });
    input.value = next.days;
    status.textContent = 'บันทึกแล้ว';
  } catch (error) {
    reportError(status, error);
  } finally {
    save.disabled = false;
  }
});

try {
  const settings = await request('getSettings');
  input.value = settings.days;
  input.disabled = false;
  save.disabled = false;
  renderHosts(settings.excludedHosts);
  updateTheme(settings);
  theme.disabled = false;
  updateAutoTrash(settings);
  autoTrash.disabled = false;
  status.textContent = '';
} catch (error) {
  empty.textContent = 'โหลดเว็บไซต์ที่ยกเว้นไม่ได้';
  themeStatus.textContent = 'โหลดการตั้งค่าธีมไม่ได้';
  autoTrashStatus.textContent = 'โหลดการตั้งค่าคลังลิงก์ไม่ได้';
  reportError(status, error);
}
