<div align="center">

<img src="docs/assets/logo.svg" width="112" height="112" alt="Qclod logo" />

# Qclod

**A native desktop cockpit for Claude Code — on Windows and macOS.**

Tabs and splits, live subagent graphs, context & limit meters, SSH servers, a built-in account-protection tunnel —
everything the `claude` CLI does, with the controls an engineer actually wants on screen.

[![Release](https://img.shields.io/github/v/release/SOJuse/qclod?style=flat-square&color=9d8cff&label=release)](https://github.com/SOJuse/qclod/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/SOJuse/qclod/total?style=flat-square&color=4cc38a)](https://github.com/SOJuse/qclod/releases)
[![CI](https://img.shields.io/github/actions/workflow/status/SOJuse/qclod/ci.yml?branch=main&style=flat-square&label=ci)](https://github.com/SOJuse/qclod/actions/workflows/ci.yml)
![Windows](https://img.shields.io/badge/Windows-x64-0078D6?style=flat-square&logo=windows&logoColor=white)
![macOS](https://img.shields.io/badge/macOS-Apple%20Silicon-000000?style=flat-square&logo=apple&logoColor=white)
![Electron](https://img.shields.io/badge/Electron-33-47848F?style=flat-square&logo=electron&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?style=flat-square&logo=typescript&logoColor=white)

[**Download**](https://github.com/SOJuse/qclod/releases/latest) ·
[Features](#-features) ·
[Install](#-install) ·
[Account protection](#-account-protection) ·
[Development](#-development) ·
[Русский](README.ru.md)

<br/>

<img src="docs/assets/screenshot-chat.png" width="880" alt="Qclod: a chat with tool calls, the context and limits panel, and the status line" />

</div>

---

## ✨ Features

| | |
|---|---|
| 🗂 **Projects, tabs, splits** | Projects and their chats in the sidebar — rename (`F2`), drag to reorder; up to four chats side by side. `⌘K` / `Ctrl+K` searches chats, projects, past conversations (full text), files, templates and actions. |
| 🧠 **Context & limits, live** | Context window breakdown (messages / system prompt / compaction reserve / free), 5-hour and weekly plan limits with reset times, MCP server status — always one glance away. |
| 🤖 **Subagents you can see** | Background agents as a board, a graph or a timeline, each with its own feed. Message an agent, stop one, or stop them all. |
| 🛡 **Permission modes** | `ask` · `accept edits` · `plan` · `auto-yes` · `classifier` · `allow-listed only` · `no checks`. Deny with a reason, edit a plan before approving, allow for the session only. |
| 🔁 **Works while you don't** | Auto-answers after a timeout, resumes after a crash or a hit limit, keeps the machine awake while the agent works, moves a chat to the next account at a limit. |
| 🌐 **SSH servers** | Run the agent on a Linux box through a small relay daemon: it keeps working with your laptop closed, and the chat resumes where it was. Remote files, `@`-mentions, uploads and a terminal. |
| 🔒 **Account protection** | A per-app tunnel (sing-box / Hysteria2) for every local `claude` process with a kill-switch, exit-region check and matching time zone. [More ↓](#-account-protection) |
| 🚀 **Starter prompts** | Your own opening prompts as buttons on an empty chat: one click fills in project, path, branch and date and sends it. |
| 🔗 **In-app viewer** | Claude links and artifacts open in Qclod's own window, through the tunnel; pick the local VPN port yourself. |
| 🧩 **Git panel, templates, voice** | Diff and commit selected files; reusable prompt templates (and “harvest my templates” from your history); local push-to-talk dictation on Windows. |
| 📱 **Remote Control** | Continue the same session from your phone or claude.ai. |

## 📦 Install

Grab the latest build from **[Releases](https://github.com/SOJuse/qclod/releases/latest)**. A Claude **Pro / Max** subscription or an API key is required.

<details>
<summary><b>🪟 Windows (x64)</b></summary>

1. Download `Qclod-X.Y.Z-setup.exe` and run it.
2. SmartScreen may say *“Windows protected your PC”* → **More info** → **Run anyway** (the installer is built by GitHub Actions from this repo, but it is not code-signed).
3. Updates are downloaded automatically; a portable `Qclod.exe` is also available.

</details>

<details>
<summary><b>🍎 macOS (Apple Silicon, macOS 11+)</b></summary>

1. Download `Qclod-X.Y.Z-arm64.dmg`, drag **Qclod** to *Applications*.
2. First launch: macOS cannot verify the app → **Done**, then *System Settings → Privacy & Security → Open Anyway*.
3. If macOS says the app is “damaged”: `xattr -dr com.apple.quarantine /Applications/Qclod.app`.
4. Qclod reads `PATH` from your login shell, so a `claude` installed from the terminal is found automatically.

The app is ad-hoc signed only (no Apple Developer ID).

</details>

**First run:** press **Install** (Qclod installs Claude Code), then **Sign in** — a browser opens, Qclod notices the login by itself. Done.

## 🔒 Account protection

Inspired by [claude-cage](https://github.com/Lee-xeo/Claude-Cage), but without a VM: Qclod routes **only Claude Code** through its own tunnel and keeps everything else on your normal network.

```
┌─────────────── your computer ───────────────┐
│  claude (chats, login, terminal) ──┐         │
│                                    ▼         │
│                    127.0.0.1 proxy (sing-box)│──► Hysteria2 server ──► api.anthropic.com
│  browser, other apps ──► normal network      │
└──────────────────────────────────────────────┘
```

| Layer | What it does |
|---|---|
| **Single exit** | Every local `claude` process — chats, `claude auth login`, status/logout, “Open terminal” — gets the tunnel's proxy. Your own `HTTPS_PROXY` is stripped so it can't leak around it. |
| **Fail-closed** | Tunnel down → Claude waits at a dead local proxy instead of going direct. |
| **Exit-region check** | The exit IP's country and time zone are looked up *through the tunnel*. An exit in a region Anthropic does not serve is flagged; a country jump since last time is flagged too. |
| **Time zone & locale** | Claude Code gets the exit region's `TZ` and an `en_US.UTF-8` locale, so what it reports matches where it appears to be. |
| **Strict mode** | Kill-switch: no local Claude process starts at all without a configured, enabled tunnel, or through an exit in an unsupported region. Also disables Claude Code telemetry and error reporting. |

Configure it in **Settings → VPN** (paste a `hysteria2://` link). The sidebar shows the exit country at all times.

<p align="center">
  <img src="docs/assets/screenshot-account-guard.png" width="760" alt="Settings → VPN: exit IP, country and time zone, region verdict, kill-switch state" />
</p>

## ⌨️ Shortcuts

| Action | macOS | Windows |
|---|---|---|
| Search everything | `⌘K` | `Ctrl+K` |
| New / close chat | `⌘T` / `⌘W` | `Ctrl+T` / `Ctrl+W` |
| Next / previous chat | `⌃Tab` / `⌃⇧Tab` | `Ctrl+Tab` / `Ctrl+Shift+Tab` |
| Open side by side | `⌘⇧↩` | `Ctrl+Shift+Enter` |
| Side panel / sidebar | `⌘\` / `⌘B` | `Ctrl+\` / `Ctrl+B` |
| Past conversations | `⌘Y` | `Ctrl+H` |
| Cycle permission mode | `⇧Tab` | `Shift+Tab` |
| Settings | `⌘,` | `Ctrl+,` |

<p align="center">
  <img src="docs/assets/screenshot-palette.png" width="760" alt="The ⌘K palette: chats, projects, past conversations, files and actions" />
</p>

## 🏗 Architecture

```mermaid
flowchart LR
  subgraph App["Qclod (Electron)"]
    R["Renderer<br/>React + Zustand"] <-->|typed IPC| M["Main process"]
    M --> S["AgentSession<br/>Claude Agent SDK"]
    M --> V["VPN service<br/>sing-box"]
    M --> H["SSH host manager"]
  end
  S -->|spawns| C["claude CLI"]
  C -->|HTTPS_PROXY| V
  H -->|ssh| D["qclod-relay daemon<br/>(Linux x64/arm64)"]
  D --> C2["claude CLI on the server"]
```

| Path | What lives there |
|---|---|
| `src/main` | Electron main: sessions, tabs, accounts, VPN, SSH, git, files, updates |
| `src/renderer` | The window: React components, design tokens (`styles/tokens.css`), palette, markdown |
| `src/relay` | The server-side relay daemon, shipped as a single-executable Node app |
| `src/core` | Platform-free logic shared by the app and the relay (autonomy, file index) |
| `src/shared` | Types and pure helpers used on both sides of IPC |
| `tests/` | `unit` (Vitest, ~3.5k tests), `e2e` (Playwright on the real window with a fake SDK), `integration` (real sshd loop) |

## 🛠 Development

Requirements: **Node 22+**, npm. Works from a Mac or a Windows machine.

```bash
npm ci
npm run dev            # the app with hot reload
npm run dev:mac        # the same, showing the Mac look on Windows (dev:win: the reverse)
npm run typecheck
npx vitest run         # unit tests
npm run test:e2e       # builds the e2e bundle, drives the real window against a fake SDK
npm run test:visual    # compares the main screens with the pixel baselines of this system
npm run mac:shots      # downloads what the Mac runner drew for the current branch
```

Every e2e run talks to a **fake Claude Agent SDK** (`tests/fixtures/fake-sdk`) — no account, no tokens, deterministic.

**One codebase, two systems.** The full guide — the daily loop, how the Mac is checked without a Mac, pixel baselines, the rule for platform code, the release checklist — is in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) (in Russian).

- Every pull request and push to `main` runs `typecheck` + unit tests, the e2e suite and the pixel baselines on **macOS and Windows** (`.github/workflows/ci.yml`); all of it gates the merge.
- Push a branch named `ci/<anything>` to get full installers (`.exe` + `.dmg`) as workflow artifacts without publishing a release.
- To click through the Windows build by hand on Apple Silicon, use Windows 11 ARM in Parallels/UTM — it runs the x64 installer through emulation.
- Shortcuts in e2e use `ControlOrMeta+…`, so the same spec runs on both platforms.

**Building installers:**

```bash
npm run dist           # Windows: NSIS installer + portable exe
npm run dist:mac       # macOS: arm64 DMG (on a Mac)
```

**Releasing:** bump `version` in `package.json`, commit, then `git tag vX.Y.Z && git push --tags`. The `release` workflow builds the relay (Linux x64/arm64), then Windows, then macOS, and publishes them in that order.

## ⚠️ Known limitations

- No Linux desktop build (a Linux server works fine over SSH).
- Voice input is Windows-only for now.
- Installers are not code-signed.

## 🗑 Uninstall

- **Windows:** *Settings → Apps → Qclod → Uninstall*.
- **macOS:** move Qclod to the Trash; app data lives in `~/Library/Application Support/Qclod`.

Conversations stay in Claude Code — Qclod does not keep its own copies. The server relay lives in `~/.qclod/`.

---

<div align="center">
<sub>Built by <a href="https://github.com/SOJuse">SOJuse</a> · not affiliated with Anthropic</sub>
</div>
