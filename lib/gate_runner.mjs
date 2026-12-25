/**
 * chrome-fleet-pro — page gate pipeline shared by batch_fetch.mjs and solve.mjs.
 *
 * Order: probe -> Cloudflare 5s-shield/Turnstile -> reCAPTCHA funnel -> explicit captcha lane.
 * `--challenge stop|continue` never solves (caller marks pending_human). Without a Yunma token the
 * Cloudflare helper still runs (it needs no token); captcha/recaptcha steps are skipped.
 */
import { probePage, solveCaptcha, solveRecaptcha } from './captcha.mjs';
import { handleCloudflareChallenge, isCloudflareGate } from './cloudflare.mjs';
import { sleep } from './platform.mjs';

function probeSummary(probe) {
  return {
    markers: probe?.markers || [],
    title: probe?.title || '',
  };
}

export async function runGatePipeline(cdp, solver, { waitMs = 0, log = () => {} } = {}) {
  const out = {
    challenge: null,
    gate: null,
    blocked: false,
    probe: null,
  };
  let probe = await probePage(cdp);
  out.probe = probe;
  out.challenge = probeSummary(probe);
  out.gate = probe.gate || null;
  out.blocked = Boolean(probe.blocked);

  const canSolve = solver.challenge === 'auto';
  const yunma = solver.yunma?.client || null;
  let captchaSolved = false;

  if (out.blocked && canSolve) {
    if (solver.cfBypass && isCloudflareGate(probe)) {
      log('cloudflare challenge detected -> cf-bypass');
      try {
        out.cf_bypass = await handleCloudflareChallenge(cdp, {
          timeoutMs: solver.cfTimeoutMs,
          checkIntervalMs: solver.cfCheckIntervalMs,
          humanize: solver.humanize,
        });
      } catch (err) {
        out.cf_bypass = { passed: false, error: String(err?.message || err) };
      }
      probe = await probePage(cdp).catch(() => probe);
      out.probe = probe;
      out.challenge = probeSummary(probe);
      out.gate = probe.gate || null;
      out.blocked = Boolean(probe.blocked);
    }

    if (out.blocked && yunma && solver.recaptcha.enabled && (probe.sitekeys || []).length > 0) {
      log('recaptcha detected -> yunma funnel');
      try {
        out.recaptcha = await solveRecaptcha(cdp, yunma, solver.recaptcha, probe.sitekeys[0]);
      } catch (err) {
        out.recaptcha = { ok: false, error: String(err?.message || err) };
      }
      await sleep(Math.max(waitMs, 1000));
      probe = await probePage(cdp).catch(() => probe);
      out.probe = probe;
      out.challenge = probeSummary(probe);
      out.gate = probe.gate || null;
      out.blocked = Boolean(probe.blocked);
    }

    if (out.blocked && yunma && solver.captcha.selector) {
      log('captcha gate detected -> yunma image lane');
      try {
        out.captcha = await solveCaptcha(cdp, yunma, solver.captcha);
        captchaSolved = true;
      } catch (err) {
        out.captcha = { ok: false, error: String(err?.message || err) };
      }
      await sleep(Math.max(waitMs, 300));
      probe = await probePage(cdp).catch(() => probe);
      out.probe = probe;
      out.challenge = probeSummary(probe);
      out.gate = probe.gate || null;
      out.blocked = Boolean(probe.blocked);
    }
  }

  // Explicit reCAPTCHA lane: also runs for invisible widgets that expose a sitekey but no visible gate.
  if (!out.recaptcha && canSolve && yunma && solver.recaptcha.enabled && (probe.sitekeys || []).length > 0) {
    log('recaptcha sitekey detected -> yunma funnel');
    try {
      out.recaptcha = await solveRecaptcha(cdp, yunma, solver.recaptcha, probe.sitekeys[0]);
    } catch (err) {
      out.recaptcha = { ok: false, error: String(err?.message || err) };
    }
    await sleep(Math.max(waitMs, 1000));
    probe = await probePage(cdp).catch(() => probe);
    out.probe = probe;
    out.challenge = probeSummary(probe);
    out.gate = probe.gate || null;
    out.blocked = Boolean(probe.blocked);
  }

  // Explicit selector lane also runs on pages that did not look "blocked" by markers alone.
  if (!captchaSolved && canSolve && yunma && solver.captcha.selector && !out.captcha) {
    log('running configured captcha selector');
    try {
      out.captcha = await solveCaptcha(cdp, yunma, solver.captcha);
    } catch (err) {
      out.captcha = { ok: false, error: String(err?.message || err) };
    }
    await sleep(Math.max(waitMs, 300));
    probe = await probePage(cdp).catch(() => probe);
    out.probe = probe;
    out.challenge = probeSummary(probe);
    out.gate = probe.gate || null;
    out.blocked = Boolean(probe.blocked);
  }

  return out;
}
