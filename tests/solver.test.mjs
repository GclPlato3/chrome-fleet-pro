import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import {
  YunmaClient,
  captchaMode,
  maskToken,
  parseAngle,
  parseCoordinates,
  resolveYunmaToken,
} from '../lib/yunma.mjs';
import { isCloudflareBlocked, isCloudflareGate } from '../lib/cloudflare.mjs';
import { validateAndNormalizeConfig, REPO_ROOT } from '../lib/config.mjs';
import {
  consumeSolverFlag,
  createSolverCliState,
  resolveSolverOptions,
  solverStatus,
} from '../lib/solver_options.mjs';

const execFileAsync = promisify(execFile);
const YUNMA_TYPES_API = 'https://api.jfbym.com/api/YmServer/customApi';

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function parseSolverArgv(argv) {
  const state = createSolverCliState();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${a}`);
      return argv[++i];
    };
    consumeSolverFlag(a, next, state);
  }
  return state;
}

test('yunma answer parsers accept all documented shapes', () => {
  assert.deepEqual(parseCoordinates('12,34'), [[12, 34]]);
  assert.deepEqual(parseCoordinates('12,34|56,78'), [[12, 34], [56, 78]]);
  assert.deepEqual(parseCoordinates('12,34;56,78'), [[12, 34], [56, 78]]);
  assert.deepEqual(parseCoordinates('12,34,56,78'), [[12, 34], [56, 78]]);
  assert.deepEqual(parseCoordinates('[[12,34],[56,78]]'), [[12, 34], [56, 78]]);
  assert.deepEqual(parseCoordinates('[{"x":1,"y":2}]'), [[1, 2]]);
  assert.deepEqual(parseCoordinates([1.5, 2.5]), [[1.5, 2.5]]);
  assert.deepEqual(parseCoordinates(''), []);
  assert.equal(parseAngle('45'), 45);
  assert.equal(parseAngle('{"angle": 12.5}'), 12.5);
  assert.equal(parseAngle('rotate 90deg'), 90);
  assert.equal(parseAngle(''), null);
  assert.equal(captchaMode('900011'), 'rotate');
  assert.equal(captchaMode('30103'), 'click');
  assert.equal(captchaMode('20112'), 'slide');
  assert.equal(captchaMode('20110'), 'slide');
  assert.equal(captchaMode('10112'), 'text');
  assert.equal(captchaMode('10112', true), 'slide');
});

test('token masking and resolution priority work without leaking raw tokens', () => {
  assert.equal(maskToken(null), null);
  assert.equal(maskToken('short'), '****');
  assert.equal(maskToken('abcdefghijklmnop1234'), '****1234');

  const env = { YUNMA_TOKEN: 'env-token-0000', CUSTOM_YUNMA: 'custom-env-9999' };
  assert.equal(resolveYunmaToken({ env }).source, 'env:YUNMA_TOKEN');
  assert.equal(resolveYunmaToken({ env, flagToken: 'flag-token-1111' }).source, 'flag');
  assert.equal(resolveYunmaToken({ env, envName: 'CUSTOM_YUNMA' }).source, 'env:CUSTOM_YUNMA');
  assert.equal(resolveYunmaToken({ env: {}, configToken: 'cfg-token' }).source, 'config');
  assert.equal(resolveYunmaToken({ env: {}, tokenFile: path.join(os.tmpdir(), 'does-not-exist-yunma.json') }).token, null);

  const dir = tempDir('cfp-yunma-token-');
  try {
    const file = path.join(dir, 'yunma.json');
    fs.writeFileSync(file, JSON.stringify({ token: 'file-token-2222' }));
    const fromFile = resolveYunmaToken({ env: {}, tokenFile: file });
    assert.equal(fromFile.source, 'token_file');
    assert.equal(fromFile.token, 'file-token-2222');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('YunmaClient.recognize normalizes nested customApi replies and keeps uniqueCode for refund', async () => {
  const calls = [];
  const client = new YunmaClient({
    token: 'fake-token',
    timeoutMs: 1000,
    endpoints: { apiUrl: YUNMA_TYPES_API },
    fetchImpl: async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return {
        json: async () => ({
          code: 10000,
          msg: 'success',
          data: [{ code: 10000, data: 'ab12', time: 1.23, uniqueCode: 'uniq-1' }],
        }),
      };
    },
  });
  const res = await client.recognize({ image: 'base64data', type: '10112', extra: 'hint' });
  assert.equal(res.ok, true);
  assert.equal(res.data, 'ab12');
  assert.equal(res.yid, 'uniq-1');
  assert.equal(calls[0].url, YUNMA_TYPES_API);
  assert.equal(calls[0].body.token, 'fake-token');
  assert.equal(calls[0].body.image, 'base64data');
  assert.equal(calls[0].body.extra, 'hint');

  const slideRes = await client.recognize({ slideImage: 's', backgroundImage: 'b', type: '20112' });
  assert.equal(slideRes.ok, true);
  assert.equal(calls[1].body.slide_image, 's');
  assert.equal(calls[1].body.background_image, 'b');
});

test('YunmaClient retries transient codes, scores, refunds and polls the reCAPTCHA funnel', async () => {
  let attempt = 0;
  const funnelCalls = [];
  const client = new YunmaClient({
    token: 'fake-token',
    timeoutMs: 1000,
    endpoints: { apiUrl: 'http://mock/api', userInfoUrl: 'http://mock/user', refundUrl: 'http://mock/refund', funnelUrl: 'http://mock/funnel', funnelResultUrl: 'http://mock/funnel-result' },
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      if (url.endsWith('/api')) {
        attempt++;
        if (attempt === 1) return { json: async () => ({ code: 10006, msg: 'busy' }) };
        return { json: async () => ({ code: 10000, data: [{ code: 10000, data: 'xy', uniqueCode: 'u-2' }] }) };
      }
      if (url.endsWith('/user')) return { json: async () => ({ code: 10001, data: { score: 88 } }) };
      if (url.endsWith('/refund')) return { json: async () => ({ code: 200, msg: 'ok' }) };
      if (url.endsWith('/funnel')) {
        funnelCalls.push(body);
        return { json: async () => ({ code: 10000, msg: '识别成功', data: { code: 0, captchaId: 'cid', recordId: 'rid' } }) };
      }
      if (url.endsWith('/funnel-result')) {
        return { json: async () => ({ code: 10001, data: { data: 'recaptcha-token-xyz' } }) };
      }
      throw new Error(`unexpected ${url}`);
    },
  });

  const rec = await client.recognize({ image: 'img' });
  assert.equal(attempt, 2);
  assert.equal(rec.ok, true);
  assert.equal(rec.yid, 'u-2');

  const score = await client.score();
  assert.equal(score.ok, true);
  assert.equal(score.score, 88);

  const refund = await client.refund('u-2');
  assert.equal(refund.ok, true);

  const token = await client.recaptcha({
    googlekey: 'sitekey-1',
    pageurl: 'https://example.com/demo',
    v3: true,
    action: 'login',
    minScore: '0.7',
    pollMs: 10,
    maxWaitMs: 2000,
  });
  assert.equal(token.ok, true);
  assert.equal(token.token, 'recaptcha-token-xyz');
  assert.equal(funnelCalls[0].type, '40011');
  assert.equal(funnelCalls[0].action, 'login');
  assert.equal(funnelCalls[0].min_score, '0.7');
  assert.equal(funnelCalls[0].invisible, '1');
});

test('config normalizes solver defaults and doctor.orphanMatch', () => {
  const defaults = validateAndNormalizeConfig({ accounts: [{ key: 'a', port: 9501 }] });
  assert.equal(defaults.solver.challenge, 'auto');
  assert.equal(defaults.solver.humanize, true);
  assert.equal(defaults.solver.cloudflare.bypass, true);
  assert.equal(defaults.solver.cloudflare.timeoutMs, 30000);
  assert.equal(defaults.solver.cloudflare.checkIntervalMs, 2000);
  assert.equal(defaults.solver.yunma.token, null);
  assert.equal(defaults.solver.yunma.tokenEnv, 'YUNMA_TOKEN');
  assert.equal(defaults.solver.yunma.timeoutMs, 30000);
  assert.deepEqual(defaults.doctor.orphanMatch, []);

  const custom = validateAndNormalizeConfig({
    accounts: [{ key: 'a', port: 9502 }],
    doctor: { orphanMatch: ['\\ruyipage\\browsers\\', '  ', '\\.cloakbrowser\\chromium-'] },
    solver: {
      challenge: 'stop',
      humanize: false,
      yunma: { token: '  tok-1  ', tokenEnv: 'MY_TOKEN', timeoutMs: 12000, apiUrl: 'http://local/api' },
      cloudflare: { bypass: false, timeoutMs: 5000, checkIntervalMs: 500 },
    },
  });
  assert.equal(custom.solver.challenge, 'stop');
  assert.equal(custom.solver.humanize, false);
  assert.equal(custom.solver.yunma.token, 'tok-1');
  assert.equal(custom.solver.yunma.tokenEnv, 'MY_TOKEN');
  assert.equal(custom.solver.yunma.timeoutMs, 12000);
  assert.equal(custom.solver.cloudflare.bypass, false);
  assert.equal(custom.solver.cloudflare.checkIntervalMs, 500);
  assert.deepEqual(custom.doctor.orphanMatch, ['\\ruyipage\\browsers\\', '\\.cloakbrowser\\chromium-']);
});

test('solver flags parse, merge with config, and mask tokens in status', () => {
  const state = parseSolverArgv([
    '--challenge', 'auto',
    '--no-humanize',
    '--cf-timeout', '12.5',
    '--cf-check-interval', '0.8',
    '--yunma-token', 'abc123456789',
    '--yunma-timeout', '9',
    '--captcha-selector', '#cap',
    '--captcha-type', '20112',
    '--captcha-background-selector', '#bg',
    '--captcha-slider', '#slider',
    '--captcha-input', '#answer',
    '--captcha-submit', '#go',
    '--captcha-wait', '2.5',
    '--captcha-retry', '3',
    '--captcha-verify-js', 'return document.title.indexOf("ok") >= 0',
    '--captcha-fail-text', 'Wrong',
    '--captcha-fail-text', 'Retry',
    '--captcha-rotate-px-per-degree', '1.5',
    '--captcha-click-wait', '0.5',
    '--recaptcha',
    '--recaptcha-v3',
    '--recaptcha-action', 'submit',
    '--recaptcha-min-score', '0.5',
    '--recaptcha-enterprise',
    '--recaptcha-proxy', 'u:p@1.2.3.4:1080',
    '--recaptcha-proxytype', 'SOCKS5',
    '--recaptcha-visible',
  ]);
  const config = validateAndNormalizeConfig({
    accounts: [{ key: 'a', port: 9510 }],
    solver: { yunma: { timeoutMs: 11111 }, cloudflare: { checkIntervalMs: 3333 } },
  });
  const resolved = resolveSolverOptions(state, config, { env: {} });
  assert.equal(resolved.challenge, 'auto');
  assert.equal(resolved.humanize, false);
  assert.equal(resolved.cfTimeoutMs, 12500);
  assert.equal(resolved.cfCheckIntervalMs, 800);
  assert.equal(resolved.yunma.client instanceof YunmaClient, true);
  assert.equal(resolved.yunma.tokenMask, '****6789');
  assert.equal(resolved.yunma.tokenSource, 'flag');
  assert.equal(resolved.yunma.timeoutMs, 9000);
  assert.equal(resolved.captcha.selector, '#cap');
  assert.equal(resolved.captcha.type, '20112');
  assert.equal(resolved.captcha.backgroundSelector, '#bg');
  assert.equal(resolved.captcha.sliderSelector, '#slider');
  assert.equal(resolved.captcha.waitMs, 2500);
  assert.equal(resolved.captcha.retry, 3);
  assert.deepEqual(resolved.captcha.failTexts, ['Wrong', 'Retry']);
  assert.equal(resolved.captcha.rotatePxPerDegree, 1.5);
  assert.equal(resolved.captcha.clickWaitMs, 500);
  assert.equal(resolved.recaptcha.enabled, true);
  assert.equal(resolved.recaptcha.v3, true);
  assert.equal(resolved.recaptcha.action, 'submit');
  assert.equal(resolved.recaptcha.minScore, '0.5');
  assert.equal(resolved.recaptcha.enterprise, true);
  assert.equal(resolved.recaptcha.proxy, 'u:p@1.2.3.4:1080');
  assert.equal(resolved.recaptcha.proxytype, 'SOCKS5');
  assert.equal(resolved.recaptcha.visible, true);

  const defaults = resolveSolverOptions(createSolverCliState(), config, {
    env: { YUNMA_TOKEN: 'env-secret-4321' },
  });
  assert.equal(defaults.yunma.tokenMask, '****4321');
  assert.equal(defaults.yunma.tokenSource, 'env:YUNMA_TOKEN');
  assert.equal(defaults.cfCheckIntervalMs, 3333);
  assert.equal(defaults.captcha.type, '10112');

  const status = solverStatus(config, { env: { YUNMA_TOKEN: 'env-secret-4321' } });
  assert.equal(status.yunma.configured, true);
  assert.equal(status.yunma.token_source, 'env:YUNMA_TOKEN');
  assert.equal(JSON.stringify(status).includes('env-secret-4321'), false);
});

test('cloudflare helpers recognize CF markers without false positives', () => {
  assert.equal(isCloudflareBlocked({ markers: ['cloudflare_turnstile'] }), true);
  assert.equal(isCloudflareBlocked({ markers: ['challenge_title_short_body'] }), true);
  assert.equal(isCloudflareBlocked({ markers: ['recaptcha'] }), false);
  assert.equal(isCloudflareBlocked({ markers: [] }), false);
  assert.equal(isCloudflareBlocked(null), false);
  assert.equal(isCloudflareGate({ markers: ['cloudflare_turnstile'] }), true);
  assert.equal(isCloudflareGate({ markers: [], gate: 'cf_challenge_page' }), true);
  assert.equal(isCloudflareGate({ markers: ['recaptcha'], gate: 'recaptcha' }), false);
});

test('CLI --help, --yunma-types and masked doctor solver output work', async () => {
  const batchPath = path.join(REPO_ROOT, 'scripts', 'batch_fetch.mjs');
  const solvePath = path.join(REPO_ROOT, 'scripts', 'solve.mjs');
  const doctorPath = path.join(REPO_ROOT, 'scripts', 'doctor.mjs');

  const { stdout: batchHelp } = await execFileAsync(process.execPath, [batchPath, '--help']);
  for (const needle of ['--captcha-selector', '--recaptcha-v3', '--cf-bypass', '--concurrency', '--export-session', '--on-gate-webhook']) {
    assert.match(batchHelp, new RegExp(needle.replace('-', '\\-')));
  }
  const { stdout: solveHelp } = await execFileAsync(process.execPath, [solvePath, '--help']);
  assert.match(solveHelp, /cloudflare/i);

  const { stdout: typesRaw } = await execFileAsync(process.execPath, [batchPath, '--yunma-types']);
  const types = JSON.parse(typesRaw).types;
  assert.equal(typeof types['10112'], 'string');
  assert.equal(typeof types['900011'], 'string');

  const dir = tempDir('cfp-doctor-solver-');
  const cfgPath = path.join(dir, 'accounts.json');
  try {
    fs.writeFileSync(cfgPath, JSON.stringify({
      accounts: [{ key: 'mock', port: 52999 }],
      solver: { challenge: 'auto', humanize: true },
    }));
    const { stdout } = await execFileAsync(process.execPath, [doctorPath, 'solver', '--config', cfgPath], {
      env: { ...process.env, YUNMA_TOKEN: 'dummy-secret-token-9876', USERPROFILE: dir, HOME: dir },
    });
    const status = JSON.parse(stdout);
    assert.equal(status.yunma.configured, true);
    assert.equal(status.yunma.token_mask, '****9876');
    assert.equal(status.yunma.token_source, 'env:YUNMA_TOKEN');
    assert.equal(stdout.includes('dummy-secret-token-9876'), false);
    assert.equal(status.cloudflare.bypass, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
