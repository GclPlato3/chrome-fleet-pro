/**
 * chrome-fleet-pro — CDP-side captcha / challenge helpers.
 *
 * Everything here is zero-dependency Node (>= 22) driving plain Chrome through CDP:
 *   - page gate probe (Cloudflare Turnstile / 5s shield, reCAPTCHA, hCaptcha, GeeTest)
 *   - element screenshots + humanized mouse drag / click / rotation / typing
 *   - 云码 (jfbym.com) captcha solve loop with verify + auto refund
 *   - reCAPTCHA token funnel + injection
 *   - small shared page actions (click element, scroll, session export)
 */
import fs from 'node:fs';
import path from 'node:path';
import { sleep } from './platform.mjs';
import {
  YUNMA_TYPES,
  captchaMode,
  parseAngle,
  parseCoordinates,
} from './yunma.mjs';

export const PROBE_JS = `(() => {
  const title = document.title || '';
  const url = window.location.href || '';
  const bodyText = (document.body?.innerText || '').trim();
  const titlePatterns = [
    /just a moment/i, /attention required/i, /verify you are human/i, /checking your browser/i,
    /请稍候/, /稍等片刻/, /正在进行安全验证/, /正在检查浏览器/,
    /un instant/i, /vérification/i, /einen moment/i, /überprüfung/i, /un momento/i, /verificando/i,
  ];
  const titleLooksChallenge = titlePatterns.some((re) => re.test(title));
  const isVisible = (el) => {
    try {
      const r = el.getBoundingClientRect();
      return r.width >= 20 && r.height >= 20;
    } catch (e) { return false; }
  };
  const markers = [];

  // Cloudflare
  const cfFrames = Array.from(document.querySelectorAll('iframe[src*="challenges.cloudflare.com"]'));
  const cfInput = document.querySelector('input[name="cf-turnstile-response"]');
  const cfWidget = cfFrames.length > 0 || Boolean(cfInput);
  const cfToken = cfInput && cfInput.value ? String(cfInput.value) : '';
  const cfSolved = cfToken.length > 10;
  const cfVisible = cfFrames.some(isVisible);
  if (cfWidget && !cfSolved && (cfVisible || titleLooksChallenge)) markers.push('cloudflare_turnstile');
  else if (cfWidget) markers.push('cloudflare_turnstile_widget');
  if (document.querySelector('#challenge-running, #challenge-stage, #challenge-form, #cf-challenge-running, #cf-wrapper, .cf-browser-verification')) {
    markers.push('cf_challenge_running');
  }
  if (titleLooksChallenge && bodyText.length < 2000) markers.push('challenge_title_short_body');
  if (document.querySelector('script[src*="recaptcha/api.js"]')) markers.push('recaptcha_api');

  // reCAPTCHA (visible widget or unsolved response only)
  const rcFrames = Array.from(document.querySelectorAll('iframe[src*="recaptcha/api2"], iframe[src*="recaptcha/enterprise"]'));
  const rcEls = Array.from(document.querySelectorAll('.g-recaptcha'));
  const rcTextarea = document.querySelector('textarea[name="g-recaptcha-response"], #g-recaptcha-response');
  const rcWidget = rcFrames.length > 0 || rcEls.length > 0 || Boolean(rcTextarea);
  const rcToken = rcTextarea && rcTextarea.value ? String(rcTextarea.value) : '';
  const rcSolved = rcToken.length > 20;
  const rcVisible = rcFrames.some(isVisible) || rcEls.some(isVisible);
  if (rcWidget && !rcSolved && rcVisible) markers.push('recaptcha');
  else if (rcWidget) markers.push('recaptcha_widget');

  // hCaptcha / GeeTest
  const hcFrames = Array.from(document.querySelectorAll('iframe[src*="hcaptcha.com"]'));
  const hcEls = Array.from(document.querySelectorAll('.h-captcha'));
  if (hcFrames.some(isVisible) || hcEls.some(isVisible)) markers.push('hcaptcha');
  if (document.querySelector('.geetest_holder, .geetest_panel, [class*="geetest"]')) markers.push('geetest');

  const has = (m) => markers.includes(m);
  let gate = null;
  if (has('cloudflare_turnstile')) gate = 'cloudflare_turnstile';
  else if (has('cf_challenge_running') || has('challenge_title_short_body')) gate = 'cf_challenge_page';
  else if (has('recaptcha')) gate = 'recaptcha';
  else if (has('hcaptcha')) gate = 'hcaptcha';
  else if (has('geetest')) gate = 'geetest';

  let tz = '';
  try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) {}
  const sitekeys = Array.from(document.querySelectorAll('[data-sitekey]'))
    .map((e) => e.getAttribute('data-sitekey'))
    .filter(Boolean);
  for (const f of rcFrames) {
    try {
      const k = new URL(f.src).searchParams.get('k');
      if (k && !sitekeys.includes(k)) sitekeys.push(k);
    } catch (e) {}
  }
  return {
    url,
    title,
    userAgent: navigator.userAgent || '',
    bodyLength: bodyText.length,
    markers,
    blocked: gate !== null,
    gate,
    timezone: tz,
    language: navigator.language || '',
    languages: navigator.languages || [],
    screen: [screen.width, screen.height, screen.devicePixelRatio],
    platform: navigator.platform || '',
    hardwareConcurrency: navigator.hardwareConcurrency || 0,
    sitekeys,
  };
})()`;

