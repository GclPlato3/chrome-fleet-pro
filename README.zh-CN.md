<p align="center">
  <img src="./assets/hero-banner.png" alt="chrome-fleet-pro — 强化版零弹窗多账号 Chrome 路由与无人值守 CDP 批处理套件" width="100%" />
</p>

<h1 align="center">chrome-fleet-pro</h1>

<p align="center">
  <strong>强化版零弹窗多账号 Chrome 路由、无人值守 CDP 批处理 / XHR 被动抓包、自愈巡检与 MCP 懒启动工具箱（Windows &amp; macOS）。</strong><br/>
  <em>Full-power zero-prompt multi-account Chrome automation suite for AI agents (Chrome 136+).</em>
</p>

<p align="center">
  <a href="https://github.com/GclPlato3/chrome-fleet-pro/actions"><img src="https://github.com/GclPlato3/chrome-fleet-pro/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <img src="https://img.shields.io/badge/Node.js-%E2%89%A522%20(0%20deps)-339933?logo=node.js&logoColor=white" alt="Node.js >= 22" />
  <img src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-0284c7" alt="Platforms" />
  <img src="https://img.shields.io/badge/Chrome-136%2B%20Zero--Prompt-4285F4?logo=googlechrome&logoColor=white" alt="Chrome 136+" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-f59e0b" alt="MIT License" /></a>
</p>

<p align="center">
  <a href="./README.md">English / 双语主页</a> · <a href="./README.zh-CN.md">简体中文</a> · <a href="./skills/chrome-fleet-pro/SKILL.md">Agent SKILL.md</a> · <a href="./templates/AGENTS_RULES.md">AGENTS_RULES.md</a> · <a href="https://github.com/GclPlato3/chrome-fleet">轻量版 (chrome-fleet)</a>
</p>

---

## 相比轻量版 `chrome-fleet` 强化了什么？

