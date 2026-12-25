#!/usr/bin/env node
/**
 * chrome-fleet-pro solve.mjs — single-page gate solver CLI on any configured Chrome profile.
 *
 * Handles Cloudflare 5-second shields / Turnstile (no token needed) and 云码 (jfbym.com)
 * captcha / reCAPTCHA lanes (bring your own token; nothing personal is stored in the repo).
 */
import fs from 'node:fs';
import path from 'node:path';
import { openCdpSession } from '../lib/cdp.mjs';
import { extractConfigFlag, loadConfig, resolveAccount } from '../lib/config.mjs';
import { ensurePermissionsBaseline } from '../lib/permissions.mjs';
import { ensureAccountRunning, fetchJson, isEndpointAlive, sleep } from '../lib/platform.mjs';
import { clickElement, exportSession, probePage, scrollPage } from '../lib/captcha.mjs';
import { runGatePipeline } from '../lib/gate_runner.mjs';
import {
  SOLVER_FLAGS_HELP,
  consumeSolverFlag,
  createSolverCliState,
  resolveSolverOptions,
} from '../lib/solver_options.mjs';
import { YUNMA_TYPES } from '../lib/yunma.mjs';

function printHelp() {
  console.log(`chrome-fleet-pro solve — single-page Cloudflare / captcha solver via CDP

Usage:
  node scripts/solve.mjs --account <key> --url <url> [options]
  node scripts/solve.mjs --port <port> --url <url> [options]
  node scripts/solve.mjs --yunma-types
  node scripts/solve.mjs --yunma-balance [--yunma-token <token>]

Target & timing:
  --account <key>          Configured profile key (default: config.defaultAccount)
  --port <port>            Attach directly to an already-running CDP port
  --config <path>          Optional path to accounts.json
  --url <url>              Target URL (required unless using --yunma-* info flags)
  --wait <ms>              Extra settle wait after load (default: 600)
  --timeout <ms>           Navigation timeout (default: 25000)
  --keep-tabs              Keep the opened tab alive after finishing
  --no-auto-perms          Skip automatic full permission baseline on first boot

${SOLVER_FLAGS_HELP}

Post-solve actions & extraction:
  --click <css>            Click an element after gates settle (repeatable)
  --after-click-wait <sec> Wait after --click actions (default: 0.5)
  --scroll <spec>          top|bottom|half|<px> scroll before extraction
  --selector <css>         Extract innerText of matching element
  --js <expr>              Evaluate JS expression and store return value
  --screenshot <file>      Save a PNG screenshot
  --export-session <file>  Save cookies + localStorage JSON
  --json-out <file>        Also write the final JSON result to a file
  --quiet                  Suppress progress logs on stderr

Exit codes:
  0  page ok (gates solved or none)
  1  fatal configuration/runtime error
  2  challenge remains with --challenge stop
  3  pending_human / unsolved gate
`);
}

