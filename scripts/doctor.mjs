#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { extractConfigFlag, loadConfig } from '../lib/config.mjs';
import { checkTcp, fetchJson, sleep } from '../lib/platform.mjs';
import {
  createSolverCliState,
  resolveSolverOptions,
  solverStatus,
} from '../lib/solver_options.mjs';

const LOCK_FILENAMES = ['SingletonLock', 'lockfile', 'parent.lock'];

async function inspectChromeAccount(account) {
  try {
    const ver = await fetchJson(`http://127.0.0.1:${account.port}/json/version`, {}, 1800);
    const targets = await fetchJson(`http://127.0.0.1:${account.port}/json/list`, {}, 1800);
    const pages = targets
      .filter((t) => t.type === 'page')
      .map((t, index) => ({
        index,
        id: t.id,
        title: t.title || '',
        url: t.url || '',
      }));
    return {
      account: account.key,
      label: account.label,
      port: account.port,
      profileDir: account.profileDir,
      running: true,
      browser: ver.Browser || '',
      pages,
    };
  } catch {
    return {
      account: account.key,
      label: account.label,
      port: account.port,
      profileDir: account.profileDir,
      running: false,
      pages: [],
    };
  }
}

function scanBrowserProcesses(platform = process.platform) {
  const entries = [];
  try {
    if (platform === 'win32') {
      const psScript = [
        '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
        "$procs = @(Get-CimInstance Win32_Process -Filter \"Name='chrome.exe' OR Name='firefox.exe'\" | Select-Object ProcessId, Name, CommandLine)",
        "if ($procs.Count -eq 0) { '[]' } else { ConvertTo-Json -InputObject $procs -Compress }",
      ].join('; ');
      const raw = execFileSync('powershell.exe', ['-NoProfile', '-Command', psScript], {
        encoding: 'utf8',
        windowsHide: true,
        maxBuffer: 10 * 1024 * 1024,
      }).trim();
      const parsed = raw ? JSON.parse(raw) : [];
      const list = Array.isArray(parsed) ? parsed : [parsed];
      for (const p of list) {
        entries.push({ pid: Number(p.ProcessId), name: String(p.Name || ''), cmd: String(p.CommandLine || '') });
      }
      return entries;
    }

    const raw = execFileSync('ps', ['-axo', 'pid=,command='], {
      encoding: 'utf8',
      maxBuffer: 10 * 1024 * 1024,
    });
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const spaceIdx = trimmed.indexOf(' ');
      if (spaceIdx === -1) continue;
      const pid = Number.parseInt(trimmed.slice(0, spaceIdx), 10);
      const cmd = trimmed.slice(spaceIdx + 1);
      if (Number.isInteger(pid) && pid > 0) {
        entries.push({ pid, name: cmd.split(' ')[0] || '', cmd });
      }
    }
  } catch {
    // Non-fatal in restricted sandboxes.
  }
  return entries;
}

export function extractUnportedChromePids(procs, platform = process.platform) {
  const out = [];
  for (const p of procs) {
    const cmd = String(p.cmd || '').toLowerCase();
    const isChrome = platform === 'win32'
      ? path.basename(String(p.name || '')).toLowerCase() === 'chrome.exe'
      : (
          cmd.includes('google chrome.app/contents/macos/google chrome') ||
          cmd.includes('/opt/google/chrome/chrome') ||
          /\b(google-chrome|chromium)(-stable|-browser)?\b/.test(cmd)
        );
    if (isChrome && !cmd.includes('--type=') && !cmd.includes('--remote-debugging-port=')) {
      out.push(p.pid);
    }
  }
  return out;
}

async function inspectProxyController(controllerCfg) {
  if (!controllerCfg?.url) return null;
  const headers = {};
  if (controllerCfg.secretEnv) {
    const secret = process.env[controllerCfg.secretEnv];
    if (secret) headers.Authorization = `Bearer ${secret}`;
  }
  try {
    const res = await fetch(`${controllerCfg.url}/configs`, {
      headers,
      signal: AbortSignal.timeout(1200),
    });
    if (!res.ok) {
      return { url: controllerCfg.url, reachable: false, error: `HTTP ${res.status}` };
    }
    const data = await res.json();
    const mode = data?.mode ? String(data.mode).toLowerCase() : null;
    const domesticSafe = mode === null ? null : mode !== 'global';
    return {
      url: controllerCfg.url,
      reachable: true,
      mode,
      tun_enabled: typeof data?.tun?.enable === 'boolean' ? data.tun.enable : null,
      domestic_safe: domesticSafe,
      ...(mode === 'global'
        ? { warning: 'Proxy controller is in GLOBAL mode. Switch to RULE mode before using domestic logged-in profiles.' }
        : {}),
    };
  } catch (err) {
    return { url: controllerCfg.url, reachable: false, error: err?.message || String(err) };
  }
}

