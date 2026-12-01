import { readTheme } from '../theme.mjs';

function applyTheme(settings) {
  document.documentElement.dataset.theme = readTheme(settings);
}

let receivedChange = false;
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.settings) return;
  receivedChange = true;
  applyTheme(changes.settings.newValue);
});

try {
  const { settings } = await chrome.storage.local.get('settings');
  if (!receivedChange) applyTheme(settings);
} catch (error) {
  console.warn('Tab Cleaner could not read the theme preference', error);
}
