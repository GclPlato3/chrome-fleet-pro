/**
 * chrome-fleet-pro — solver CLI flag state, config fallbacks, and gate-runner options.
 *
 * Shared by batch_fetch.mjs, solve.mjs and doctor.mjs so every flag has one implementation.
 * Token values are never printed: only maskToken() output and the source label.
 */
import {
  YUNMA_TYPES,
  YunmaClient,
  maskToken,
  resolveYunmaToken,
} from './yunma.mjs';

export const SOLVER_FLAGS_HELP = `Challenge & solver flags (bring your own 云码 token: buy at jfbym.com):
  --challenge <mode>            auto|stop|continue (default: auto / config solver.challenge)
  --cf-bypass / --no-cf-bypass  Cloudflare 5s-shield & Turnstile helper (default: ON)
  --cf-timeout <sec>            CF wait timeout (default: 30)
  --cf-check-interval <sec>     CF poll interval (default: 2)
  --humanize / --no-humanize    Humanized mouse drag / click / typing (default: ON)
  --yunma-token <token>         jfbym.com token (or env YUNMA_TOKEN / config / yunma.json)
  --yunma-timeout <sec>         Yunma HTTP timeout (default: 30)
  --yunma-balance               Print remaining score and exit (no browser needed)
  --yunma-types                 Print known captcha type codes and exit
  --yunma-refund <CODE>         Refund one recognition by uniqueCode and exit
  --captcha-selector <css>      Element screenshot sent to Yunma
  --captcha-trigger <css>       Click before capturing the captcha
  --captcha-type <code>         Yunma type code (default: 10112; see --yunma-types)
  --captcha-extra <hint>        'extra' hint for click/semantic types
  --captcha-background-selector <css>  20112/20113 background image (slider image = --captcha-selector)
  --captcha-slider <css>        Slider handle selector (human drag)
  --captcha-input <css>         Input that receives a recognized text answer
  --captcha-submit <css>        Click after applying the answer
  --captcha-wait <sec>          Wait after submit (default: 1.5)
  --captcha-verify-js <js>      JS expression/body returning truthy when solved; falsy => refund
  --captcha-fail-text <text>    Wrong-answer page text (repeatable)
  --captcha-retry <n>           Attempts (default: 1; each failure refunds)
  --no-captcha-refund           Disable automatic refundApi call on a wrong answer
  --captcha-rotate-selector <css>      900011 rotation element (default: --captcha-selector)
  --captcha-rotate-px-per-degree <n>   With 900011 + --captcha-slider (default: 1.0)
  --captcha-click-wait <sec>    Wait between coordinate clicks (default: 0.35)
  --recaptcha                   Buy a reCAPTCHA v2 token via Yunma funnel and inject it
  --recaptcha-v3                Use the v3 funnel (40011) instead of v2 (40010)
  --recaptcha-action <value>    v3 action value
  --recaptcha-min-score <0.1-0.9>       v3 min_score
  --recaptcha-enterprise        reCAPTCHA Enterprise
  --recaptcha-visible           Visible (non-invisible) widget
  --recaptcha-proxy <proxy>     Proxy handed to the solver (user:pass@host:port)
  --recaptcha-proxytype <type>  HTTP / HTTPS / SOCKS4 / SOCKS5
  --recaptcha-max-wait <sec>    Funnel max wait (default: 180)`;

const VALID_CHALLENGE = ['auto', 'stop', 'continue'];

/** Raw CLI state before config defaults are merged (null = "not passed on CLI"). */
export function createSolverCliState() {
  return {
    challenge: null,
    humanize: null,
    cfBypass: null,
    cfTimeoutMs: null,
    cfCheckIntervalMs: null,
    yunmaToken: null,
    yunmaTimeoutSec: null,
    yunmaBalance: false,
    yunmaTypes: false,
    yunmaRefund: null,
    captchaSelector: null,
    captchaTrigger: null,
    captchaType: null,
    captchaExtra: null,
    captchaBackgroundSelector: null,
    captchaSlider: null,
    captchaInput: null,
    captchaSubmit: null,
    captchaWaitSec: null,
    captchaRetry: null,
    noCaptchaRefund: false,
    captchaVerifyJs: null,
    captchaFailTexts: [],
    captchaRotateSelector: null,
    captchaRotatePxPerDegree: null,
    captchaClickWaitSec: null,
    recaptcha: false,
    recaptchaV3: false,
    recaptchaAction: null,
    recaptchaMinScore: null,
    recaptchaEnterprise: false,
    recaptchaProxy: null,
    recaptchaProxytype: null,
    recaptchaVisible: false,
    recaptchaMaxWaitSec: null,
  };
}