export async function evalValue(cdp, expression, { awaitPromise = true, timeoutMs = 15000 } = {}) {
  const res = await cdp.send('Runtime.evaluate', {
    expression,
    awaitPromise,
    returnByValue: true,
  }, timeoutMs);
  if (res?.exceptionDetails) {
    const detail = res.exceptionDetails;
    throw new Error(detail?.exception?.description || detail?.text || 'JS eval error');
  }
  return res?.result?.value ?? null;
}

export async function probePage(cdp, timeoutMs = 8000) {
  const value = await evalValue(cdp, PROBE_JS, { timeoutMs });
  return value || { url: '', title: '', markers: [], blocked: false, gate: null, sitekeys: [] };
}

export function classifyGate(probe) {
  return probe?.gate || null;
}

function scrollIntoView(cdp, selector) {
  const sel = JSON.stringify(selector);
  return evalValue(
    cdp,
    `(() => { const el = document.querySelector(${sel}); if (!el) return false; try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (e) {} return true; })()`,
    { awaitPromise: false, timeoutMs: 5000 },
  ).catch(() => false);
}

export async function elementRect(cdp, selector, { scroll = true } = {}) {
  if (scroll) {
    const found = await scrollIntoView(cdp, selector);
    if (!found) return { found: false };
    await sleep(80);
  }
  const sel = JSON.stringify(selector);
  const rect = await evalValue(
    cdp,
    `(() => {
      const el = document.querySelector(${sel});
      if (!el) return { found: false };
      const r = el.getBoundingClientRect();
      return {
        found: true,
        left: r.left, top: r.top,
        pageX: r.left + (window.scrollX || 0), pageY: r.top + (window.scrollY || 0),
        width: r.width, height: r.height,
        naturalWidth: el.naturalWidth || r.width,
        naturalHeight: el.naturalHeight || r.height,
        viewport: [window.innerWidth || document.documentElement.clientWidth || 0,
                   window.innerHeight || document.documentElement.clientHeight || 0],
      };
    })()`,
    { awaitPromise: false, timeoutMs: 5000 },
  );
  return rect || { found: false };
}