function parseArgs(argv) {
  const opts = {
    account: null,
    port: null,
    url: null,
    waitMs: 600,
    timeoutMs: 25000,
    keepTabs: false,
    noAutoPerms: false,
    clicks: [],
    afterClickWaitMs: 500,
    scrollSpec: null,
    selector: null,
    jsExpr: null,
    screenshot: null,
    exportSessionPath: null,
    jsonOut: null,
    quiet: false,
    solver: createSolverCliState(),
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${a}`);
      return argv[++i];
    };
    if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--account') opts.account = next();
    else if (a === '--port') opts.port = Number.parseInt(next(), 10);
    else if (a === '--url') opts.url = next();
    else if (a === '--wait') opts.waitMs = Math.max(0, Number.parseInt(next(), 10) || 0);
    else if (a === '--timeout') opts.timeoutMs = Math.max(2000, Number.parseInt(next(), 10) || 25000);
    else if (a === '--keep-tabs') opts.keepTabs = true;
    else if (a === '--no-auto-perms') opts.noAutoPerms = true;
    else if (a === '--click') opts.clicks.push(next());
    else if (a === '--after-click-wait') opts.afterClickWaitMs = Math.max(0, Math.round(Number(next()) * 1000) || 0);
    else if (a === '--scroll') opts.scrollSpec = next();
    else if (a === '--selector') opts.selector = next();
    else if (a === '--js') opts.jsExpr = next();
    else if (a === '--screenshot') opts.screenshot = path.resolve(next());
    else if (a === '--export-session') opts.exportSessionPath = path.resolve(next());
    else if (a === '--json-out') opts.jsonOut = path.resolve(next());
    else if (a === '--quiet') opts.quiet = true;
    else if (consumeSolverFlag(a, next, opts.solver)) {}
    else if (!a.startsWith('--') && !opts.url) opts.url = a;
    else throw new Error(`Unknown option: ${a}`);
  }
  return opts;
}

async function openBlankTarget(port) {
  const endpoint = `http://127.0.0.1:${port}/json/new?about:blank`;
  try {
    return await fetchJson(endpoint, { method: 'PUT' }, 4000);
  } catch {
    return await fetchJson(endpoint, { method: 'GET' }, 4000);
  }
}

async function closeTarget(port, id) {
  try {
    await fetch(`http://127.0.0.1:${port}/json/close/${encodeURIComponent(id)}`, {
      signal: AbortSignal.timeout(2500),
    });
  } catch {
    // ignore
  }
}

async function main() {
  const { configPath, args } = extractConfigFlag(process.argv.slice(2));
  const opts = parseArgs(args);
  if (opts.help) {
    printHelp();
    return;
  }

  let config = null;
  try {
    config = loadConfig({ configPath });
  } catch (err) {
    const infoOnly = opts.solver.yunmaTypes || opts.solver.yunmaBalance || Boolean(opts.solver.yunmaRefund);
    if (!opts.port && !infoOnly) throw err;
  }
  const solver = resolveSolverOptions(opts.solver, config);

  if (opts.solver.yunmaTypes) {
    console.log(JSON.stringify({ types: YUNMA_TYPES }, null, 2));
    return;
  }
  if (opts.solver.yunmaBalance || opts.solver.yunmaRefund) {
    if (!solver.yunma.client) {
      throw new Error('No yunma token found. Pass --yunma-token, set YUNMA_TOKEN, or configure solver.yunma.token.');
    }
    if (opts.solver.yunmaBalance) {
      const score = await solver.yunma.client.score();
      console.log(JSON.stringify({
        ...score,
        token_mask: solver.yunma.tokenMask,
        token_source: solver.yunma.tokenSource,
      }, null, 2));
      return;
    }
    const refund = await solver.yunma.client.refund(opts.solver.yunmaRefund);
    console.log(JSON.stringify(refund, null, 2));
    return;
  }

  if (!opts.url) throw new Error('Provide --url <url> (or use --yunma-types / --yunma-balance).');

  let port = opts.port;
  let accountLabel = port ? `port-${port}` : null;
  if (!port) {
    if (!config) config = loadConfig({ configPath });
    const account = resolveAccount(config, opts.account || config.defaultAccount);
    port = account.port;
    accountLabel = account.key;
    await ensureAccountRunning(account, { configuredBinary: config.chromeBinary });
    if (!opts.noAutoPerms) await ensurePermissionsBaseline(account, config);
  } else {
    const alive = await isEndpointAlive(port);
    if (!alive) throw new Error(`No CDP endpoint listening on 127.0.0.1:${port}`);
  }

  const tab = await openBlankTarget(port);
  if (!tab?.id || !tab?.webSocketDebuggerUrl) {
    throw new Error(`Failed to open tab on 127.0.0.1:${port}`);
  }

  let cdp = null;
  const startedAt = new Date().toISOString();
  try {
    cdp = await openCdpSession(tab.webSocketDebuggerUrl, 6000);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');

    let loadResolve;
    const loadPromise = new Promise((resolve) => { loadResolve = resolve; });
    cdp.on('Page.loadEventFired', () => loadResolve(true));

    const nav = await cdp.send('Page.navigate', { url: opts.url }, opts.timeoutMs);
    if (nav?.errorText) throw new Error(`Navigation error: ${nav.errorText}`);
    await Promise.race([loadPromise, sleep(opts.timeoutMs)]);
    if (opts.waitMs > 0) await sleep(opts.waitMs);

    const gateResult = await runGatePipeline(cdp, solver, {
      waitMs: opts.waitMs,
      log: (m) => { if (!opts.quiet) process.stderr.write(`[solve] ${m}\n`); },
    });
    const pageInfo = gateResult.probe || { url: opts.url, title: '', gate: null };
    const solverExtras = {
      ...(gateResult.challenge ? { challenge: gateResult.challenge } : {}),
      ...(gateResult.cf_bypass ? { cf_bypass: gateResult.cf_bypass } : {}),
      ...(gateResult.captcha ? { captcha: gateResult.captcha } : {}),
      ...(gateResult.recaptcha ? { recaptcha: gateResult.recaptcha } : {}),
    };

    const emit = (result) => {
      const text = JSON.stringify(result, null, 2);
      if (opts.jsonOut) {
        fs.mkdirSync(path.dirname(opts.jsonOut), { recursive: true });
        fs.writeFileSync(opts.jsonOut, text, 'utf8');
      }
      console.log(text);
      return result;
    };

    if (gateResult.blocked) {
      emit({
        ok: false,
        status: 'pending_human',
        gate: gateResult.gate || pageInfo.gate || null,
        account: accountLabel,
        port,
        input_url: opts.url,
        url: pageInfo.url,
        title: pageInfo.title,
        started_at: startedAt,
        finished_at: new Date().toISOString(),
        ...solverExtras,
      });
      process.exitCode = solver.challenge === 'stop' ? 2 : 3;
      return;
    }

    if (opts.clicks.length > 0) {
      const clickResults = [];
      for (const sel of opts.clicks) {
        clickResults.push(await clickElement(cdp, sel, { humanize: solver.humanize }));
      }
      if (opts.afterClickWaitMs > 0) await sleep(opts.afterClickWaitMs);
      if (!opts.quiet) process.stderr.write(`[solve] clicked ${clickResults.filter((c) => c.clicked).length}/${clickResults.length}\n`);
    }
    if (opts.scrollSpec) await scrollPage(cdp, opts.scrollSpec);

    let extractedText = null;
    if (opts.selector) {
      const selJson = JSON.stringify(opts.selector);
      const ex = await cdp.send('Runtime.evaluate', {
        expression: `document.querySelector(${selJson})?.innerText ?? null`,
        returnByValue: true,
      });
      extractedText = ex?.result?.value ?? null;
    }

    let jsResult = null;
    if (opts.jsExpr) {
      const ev = await cdp.send('Runtime.evaluate', {
        expression: opts.jsExpr,
        awaitPromise: true,
        returnByValue: true,
      });
      if (ev?.exceptionDetails) throw new Error(`JS eval error: ${ev.exceptionDetails.text || 'exception'}`);
      jsResult = ev?.result?.value ?? null;
    }

    let screenshotFile = null;
    if (opts.screenshot) {
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' }, 15000);
      if (shot?.data) {
        fs.mkdirSync(path.dirname(opts.screenshot), { recursive: true });
        fs.writeFileSync(opts.screenshot, Buffer.from(shot.data, 'base64'));
        screenshotFile = opts.screenshot;
      }
    }

    let sessionExport = null;
    if (opts.exportSessionPath) {
      sessionExport = await exportSession(cdp, opts.exportSessionPath, pageInfo.url);
    }

    const finalProbe = await probePage(cdp).catch(() => null);
    if (finalProbe?.blocked) {
      emit({
        ok: false,
        status: 'pending_human',
        gate: finalProbe.gate || null,
        account: accountLabel,
        port,
        input_url: opts.url,
        url: finalProbe.url || pageInfo.url,
        title: finalProbe.title || pageInfo.title,
        started_at: startedAt,
        finished_at: new Date().toISOString(),
        ...solverExtras,
        ...(finalProbe.markers?.length ? { challenge: { markers: finalProbe.markers, title: finalProbe.title || '' } } : {}),
      });
      process.exitCode = solver.challenge === 'stop' ? 2 : 3;
      return;
    }

    emit({
      ok: true,
      status: 'ok',
      account: accountLabel,
      port,
      input_url: opts.url,
      url: pageInfo.url,
      title: pageInfo.title,
      started_at: startedAt,
      finished_at: new Date().toISOString(),
      ...(opts.selector ? { selector_text: extractedText } : {}),
      ...(opts.jsExpr ? { js_result: jsResult } : {}),
      ...solverExtras,
      ...(screenshotFile ? { screenshot: screenshotFile } : {}),
      ...(sessionExport ? { session_export: sessionExport } : {}),
    });
  } finally {
    if (cdp) cdp.close();
    if (!opts.keepTabs) await closeTarget(port, tab.id);
  }
}

main().catch((err) => {
  console.error(err?.stack || String(err));
  process.exit(1);
});
