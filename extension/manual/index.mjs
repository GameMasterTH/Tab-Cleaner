import { element, reportError, request } from '../ui/shared.mjs';

const days = document.querySelector('#days');
const previewStatus = document.querySelector('#preview-status');
const result = document.querySelector('#result');
const form = document.querySelector('#manual-form');
const fieldset = document.querySelector('#manual-selection');
const selectAll = document.querySelector('#select-all');
const confirm = document.querySelector('#confirm');
const count = document.querySelector('#selection-count');
const list = document.querySelector('#manual-tabs');
const date = new Intl.DateTimeFormat('th-TH', { dateStyle: 'medium', timeStyle: 'short' });

let candidates = [];
const selected = new Set();
let previewRevision = 0;

function updateSelection() {
  selectAll.disabled = !candidates.length;
  selectAll.checked = candidates.length > 0 && selected.size === candidates.length;
  selectAll.indeterminate = selected.size > 0 && selected.size < candidates.length;
  confirm.disabled = selected.size === 0;
  count.textContent = 'เลือก ' + selected.size + ' แท็บ';
}

function row(candidate) {
  const item = element('li');
  const label = element('label', { className: 'manual-row' });
  const checkbox = element('input');
  checkbox.type = 'checkbox';
  checkbox.dataset.tabId = candidate.id;
  checkbox.addEventListener('change', () => {
    if (checkbox.checked) selected.add(candidate.id);
    else selected.delete(candidate.id);
    result.textContent = '';
    updateSelection();
  });

  const text = element('span', { className: 'manual-tab' });
  const title = element('strong', { text: candidate.title });
  const url = element('span', { text: candidate.url, className: 'detail' });
  const time = element('time', { text: date.format(candidate.lastUseAt), className: 'detail' });
  time.dateTime = new Date(candidate.lastUseAt).toISOString();
  time.title = 'เวลาเปิดดูหรือเริ่มนับล่าสุด';
  text.append(title, url);
  label.append(checkbox, text, time);
  item.append(label);
  return item;
}

async function refresh() {
  const revision = ++previewRevision;
  candidates = [];
  selected.clear();
  list.replaceChildren();
  updateSelection();
  previewStatus.textContent = 'กำลังตรวจแท็บ';

  try {
    const next = await request('previewManualCleanup', { days: Number(days.value) });
    if (revision !== previewRevision) return;
    candidates = next;
    list.replaceChildren(...candidates.map(row));
    previewStatus.textContent = candidates.length
      ? 'พบ ' + candidates.length + ' แท็บตามเกณฑ์'
      : 'ไม่มีแท็บที่ตรงกับเกณฑ์นี้';
    updateSelection();
  } catch (error) {
    if (revision === previewRevision) reportError(previewStatus, error);
  }
}

selectAll.addEventListener('change', () => {
  selected.clear();
  if (selectAll.checked) candidates.forEach(({ id }) => selected.add(id));
  for (const checkbox of list.querySelectorAll('input')) checkbox.checked = selectAll.checked;
  result.textContent = '';
  updateSelection();
});

days.addEventListener('change', () => {
  result.textContent = '';
  void refresh();
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (fieldset.disabled || !selected.size) return;
  const tabs = candidates.filter(({ id }) => selected.has(id)).map(({ id, url }) => ({ id, url }));
  fieldset.disabled = true;
  days.disabled = true;
  result.textContent = 'กำลังเก็บแท็บเข้าคลัง';
  let completed = false;
  try {
    const { closed, skipped } = await request('runManualCleanup', { days: Number(days.value), tabs });
    result.textContent = 'ปิดและเก็บเข้าคลังแล้ว ' + closed + ' แท็บ' +
      (skipped ? ' · ข้าม ' + skipped + ' แท็บที่ปิดไม่ได้หรือไม่ตรงเกณฑ์แล้ว' : '');
    await refresh();
    completed = true;
  } catch (error) {
    reportError(result, error);
  } finally {
    fieldset.disabled = false;
    days.disabled = false;
    if (completed) (selectAll.disabled ? days : selectAll).focus();
    else confirm.focus();
  }
});

void refresh();
