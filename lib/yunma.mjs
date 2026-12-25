/**
 * chrome-fleet-pro — zero-dependency 云码 (jfbym.com) client, captcha answer parsers & token masking.
 *
 * Bring your own token: the repository never ships any token or account info.
 * Token resolution order (first non-empty wins):
 *   1. --yunma-token <token> CLI flag
 *   2. environment variable configured via solver.yunma.tokenEnv (default: YUNMA_TOKEN)
 *   3. accounts.json -> solver.yunma.token (stored outside the repo, in ~/.config/chrome-fleet/)
 *   4. ~/.config/chrome-fleet/yunma.json -> { "token": "..." }
 */
import fs from 'node:fs';
import path from 'node:path';
import { getConfigDir } from './config.mjs';

export const YUNMA_ENDPOINTS = {
  apiUrl: 'http://api.jfbym.com/api/YmServer/customApi',
  userInfoUrl: 'http://api.jfbym.com/api/YmServer/getUserInfoApi',
  refundUrl: 'http://api.jfbym.com/api/YmServer/refundApi',
  funnelUrl: 'http://api.jfbym.com/api/YmServer/funnelApi',
  funnelResultUrl: 'http://api.jfbym.com/api/YmServer/funnelApiResult',
};

/** Known jfbym.com captcha type codes (subset supported by the solver lanes). */
export const YUNMA_TYPES = {
  10110: '纯数字验证码',
  10111: '纯英文验证码',
  10112: '数英混合验证码',
  10113: '数英混合(含干扰)',
  10203: '通用题型(数英/计算/滑块等, 准确率较低)',
  20110: '单图滑块 -> 像素距离',
  20111: '单图滑块 -> x,y',
  20112: '双图滑块(slide_image+background_image) -> 像素距离',
  20113: '双图滑块 -> x,y',
  30100: '单图点选 -> 坐标',
  30103: '单图语序点选 -> 顺序坐标',
  30104: '多图多字点选',
  50103: '问答题(人工, 返回数英字符)',
  88888: '通用任意点选 1~4 个坐标(人工)',
  900011: '旋转验证码 -> 顺时针角度(人工)',
};

export const YUNMA_CLICK_TYPES = new Set(['30100', '30103', '30104', '88888']);
export const YUNMA_ROTATE_TYPES = new Set(['900011']);
export const YUNMA_SLIDER_TYPES = new Set(['20110', '20111', '20112', '20113']);

const RETRYABLE_CODES = new Set([10005, 10006, 10008, 10009, -1]);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function yunmaTokenFilePath() {
  return path.join(getConfigDir(), 'yunma.json');
}

/** Mask any token before it ever reaches stdout / JSONL / logs. */
export function maskToken(token) {
  if (!token) return null;
  const s = String(token);
  if (s.length <= 8) return '****';
  return `****${s.slice(-4)}`;
}

export function resolveYunmaToken({
  flagToken = null,
  env = process.env,
  envName = 'YUNMA_TOKEN',
  configToken = null,
  tokenFile = null,
} = {}) {
  const clean = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const fromFlag = clean(flagToken);
  if (fromFlag) return { token: fromFlag, source: 'flag' };

  const name = clean(envName) || 'YUNMA_TOKEN';
  const fromEnv = clean(env?.[name]);
  if (fromEnv) return { token: fromEnv, source: `env:${name}` };

  const fromConfig = clean(configToken);
  if (fromConfig) return { token: fromConfig, source: 'config' };

  const file = tokenFile || yunmaTokenFilePath();
  try {
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      const fromFile = clean(parsed?.token);
      if (fromFile) return { token: fromFile, source: 'token_file' };
    }
  } catch {
    // Unreadable local token file is non-fatal; treat as missing.
  }
  return { token: null, source: null };
}

function toNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Normalize a jfbym click-type answer into ordered [x, y] pairs.
 * Accepts "12,34", "12,34|56,78", "12,34;56,78", flat "12,34,56,78",
 * JSON [[12,34],[56,78]] / [{x:1,y:2}], or already-parsed arrays/objects.
 */