function findStaleLocks(batchLockDirs, procs) {
  const stale = [];
  for (const root of batchLockDirs || []) {
    if (!fs.existsSync(root)) continue;
    let items = [];
    try {
      items = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of items) {
      if (!entry.isDirectory()) continue;
      const profilePath = path.join(root, entry.name);
      const lowerPath = profilePath.toLowerCase();
      const inUse = procs.some((p) => p.cmd.toLowerCase().includes(lowerPath));
      if (inUse) continue;
      for (const lockName of LOCK_FILENAMES) {
        const lockPath = path.join(profilePath, lockName);
        try {
          fs.lstatSync(lockPath);
          stale.push({ profileDir: profilePath, path: lockPath });
        } catch {
          // lock absent
        }
      }
    }
  }
  return stale;
}

async function checkLocalServices(config, portsOverride = null) {
  const known = new Map(config.doctor.localServices.map((s) => [s.port, s]));
  const targets = portsOverride && portsOverride.length > 0
    ? portsOverride.map((port) => known.get(port) || { name: `port-${port}`, host: '127.0.0.1', port })
    : config.doctor.localServices;

  return await Promise.all(
    targets.map(async (svc) => {
      const probe = await checkTcp(svc.host || '127.0.0.1', svc.port, 900);
      return {
        name: svc.name,
        host: svc.host || '127.0.0.1',
        port: svc.port,
        reachable: probe.reachable,
        latency_ms: probe.latency_ms,
        ...(probe.error ? { error: probe.error } : {}),
      };
    })
  );
}

async function cmdStatus(config) {
  const procs = scanBrowserProcesses();
  const [proxyConn, proxyController, localServices, accounts] = await Promise.all([
    config.doctor.proxy ? checkTcp(config.doctor.proxy.host, config.doctor.proxy.port, 1200) : Promise.resolve(null),
    inspectProxyController(config.doctor.proxyController),
    checkLocalServices(config),
    Promise.all(config.accounts.map(inspectChromeAccount)),
  ]);
  const staleLocks = findStaleLocks(config.doctor.batchLockDirs, procs);

  return {
    platform: process.platform,
    config_path: config.sourcePath,
    proxy: proxyConn || proxyController ? { ...(proxyConn || {}), ...(proxyController ? { controller: proxyController } : {}) } : null,
    solver: solverStatus(config),
    local_services: localServices,
    chrome_accounts: accounts,
    unported_chrome_pids: extractUnportedChromePids(procs),
    stale_batch_locks: staleLocks,
  };
}

const GENERIC_ORPHAN_TERMS = new Set([
  'chrome', 'chrome.exe', 'chromium', 'chromium-browser', 'google chrome', 'google-chrome',
  'firefox', 'firefox.exe', 'msedge', 'msedge.exe', 'brave', 'brave.exe',
  'browser', 'worker', 'profile', 'default', 'agent', 'node', 'node.exe',
]);
const MIN_ORPHAN_MATCH_LEN = 6;

function normalizeSlash(str) {
  return String(str || '').replace(/\\/g, '/').toLowerCase();
}

export function validateOrphanMatchPatterns(patterns) {
  const accepted = [];
  const rejected = [];
  for (const raw of patterns || []) {
    const p = String(raw || '').trim();
    const lower = p.toLowerCase();
    if (!p) continue;
    if (GENERIC_ORPHAN_TERMS.has(lower)) {
      rejected.push({ pattern: p, reason: 'too_generic_browser_term' });
      continue;
    }
    if (p.length < MIN_ORPHAN_MATCH_LEN) {
      rejected.push({ pattern: p, reason: `shorter_than_${MIN_ORPHAN_MATCH_LEN}_chars` });
      continue;
    }
    accepted.push(normalizeSlash(p));
  }
  return { accepted, rejected };
}

