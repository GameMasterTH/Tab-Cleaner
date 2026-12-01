async function snapshot() {
  const tabs = (await chrome.tabs.query({ windowType: 'normal' })).map(({
    id, windowId, index, lastAccessed, url, pendingUrl, active, pinned, status,
  }) => ({ id, windowId, index, lastAccessed, url, pendingUrl, active, pinned, status }));
  return { now: Date.now(), tabs };
}

function sleep(milliseconds) {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

async function waitForUrl(id, url) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const tab = await chrome.tabs.get(id);
    if (tab.url === url && tab.status === 'complete') return;
    await sleep(100);
  }
  throw new Error('Fixture did not load: ' + url);
}

async function seed(base) {
  let stage = 'create initial window';
  try {
    const { reconcileAges } = await import('./tab-age.mjs');
    let ages = {};
    async function sample() {
      const read = await snapshot();
      ages = reconcileAges(read.tabs, ages, read.now);
    }
    stage = 'create initial window';
    const firstWindow = await chrome.windows.create({ url: base + '/selected' });
    const { id: home, windowId } = firstWindow.tabs[0];
    stage = 'create first';
    const first = await chrome.tabs.create({ windowId, url: base + '/duplicate' });
    await sample();
    await sleep(2_200);
    stage = 'create second';
    const second = await chrome.tabs.create({ windowId, url: base + '/duplicate' });
    await sample();
    await sleep(500);
    stage = 'create pinned';
    const pinned = await chrome.tabs.create({ windowId, url: base + '/pinned', pinned: true });
    stage = 'select initial tab';
    await chrome.tabs.update(home, { active: true });
    stage = 'create second window';
    const otherWindow = await chrome.windows.create({ url: base + '/selected-second' });
    stage = 'create background';
    const background = await chrome.tabs.create({ windowId: otherWindow.id,
      url: base + '/background-second', active: false });
    await sample();
    await sleep(2_200);
    const otherBackground = await chrome.tabs.create({ windowId: otherWindow.id,
      url: base + '/background-second', active: false });
    await sample();
    stage = 'wait for fixtures';
    await Promise.all([
      waitForUrl(home, base + '/selected'),
      waitForUrl(first.id, base + '/duplicate'),
      waitForUrl(second.id, base + '/duplicate'),
      waitForUrl(pinned.id, base + '/pinned'),
      waitForUrl(otherWindow.tabs[0].id, base + '/selected-second'),
      waitForUrl(background.id, base + '/background-second'),
      waitForUrl(otherBackground.id, base + '/background-second'),
    ]);
    const result = await snapshot();
    ages = reconcileAges(result.tabs, ages, result.now);
    await chrome.storage.local.set({ savedAges: ages });
    return { ...result, ages, tabs: result.tabs.filter(tab => tab.url.startsWith(base)) };
  } catch (error) {
    return { stage, error: String(error) };
  }
}

async function seedWorkflow(base, bulkCount) {
  const excludedUrl = base.replace('127.0.0.1', 'localhost') + '/excluded';
  const settings = await chrome.runtime.sendMessage({ type: 'addExcludedHost', host: 'localhost' });
  if (settings.error) throw new Error(settings.error);
  const current = await snapshot();
  const other = current.tabs.find(tab => tab.url === base + '/selected-second');
  const excluded = await chrome.tabs.create({ windowId: other.windowId, url: excludedUrl, active: false });
  await waitForUrl(excluded.id, excludedUrl);
  const bulkUrl = base + '/bulk';
  for (let offset = 0; offset < bulkCount; offset += 10) {
    const opened = await Promise.all(Array.from({ length: 10 }, () =>
      chrome.tabs.create({ windowId: other.windowId, url: bulkUrl, active: false })));
    await Promise.all(opened.map(tab => waitForUrl(tab.id, bulkUrl)));
  }
  const withBulk = await snapshot();
  return { ...settings.value, bulkTabs: withBulk.tabs.filter(tab => tab.url === bulkUrl).length };
}

async function trackedFixtureCount(base) {
  const { ageRecords = {} } = await chrome.storage.local.get('ageRecords');
  return Object.values(ageRecords).filter(record => record.url?.startsWith(base)).length;
}

async function recoverAges() {
  const { reconcileAges } = await import('./tab-age.mjs');
  const { savedAges } = await chrome.storage.local.get('savedAges');
  const read = await snapshot();
  return { now: read.now, ages: reconcileAges(read.tabs, savedAges, read.now, { restoring: true }) };
}

async function captureStartup() {
  const initial = await snapshot();
  await chrome.storage.local.set({ startupInitial: initial });
  await sleep(1_500);
  await chrome.storage.local.set({ startupLater: await snapshot() });
}

if (typeof document === 'undefined') chrome.runtime.onStartup.addListener(captureStartup);
globalThis.restoreProbe = {
  seed,
  recoverAges,
  seedWorkflow,
  snapshot,
  trackedFixtureCount,
  readLifecycle: () => chrome.storage.local.get(['startupInitial', 'startupLater']),
};