/** Screenshot a single element and return raw base64 PNG (or null when missing). */
export async function captureElementBase64(cdp, selector) {
  const rect = await elementRect(cdp, selector, { scroll: true });
  if (!rect?.found || !(rect.width > 0) || !(rect.height > 0)) return null;
  const clip = {
    x: Math.max(0, Math.floor(rect.pageX)),
    y: Math.max(0, Math.floor(rect.pageY)),
    width: Math.max(1, Math.ceil(rect.width)),
    height: Math.max(1, Math.ceil(rect.height)),
    scale: 1,
  };
  const shot = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    clip,
    captureBeyondViewport: true,
  }, 15000);
  return shot?.data || null;
}

function easeInOut(t) {
  return t < 0.5 ? 2 * t * t : 1 - ((-2 * t + 2) ** 2) / 2;
}

function mouse(cdp, type, x, y, extra = {}) {
  return cdp.send('Input.dispatchMouseEvent', { type, x, y, ...extra });
}

/** Move (optionally humanized) and click at a viewport coordinate. */
export async function humanClickAt(cdp, x, y, { humanize = true, clickCount = 1 } = {}) {
  if (!humanize) {
    await mouse(cdp, 'mouseMoved', x, y);
    await mouse(cdp, 'mousePressed', x, y, { button: 'left', buttons: 1, clickCount });
    await sleep(40);
    await mouse(cdp, 'mouseReleased', x, y, { button: 'left', buttons: 0, clickCount });
    return;
  }
  const sx = x + 18 + Math.random() * 14;
  const sy = y - 6 - Math.random() * 10;
  const cx = sx + (x - sx) * 0.35 + (Math.random() * 10 - 5);
  const cy = sy + (y - sy) * 0.35 - Math.random() * 8;
  const steps = 8;
  for (let i = 1; i <= steps; i++) {
    const t = easeInOut(i / steps);
    const px = (1 - t) * (1 - t) * sx + 2 * (1 - t) * t * cx + t * t * x;
    const py = (1 - t) * (1 - t) * sy + 2 * (1 - t) * t * cy + t * t * y;
    await mouse(cdp, 'mouseMoved', Number(px.toFixed(2)), Number(py.toFixed(2)), { buttons: 0 });
    await sleep(12 + Math.random() * 10);
  }
  await sleep(35 + Math.random() * 35);
  await mouse(cdp, 'mouseMoved', x, y);
  await mouse(cdp, 'mousePressed', x, y, { button: 'left', buttons: 1, clickCount });
  await sleep(45 + Math.random() * 30);
  await mouse(cdp, 'mouseReleased', x, y, { button: 'left', buttons: 0, clickCount });
}

/** Drag a slider handle by `distance` CSS pixels (with slight overshoot when humanized). */
export async function dragSlider(cdp, selector, distance, { humanize = true } = {}) {
  const rect = await elementRect(cdp, selector, { scroll: true });
  if (!rect?.found) return { ok: false, error: 'slider selector not found' };
  const startX = rect.left + rect.width / 2;
  const startY = rect.top + rect.height / 2;
  const maxX = Math.max(1, (rect.viewport?.[0] || 10000) - 1);
  const d = Number(distance) || 0;

  await mouse(cdp, 'mouseMoved', startX, startY);
  await sleep(30);
  await mouse(cdp, 'mousePressed', startX, startY, { button: 'left', buttons: 1, clickCount: 1 });
  await sleep(40);

  const fractions = humanize ? [0.3, 0.6, 0.85, 1.04, 1.0] : [1.0];
  let travelled = 0;
  for (const frac of fractions) {
    const target = d * frac;
    const from = travelled;
    const steps = humanize ? 6 : 1;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const cur = from + (target - from) * t;
      const x = Math.min(maxX, startX + cur);
      const y = startY + (humanize ? Math.sin(t * Math.PI) * 1.5 : 0);
      await mouse(cdp, 'mouseMoved', x, y, { buttons: 1 });
      await sleep(humanize ? 20 : 60);
    }
    travelled = target;
  }
  await mouse(cdp, 'mouseReleased', Math.min(maxX, startX + d), startY, { button: 'left', buttons: 0, clickCount: 1 });
  return {
    ok: true,
    distance: d,
    selector,
    from: [startX, startY],
    to: [Math.min(maxX, startX + d), startY],
  };
}