function isProtectedAccountProcess(p, config) {
  const normCmd = normalizeSlash(p.cmd);
  for (const acc of config?.accounts || []) {
    if (acc.profileDir) {
      const normDir = normalizeSlash(acc.profileDir).replace(/\/+$/, '');
      if (normDir && normCmd.includes(normDir)) return true;
    }
    if (Number.isInteger(acc.port) && acc.port > 0) {
      const re = new RegExp(`(?:^|\\s|")--remote-debugging-port=${acc.port}(?:\\s|$|")`);
      if (re.test(normCmd)) return true;
    }
  }
  return false;
}

function isBrowserProcess(p, platform = process.platform) {
  const name = String(p.name || '').toLowerCase();
  const cmd = String(p.cmd || '').toLowerCase();
  if (platform === 'win32') {
    return ['chrome.exe', 'firefox.exe', 'msedge.exe', 'brave.exe'].includes(path.basename(name));
  }
  return /google chrome\.app|\/opt\/google\/chrome\/chrome|chromium|google-chrome|firefox/.test(cmd);
}

/**
 * Browser processes whose command line references a configured batch lock root (or a
 * validated doctor.orphanMatch substring). Active configured config.accounts[] profiles
 * and generic/short patterns are always excluded to prevent killing logged-in browsers.
 */
export function findBatchOrphanPids(procs, config, platform = process.platform, { includeProtectedMeta = false } = {}) {
  const roots = (config.doctor.batchLockDirs || [])
    .map((d) => normalizeSlash(d).replace(/\/+$/, ''))
    .filter((d) => d.length >= MIN_ORPHAN_MATCH_LEN);
  const { accepted: extra, rejected } = validateOrphanMatchPatterns(config.doctor.orphanMatch || []);
  const out = [];
  const skippedProtected = [];
  for (const p of procs) {
    if (!Number.isInteger(p.pid) || p.pid <= 1 || p.pid === process.pid) continue;
    if (!isBrowserProcess(p, platform)) continue;
    const normCmd = normalizeSlash(p.cmd);
    const matched = roots.some((r) => normCmd.includes(r)) || extra.some((e) => normCmd.includes(e));
    if (!matched) continue;
    if (isProtectedAccountProcess(p, config)) {
      skippedProtected.push(p.pid);
      continue;
    }
    out.push(p);
  }
  if (includeProtectedMeta) {
    return { orphans: out, skippedProtectedPids: skippedProtected, rejectedPatterns: rejected };
  }
  return out;
}

async function killPid(pid, platform = process.platform) {
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) {
    throw new Error(`Refusing to terminate unsafe PID: ${pid}`);
  }
  if (platform === 'win32') {
    execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
      stdio: 'pipe',
      windowsHide: true,
    });
    return;
  }
  process.kill(pid, 'SIGTERM');
  await sleep(300);
  try {
    process.kill(pid, 0);
    process.kill(pid, 'SIGKILL');
  } catch {
    // Exited cleanly on SIGTERM.
  }
}

async function cmdFindTab(config, keyword) {
  const query = String(keyword || '').trim().toLowerCase();
  if (!query) throw new Error('Usage: find-tab <keyword>');
  const accounts = await Promise.all(config.accounts.map(inspectChromeAccount));
  const matches = [];
  for (const acc of accounts) {
    if (!acc.running) continue;
    for (const page of acc.pages) {
      if (page.title.toLowerCase().includes(query) || page.url.toLowerCase().includes(query)) {
        matches.push({ account: acc.account, label: acc.label, port: acc.port, index: page.index, id: page.id, title: page.title, url: page.url });
      }
    }
  }
  return { keyword, match_count: matches.length, matches };
}

