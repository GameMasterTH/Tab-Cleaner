import { httpHostname } from '../background/policy.mjs';
import { listArchiveEntries } from '../background/library.mjs';
import { element, reportError, request } from '../ui/shared.mjs';

const search = document.querySelector('#search');
const list = document.querySelector('#archive');
const status = document.querySelector('#status');
const heading = document.querySelector('#view-heading');
const help = document.querySelector('#view-help');
const reviewControls = document.querySelector('#review-controls');
const selectionCount = document.querySelector('#selection-count');
const trashSelected = document.querySelector('#trash-selected');
const viewButtons = [...document.querySelectorAll('[data-view]')];
const date = new Intl.DateTimeFormat('th-TH', { dateStyle: 'medium', timeStyle: 'short' });
const views = {
  recent: ['30 วันล่าสุด', 'ลิงก์ที่เก็บไว้ในช่วง 30 วันที่ผ่านมา'],
  all: ['ทั้งหมด', 'ลิงก์ทั้งหมดที่ยังอยู่ในคลัง'],
  starred: ['ติดดาว', 'ลิงก์สำคัญที่คุณติดดาวไว้'],
  old: ['ตรวจลิงก์เกิน 90 วัน', 'ลิงก์ที่เก็บไว้นานกว่า 90 วันและไม่ได้ติดดาว'],
  trash: ['ถังขยะ', 'กู้คืนได้ภายใน 14 วัน หลังจากนั้นลิงก์จะถูกลบถาวร'],
};
let library = { archive: [], trash: [] };
let view = 'recent';
let selected = new Set();
let busy = false;

function isReview() {
  return view === 'old' && !search.value.trim();
}

function updateSelection() {
  selectionCount.textContent = 'เลือกแล้ว ' + selected.size + ' รายการ';
  trashSelected.disabled = busy || selected.size === 0;
}

function render(message = '') {
  const query = search.value.trim();
  const inTrash = view === 'trash';
  const reviewing = isReview();
  const visible = inTrash
    ? library.trash.filter(entry => entry.expiresAt > Date.now()).sort((a, b) => b.trashedAt - a.trashedAt)
    : listArchiveEntries(library.archive, view, query);
  const visibleUrls = new Set(visible.map(entry => entry.url));
  selected = new Set([...selected].filter(url => reviewing && visibleUrls.has(url)));
  heading.textContent = query && !inTrash ? 'ผลการค้นหาทั่วทั้งคลัง' : views[view][0];
  help.textContent = query && !inTrash ? 'ค้นหาจากลิงก์ทั้งหมดที่ยังอยู่ในคลัง' : views[view][1];
  reviewControls.hidden = !reviewing;
  search.disabled = busy || inTrash;
  for (const button of viewButtons) {
    button.disabled = busy;
    button.setAttribute('aria-pressed', String(button.dataset.view === view));
  }
  list.classList.toggle('archive-review-list', reviewing);
  list.replaceChildren(...visible.map(entry => renderEntry(entry, inTrash, reviewing)));
  updateSelection();
  status.textContent = message || (visible.length ? visible.length + ' รายการ'
    : inTrash ? 'ถังขยะว่าง' : query ? 'ไม่พบลิงก์ที่ตรงกับคำค้น'
      : view === 'old' ? 'ไม่มีลิงก์ที่ต้องทบทวน'
        : view === 'starred' ? 'ยังไม่มีลิงก์ติดดาว'
          : view === 'recent' ? 'ไม่มีลิงก์ในช่วง 30 วันล่าสุด ดูลิงก์เก่าได้ที่ “ทั้งหมด”'
            : 'ยังไม่มีลิงก์ในคลัง');
}

async function mutate(type, payload, message, focus) {
  if (busy) return;
  busy = true;
  render();
  try {
    const result = await request(type, payload);
    library = { archive: result.archive, trash: result.trash };
    busy = false;
    render(typeof message === 'function' ? message(result) : message);
    const target = focus ? [...list.querySelectorAll('button')].find(button =>
      button.dataset.action === focus.action && button.dataset.url === focus.url) : null;
    (target || (view === 'trash' ? viewButtons.find(button => button.dataset.view === 'trash') : search)).focus();
  } catch (error) {
    busy = false;
    render();
    reportError(status, error);
    (view === 'trash' ? viewButtons.find(button => button.dataset.view === 'trash') : search).focus();
  }
}