/** Click coordinates returned by a 301xx/88888 yunma answer, scaled from image pixels to CSS pixels. */
export async function clickPoints(cdp, selector, points, { humanize = true, clickWaitMs = 350 } = {}) {
  const rect = await elementRect(cdp, selector, { scroll: true });
  if (!rect?.found) {
    return { ok: false, error: 'captcha element not found for coordinate clicks', points: points.length };
  }
  const sx = (rect.width || 0) / (rect.naturalWidth || rect.width || 1) || 1;
  const sy = (rect.height || 0) / (rect.naturalHeight || rect.height || 1) || 1;
  const maxX = Math.max(1, Math.floor(rect.viewport?.[0] || 0) - 1);
  const maxY = Math.max(1, Math.floor(rect.viewport?.[1] || 0) - 1);
  const done = [];
  for (const [x, y] of points) {
    const tx = Math.max(1, Math.min(Math.round(rect.left + x * sx), maxX));
    const ty = Math.max(1, Math.min(Math.round(rect.top + y * sy), maxY));
    await humanClickAt(cdp, tx, ty, { humanize });
    done.push([tx, ty]);
    if (clickWaitMs > 0) await sleep(clickWaitMs);
  }
  return { ok: true, selector, points: done, scale: [sx, sy] };
}

/** Rotate an element in place (900011 rotation answers) and optionally drag an associated slider. */
export async function applyRotation(cdp, {
  selector,
  angle,
  sliderSelector = null,
  pxPerDegree = 1,
  humanize = true,
} = {}) {
  const out = { ok: false, angle, selector };
  if (selector) {
    const applied = await evalValue(
      cdp,
      `(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return { found: false };
        el.style.transformOrigin = 'center center';
        el.style.transition = 'transform 0.35s ease';
        el.style.transform = 'rotate(' + (${Number(angle) || 0}) + 'deg)';
        el.setAttribute('data-rotate-angle', String(${Number(angle) || 0}));
        try { el.dispatchEvent(new Event('input', { bubbles: true })); } catch (e) {}
        try { el.dispatchEvent(new Event('change', { bubbles: true })); } catch (e) {}
        try { el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })); } catch (e) {}
        return { found: true, angle: ${Number(angle) || 0}, transform: el.style.transform };
      })()`,
      { awaitPromise: false, timeoutMs: 5000 },
    ).catch(() => ({ found: false }));
    out.found = Boolean(applied?.found);
    out.transform = applied?.transform || null;
  }
  if (sliderSelector) {
    const distance = Number(angle) * Number(pxPerDegree || 1);
    out.slide = await dragSlider(cdp, sliderSelector, distance, { humanize });
    out.ok = Boolean(out.found) || Boolean(out.slide?.ok);
  } else {
    out.ok = Boolean(out.found);
  }
  return out;
}

export async function clickElement(cdp, selector, { humanize = true } = {}) {
  const rect = await elementRect(cdp, selector, { scroll: true });
  if (!rect?.found) return { selector, clicked: false, error: 'not found' };
  if (humanize) {
    await humanClickAt(cdp, rect.left + rect.width / 2, rect.top + rect.height / 2, { humanize: true });
  } else {
    const ok = await evalValue(
      cdp,
      `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true; })()`,
      { awaitPromise: false, timeoutMs: 5000 },
    );
    if (!ok) return { selector, clicked: false, error: 'not found' };
  }
  return { selector, clicked: true };
}