只需要多账号选号器、基础 CLI 和 MCP 懒启动请看 [chrome-fleet](https://github.com/GclPlato3/chrome-fleet)；需要**过夜无人值守批处理、断电续跑、XHR 被动抓包、`pending_human` 人工待办分篮与自愈清理**请用本仓库：

- **无人值守批处理引擎 `scripts/batch_fetch.mjs`**（零依赖 Node.js ≥ 22）：
  - `--url` / `--url-file` / `--concurrency` / `--retries`（单条硬超时隔离，不拖垮队列）
  - `--jsonl-out` 每条完成即 `fsync` 落盘，加 `--resume` 自动跳过已完成 `ok: true` 的 URL
  - `--capture` / `--capture-regex` / `--capture-method` / `--save-capture` 被动 XHR/fetch 抓包并按包落盘 JSON + `index.jsonl`
  - `--dialog accept|dismiss` 自动放行弹窗、`--block-static` / `--block-css` / `--block-regex` 拦截冗余资源、`--console` / `--console-out` 捕获控制台异常、`--download-dir` 免对话框直存、`--click` / `--scroll` / `--export-session` 动作与会话导出
  - 遇登录/人机验证关口时先走「过盾 → 云码」求解；仍失败时标为 `status: "pending_human"` 收入 `.pending_human.jsonl` 人工待办篮（可选 `--on-gate-webhook` 推送事件），立即继续跑下一条
- **打码 / 过盾车道（Node 原生，零依赖 CDP）**：
  - Cloudflare 五秒盾 / Turnstile 辅助默认开启（`--cf-bypass` / `--no-cf-bypass`、`--cf-timeout`、`--cf-check-interval`，无需 token）
  - 云码（jfbym.com）全套题型：识别 `101xx`、滑块 `20110–20113`、点选 `301xx/88888`、旋转 `900011`、验证与失败自动退分、重试；reCAPTCHA v2/v3 token 漏斗与注入（`--recaptcha*`）
  - Token 自带：`--yunma-token` > 环境变量 `YUNMA_TOKEN` > 本机 `accounts.json` `solver.yunma.token` > `~/.config/chrome-fleet/yunma.json`（仓库零个人信息；没 token 自动退回 `pending_human`）
  - 独立单页求解 CLI：`scripts/solve.mjs`（`--url ... --cf-bypass --captcha-selector ...` / `--recaptcha`）
- **增强型 CLI `scripts/chrome_cdp.mjs`**：新增 `screenshot [--full-page]`、`pdf`、`wait <selector>`、`dialog accept|dismiss`、`batch`
- **自愈巡检 Doctor v2 `scripts/doctor.mjs`**：
  - 可选 `doctor.proxyController`（通用 Mihomo/Clash REST API，密钥仅从环境变量读取）自动识别 `global` 全局模式并提示 `domestic_safe: false`
  - `doctor.mjs solver [--balance]` 查看求解器就绪状态与云码余额（仅显示掩码 token）
  - `doctor.mjs heal [--dry-run] [--kill-batch-orphans]` 安全清理已配置 `batchLockDirs` 中的僵死锁文件；`--kill-batch-orphans` 按 `doctor.batchLockDirs` / `doctor.orphanMatch` 清理批处理浏览器进程，**自动保护所有已配置 `accounts[]` 存活档案**并拒绝过短（`<6` 字符）或过于宽泛的匹配词（返回 `skipped_protected_pids` / `rejected_orphan_match`）
- **三个仓库关系说明**：
  - [chrome-fleet](https://github.com/GclPlato3/chrome-fleet)：轻量纯净版（路由器 + CDP CLI + 懒启动 MCP，权限默认 Opt-in `--yes`）
  - **chrome-fleet-pro**（本仓库）：强化版全量工具箱（含 `batch_fetch.mjs`、默认全开权限、Doctor v2 防误杀保护与最新合入功能）
  - [chrome-fleetv2](https://github.com/GclPlato3/chrome-fleetv2)：`558ef3d` 之前分叉出去的早期快照，不含后续合入的求解器与 webhook 等改动
- **可复用 Agent 规则模板**：[skills/chrome-fleet-pro/SKILL.md](./skills/chrome-fleet-pro/SKILL.md) 与 [templates/AGENTS_RULES.md](./templates/AGENTS_RULES.md)

## 全链路架构

![chrome-fleet-pro 全链路架构图](./assets/architecture.png)

## 无人值守分篮流水线与 Doctor v2 预览

![chrome-fleet-pro 批处理分篮与自愈巡检预览](./assets/pipeline-preview.png)

---

## 快速开始

```bash
# 1. 初始化配置（~/.config/chrome-fleet/accounts.json，不会提交到 Git）
node scripts/chrome_cdp.mjs init

# 2. 巡检 + 过夜批处理 + 被动抓包 + 断点续跑
node scripts/doctor.mjs status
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

# 3. 强化 CLI：截图 / PDF / 等待元素 / 弹窗放行
node scripts/chrome_cdp.mjs screenshot work 0 out/page.png --full-page
node scripts/chrome_cdp.mjs pdf work 0 out/page.pdf
node scripts/chrome_cdp.mjs wait work 0 ".loaded" 15000

# 4. 安全清理批处理僵死锁文件（可强制清理占用进程）
node scripts/doctor.mjs heal --dry-run
node scripts/doctor.mjs heal
node scripts/doctor.mjs heal --kill-batch-orphans

# 5. 打码 / 过盾（自带云码 token；CF 过盾无需 token）
node scripts/solve.mjs --account work --url "https://example.com" --challenge auto
node scripts/batch_fetch.mjs --account work --url "https://example.com" --captcha-selector "#captcha" --captcha-input "#answer" --captcha-submit "#go" --jsonl-out out/batch.jsonl --resume
node scripts/batch_fetch.mjs --yunma-types
node scripts/doctor.mjs solver
```

### 三平台支持与安装（Windows / macOS / Linux）

| 能力 | Windows | macOS | Linux |
| :--- | :---: | :---: | :---: |
| CDP CLI / `batch_fetch.mjs` / `mcp_wrapper.mjs` | ✅ | ✅ | ✅ |
| `doctor.mjs`（含 `heal` 防误杀与 `domestic_safe`） | ✅（`CIM` / `taskkill`） | ✅（`ps` / `SIGTERM`→`SIGKILL`） | ✅（识别 `/opt/google/chrome/chrome` / `SIGTERM`→`SIGKILL`） |
| 浏览器自动探测（`chromeBinary` 可覆盖） | `Program Files` / `LocalAppData` | `/Applications/Google Chrome.app` | `/opt/google/chrome/chrome`、`google-chrome*`、`chromium*`、`PATH` |
| 默认隔离档案目录（`profileDir: null`） | `%LOCALAPPDATA%\ChromeFleet\<key>` | `~/Library/Application Support/ChromeFleet/<key>` | `$XDG_DATA_HOME/chrome-fleet/<key>`（默认 `~/.local/share/chrome-fleet/<key>`） |
| 原生选号器与跟窗路由 | `windows/build-router.ps1`（`csc.exe`） | `macos/install-macos-app.sh`（`.app`） | 命令行直开（`chrome_cdp.mjs ensure <key>`） |

- **Windows**：`powershell -NoProfile -ExecutionPolicy Bypass -File .\windows\build-router.ps1`（也可在 [Actions](https://github.com/GclPlato3/chrome-fleet-pro/actions) 下载现成产物）
- **macOS**：`chmod +x macos/install-macos-app.sh macos/chrome-router.py && ./macos/install-macos-app.sh`
- **Linux**：正常安装 Google Chrome 或 Chromium 即可直接运行（免编译）；`mcp_wrapper.mjs` 会自动查找 `nvm`、`~/.npm-global/lib/node_modules`、`/usr/local/lib/node_modules` 与 `/usr/lib/node_modules` 中的全局 `chrome-devtools-mcp`，否则回退 `npx`。容器环境如需关闭沙盒，可在对应账号的 `extraArgs` 中加 `"--no-sandbox"`。

## 安全与合规边界

- **默认全开自动化权限（`autoApplyPermissions: true`）**：首次通过 `chrome_cdp.mjs ensure|open`、`batch_fetch.mjs`、`mcp_wrapper.mjs` 拉起某个档案时，会自动一次性配置开发者模式、扩展全权限（`fileAccess` / `incognitoAccess` / `userScriptsAccess` / `ON_ALL_SITES`）与无弹窗站点/下载权限（多下载、剪贴板、弹窗、声音允许，拦截通知，免“另存为”），并写入 `.chrome-fleet-perms.json` 标记避免重复开页；新装扩展后随时可跑 `node scripts/apply_permissions.mjs all` 刷新（无需 `--yes`）。如需关闭，在 `accounts.json` 设 `"autoApplyPermissions": false` 或传 `--no-auto-perms`。**不会**修改系统级密码/生物识别锁。
- **`doctor.mjs heal --kill-batch-orphans` 防误杀保护**：命中任何 `config.accounts[].profileDir` 或 `--remote-debugging-port=<account.port>` 的进程会被**强制跳过并保留**（输出于 `skipped_protected_pids`）；`orphanMatch` 中少于 6 字符或过于宽泛的词（如 `chrome` / `worker` / `node`）会被自动拒绝（输出于 `rejected_orphan_match`）；macOS/Linux 上优先发送 `SIGTERM`，未退出再升级 `SIGKILL`。
- **Token 与传输安全提示**：请勿将任何真实 Token 写入 `accounts.json`（推荐通过环境变量 `YUNMA_TOKEN` 或仓库外的 `~/.config/chrome-fleet/yunma.json` 提供）；另请注意 `lib/yunma.mjs` 的默认 `api.jfbym.com` 地址目前为明文 `http://`，如服务商支持 HTTPS，建议通过 `solver.yunma.apiUrl` 覆盖为 `https://` 地址。
- **默认全开求解车道（token 自带）**：Cloudflare 五秒盾 / Turnstile 辅助默认开启（`--no-cf-bypass` 可关闭，无需 token）。云码 / reCAPTCHA 车道用**你自己的 token**（`--yunma-token`、环境变量 `YUNMA_TOKEN` 或仓库外的本机配置），仓库内零 token / 零账号 / 零本地路径；没有 token 时自动退回 `pending_human` 人工待办篮。
- **仅绑定本机回环 `127.0.0.1`**：切勿将 CDP 或代理控制器端口暴露到公网。
- **不跨目录拷贝 Cookies**；各独立档案正常登录一次即可。

## 许可证

[MIT](./LICENSE)
