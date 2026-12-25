<p align="center">
  <img src="./assets/hero-banner.png" alt="chrome-fleet-pro — Unattended multi-account Chrome automation & passive XHR capture suite" width="100%" />
</p>

<h1 align="center">chrome-fleet-pro</h1>

<p align="center">
  <strong>Full-power zero-prompt multi-account Chrome router, unattended CDP batch &amp; XHR capture engine, self-healing doctor, and lazy MCP suite for Windows &amp; macOS.</strong><br/>
  <strong>强化版零弹窗多账号 Chrome 路由、无人值守 CDP 批处理 / XHR 被动抓包、自愈巡检与 MCP 懒启动全套工具箱。</strong>
</p>

<p align="center">
  <a href="https://github.com/GclPlato3/chrome-fleet-pro/actions"><img src="https://github.com/GclPlato3/chrome-fleet-pro/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <img src="https://img.shields.io/badge/Node.js-%E2%89%A522%20(0%20deps)-339933?logo=node.js&logoColor=white" alt="Node.js >= 22" />
  <img src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-0284c7" alt="Platforms" />
  <img src="https://img.shields.io/badge/Chrome-136%2B%20Zero--Prompt-4285F4?logo=googlechrome&logoColor=white" alt="Chrome 136+" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-f59e0b" alt="MIT License" /></a>
</p>

<p align="center">
  <a href="./README.md">English</a> · <a href="./README.zh-CN.md">简体中文完整版</a> · <a href="./skills/chrome-fleet-pro/SKILL.md">Agent SKILL.md</a> · <a href="./templates/AGENTS_RULES.md">AGENTS_RULES.md</a> · <a href="https://github.com/GclPlato3/chrome-fleet">Lite 版 (chrome-fleet)</a>
</p>

---

## Lite vs Pro / 基础版 vs 强化版对比

