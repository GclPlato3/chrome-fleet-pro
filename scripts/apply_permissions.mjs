#!/usr/bin/env node
/**
 * OPT-IN Chrome automation baseline configurator.
 *
 * Nothing runs unless you pass --yes explicitly alongside one or more option flags.
 * Only intended for trusted local loopback (127.0.0.1) developer profiles.
 */
import { extractConfigFlag, loadConfig, resolveAccount } from '../lib/config.mjs';
import { ensureAccountRunning, fetchJson, sleep } from '../lib/platform.mjs';

function printHelp() {
  console.log(`chrome-fleet apply-permissions — OPT-IN local Chrome automation baseline

WARNING: This script modifies live Chrome preferences/extension permissions.
It does NOTHING unless you explicitly pass --yes.

Usage:
  node scripts/apply_permissions.mjs <all|account> --yes [options]

Options:
  --dev-mode           Enable chrome://extensions Developer Mode
  --extensions         Grant fileAccess, incognitoAccess, userScriptsAccess, and
                       ON_ALL_SITES host access to enabled non-component extensions
                       (and pin IDs listed in config.extensions.pinOnNonDefault)
  --site-permissions   Allow multiple downloads, clipboard, popups, sound; block
                       notification prompts; disable download "Save As" dialogs
  --all                Shortcut for --dev-mode --extensions --site-permissions
  --yes                Required confirmation flag
  --config <path>      Optional path to accounts.json
`);
}

async function openBlankTab(port) {
  const endpoint = `http://127.0.0.1:${port}/json/new?about:blank`;
  try {
    return await fetchJson(endpoint, { method: 'PUT' }, 5000);
  } catch {
    return await fetchJson(endpoint, { method: 'GET' }, 5000);
  }
}

async function closeTab(port, tabId) {
  try {
    await fetch(`http://127.0.0.1:${port}/json/close/${encodeURIComponent(tabId)}`, {
      signal: AbortSignal.timeout(3000),
    });
  } catch {
    // ignore if already closed
  }
}

