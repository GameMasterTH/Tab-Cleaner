export async function request(type, payload = {}) {
  const response = await chrome.runtime.sendMessage({ type, ...payload });
  if (!response) throw new Error('ติดต่อ Tab Cleaner ไม่ได้');
  if (response.error) throw new Error(response.error);
  return response.value;
}

export function reportError(element, error) {
  element.textContent = error.message || 'เกิดข้อผิดพลาด ลองอีกครั้ง';
}

export function element(tag, { text, className } = {}) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