async function cmdHeal(config, { dryRun = false, killBatchOrphans = false } = {}) {
  let procs = scanBrowserProcesses();
  const scanMeta = killBatchOrphans
    ? findBatchOrphanPids(procs, config, process.platform, { includeProtectedMeta: true })
    : { orphans: [], skippedProtectedPids: [], rejectedPatterns: validateOrphanMatchPatterns(config.doctor.orphanMatch || []).rejected };
  const orphanProcs = scanMeta.orphans;
  const killedPids = [];
  const killErrors = [];

  if (killBatchOrphans && !dryRun && orphanProcs.length > 0) {
    for (const p of orphanProcs) {
      try {
        await killPid(p.pid);
        killedPids.push(p.pid);
      } catch (err) {
        try {
          process.kill(p.pid, 0);
          killErrors.push({ pid: p.pid, error: err?.message || String(err) });
        } catch {
          // Process already exited alongside its tree parent.
          killedPids.push(p.pid);
        }
      }
    }
    await sleep(300);
    procs = scanBrowserProcesses();
  }

  const stale = findStaleLocks(config.doctor.batchLockDirs, procs);
  const removed = [];
  const errors = [];

  if (!dryRun) {
    for (const lock of stale) {
      try {
        fs.rmSync(lock.path, { force: true });
        removed.push(lock);
      } catch (err) {
        errors.push({ ...lock, error: err?.message || String(err) });
      }
    }
  }
  return {
    ok: errors.length === 0 && killErrors.length === 0,
    dry_run: dryRun,
    kill_batch_orphans: killBatchOrphans,
    orphan_pids: orphanProcs.map((p) => p.pid),
    skipped_protected_pids: scanMeta.skippedProtectedPids,
    rejected_orphan_match: scanMeta.rejectedPatterns,
    killed_pids: killedPids,
    kill_errors: killErrors,
    configured_batch_lock_dirs: config.doctor.batchLockDirs,
    configured_orphan_match: config.doctor.orphanMatch,
    stale_found: stale.length,
    stale_locks: stale,
    removed_locks: removed,
    errors,
  };
}

async function cmdSolver(config, wantBalance = false) {
  const status = solverStatus(config);
  if (wantBalance) {
    const solver = resolveSolverOptions(createSolverCliState(), config);
    if (!solver.yunma.client) {
      status.yunma.balance = { ok: false, error: 'No yunma token configured' };
    } else {
      try {
        const score = await solver.yunma.client.score();
        status.yunma.balance = score;
      } catch (err) {
        status.yunma.balance = { ok: false, error: err?.message || String(err) };
      }
    }
  }
  return status;
}

function printHelp() {
  console.log(`chrome-fleet-pro doctor — Self-healing health check & cross-profile tab finder

Usage:
  node scripts/doctor.mjs status [--config <path>]
  node scripts/doctor.mjs solver [--balance] [--config <path>]
  node scripts/doctor.mjs find-tab <keyword> [--config <path>]
  node scripts/doctor.mjs check-ports <port1> [port2 ...] [--config <path>]
  node scripts/doctor.mjs heal [--dry-run] [--kill-batch-orphans] [--config <path>]

heal --kill-batch-orphans force-kills browser processes whose command line references a
configured doctor.batchLockDirs root or any doctor.orphanMatch substring, then cleans locks.
solver --balance calls the 云码 balance endpoint (token is never printed; only masked tail).
`);
}

async function main() {
  const { configPath, args } = extractConfigFlag(process.argv.slice(2));
  const [cmd = 'status', ...rest] = args;
  if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
    printHelp();
    return;
  }

  const config = loadConfig({ configPath });

  if (cmd === 'status') {
    console.log(JSON.stringify(await cmdStatus(config), null, 2));
    return;
  }
  if (cmd === 'solver') {
    console.log(JSON.stringify(await cmdSolver(config, rest.includes('--balance')), null, 2));
    return;
  }
  if (cmd === 'find-tab') {
    console.log(JSON.stringify(await cmdFindTab(config, rest.join(' ')), null, 2));
    return;
  }
  if (cmd === 'check-ports') {
    const ports = rest.map((s) => Number.parseInt(s, 10)).filter((n) => Number.isInteger(n) && n > 0 && n <= 65535);
    console.log(JSON.stringify(await checkLocalServices(config, ports), null, 2));
    return;
  }
  if (cmd === 'heal') {
    console.log(JSON.stringify(await cmdHeal(config, {
      dryRun: rest.includes('--dry-run'),
      killBatchOrphans: rest.includes('--kill-batch-orphans'),
    }), null, 2));
    return;
  }
  throw new Error(`Unknown command "${cmd}". Expected: status | solver [--balance] | find-tab <keyword> | check-ports [port...] | heal [--dry-run] [--kill-batch-orphans]`);
}

const isDirectRun = process.argv[1] && path.basename(process.argv[1]) === 'doctor.mjs';
if (isDirectRun) {
  main().catch((err) => {
    console.error(err?.stack || String(err));
    process.exit(1);
  });
}