Looking for just the lightweight picker/CLI/MCP? Check out [chrome-fleet](https://github.com/GclPlato3/chrome-fleet). Need **overnight unattended batching, passive XHR capture, crash-safe `--resume`, human-gate dead-letter queuing, and self-healing diagnostics**? You are in the right repo:

| Capability / 能力 | `chrome-fleet` (Lite) | `chrome-fleet-pro` |
| :--- | :---: | :---: |
| Windows Win32 Z-Order Picker &amp; macOS `.app` Router | ✅ | ✅ |
| Zero-dep CDP CLI (`list` / `ensure` / `open` / `eval` / `upload` / `find-tab`) | ✅ | ✅ |
| Lazy `chrome-devtools-mcp` wrapper | ✅ | ✅ |
| Extension/site automation baseline (Dev Mode, userScripts, no-prompt downloads) | Opt-in (`--yes`) | **Default ON (`autoApplyPermissions: true`)** |
| **`screenshot` / `pdf` / `wait` / `dialog` CDP commands** | — | ✅ |
| **Unattended `batch_fetch.mjs` (`--url-file`, `--concurrency`, `--retries`)** | — | ✅ |
| **Crash-safe JSONL checkpointing (`--jsonl-out`, `--resume`)** | — | ✅ |
| **Passive XHR/Fetch packet capture (`--capture`, `--save-capture`, `--block-static`)** | — | ✅ |
| **Auto dialog handling (`--dialog accept\|dismiss`) &amp; download dir** | — | ✅ |
| **Cloudflare 5s-shield / Turnstile helper (`--cf-bypass`, no token needed, default ON)** | — | ✅ |
| **云码 (jfbym.com) captcha lane + reCAPTCHA funnel (`--captcha-*`, `--recaptcha*`, bring your own token)** | — | ✅ |
| **Standalone single-page solver CLI `solve.mjs`** | — | ✅ |
| **Human-gate escalation (`pending_human` dead-letter JSONL + optional `--on-gate-webhook`)** | — | ✅ |
| **Doctor v2: `proxyController` `domestic_safe` check + `heal` stale locks (`--kill-batch-orphans`, protects `accounts[]`)** | — | ✅ |
| **Drop-in `templates/AGENTS_RULES.md` unattended autonomy playbook** | — | ✅ |

### Which Repository Should I Pick? / 三个仓库怎么选？

| Repository / 仓库 | Positioning / 定位 |
| :--- | :--- |
| [chrome-fleet](https://github.com/GclPlato3/chrome-fleet) | Lightweight Windows/macOS router, CDP CLI, lazy MCP, **opt-in** permissions (`--yes`) |
| **chrome-fleet-pro** *(this repo)* | Full-power suite with default-on permissions, `batch_fetch.mjs`, Doctor v2 (`heal` safety guards), and latest additions |
| [chrome-fleetv2](https://github.com/GclPlato3/chrome-fleetv2) | Earlier snapshot branched from before commit `558ef3d` (excludes the later solver/webhook additions) |

## Architecture / 全链路架构

![chrome-fleet-pro architecture diagram](./assets/architecture.png)

## Three-Basket Batch Pipeline &amp; Doctor v2 / 无人值守分篮流水线

![chrome-fleet-pro batch pipeline and doctor preview](./assets/pipeline-preview.png)

---

## Quick Start / 快速开始

### 1. Initialize config / 初始化配置 (Node.js ≥ 22, zero `npm install`)

```bash
node scripts/chrome_cdp.mjs init
```

Edit `~/.config/chrome-fleet/accounts.json` (template: [config/accounts.example.json](./config/accounts.example.json)). Optional Pro fields in `doctor`:
- `proxyController`: `{ "url": "http://127.0.0.1:9097", "secretEnv": "PROXY_CTRL_SECRET" }` (generic Mihomo/Clash REST API; token read strictly from env var)
- `batchLockDirs`: array of dedicated batch profile root folders safe to clean with `doctor.mjs heal`

### 2. Unattended batch + passive XHR capture / 无人值守批量抓包

```bash
node scripts/batch_fetch.mjs \
  --account research \
  --url-file urls.txt \
  --concurrency 2 \
  --dialog accept \
  --block-static \
  --capture "/api/" \
  --save-capture out/captures \
  --jsonl-out out/batch.jsonl \
  --resume
```

- Every completed item flushes immediately via `fs.fsyncSync` — crash or Ctrl+C safe.
- Re-running with `--resume` skips `ok: true` URLs and retries only failed/unfinished items.
- Gates are handled in order: Cloudflare 5s-shield/Turnstile helper (no token) → reCAPTCHA funnel → explicit captcha selector. Anything still unsolved is flagged `status: "pending_human"`, appended to `out/batch.jsonl.pending_human.jsonl` (and optionally POSTed to `--on-gate-webhook <url>`), and skipped so the rest of the queue completes cleanly (pass `--on-gate stop` to exit `2` immediately instead).

### 2.5 Solver lane: Cloudflare + 云码 (bring your own token) / 打码与过盾车道

```bash
# Cloudflare 5s shield / Turnstile (no token needed; ON by default, disable with --no-cf-bypass)
node scripts/solve.mjs --account work --url "https://example.com" --challenge auto

# 云码 (jfbym.com) image captcha — buy your own token at jfbym.com, pass it via env/flag/config
export YUNMA_TOKEN="your-own-token"                     # or --yunma-token <token>
node scripts/batch_fetch.mjs --account work --url-file urls.txt \
  --captcha-selector "#captcha-img" --captcha-type 10112 \
  --captcha-input "#captcha-input" --captcha-submit "#submit" \
  --captcha-retry 2 --jsonl-out out/batch.jsonl --resume

# reCAPTCHA v2/v3 token funnel + injection
node scripts/batch_fetch.mjs --account work --url "https://example.com/form" \
  --recaptcha --recaptcha-v3 --recaptcha-action submit --recaptcha-min-score 0.7

# Token helpers (never prints the raw token — masked tail only)
node scripts/batch_fetch.mjs --yunma-types
node scripts/batch_fetch.mjs --yunma-balance
node scripts/doctor.mjs solver [--balance]
```

- **Supported Yunma answer modes**: text (`10110/10111/10112/10113/10203/50103`), sliders (`20110/20111/20112/20113` via `--captcha-slider` / `--captcha-background-selector`), click-the-text / ordered clicks (`30100/30103/30104/88888`), rotation (`900011` via `--captcha-rotate-selector` or slider `--captcha-rotate-px-per-degree`), plus verify + auto refund (`--captcha-verify-js`, `--captcha-fail-text`, `--captcha-retry`, `--no-captcha-refund`).
- **Token resolution order**: `--yunma-token` flag → env `solver.yunma.tokenEnv` (`YUNMA_TOKEN` by default) → `solver.yunma.token` in `~/.config/chrome-fleet/accounts.json` → `~/.config/chrome-fleet/yunma.json` (`{ "token": "..." }`). Optional config fallbacks (defaults shown): `challenge: "auto"`, `humanize: true`, `cloudflare: { bypass: true, timeoutMs: 30000, checkIntervalMs: 2000 }`.
- **Zero personal data in the repo**: no tokens, accounts, emails, or local paths are committed; each user buys their own token at jfbym.com.
- **Exit codes**: `2` challenge with `--challenge stop`, `3` pending_human items / partial failures.

### 3. Enhanced CLI &amp; Doctor v2 / 强化命令与自愈巡检

```bash
# Screenshot, PDF export, wait for selector, and manual dialog control
node scripts/chrome_cdp.mjs screenshot work 0 out/page.png --full-page
node scripts/chrome_cdp.mjs pdf work 0 out/page.pdf
node scripts/chrome_cdp.mjs wait work 0 ".loaded" 15000
node scripts/chrome_cdp.mjs dialog work 0 accept

# Self-healing diagnostics (proxy mode conflict, local services, stale locks)
node scripts/doctor.mjs status
node scripts/doctor.mjs heal --dry-run
node scripts/doctor.mjs heal
node scripts/doctor.mjs heal --kill-batch-orphans   # force-kill browser PIDs matching doctor.batchLockDirs / doctor.orphanMatch
node scripts/doctor.mjs find-tab "github"
```

### 4. Platform Setup &amp; Compatibility / 三平台支持与安装

| Feature / 功能 | Windows | macOS | Linux |
| :--- | :---: | :---: | :---: |
| CDP CLI (`chrome_cdp.mjs`), `batch_fetch.mjs`, `mcp_wrapper.mjs` | ✅ | ✅ | ✅ |
| `doctor.mjs` (`status`, `find-tab`, `heal`, `domestic_safe`) | ✅ (`CIM` / `taskkill`) | ✅ (`ps` / `SIGTERM`→`SIGKILL`) | ✅ (`ps` incl. `/opt/google/chrome/chrome`, `SIGTERM`→`SIGKILL`) |
| Auto binary discovery (`chromeBinary` overrides all) | `Program Files` / `LocalAppData` | `/Applications/Google Chrome.app` | `/opt/google/chrome/chrome`, `/usr/bin/google-chrome*`, `chromium*`, `PATH` |
| Default isolated profile root (`profileDir: null`) | `%LOCALAPPDATA%\ChromeFleet\<key>` | `~/Library/Application Support/ChromeFleet/<key>` | `$XDG_DATA_HOME/chrome-fleet/<key>` (fallback `~/.local/share/chrome-fleet/<key>`) |
| Native picker &amp; active-window router | `windows/build-router.ps1` (`csc.exe`) | `macos/install-macos-app.sh` (`.app`) | CLI-first (`chrome_cdp.mjs ensure <key>`) |

- **Windows**: `powershell -NoProfile -ExecutionPolicy Bypass -File .\windows\build-router.ps1` (prebuilt artifact also available on [GitHub Actions](https://github.com/GclPlato3/chrome-fleet-pro/actions))
- **macOS**: `chmod +x macos/install-macos-app.sh macos/chrome-router.py && ./macos/install-macos-app.sh`
- **Linux**: install Google Chrome or Chromium normally (no build step required). `mcp_wrapper.mjs` automatically checks `nvm` (`../lib/node_modules`), `~/.npm-global/lib/node_modules`, `/usr/local/lib/node_modules`, and `/usr/lib/node_modules` before falling back to `npx`. In rootless/container environments where Chrome sandboxing requires it, add `"extraArgs": ["--no-sandbox"]` to that account in `accounts.json`.

### 5. MCP Integration / MCP 懒启动

```json
{
  "mcpServers": {
    "chrome-work": {
      "command": "node",
      "args": ["/absolute/path/to/chrome-fleet-pro/scripts/mcp_wrapper.mjs", "--account=work"]
    },
    "chrome-research": {
      "command": "node",
      "args": ["/absolute/path/to/chrome-fleet-pro/scripts/mcp_wrapper.mjs", "--account=research"]
    }
  }
}
```

## Security &amp; Ethics / 安全与合规边界

- **Default-on full automation permissions / 默认全开自动化权限**: In `chrome-fleet-pro`, `autoApplyPermissions` defaults to `true`. On each profile's first launch via `chrome_cdp.mjs ensure|open`, `batch_fetch.mjs`, or `mcp_wrapper.mjs` (or anytime via `node scripts/apply_permissions.mjs all`), it automatically enables Developer Mode, extension access flags (`fileAccess`, `incognitoAccess`, `userScriptsAccess`, `ON_ALL_SITES`), allows multiple downloads / clipboard / popups / sound, blocks notification prompts, and disables download "Save As" dialogs — writing a `.chrome-fleet-perms.json` stamp so it runs only once per profile. Set `"autoApplyPermissions": false` in `accounts.json` or pass `--no-auto-perms` to disable. It **never** touches OS password/biometric locks.
- **Safe orphan cleanup (`doctor.mjs heal --kill-batch-orphans`)**: Processes matching any configured `config.accounts[].profileDir` or `--remote-debugging-port=<account.port>` are **always protected** and skipped (`skipped_protected_pids`). `doctor.orphanMatch` entries shorter than 6 characters or matching generic browser terms (`chrome`, `chromium`, `firefox`, `worker`, `node`, etc.) are automatically rejected (`rejected_orphan_match`). On macOS/Linux, cleanup sends `SIGTERM` first before falling back to `SIGKILL`.
- **Token &amp; transport advisory**: Never commit tokens into `accounts.json` — prefer the `YUNMA_TOKEN` environment variable or `~/.config/chrome-fleet/yunma.json` outside any Git repository. Note that the default `api.jfbym.com` endpoints in `lib/yunma.mjs` currently use unencrypted `http://`; if your provider supports TLS, override `solver.yunma.apiUrl` with an `https://` endpoint.
- **Default-on solver lane (bring your own token)**: Cloudflare 5s-shield / Turnstile help is enabled by default (`--no-cf-bypass` to opt out, never needs a token). 云码 captcha / reCAPTCHA funnel lanes call `api.jfbym.com` with **your own token** (flag, env `YUNMA_TOKEN`, or local config outside the repo). Nothing personal is embedded in the repository; empty of a token, the lane silently degrades to `pending_human` escalation.
- **Loopback only (`127.0.0.1`)**: Never expose CDP ports or proxy controller endpoints to untrusted networks.
- **No cookie copying** across profile directories; sign in once per isolated profile.

## License

[MIT](./LICENSE)