export async function typeIntoInput(cdp, selector, text, { humanize = true } = {}) {
  const rect = await elementRect(cdp, selector, { scroll: true });
  if (!rect?.found) return { ok: false, error: 'input selector not found' };
  if (humanize) {
    await humanClickAt(cdp, rect.left + rect.width / 2, rect.top + rect.height / 2, { humanize: true });
  }
  const focused = await evalValue(
    cdp,
    `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      el.focus();
      try { el.select(); } catch (e) {}
      return true;
    })()`,
    { awaitPromise: false, timeoutMs: 5000 },
  );
  if (!focused) return { ok: false, error: 'input selector not found' };
  await cdp.send('Input.insertText', { text: String(text) }, 10000);
  return { ok: true, selector };
}

export async function scrollPage(cdp, spec) {
  const s = String(spec ?? '').trim().toLowerCase();
  let code;
  if (s === 'top') code = 'window.scrollTo(0, 0);';
  else if (s === 'bottom') code = 'window.scrollTo(0, Math.max(document.body.scrollHeight, document.documentElement.scrollHeight));';
  else if (s === 'half') code = 'window.scrollTo(0, Math.round((window.innerHeight || 0) / 2));';
  else code = `window.scrollBy(0, ${Number.parseFloat(s) || 0});`;
  await evalValue(cdp, `(() => { ${code} return true; })()`, { awaitPromise: false, timeoutMs: 5000 });
  await sleep(150);
  return { spec: String(spec) };
}

/** Export cookies + localStorage of the current page as JSON (no cross-profile cookie copying implied). */
export async function exportSession(cdp, filePath, pageUrl = null) {
  let cookieRes = null;
  if (pageUrl) {
    cookieRes = await cdp.send('Network.getCookies', { urls: [pageUrl] }, 10000).catch(() => null);
  }
  if (!cookieRes) {
    cookieRes = await cdp.send('Network.getAllCookies', {}, 10000).catch(() => ({ cookies: [] }));
  }
  const cookies = (cookieRes?.cookies || []).map((c) => ({
    name: c.name,
    value: c.value,
    domain: c.domain,
    path: c.path,
    httpOnly: Boolean(c.httpOnly),
    secure: Boolean(c.secure),
    ...(c.sameSite ? { sameSite: c.sameSite } : {}),
    ...(c.session === false && c.expires ? { expiry: c.expires } : {}),
  }));
  const localStorage = await evalValue(
    cdp,
    `(() => {
      const o = {};
      try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); o[k] = localStorage.getItem(k); } } catch (e) {}
      return o;
    })()`,
    { awaitPromise: false, timeoutMs: 5000 },
  ).catch(() => ({}));
  const url = pageUrl || await evalValue(cdp, 'location.href', { awaitPromise: false, timeoutMs: 4000 }).catch(() => null);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify({
    url,
    saved_at: new Date().toISOString(),
    cookies,
    localStorage: localStorage || {},
  }, null, 2), 'utf8');
  return { path: filePath, cookies: cookies.length, localStorage_keys: Object.keys(localStorage || {}).length };
}

/** Inject a solved reCAPTCHA token into textareas and fire registered callbacks. */
export async function injectRecaptchaToken(cdp, token) {
  const t = JSON.stringify(String(token));
  const value = await evalValue(
    cdp,
    `(() => {
      const token = ${t};
      let injected = 0;
      document.querySelectorAll('textarea[name="g-recaptcha-response"], #g-recaptcha-response').forEach((e) => {
        e.value = token;
        injected += 1;
      });
      let callbacks = 0;
      try {
        const cfg = window.___grecaptcha_cfg;
        if (cfg && cfg.clients) {
          Object.values(cfg.clients).forEach((client) => {
            Object.values(client || {}).forEach((v) => {
              if (v && typeof v === 'object') {
                for (const key of Object.keys(v)) {
                  const cb = v[key];
                  if (typeof cb === 'function' && /callback/i.test(key)) { try { cb(token); callbacks += 1; } catch (e) {} }
                }
              }
            });
          });
        }
      } catch (e) {}
      return { injected, callbacks };
    })()`,
    { awaitPromise: false, timeoutMs: 8000 },
  );
  return value || { injected: 0, callbacks: 0 };
}