function positiveNumber(raw, flag) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new Error(`Invalid number for ${flag}: ${raw}`);
  return n;
}

/**
 * Try to consume one solver flag from argv. Returns true when the flag belonged to the solver lane;
 * `next()` is the caller's value reader (required for value-taking flags).
 */
export function consumeSolverFlag(a, next, s) {
  switch (a) {
    case '--challenge': {
      const v = String(next()).toLowerCase();
      if (!VALID_CHALLENGE.includes(v)) {
        throw new Error(`Invalid --challenge "${v}" (expected auto|stop|continue)`);
      }
      s.challenge = v;
      return true;
    }
    case '--humanize': s.humanize = true; return true;
    case '--no-humanize': s.humanize = false; return true;
    case '--cf-bypass': s.cfBypass = true; return true;
    case '--no-cf-bypass': s.cfBypass = false; return true;
    case '--cf-timeout': s.cfTimeoutMs = Math.round(positiveNumber(next(), a) * 1000); return true;
    case '--cf-check-interval': s.cfCheckIntervalMs = Math.round(positiveNumber(next(), a) * 1000); return true;

    case '--yunma-token': s.yunmaToken = next(); return true;
    case '--yunma-timeout': s.yunmaTimeoutSec = positiveNumber(next(), a); return true;
    case '--yunma-balance': s.yunmaBalance = true; return true;
    case '--yunma-types': s.yunmaTypes = true; return true;
    case '--yunma-refund': s.yunmaRefund = next(); return true;

    case '--captcha-selector': s.captchaSelector = next(); return true;
    case '--captcha-trigger': s.captchaTrigger = next(); return true;
    case '--captcha-type': s.captchaType = next(); return true;
    case '--captcha-extra': s.captchaExtra = next(); return true;
    case '--captcha-background-selector': s.captchaBackgroundSelector = next(); return true;
    case '--captcha-slider': s.captchaSlider = next(); return true;
    case '--captcha-input': s.captchaInput = next(); return true;
    case '--captcha-submit': s.captchaSubmit = next(); return true;
    case '--captcha-wait': s.captchaWaitSec = positiveNumber(next(), a); return true;
    case '--captcha-retry': s.captchaRetry = Math.max(1, Number.parseInt(next(), 10) || 1); return true;
    case '--no-captcha-refund': s.noCaptchaRefund = true; return true;
    case '--captcha-verify-js': s.captchaVerifyJs = next(); return true;
    case '--captcha-fail-text': s.captchaFailTexts.push(next()); return true;
    case '--captcha-rotate-selector': s.captchaRotateSelector = next(); return true;
    case '--captcha-rotate-px-per-degree': s.captchaRotatePxPerDegree = positiveNumber(next(), a); return true;
    case '--captcha-click-wait': s.captchaClickWaitSec = positiveNumber(next(), a); return true;

    case '--recaptcha': s.recaptcha = true; return true;
    case '--recaptcha-v3': s.recaptchaV3 = true; return true;
    case '--recaptcha-action': s.recaptchaAction = next(); return true;
    case '--recaptcha-min-score': s.recaptchaMinScore = next(); return true;
    case '--recaptcha-enterprise': s.recaptchaEnterprise = true; return true;
    case '--recaptcha-proxy': s.recaptchaProxy = next(); return true;
    case '--recaptcha-proxytype': s.recaptchaProxytype = next(); return true;
    case '--recaptcha-visible': s.recaptchaVisible = true; return true;
    case '--recaptcha-max-wait': s.recaptchaMaxWaitSec = positiveNumber(next(), a); return true;
    default: return false;
  }
}

