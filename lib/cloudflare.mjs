/**
 * chrome-fleet-pro — CDP-side Cloudflare 5-second shield / Turnstile handler.
 *
 * Strategy (no external runtime):
 *   1. Poll the page probe until Cloudflare markers disappear (5s shields usually pass by themselves).
 *   2. While waiting, locate the Cloudflare Turnstile iframe (including shadow roots) and human-click
 *      its checkbox with CDP Input events.
 *   3. Give up cleanly after timeoutMs; callers record the result and fall back to pending_human.
 */
import { evalValue, humanClickAt, probePage } from './captcha.mjs';
import { sleep } from './platform.mjs';

export const CF_MARKERS = [
  'cloudflare_turnstile',
  'cf_challenge_running',
  'cf_challenge_running_alt',
  'challenge_title_short_body',
];

export function isCloudflareBlocked(probe) {
  const markers = probe?.markers || [];
  return CF_MARKERS.some((m) => markers.includes(m));
}

export function isCloudflareGate(probe) {
  return isCloudflareBlocked(probe) || probe?.gate === 'cf_challenge_page' || probe?.gate === 'cloudflare_turnstile';
}

export const FIND_CF_FRAME_JS = `(() => {
  const sel = 'iframe[src*="challenges.cloudflare.com"], iframe[title*="challenge" i], #challenge-stage iframe, .cf-turnstile iframe';
  const pick = (root) => { try { return root.querySelector(sel); } catch (e) { return null; } };
  let el = pick(document);
  if (!el) {
    const walk = (root) => {
      let nodes = [];
      try { nodes = Array.from(root.querySelectorAll('*')); } catch (e) {}
      for (const n of nodes) {
        if (n.shadowRoot) {
          const f = pick(n.shadowRoot) || walk(n.shadowRoot);
          if (f) return f;
        }
      }
      return null;
    };
    el = walk(document);
  }
  if (!el) return { found: false };
  try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (e) {}
  const r = el.getBoundingClientRect();
  return {
    found: true,
    left: r.left,
    top: r.top,
    width: r.width,
    height: r.height,
    src: el.getAttribute('src') || '',
  };
})()`;

const round2 = (n) => Math.round(n * 100) / 100;

/** Try to click the Turnstile checkbox inside the CF iframe. Returns true when a click was issued. */
async function clickTurnstileFrame(cdp, humanize) {
  const frame = await evalValue(cdp, FIND_CF_FRAME_JS, { awaitPromise: false, timeoutMs: 5000 });
  if (!frame?.found || !(frame.width >= 20) || !(frame.height >= 20)) return false;
  // Turnstile checkbox sits near the left edge, vertically centered.
  const x = frame.left + Math.min(30, frame.width * 0.25);
  const y = frame.top + frame.height / 2;
  if (x < 0 || y < 0) return false;
  await humanClickAt(cdp, x, y, { humanize });
  return true;
}

/**
 * Wait for / assist a Cloudflare challenge.
 * @returns {Promise<{passed:boolean, seconds:number, clicked:number, attempts:number, reason?:string}>}
 */
export async function handleCloudflareChallenge(cdp, {
  timeoutMs = 30000,
  checkIntervalMs = 2000,
  humanize = true,
} = {}) {
  const started = Date.now();
  const deadline = started + Math.max(1000, Number(timeoutMs) || 30000);
  const interval = Math.max(250, Number(checkIntervalMs) || 2000);
  let clicked = 0;
  let attempts = 0;
  let lastProbe = null;

  while (true) {
    attempts++;
    lastProbe = await probePage(cdp, 4000).catch(() => lastProbe);
    if (lastProbe && !isCloudflareBlocked(lastProbe)) {
      return { passed: true, seconds: round2((Date.now() - started) / 1000), clicked, attempts };
    }
    try {
      if (await clickTurnstileFrame(cdp, humanize)) clicked++;
    } catch {
      // Frame may disappear between probe and click.
    }
    if (Date.now() >= deadline) break;
    await sleep(interval);
  }

  lastProbe = await probePage(cdp, 4000).catch(() => lastProbe);
  const passed = Boolean(lastProbe && !isCloudflareBlocked(lastProbe));
  return {
    passed,
    seconds: round2((Date.now() - started) / 1000),
    clicked,
    attempts,
    ...(passed ? {} : { reason: 'timeout' }),
  };
}