export async function solveRecaptcha(cdp, yunma, recaptchaOpts, sitekey) {
  const pageUrl = await evalValue(cdp, 'location.href', { awaitPromise: false, timeoutMs: 4000 }).catch(() => '');
  const res = await yunma.recaptcha({
    googlekey: sitekey,
    pageurl: pageUrl,
    v3: Boolean(recaptchaOpts.v3),
    invisible: !recaptchaOpts.visible,
    proxy: recaptchaOpts.proxy || null,
    proxytype: recaptchaOpts.proxytype || null,
    enterprise: Boolean(recaptchaOpts.enterprise),
    action: recaptchaOpts.action || '',
    minScore: recaptchaOpts.minScore || '',
    pollMs: recaptchaOpts.pollMs ?? 3000,
    maxWaitMs: recaptchaOpts.maxWaitMs ?? 180000,
  });
  const out = { ...res };
  if (res.ok && res.token) {
    out.inject = await injectRecaptchaToken(cdp, res.token);
    delete out.token;
  }
  out.sitekey = sitekey;
  return out;
}

async function evalVerifyJs(cdp, js) {
  const asBody = `(() => { ${js} })()`;
  const asExpr = `(() => (${js}))()`;
  const first = /\breturn\b/.test(js) ? asBody : asExpr;
  const second = first === asBody ? asExpr : asBody;
  try {
    return await evalValue(cdp, first, { timeoutMs: 15000 });
  } catch {
    return await evalValue(cdp, second, { timeoutMs: 15000 });
  }
}

async function verifyCaptcha(cdp, captchaOpts, probe, bodyText) {
  if (captchaOpts.verifyJs) {
    try {
      const raw = await evalVerifyJs(cdp, captchaOpts.verifyJs);
      const ok = raw && typeof raw === 'object' ? Boolean(raw.ok ?? raw.passed ?? true) : Boolean(raw);
      return { verified: ok, reason: ok ? 'verify_js' : 'verify_js_false', value: raw };
    } catch (err) {
      return { verified: true, reason: 'verify_js_error', error: String(err?.message || err) };
    }
  }
  const lower = String(bodyText || '').toLowerCase();
  for (const needle of captchaOpts.failTexts || []) {
    if (needle && lower.includes(String(needle).toLowerCase())) {
      return { verified: false, reason: 'fail_text', matched: needle };
    }
  }
  if (probe?.blocked) {
    return { verified: false, reason: 'challenge_markers', markers: probe.markers || [] };
  }
  return { verified: true, reason: 'no_failure_signal' };
}