function actionButton(text, action, entry, label) {
  const button = element('button', { text });
  button.type = 'button';
  button.dataset.action = action;
  button.dataset.url = entry.url;
  button.disabled = busy;
  button.setAttribute('aria-label', label + ' ' + entry.title);
  return button;
}

function renderEntry(entry, inTrash, reviewing) {
  const row = element('li');
  if (reviewing) {
    const label = element('label', { className: 'archive-select' });
    const checkbox = element('input');
    checkbox.type = 'checkbox';
    checkbox.dataset.url = entry.url;
    checkbox.checked = selected.has(entry.url);
    checkbox.disabled = busy;
    checkbox.setAttribute('aria-label', 'เลือกเพื่อย้ายไปถังขยะ ' + entry.title);
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) selected.add(entry.url);
      else selected.delete(entry.url);
      updateSelection();
    });
    label.append(checkbox);
    row.append(label);
  }
  const content = element(httpHostname(entry.url) ? 'a' : 'div', { className: 'archive-link' });
  if (content.tagName === 'A') {
    content.href = entry.url;
    content.target = '_blank';
    content.rel = 'noopener noreferrer';
  }
  content.append(element('span', { text: entry.title, className: 'archive-title' }),
    element('span', { text: entry.url, className: 'detail' }));
  const metadata = element('div', { className: 'archive-metadata' });
  const time = element('time', { text: date.format(entry.archivedAt), className: 'detail' });
  time.dateTime = new Date(entry.archivedAt).toISOString();
  metadata.append(time);
  const actions = element('div', { className: 'archive-entry-actions' });
  if (inTrash) {
    const expiry = element('time', { text: 'ลบถาวร ' + date.format(entry.expiresAt), className: 'detail' });
    expiry.dateTime = new Date(entry.expiresAt).toISOString();
    metadata.append(expiry);
    const restore = actionButton('กู้คืน', 'restore', entry, 'กู้คืนลิงก์');
    restore.addEventListener('click', () => mutate('restoreArchiveEntry', { url: entry.url },
      result => result.restored ? 'กู้คืนลิงก์เข้าคลังแล้ว' : 'กู้คืนไม่ได้ ลิงก์อาจหมดอายุแล้ว'));
    actions.append(restore);
  } else {
    const star = actionButton(entry.starred ? '★ ติดดาวแล้ว' : '☆ ติดดาว', 'star', entry,
      'ติดดาวลิงก์');
    star.setAttribute('aria-pressed', String(Boolean(entry.starred)));
    star.addEventListener('click', () => mutate('setArchiveStar', { url: entry.url, starred: !entry.starred },
      entry.starred ? 'เลิกติดดาวแล้ว' : 'ติดดาวลิงก์แล้ว', { action: 'star', url: entry.url }));
    actions.append(star);
    if (!reviewing) {
      const trash = actionButton('ย้ายไปถังขยะ', 'trash', entry, 'ย้ายลิงก์ไปถังขยะ');
      trash.addEventListener('click', () => mutate('trashArchiveEntries', { urls: [entry.url], oldOnly: false },
        result => result.moved ? 'ย้ายไปถังขยะแล้ว กู้คืนได้ภายใน 14 วัน' : 'ลิงก์นี้ถูกย้ายออกจากคลังแล้ว'));
      actions.append(trash);
    }
  }
  row.append(content, metadata, actions);
  return row;
}

for (const button of viewButtons) {
  button.addEventListener('click', () => {
    view = button.dataset.view;
    search.value = '';
    selected.clear();
    render();
  });
}
search.addEventListener('input', () => {
  selected.clear();
  render();
});
trashSelected.addEventListener('click', () => {
  if (!isReview() || !selected.size) return;
  void mutate('trashArchiveEntries', { urls: [...selected], oldOnly: true },
    result => result.moved
      ? 'ย้ายไปถังขยะแล้ว ' + result.moved + ' รายการ กู้คืนได้ภายใน 14 วัน'
      : 'ไม่มีลิงก์ที่เลือกซึ่งยังเข้าเกณฑ์');
});
try {
  library = await request('getArchiveLibrary');
  render();
} catch (error) {
  reportError(status, error);
}