/** Merge CLI state + accounts.json solver config into concrete gate-runner options. */
export function resolveSolverOptions(state, config = null, { env = process.env } = {}) {
  const cfgSolver = config?.solver || {};
  const yunmaCfg = cfgSolver.yunma || {};
  const cfCfg = cfgSolver.cloudflare || {};

  const challenge = state.challenge ?? cfgSolver.challenge ?? 'auto';
  const humanize = state.humanize ?? cfgSolver.humanize ?? true;
  const cfBypass = state.cfBypass ?? cfCfg.bypass ?? true;
  const cfTimeoutMs = state.cfTimeoutMs ?? cfCfg.timeoutMs ?? 30000;
  const cfCheckIntervalMs = state.cfCheckIntervalMs ?? cfCfg.checkIntervalMs ?? 2000;
  const yunmaTimeoutMs = state.yunmaTimeoutSec !== null
    ? Math.round(state.yunmaTimeoutSec * 1000)
    : (yunmaCfg.timeoutMs ?? 30000);

  const tokenInfo = resolveYunmaToken({
    flagToken: state.yunmaToken,
    env,
    envName: yunmaCfg.tokenEnv || 'YUNMA_TOKEN',
    configToken: yunmaCfg.token,
  });

  let client = null;
  if (tokenInfo.token) {
    client = new YunmaClient({
      token: tokenInfo.token,
      timeoutMs: yunmaTimeoutMs,
      endpoints: {
        apiUrl: yunmaCfg.apiUrl || env?.YUNMA_CUSTOM_API_URL || null,
      },
      env,
    });
  }

  return {
    challenge,
    humanize,
    cfBypass,
    cfTimeoutMs,
    cfCheckIntervalMs,
    yunma: {
      client,
      tokenSource: tokenInfo.source,
      tokenMask: maskToken(tokenInfo.token),
      tokenEnv: yunmaCfg.tokenEnv || 'YUNMA_TOKEN',
      timeoutMs: yunmaTimeoutMs,
    },
    captcha: {
      selector: state.captchaSelector,
      triggerSelector: state.captchaTrigger,
      type: state.captchaType || '10112',
      extra: state.captchaExtra,
      backgroundSelector: state.captchaBackgroundSelector,
      sliderSelector: state.captchaSlider,
      inputSelector: state.captchaInput,
      submitSelector: state.captchaSubmit,
      waitMs: Math.round((state.captchaWaitSec ?? 1.5) * 1000),
      retry: state.captchaRetry ?? 1,
      noRefund: Boolean(state.noCaptchaRefund),
      verifyJs: state.captchaVerifyJs,
      failTexts: state.captchaFailTexts || [],
      rotateSelector: state.captchaRotateSelector,
      rotatePxPerDegree: state.captchaRotatePxPerDegree ?? 1,
      clickWaitMs: Math.round((state.captchaClickWaitSec ?? 0.35) * 1000),
      humanize,
      timeoutMs: 15000,
    },
    recaptcha: {
      enabled: Boolean(state.recaptcha || state.recaptchaV3),
      v3: Boolean(state.recaptchaV3),
      action: state.recaptchaAction || '',
      minScore: state.recaptchaMinScore || '',
      enterprise: Boolean(state.recaptchaEnterprise),
      proxy: state.recaptchaProxy || null,
      proxytype: state.recaptchaProxytype || null,
      visible: Boolean(state.recaptchaVisible),
      pollMs: 3000,
      maxWaitMs: Math.round((state.recaptchaMaxWaitSec ?? 180) * 1000),
    },
  };
}

/** Safe doctor/status summary — never returns raw tokens. */
export function solverStatus(config, { env = process.env } = {}) {
  const cfgSolver = config?.solver || {};
  const yunmaCfg = cfgSolver.yunma || {};
  const cfCfg = cfgSolver.cloudflare || {};
  const tokenInfo = resolveYunmaToken({
    env,
    envName: yunmaCfg.tokenEnv || 'YUNMA_TOKEN',
    configToken: yunmaCfg.token,
  });
  return {
    challenge: cfgSolver.challenge ?? 'auto',
    humanize: cfgSolver.humanize ?? true,
    cloudflare: {
      bypass: cfCfg.bypass ?? true,
      timeout_ms: cfCfg.timeoutMs ?? 30000,
      check_interval_ms: cfCfg.checkIntervalMs ?? 2000,
    },
    yunma: {
      configured: Boolean(tokenInfo.token),
      token_source: tokenInfo.source,
      token_mask: maskToken(tokenInfo.token),
      token_env: yunmaCfg.tokenEnv || 'YUNMA_TOKEN',
      timeout_ms: yunmaCfg.timeoutMs ?? 30000,
      supported_types: Object.keys(YUNMA_TYPES).length,
    },
  };
}
