import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const probeSource = fileURLToPath(new URL('../probe/', import.meta.url));
const productionSource = fileURLToPath(new URL('../extension/', import.meta.url));
const recentWorkflow = process.env.TAB_CLEANER_RECENT === '1';
const smoke = recentWorkflow || process.env.TAB_CLEANER_WORKFLOW === '1';
const bulkCount = process.env.TAB_CLEANER_BULK === '1' ? 100 : 0;
const ageSource = fileURLToPath(new URL('../extension/background/tab-age.mjs', import.meta.url));
const profile = await mkdtemp(join(process.argv[2], 'edge-restore-'));
const offlineMs = Number(process.env.TAB_CLEANER_OFFLINE_MS ?? 120_000);
const edge = join(process.env['ProgramFiles(x86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe');
const evidencePath = join(profile, 'evidence.json');
const extensionPath = join(profile, 'test-extension');
const headed = process.env.TAB_CLEANER_EDGE_HEADED === '1';
const evidence = { profile, offlineMs, headed };
const fixtureServer = createServer((request, response) => {
  response.writeHead(200, { 'content-type': 'text/html' });
  response.end('<!doctype html><title>Tab Cleaner fixture</title><p>Tab Cleaner fixture</p>');
});

function launch({ restore = false } = {}) {
  const processHandle = spawn(edge, [
    ...(headed ? ['--start-minimized'] : ['--headless=new']),
    '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
    '--enable-automation', '--no-first-run', '--no-default-browser-check',
    '--disable-background-mode', '--disable-background-networking',
    '--load-extension=' + extensionPath, '--user-data-dir=' + profile,
    ...(restore ? ['--restore-last-session'] : []),
  ], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'], windowsHide: true });
  const exited = once(processHandle, 'exit');
  const pending = new Map();
  let sequence = 0;
  let buffer = Buffer.alloc(0);
  let diagnostics = '';
  processHandle.stderr.on('data', chunk => { diagnostics = (diagnostics + chunk).slice(-2000); });
  processHandle.stdio[3].on('error', () => {});
  processHandle.stdio[4].on('data', chunk => {
    buffer = Buffer.concat([buffer, chunk]);
    let end = buffer.indexOf(0);
    while (end >= 0) {
      const frame = JSON.parse(buffer.subarray(0, end));
      buffer = buffer.subarray(end + 1);
      const handler = pending.get(frame.id);
      handler?.(frame);
      end = buffer.indexOf(0);
    }
  });
  function call(method, params = {}, sessionId) {
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(method + ' timed out. ' + diagnostics));
      }, 8_000);
      pending.set(id, reply => {
        clearTimeout(timer);
        pending.delete(id);
        if (reply.error) reject(new Error(method + ': ' + reply.error.message));
        else resolve(reply.result);
      });
      processHandle.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
    });
  }
  async function close() {
    if (processHandle.exitCode !== null) return;
    await call('Browser.close').catch(() => {});
    const ended = await Promise.race([exited, delay(5_000, false, { ref: false })]);
    if (!ended) {
      processHandle.kill();
      await exited;
      throw new Error('Edge did not exit cleanly');
    }
    assert.equal(ended[0], 0, 'Edge exited cleanly');
  }
  return { call, close };
}

async function until(operation, label) {
  const deadline = Date.now() + 20_000;
  let latestError;
  do {
    try {
      const result = await operation();
      if (result) return result;
    } catch (error) {
      latestError = error;
    }
    await delay(350);
  } while (Date.now() < deadline);
  throw new Error(label + ' unavailable', { cause: latestError });
}

async function startProbe(browser) {
  const { targetInfos } = await browser.call('Target.getTargets');
  const workerName = smoke ? '/background/worker.mjs' : '/background/restore-probe.js';
  const worker = targetInfos.find(target => target.url.endsWith(workerName));
  const id = worker ? new URL(worker.url).hostname
    : (await browser.call('Extensions.loadUnpacked', { path: extensionPath })).id;
  const page = await openPage(browser, 'chrome-extension://' + id + '/probe.html');
  await until(() => page.evaluate('typeof restoreProbe === "object"'), 'Probe page');
  return { id, ...page };
}

