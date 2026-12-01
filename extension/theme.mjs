const THEMES = ['system', 'light', 'dark'];

export function readTheme(settings) {
  return THEMES.includes(settings?.theme) ? settings.theme : 'system';
}

export function withTheme(settings, theme) {
  if (!THEMES.includes(theme)) throw new Error('เลือกธีมสว่าง มืด หรือตามระบบ');
  return { ...settings, theme };
}
