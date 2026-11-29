<p align="center">
  <img src="docs/media/hero-banner.jpg" alt="YuLiang Hero" width="100%" />
</p>

<h1 align="center">YuLiang (余粮)</h1>

<p align="center">
  Local-first cross-platform AI quota tracker &amp; unobtrusive desktop buddy
</p>

<p align="center">
  <a href="README.md">简体中文</a> ·
  <a href="README_EN.md">English</a> ·
  <a href="https://gaosiming.github.io/yuliang/">Landing Page</a> ·
  <a href="https://github.com/gaosiming/yuliang/releases">Releases</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%20%7C%20Linux-0f172a?style=flat-square" alt="Platform" />
  <img src="https://img.shields.io/badge/Stack-Tauri%202%20%2B%20Rust%20%2B%20React-1e293b?style=flat-square" alt="Tech Stack" />
  <img src="https://img.shields.io/badge/Privacy-100%25%20Local--First-065f46?style=flat-square" alt="Local First" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-0369a1?style=flat-square" alt="MIT License" /></a>
</p>

---

<p align="center">
  <img src="docs/media/yuliang-preview.gif" alt="YuLiang Product Preview" width="92%" />
</p>

> Full 1080p promo video: [`docs/media/yuliang-promo.mp4`](docs/media/yuliang-promo.mp4) · Interactive showcase page: [`docs/index.html`](docs/index.html)

## Why YuLiang

When working daily across **Claude Code, Codex CLI, Antigravity (agy), Cursor, DeepSeek, OpenRouter**, and relay accounts, hitting an unexpected `429` mid-flow or losing track of rolling 5-hour reset windows breaks focus.

**YuLiang** is a lightweight **Tauri 2 + Rust** desktop utility built around three principles:

- **Silent launch**: Starts directly in the menu bar / system tray (plus optional desktop pet) without popping open a main window.
- **Zero-distraction office buddy**: Drag the pet to any of the four screen edges to tuck into stealth-peek mode; hover to spring out and interact, move away to retract.
- **100% Local-First**: Zero cloud backend. API keys live strictly in your OS keychain (macOS Keychain / Windows Credential Manager / Linux Secret Service).

## Features

| Area | Highlights |
| :--- | :--- |
| **Local Discovery** | Read-only scan of env vars, shell profiles, Claude Code, Codex CLI, Antigravity (`agy`), Gemini CLI, Cursor, Windsurf, Cherry Studio, Ollama, and LM Studio with SHA-256 deduplication and multi-profile support. |
| **4-Tier Quota Engine** | Official balance APIs (DeepSeek, OpenRouter, SiliconFlow, Moonshot, OneAPI/NewAPI, AGY 5h/1w windows), rate-limit header probes, 100% offline Claude/Codex JSONL log estimation, and custom JSONPath probes. Global **Remaining / Used** view switcher. |
| **Menu Bar & Pet Ticker** | Synchronized menu bar and pet quota carousel with crisp button controls and customizable account ordering. |
| **Quota-Linked Mascots** | Built-in **LiangBao** and **Nova-7** plus Live2D & custom sprite pack support. Dynamic cross-platform app icons match the active mascot. Click/double-click interactions and idle animations dynamically react to remaining quota and resets. |
| **4-Edge Magnetic Docking** | OS-cursor-driven dragging with live edge preview rails, stealth-peek rim poses, flicker-free native hover pop-out, and automatic retract. |
| **OS Notification Proxy & Event Capture** | Route macOS / Windows / Linux system notifications to interactive pet bubbles (allow/block lists, privacy keyword filters, click-to-focus source app). Auto-watch local LLM logs and use `0600` local trust handshakes for zero-popup pairing. |
| **Extensible i18n** | Built-in Simplified Chinese and English with system-locale auto-detection, plus runtime JSON language pack import and template export for community translations. |
| **Embeddable SDK** | Framework-agnostic `<yuliang-pet>` Web Component ([`packages/pet-embed`](packages/pet-embed)) for React, Vue, Angular, Electron, and Tauri apps. |

## Download

Grab installers for macOS (Apple Silicon / Intel), Windows (x64), and Linux (AppImage / DEB) from [Releases](https://github.com/gaosiming/yuliang/releases).

## Development

```bash
pnpm install
pnpm tauri dev          # Local development
pnpm tauri build        # Build native installer
pnpm test:rust          # Run Rust unit tests
pnpm build              # TypeScript check + production build
```

## Documentation

- [Translations & Community Language Packs](src/i18n/README.md)
- [Custom Pet Pack Guide](docs/PET_CUSTOMIZATION.md)
- [Embeddable Pet SDK (`<yuliang-pet>`)](docs/EMBEDDING.md)
- [Security Policy](SECURITY.md)
- [Contributing Guide](CONTRIBUTING.md)

## License

[MIT](LICENSE) © 2026 YuLiang Contributors