export function parseCoordinates(value) {
  if (value === null || value === undefined) return [];
  let data = value;

  if (typeof data === 'string') {
    const s = data.trim();
    if (!s) return [];
    if (s[0] === '[' || s[0] === '{') {
      try {
        data = JSON.parse(s);
      } catch {
        data = s;
      }
    } else {
      data = s;
    }
  }

  const points = [];
  const addPair = (x, y) => {
    const nx = toNumber(x);
    const ny = toNumber(y);
    if (nx !== null && ny !== null) points.push([nx, ny]);
  };

  if (typeof data === 'object' && !Array.isArray(data)) {
    if ('x' in data && 'y' in data) {
      addPair(data.x, data.y);
    } else {
      for (const v of Object.values(data)) points.push(...parseCoordinates(v));
    }
    return points;
  }

  if (Array.isArray(data)) {
    const firstTwoNumbers = data.length >= 2
      && typeof data[0] === 'number' && typeof data[1] === 'number';
    if (firstTwoNumbers) {
      if (data.length % 2 === 0) {
        for (let i = 0; i < data.length; i += 2) addPair(data[i], data[i + 1]);
      }
      return points;
    }
    for (const item of data) points.push(...parseCoordinates(item));
    return points;
  }

  if (typeof data !== 'string') return points;
  for (const chunk of data.split(/[|;\n#]+/)) {
    const nums = chunk.match(/-?\d+(?:\.\d+)?/g) || [];
    if (nums.length >= 2 && nums.length % 2 === 0) {
      for (let i = 0; i < nums.length; i += 2) addPair(nums[i], nums[i + 1]);
    }
  }
  return points;
}

/** Extract the clockwise rotation angle (degrees) from a 900011 answer. */
export function parseAngle(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'object') {
    for (const key of ['angle', 'data', 'value', 'deg', 'degree']) {
      const got = parseAngle(value[key]);
      if (got !== null) return got;
    }
    return null;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const m = String(value).match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : null;
}

/** Decide how a recognized answer must be applied to the page. */
export function captchaMode(captchaType, hasSlider = false) {
  const t = String(captchaType);
  if (YUNMA_ROTATE_TYPES.has(t)) return 'rotate';
  if (YUNMA_CLICK_TYPES.has(t)) return 'click';
  if (YUNMA_SLIDER_TYPES.has(t) || hasSlider) return 'slide';
  return 'text';
}

export class YunmaError extends Error {}

export class YunmaClient {
  constructor({
    token,
    timeoutMs = 30000,
    endpoints = {},
    env = process.env,
    fetchImpl = globalThis.fetch,
  } = {}) {
    if (!token) throw new YunmaError('YunmaClient requires a token (buy your own at jfbym.com)');
    this.token = String(token);
    this.timeoutMs = Number(timeoutMs) > 0 ? Number(timeoutMs) : 30000;
    this.fetchImpl = fetchImpl;
    this.endpoints = { ...YUNMA_ENDPOINTS };
    for (const [key, val] of Object.entries(endpoints || {})) {
      if (typeof val === 'string' && val.trim()) this.endpoints[key] = val.trim();
    }
    const envApi = env?.YUNMA_CUSTOM_API_URL;
    if (envApi && !endpoints?.apiUrl) this.endpoints.apiUrl = String(envApi).trim();
  }

  async _post(url, payload, retries = 3) {
    let last = {};
    const attempts = Math.max(1, Number(retries) || 1);
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        const res = await this.fetchImpl(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        last = await res.json();
      } catch (err) {
        last = { code: -1, msg: `http error: ${err?.message || String(err)}` };
      }
      const code = Number.parseInt(last?.code, 10) || -1;
      if (RETRYABLE_CODES.has(code) && attempt < attempts) {
        await sleep(1500 * attempt);
        continue;
      }
      break;
    }
    return last;
  }

  /** Normalize customApi replies and always extract the refund key (yid / uniqueCode). */
  static parseResult(result) {
    const code = result?.code;
    let data = result?.data;
    let innerCode = null;
    let innerTime = null;
    let innerYid = null;
    if (Array.isArray(data)) {
      const inner = data.length && data[0] && typeof data[0] === 'object' ? data[0] : {};
      innerCode = inner.code ?? null;
      innerTime = inner.time ?? null;
      innerYid = inner.uniqueCode || inner.yid || inner.unique_code || null;
      data = inner.data;
    }
    const yid = result?.yid || result?.uniqueCode || result?.unique_code || innerYid
      || (data && typeof data === 'object' ? (data.uniqueCode || data.yid || data.unique_code) : null);
    return {
      ok: String(code) === '10000' && data !== null && data !== undefined && data !== '',
      code,
      inner_code: innerCode,
      msg: result?.msg || '',
      data: data === undefined ? null : data,
      yid: yid || null,
      time: innerTime,
    };
  }

  async score() {
    const result = await this._post(this.endpoints.userInfoUrl, { token: this.token, type: 'score' }, 2);
    const data = result?.data;
    const okCode = ['10001', '10000', '200'].includes(String(result?.code));
    const score = data && typeof data === 'object' && data.score !== undefined && data.score !== null
      ? Number(data.score)
      : null;
    return { ok: okCode, code: result?.code ?? null, msg: result?.msg || '', score };
  }

  async recognize({ image = null, type = '10112', extra = null, slideImage = null, backgroundImage = null } = {}) {
    const payload = { token: this.token, type: String(type) };
    if (extra) payload.extra = String(extra);
    if (slideImage || backgroundImage) {
      payload.slide_image = slideImage || image;
      payload.background_image = backgroundImage;
    } else {
      payload.image = image;
    }
    if (!payload.image && !payload.slide_image) {
      throw new YunmaError('recognize() needs image or slideImage');
    }
    return YunmaClient.parseResult(await this._post(this.endpoints.apiUrl, payload));
  }

  async refund(uniqueCode) {
    const result = await this._post(this.endpoints.refundUrl, { token: this.token, uniqueCode }, 2);
    return {
      ok: ['200', '10000'].includes(String(result?.code)),
      code: result?.code ?? null,
      msg: result?.msg || '',
      unique_code: uniqueCode,
    };
  }

  async recaptcha({
    googlekey,
    pageurl,
    v3 = false,
    invisible = true,
    proxy = null,
    proxytype = null,
    enterprise = false,
    action = '',
    minScore = '',
    pollMs = 3000,
    maxWaitMs = 180000,
  } = {}) {
    const payload = {
      token: this.token,
      type: v3 ? '40011' : '40010',
      googlekey,
      pageurl,
      invisible: invisible ? '1' : '0',
      enterprise: enterprise ? '1' : '0',
      action: action || '',
      'min_score': minScore || '',
      'data-s': '',
    };
    if (proxy) {
      payload.proxy = proxy;
      if (proxytype) payload.proxytype = proxytype;
    }
    const first = await this._post(this.endpoints.funnelUrl, payload, 1);
    const firstData = first?.data && typeof first.data === 'object' ? first.data : {};
    const captchaId = first?.captchaId || firstData.captchaId;
    const recordId = first?.recordId || firstData.recordId;
    if (!captchaId || !recordId) {
      return { ok: false, stage: 'submit', code: first?.code ?? null, msg: first?.msg || '' };
    }
    const deadline = Date.now() + Math.max(1000, Number(maxWaitMs) || 180000);
    while (Date.now() < deadline) {
      await sleep(Math.max(500, Number(pollMs) || 3000));
      const res = await this._post(this.endpoints.funnelResultUrl, { token: this.token, captchaId, recordId }, 1);
      const code = String(res?.code);
      const token = typeof res?.data === 'string'
        ? res.data
        : (res?.data && typeof res.data === 'object'
            ? (res.data.data || res.data.token || res.data.result || null)
            : null);
      if (code === '10001' && token) {
        return { ok: true, token: String(token), captchaId, recordId };
      }
      if (code === '10010') {
        return { ok: false, stage: 'result', code, msg: res?.msg || '', captchaId, recordId };
      }
    }
    return { ok: false, stage: 'timeout', captchaId, recordId };
  }
}
