import assert from 'node:assert/strict';
import test from 'node:test';
import { readTheme, withTheme } from '../extension/theme.mjs';

test('uses the system theme for existing settings and unknown values', () => {
  assert.equal(readTheme(), 'system');
  assert.equal(readTheme({ days: 7, excludedHosts: [] }), 'system');
  assert.equal(readTheme({ theme: 'sepia' }), 'system');
});

test('updates only the theme and accepts all three choices', () => {
  const settings = { days: 11, excludedHosts: ['example.com'], theme: 'dark' };
  for (const theme of ['light', 'dark', 'system']) {
    assert.deepEqual(withTheme(settings, theme), { ...settings, theme });
    assert.equal(readTheme({ theme }), theme);
  }
  assert.equal(settings.theme, 'dark');
});

test('rejects unsupported choices before saving', () => {
  assert.throws(() => withTheme({ days: 7 }, 'sepia'), /ธีม/);
  assert.throws(() => withTheme({ days: 7 }), /ธีม/);
});