async function connectCdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('WebSocket open timeout')), 8000);
    ws.onopen = () => { clearTimeout(timer); resolve(); };
    ws.onerror = (err) => { clearTimeout(timer); reject(err?.error || new Error('WebSocket open error')); };
  });

  let nextId = 1;
  const pending = new Map();
  ws.onmessage = (evt) => {
    let msg;
    try { msg = JSON.parse(evt.data); } catch { return; }
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject, timer } = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(timer);
      if (msg.error) reject(new Error(`CDP error ${msg.error.code}: ${msg.error.message}`));
      else resolve(msg.result);
    }
  };
  ws.onclose = () => {
    for (const [id, entry] of pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(`WebSocket closed before response for command ${id}`));
    }
    pending.clear();
  };

  function send(method, params = {}, timeoutMs = 20000) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP timeout calling ${method}`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async function evalExpr(expression) {
    const res = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res?.exceptionDetails) {
      const detail = res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'JS exception';
      throw new Error(detail);
    }
    return res?.result?.value;
  }

  return {
    send,
    evalExpr,
    close: () => {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close();
      }
    },
  };
}

async function waitUntilReady(cdp, checkExpression, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const ok = await cdp.evalExpr(checkExpression);
      if (ok) return;
    } catch {
      // retry while navigating
    }
    await sleep(250);
  }
  throw new Error(`Timed out waiting for readiness: ${checkExpression}`);
}

async function configureExtensionsOnPage(cdp, accountKey, config, options) {
  const pinIdsJson = JSON.stringify(config.extensions.pinOnNonDefault || []);
  const reloadIdsJson = JSON.stringify(config.extensions.reloadIds || []);
  const isNonDefault = accountKey !== config.defaultAccount;

  return await cdp.evalExpr(`(async () => {
    const pinIds = new Set(${pinIdsJson});
    const reloadIds = new Set(${reloadIdsJson});
    const isNonDefault = ${JSON.stringify(isNonDefault)};
    const doDevMode = ${JSON.stringify(options.devMode)};
    const doExts = ${JSON.stringify(options.extensions)};
    const warnings = [];

    if (typeof chrome === 'undefined' || !chrome.developerPrivate) {
      throw new Error('chrome.developerPrivate is unavailable on this page');
    }

    if (doDevMode) {
      await chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true });
    }

    const reloaded = [];
    if (doExts) {
      const exts = await chrome.developerPrivate.getExtensionsInfo();
      for (const ext of exts) {
        if (ext.state !== 'ENABLED' || ext.location === 'COMPONENT') continue;

        const patches = [];
        if (ext.fileAccess && !ext.fileAccess.isActive) {
          patches.push(['fileAccess', { extensionId: ext.id, fileAccess: true }]);
        }
        if (ext.incognitoAccess && !ext.incognitoAccess.isActive) {
          patches.push(['incognitoAccess', { extensionId: ext.id, incognitoAccess: true }]);
        }
        if (ext.userScriptsAccess && !ext.userScriptsAccess.isActive) {
          patches.push(['userScriptsAccess', { extensionId: ext.id, userScriptsAccess: true }]);
        }
        if (
          ext.permissions?.runtimeHostPermissions?.hasAllHosts &&
          ext.permissions.runtimeHostPermissions.hostAccess !== 'ON_ALL_SITES'
        ) {
          patches.push(['hostAccess', { extensionId: ext.id, hostAccess: 'ON_ALL_SITES' }]);
        }
        if (isNonDefault && ext.pinnedToToolbar === false && pinIds.has(ext.id)) {
          patches.push(['pinnedToToolbar', { extensionId: ext.id, pinnedToToolbar: true }]);
        }

        for (const [label, payload] of patches) {
          try {
            await chrome.developerPrivate.updateExtensionConfiguration(payload);
          } catch (err) {
            warnings.push(ext.id + '.' + label + ': ' + (err?.message || String(err)));
          }
        }

        if (reloadIds.has(ext.id)) {
          try {
            await chrome.developerPrivate.reload(ext.id, { failQuietly: true });
            reloaded.push(ext.id);
          } catch (err) {
            warnings.push(ext.id + '.reload: ' + (err?.message || String(err)));
          }
        }
      }
    }

    const afterProf = await chrome.developerPrivate.getProfileConfiguration();
    const afterExts = await chrome.developerPrivate.getExtensionsInfo();
    return {
      inDeveloperMode: Boolean(afterProf?.inDeveloperMode),
      reloaded,
      warnings,
      extensions: afterExts
        .filter((e) => e.state === 'ENABLED' && e.location !== 'COMPONENT')
        .map((e) => ({
          id: e.id,
          name: e.name,
          fileAccess: e.fileAccess?.isActive ?? null,
          incognitoAccess: e.incognitoAccess?.isActive ?? null,
          userScriptsAccess: e.userScriptsAccess?.isActive ?? null,
          hostAccess: e.permissions?.runtimeHostPermissions?.hostAccess ?? null,
          pinned: e.pinnedToToolbar ?? null,
        })),
    };
  })()`);
}

async function configureSettingsOnPage(cdp) {
  return await cdp.evalExpr(`(async () => {
    if (typeof chrome === 'undefined' || !chrome.settingsPrivate) {
      throw new Error('chrome.settingsPrivate is unavailable on this page');
    }
    const lazy = await import('chrome://settings/lazy_load.js');
    const siteProxy =
      lazy?.SiteSettingsPrefsBrowserProxyImpl?.getInstance?.() ||
      lazy?.SiteSettingsBrowserProxyImpl?.getInstance?.();
    if (!siteProxy || typeof siteProxy.setDefaultValueForContentType !== 'function') {
      throw new Error('SiteSettingsBrowserProxyImpl.setDefaultValueForContentType is unavailable');
    }

    const desiredContent = [
      ['multiple-automatic-downloads', 'allow'],
      ['clipboard', 'allow'],
      ['popups', 'allow'],
      ['notifications', 'block'],
      ['sound', 'allow'],
    ];

    const applied = {};
    for (const [ct, setting] of desiredContent) {
      try {
        siteProxy.setDefaultValueForContentType(ct, setting);
        const cur = await siteProxy.getDefaultValueForContentType(ct);
        applied[ct] = cur?.setting ?? cur;
      } catch (err) {
        applied[ct] = { error: err?.message || String(err) };
      }
    }

    const all = await chrome.settingsPrivate.getAllPrefs();
    const map = new Map(all.map((p) => [p.key, p]));
    const desiredPrefs = [
      ['download.prompt_for_download', false],
      ['generated.notification', 2],
    ];
    for (const [k, v] of desiredPrefs) {
      if (map.has(k)) {
        const ok = await chrome.settingsPrivate.setPref(k, v);
        const check = await chrome.settingsPrivate.getPref(k);
        applied[k] = { setOk: ok, value: check?.value };
      } else {
        applied[k] = 'KEY_NOT_IN_SETTINGS_PRIVATE';
      }
    }
    return applied;
  })()`);
}

async function applyForAccount(account, config, options) {
  await ensureAccountRunning(account, { configuredBinary: config.chromeBinary });
  const tempTab = await openBlankTab(account.port);
  if (!tempTab?.id || !tempTab?.webSocketDebuggerUrl) {
    throw new Error(`Failed to open temporary tab on ${account.key}:${account.port}`);
  }

  let cdp = null;
  try {
    cdp = await connectCdp(tempTab.webSocketDebuggerUrl);
    await cdp.send('Page.enable', {});

    let extResult = null;
    if (options.devMode || options.extensions) {
      await cdp.send('Page.navigate', { url: 'chrome://extensions/' });
      await waitUntilReady(
        cdp,
        "typeof chrome !== 'undefined' && Boolean(chrome.developerPrivate?.updateProfileConfiguration) && Boolean(chrome.developerPrivate?.getExtensionsInfo)"
      );
      extResult = await configureExtensionsOnPage(cdp, account.key, config, options);
    }

    let settingsResult = null;
    if (options.sitePermissions) {
      await cdp.send('Page.navigate', { url: 'chrome://settings/content' });
      await waitUntilReady(
        cdp,
        "typeof chrome !== 'undefined' && Boolean(chrome.settingsPrivate?.getAllPrefs) && Boolean(chrome.settingsPrivate?.setPref)"
      );
      settingsResult = await configureSettingsOnPage(cdp);
    }

    return {
      account: account.key,
      label: account.label,
      port: account.port,
      ok: true,
      ...(extResult ? { extensions: extResult } : {}),
      ...(settingsResult ? { settings: settingsResult } : {}),
    };
  } finally {
    if (cdp) {
      try { cdp.close(); } catch {}
    }
    await closeTab(account.port, tempTab.id);
  }
}

async function main() {
  const { configPath, args } = extractConfigFlag(process.argv.slice(2));
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    printHelp();
    return;
  }

  const targetArg = args.find((a) => !a.startsWith('--'));
  const hasYes = args.includes('--yes');
  const allFlag = args.includes('--all');
  const options = {
    devMode: allFlag || args.includes('--dev-mode'),
    extensions: allFlag || args.includes('--extensions'),
    sitePermissions: allFlag || args.includes('--site-permissions'),
  };

  if (!hasYes || (!options.devMode && !options.extensions && !options.sitePermissions)) {
    printHelp();
    if (!hasYes) {
      console.error('\nAborted: missing required --yes confirmation flag.');
    } else {
      console.error('\nAborted: select at least one of --dev-mode, --extensions, --site-permissions, or --all.');
    }
    process.exit(1);
  }

  const config = loadConfig({ configPath });
  const targets = !targetArg || targetArg.toLowerCase() === 'all'
    ? config.accounts
    : [resolveAccount(config, targetArg)];

  const results = [];
  for (const account of targets) {
    results.push(await applyForAccount(account, config, options));
  }
  console.log(JSON.stringify(results, null, 2));
}

main().catch((err) => {
  console.error(err?.stack || String(err));
  process.exit(1);
});