async function solveCaptchaOnce(cdp, yunma, captchaOpts) {
  const opts = captchaOpts;
  const mode = captchaMode(opts.type, Boolean(opts.sliderSelector));
  const info = {
    selector: opts.selector,
    type: opts.type,
    type_name: YUNMA_TYPES[opts.type] || 'custom',
    mode,
    ok: false,
  };

  if (opts.triggerSelector) {
    info.trigger = await clickElement(cdp, opts.triggerSelector, { humanize: opts.humanize });
    await sleep(600);
  }

  let res;
  if (opts.backgroundSelector) {
    const slide = await captureElementBase64(cdp, opts.selector);
    const bg = await captureElementBase64(cdp, opts.backgroundSelector);
    if (!slide || !bg) {
      info.error = 'captcha image/background selector not found';
      return info;
    }
    res = await yunma.recognize({ slideImage: slide, backgroundImage: bg, type: opts.type });
  } else {
    const image = await captureElementBase64(cdp, opts.selector);
    if (!image) {
      info.error = 'captcha image selector not found';
      return info;
    }
    res = await yunma.recognize({ image, type: opts.type, extra: opts.extra });
  }

  for (const [k, v] of Object.entries(res)) {
    if (k !== 'raw') info[k] = v;
  }
  if (!res.ok) {
    info.verify = { verified: false, reason: 'recognize_failed' };
    return info;
  }

  const answer = res.data;
  try {
    if (mode === 'rotate') {
      const angle = parseAngle(answer);
      info.rotation = angle === null
        ? { ok: false, error: 'no angle in answer' }
        : await applyRotation(cdp, {
            selector: opts.rotateSelector || opts.selector,
            angle,
            sliderSelector: opts.sliderSelector,
            pxPerDegree: opts.rotatePxPerDegree,
            humanize: opts.humanize,
          });
    } else if (mode === 'click') {
      const points = parseCoordinates(answer);
      info.clicks = points.length
        ? await clickPoints(cdp, opts.selector, points, { humanize: opts.humanize, clickWaitMs: opts.clickWaitMs })
        : { ok: false, error: 'no coordinates in answer', raw: answer };
    } else if (mode === 'slide') {
      let distance = parseAngle(answer);
      if (distance === null) {
        const coords = parseCoordinates(answer);
        distance = coords.length ? coords[0][0] : null;
      }
      info.slide = (distance !== null && opts.sliderSelector)
        ? await dragSlider(cdp, opts.sliderSelector, distance, { humanize: opts.humanize })
        : { ok: false, error: 'slider/distance missing' };
    } else {
      const text = String(answer);
      if (opts.inputSelector) {
        info.input = await typeIntoInput(cdp, opts.inputSelector, text, { humanize: opts.humanize });
      } else {
        info.input = { ok: false, error: '--captcha-input not set' };
      }
    }

    if (opts.submitSelector) {
      info.submit = await clickElement(cdp, opts.submitSelector, { humanize: opts.humanize });
      await sleep(Math.max(opts.waitMs || 0, 0));
    }
  } catch (err) {
    info.apply_error = `${err?.name || 'Error'}: ${err?.message || err}`;
  }

  const probe = await probePage(cdp).catch(() => ({ blocked: false, markers: [] }));
  const bodyText = await evalValue(cdp, `document.body ? (document.body.innerText || '') : ''`, { awaitPromise: false, timeoutMs: 8000 }).catch(() => '');
  info.verify = await verifyCaptcha(cdp, opts, probe, bodyText);
  info.ok = Boolean(info.verify?.verified);
  return info;
}

/**
 * Recognize + apply + verify + auto-refund with retries.
 * Returns a JSON-friendly summary; never includes the yunma token.
 */
export async function solveCaptcha(cdp, yunma, captchaOpts) {
  const opts = captchaOpts;
  const attempts = Math.max(1, Number(opts.retry) || 1);
  const info = {
    selector: opts.selector,
    type: opts.type,
    type_name: YUNMA_TYPES[opts.type] || 'custom',
    mode: captchaMode(opts.type, Boolean(opts.sliderSelector)),
    attempts: [],
    refunds: [],
  };
  for (let n = 1; n <= attempts; n++) {
    const one = await solveCaptchaOnce(cdp, yunma, opts);
    one.attempt = n;
    if (!one.verify?.verified && one.yid && !opts.noRefund) {
      try {
        one.refund = await yunma.refund(one.yid);
      } catch (err) {
        one.refund = { ok: false, error: String(err?.message || err), unique_code: one.yid };
      }
      info.refunds.push(one.refund);
    }
    info.attempts.push(one);
    if (one.ok) break;
  }
  const last = info.attempts[info.attempts.length - 1] || {};
  for (const [k, v] of Object.entries(last)) {
    if (!['attempt', 'selector', 'type', 'type_name', 'mode'].includes(k)) info[k] = v;
  }
  info.ok = Boolean(last.ok);
  info.retry_count = info.attempts.length;
  return info;
}