async function openPage(browser, url) {
  const { targetId } = await browser.call('Target.createTarget', { url, newWindow: true });
  return attachPage(browser, targetId);
}

async function attachPage(browser, targetId) {
  const { sessionId } = await browser.call('Target.attachToTarget', { targetId, flatten: true });
  const evaluate = async expression => {
    const response = await browser.call('Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true, userGesture: true }, sessionId);
    if (response.exceptionDetails) throw new Error(JSON.stringify(response.exceptionDetails));
    return response.result.value;
  };
  return { evaluate, targetId };
}

function compare(previous, next, now) {
  return {
    url: previous.url, pinned: previous.pinned,
    idBefore: previous.id, idAfter: next.id,
    lastAccessedBefore: previous.lastAccessed, lastAccessedAfter: next.lastAccessed,
    timestampChangeMs: next.lastAccessed - previous.lastAccessed,
    expectedAgeMs: now - previous.lastAccessed, reportedAgeMs: now - next.lastAccessed,
    restoredStatus: next.status,
  };
}

async function checkWorkflow(browser, probe, base) {
  const home = 'chrome-extension://' + probe.id;
  const restored = await until(async () => {
    const snapshot = await probe.evaluate('restoreProbe.snapshot()');
    evidence.postCleanup = snapshot;
    return snapshot.tabs.some(tab => (tab.url || tab.pendingUrl || '').startsWith(base)
      && /\/(bulk|background-second|duplicate)$/.test(tab.url || tab.pendingUrl)) ? null : snapshot;
  }, 'Startup closed every eligible fixture tab');
  const tabs = restored.tabs.filter(tab => (tab.url || tab.pendingUrl || '').startsWith(base));
  const excluded = restored.tabs.find(tab => (tab.url || tab.pendingUrl || '').endsWith('/excluded'));
  assert.ok(excluded && !excluded.active, 'Site exclusion survived startup');
  const urls = tabs.map(tab => new URL(tab.url || tab.pendingUrl).pathname).sort();
  assert.deepEqual(urls, ['/pinned', '/selected', '/selected-second']);

  const readArchive = () => probe.evaluate(
    "chrome.runtime.sendMessage({ type: 'getArchive' }).then(result => result.value)");
  const archive = await readArchive();
  const expectedArchive = ['/background-second', '/duplicate'];
  if (bulkCount) expectedArchive.splice(1, 0, '/bulk');
  assert.deepEqual(archive.map(entry => entry.url).sort(), expectedArchive.map(path => base + path));

  const settings = await openPage(browser, home + '/options/index.html');
  await until(() => settings.evaluate("document.querySelector('#days')?.value === '7'"), 'Initial options');
  await settings.evaluate("document.querySelector('#days').value = '3'; document.querySelector('#save').click()");
  await until(() => settings.evaluate("document.querySelector('#status')?.textContent === 'บันทึกแล้ว'"), 'Saved options');
  assert.equal((await probe.evaluate("chrome.runtime.sendMessage({ type: 'getSettings' })")).value.days, 3);
  await until(() => settings.evaluate("!!document.querySelector('#excluded button')"), 'Excluded host');
  await settings.evaluate("document.querySelector('#excluded button').click()");
  await until(() => probe.evaluate(
    "chrome.runtime.sendMessage({ type: 'getSettings' }).then(result => result.value.excludedHosts.length === 0)"), 'Removed exclusion');

  const vault = await openPage(browser, home + '/archive/index.html');
  await until(() => vault.evaluate("document.querySelectorAll('#archive li').length === " + expectedArchive.length), 'Archive list');
  await vault.evaluate("document.querySelector('#search').value = 'DUPLICATE'; document.querySelector('#search').dispatchEvent(new Event('input'))");
  assert.equal(await vault.evaluate("document.querySelectorAll('#archive li').length"), 1);
  await vault.evaluate("document.querySelector('#archive a').click()");
  await until(async () => {
    const state = await probe.evaluate('restoreProbe.snapshot()');
    return state.tabs.some(tab => tab.url === base + '/duplicate');
  }, 'Opened archived link');
  await vault.evaluate("document.querySelector('#archive [data-action=trash]').click()");
  await until(async () => (await readArchive()).length === expectedArchive.length - 1, 'Moved archive entry to trash');

  const popup = await openPage(browser, home + '/popup/index.html');
  await until(() => popup.evaluate("document.querySelector('#site')?.textContent.includes('HTTPS')"), 'Popup on a non-HTTP page');
  assert.equal(await popup.evaluate("document.querySelector('#exclude').disabled"), true);
  assert.equal(await popup.evaluate("document.querySelector('#open-archive').getAttribute('href')"), '../archive/index.html');
  const fixtureWindow = tabs.find(tab => tab.url === base + '/selected').windowId;
  const actionPopup = await openActionPopup(browser, probe, fixtureWindow, popup.targetId);
  await until(() => actionPopup.evaluate("!document.querySelector('#exclude').disabled"), 'Exclusion button');
  await actionPopup.evaluate("document.querySelector('#exclude').click()");
  await until(() => actionPopup.evaluate("document.querySelector('#status')?.textContent === 'ยกเว้นเว็บไซต์นี้แล้ว'"), 'Added exclusion');
  assert.deepEqual((await probe.evaluate("chrome.runtime.sendMessage({ type: 'getSettings' })")).value.excludedHosts,
    ['127.0.0.1']);
  return { remainingProtected: urls, archived: archive.length, settingsUpdated: true,
    exclusionAddedAndRemoved: true, searchOpenedAndDeleted: true, bulkCount };
}

async function openActionPopup(browser, probe, windowId, excludedTarget) {
  await probe.evaluate('chrome.windows.update(' + windowId + ', { focused: true })');
  await probe.evaluate('chrome.action.openPopup({ windowId: ' + windowId + ' })');
  return until(async () => {
    const { targetInfos } = await browser.call('Target.getTargets');
    const target = targetInfos.find(item => item.url === 'chrome-extension://' + probe.id + '/popup/index.html'
      && item.targetId !== excludedTarget);
    if (!target) return null;
    const attached = await attachPage(browser, target.targetId);
    return await attached.evaluate("document.querySelector('#site')?.textContent === '127.0.0.1'")
      ? attached : null;
  }, 'Action popup on a website');
}

function activate(probe, tabId) {
  return probe.evaluate('chrome.tabs.update(' + tabId + ', { active: true })');
}

function askExtension(probe, type, fields = {}) {
  return probe.evaluate('chrome.runtime.sendMessage(' + JSON.stringify({ type, ...fields }) +
    ').then(response => { if (response.error) throw Error(response.error); return response.value; })');
}

async function setHoldInPopup(browser, probe, seed, base) {
  const pair = seed.tabs.filter(tab => tab.url === base + '/background-second');
  assert.equal(pair.length, 2);
  const [duplicate, held] = pair;
  await activate(probe, held.id);
  const popup = await openActionPopup(browser, probe, held.windowId);
  await until(() => popup.evaluate("document.querySelector('#keep')?.disabled === false"), 'Keep tab button');
  await until(() => popup.evaluate("document.querySelector('#recent-status')?.textContent === 'ยังไม่มีแท็บที่ Tab Cleaner ปิด'"), 'Empty recent list');
  const beforeClick = Date.now();
  await popup.evaluate("document.querySelector('#keep').click()");
  await until(() => popup.evaluate("document.querySelector('#hold')?.textContent.startsWith('เก็บแท็บไว้ถึง')"), 'Seven-day confirmation');
  const keepUntil = await askExtension(probe, 'getTabHold', { tabId: held.id });
  assert.ok(keepUntil >= beforeClick + 7 * 86_400_000 && keepUntil <= Date.now() + 7 * 86_400_000);
  assert.equal(await askExtension(probe, 'getTabHold', { tabId: duplicate.id }), null);
  const selected = seed.tabs.find(tab => tab.url === base + '/selected-second');
  await activate(probe, selected.id);
  return { held, duplicate, keepUntil };
}

async function checkRecentWorkflow(browser, probe, base, hold) {
  const batches = await until(async () => {
    const result = await askExtension(probe, 'getRecentBatches');
    return result[0]?.tabs.length === 3 ? result : null;
  }, 'A recent round recording every closed fixture');
  assert.equal(batches.length, 1, 'The same sweep created a single round');
  assert.deepEqual(batches[0].tabs.map(tab => tab.url).sort(),
    [base + '/background-second', base + '/duplicate', base + '/duplicate']);
  const state = await probe.evaluate('restoreProbe.snapshot()');
  evidence.postCleanup = state;
  const held = state.tabs.find(tab => tab.id === hold.held.id);
  assert.ok(held && !held.active && held.url === hold.held.url, 'The inactive held tab survived');
  assert.ok(!state.tabs.some(tab => tab.id === hold.duplicate.id), 'Unheld identical URL was closed');
  assert.equal(await askExtension(probe, 'getTabHold', { tabId: held.id }), hold.keepUntil);
  assert.equal((await askExtension(probe, 'getArchive')).length, 2, 'Archive keeps its URL deduplication');

  await activate(probe, held.id);
  const popup = await openActionPopup(browser, probe, held.windowId);
  await until(() => popup.evaluate("document.querySelectorAll('#recent-rounds li').length === 3"), 'Recently closed display');
  assert.match(await popup.evaluate("document.querySelector('#hold').textContent"), /^เก็บแท็บไว้ถึง/);
  await popup.evaluate("document.querySelector('#recent-rounds li button').click()");
  await until(() => popup.evaluate("document.querySelector('#recent-status')?.textContent === 'เปิดกลับแล้ว 1 แท็บ'"), 'One tab reopened');
  const readRestoredCount = async () => {
    const [batch] = await askExtension(probe, 'getRecentBatches');
    return batch.tabs.filter(tab => tab.restored).length;
  };
  assert.equal(await readRestoredCount(), 1);
  await popup.evaluate("document.querySelector('#recent-rounds details > button').click()");
  await until(() => popup.evaluate("document.querySelector('#recent-status')?.textContent === 'เปิดกลับแล้ว 2 แท็บ'"), 'Remaining round reopened');
  assert.equal(await readRestoredCount(), 3);
  assert.equal(await popup.evaluate("document.querySelector('#recent-rounds details > button').disabled"), true);
  await until(async () => {
    const current = await probe.evaluate('restoreProbe.snapshot()');
    const count = path => current.tabs.filter(tab => (tab.url || tab.pendingUrl) === base + path).length;
    return count('/duplicate') === 2 && count('/background-second') === 2;
  }, 'All three original tab instances reopened without extra copies');
  return { heldForMs: 7 * 86_400_000, heldAcrossRestart: true, restoreOne: 1, restoreRemaining: 2 };
}

let browser;
try {
  await cp(smoke ? productionSource : probeSource, extensionPath, { recursive: true });
  if (smoke) {
    await copyFile(join(probeSource, 'probe.html'), join(extensionPath, 'probe.html'));
    await copyFile(join(probeSource, 'background', 'restore-probe.js'), join(extensionPath, 'background', 'restore-probe.js'));
    const policy = join(extensionPath, 'background', 'policy.mjs');
    await writeFile(policy, (await readFile(policy, 'utf8')).replace('settings.days * DAY_MS', 'settings.days * 1_000'));
  }
  await copyFile(ageSource, join(extensionPath, 'background', 'tab-age.mjs'));
  await mkdir(join(profile, 'Default'));
  await writeFile(join(profile, 'Default', 'Preferences'), JSON.stringify({
    session: { restore_on_startup: 1 },
    browser: { check_default_browser: false },
  }));
  fixtureServer.listen(0, '127.0.0.1');
  await once(fixtureServer, 'listening');
  const base = 'http://127.0.0.1:' + fixtureServer.address().port;
  browser = launch();
  evidence.browser = await browser.call('Browser.getVersion');
  let probe = await startProbe(browser);
  const seed = await probe.evaluate(`restoreProbe.seed(${JSON.stringify(base)})`);
  evidence.seed = seed;
  assert.ok(!seed.error, JSON.stringify(seed));
  if (smoke) {
    const setup = await probe.evaluate(`restoreProbe.seedWorkflow(${JSON.stringify(base)}, ${bulkCount})`);
    assert.equal(setup.days, 7);
    assert.equal(setup.bulkTabs, bulkCount);
    await until(() => probe.evaluate(`restoreProbe.trackedFixtureCount(${JSON.stringify(base)})`)
      .then(count => count === seed.tabs.length + bulkCount), 'Fixture ages persisted before exiting');
  }
  const hold = recentWorkflow ? await setHoldInPopup(browser, probe, seed, base) : null;
  evidence.hold = hold;
  console.log('Seeded ' + seed.tabs.length + ' fixture tabs. Closing isolated Edge.');
  await browser.call('Target.closeTarget', { targetId: probe.targetId });
  await browser.close();
  browser = undefined;
  evidence.closedAt = Date.now();
  await delay(offlineMs);
  evidence.restartedAt = Date.now();
  browser = launch({ restore: true });
  await browser.call('Browser.getVersion');
  probe = await startProbe(browser);
  if (recentWorkflow) {
    evidence.recentWorkflow = await checkRecentWorkflow(browser, probe, base, hold);
    console.log('Verified seven-day hold across restart and individual and round restoration in Edge.');
  } else if (smoke) {
    await until(() => probe.evaluate("chrome.runtime.sendMessage({ type: 'getArchive' }).then(result => result.value?.length === " + (bulkCount ? 3 : 2) + ")"), 'Startup archive');
    evidence.workflow = await checkWorkflow(browser, probe, base);
    console.log('Verified startup cleanup, protected tabs, archive search/reopen/delete, and settings in Edge.');
  } else {
    const restored = await until(async () => {
      const snapshot = await probe.evaluate('restoreProbe.snapshot()');
      evidence.latestSnapshot = snapshot;
      const matching = snapshot.tabs.filter(tab => (tab.url || tab.pendingUrl || '').startsWith(base));
      if (matching.length === seed.tabs.length) return { ...snapshot, tabs: matching };
      return null;
    }, 'Restored fixture tabs');
    evidence.restored = restored;
    evidence.lifecycle = await probe.evaluate('restoreProbe.readLifecycle()');
    evidence.recovered = await probe.evaluate('restoreProbe.recoverAges()');

    const groups = [base + '/duplicate', base + '/pinned', base + '/background-second'];
    evidence.comparisons = groups.flatMap(url => {
      const before = seed.tabs.filter(tab => tab.url === url).sort((a, b) => a.index - b.index);
      const after = restored.tabs.filter(tab => tab.url === url || tab.pendingUrl === url)
        .sort((a, b) => a.index - b.index);
      assert.equal(after.length, before.length, 'Restored each occurrence of ' + url);
      return before.map((tab, index) => {
        assert.ok(!after[index].active, 'Fixture stayed in the background');
        assert.equal(after[index].pinned, tab.pinned, 'Pinned flag survived restore');
        return compare(tab, after[index], restored.now);
      });
    });
    assert.equal(evidence.comparisons.length, 5);
    assert.equal(restored.tabs.filter(tab => tab.active).length, 2, 'Two restored selected tabs');
    const results = evidence.comparisons.map(item => ({
      path: new URL(item.url).pathname,
      ...item,
    }));
    console.table(results.map(({ url, ...item }) => item));
    const corrected = results.map(row => {
      const baseline = seed.ages[row.idBefore].lastUseAt;
      const recovered = evidence.recovered.ages[row.idAfter].lastUseAt;
      return { path: row.path, tabId: row.idAfter, errorMs: recovered - baseline,
        rawAgeMs: row.reportedAgeMs, correctedAgeMs: evidence.recovered.now - recovered };
    });
    evidence.corrected = corrected;
    console.table(corrected);
    const repaired = corrected.filter(row => row.path === '/background-second');
    assert.equal(repaired.length, 2);
    assert.ok(repaired.every(row => row.rawAgeMs > 7 * 86_400_000),
      'Both never-selected tabs reproduced the Edge bug');
    assert.ok(Math.abs(repaired[0].correctedAgeMs - repaired[1].correctedAgeMs) > 1_500,
      'Identical URLs retained separate creation times');
    assert.ok(corrected.every(row => Math.abs(row.errorMs) < 2_000 &&
      row.correctedAgeMs >= offlineMs - 1_000),
    'Known tabs retain their real age including browser downtime');
  }
  evidence.verdict = 'pass';
} catch (error) {
  evidence.verdict = 'fail';
  evidence.error = String(error);
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser?.close().catch(error => console.error(error));
  fixtureServer.close();
  await writeFile(evidencePath, JSON.stringify(evidence, null, 2));
  console.log('Evidence: ' + evidencePath);
}

