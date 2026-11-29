<p align="center">
  <img src="docs/media/hero-banner.jpg" alt="YuLiang Hero" width="100%" />
</p>

<h1 align="center">余粮 · YuLiang</h1>

<p align="center">
  跨平台本地大模型额度管家与不打扰的桌宠搭子
</p>

<p align="center">
  <a href="README.md">简体中文</a> ·
  <a href="README_EN.md">English</a> ·
  <a href="https://gaosiming.github.io/yuliang/">项目宣传页</a> ·
  <a href="https://github.com/gaosiming/yuliang/releases">下载安装包</a>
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

> 完整 1080p 宣传视频：[`docs/media/yuliang-promo.mp4`](docs/media/yuliang-promo.mp4) · 交互宣传页：[`docs/index.html`](docs/index.html)

## 为什么做余粮

每天同时使用 **Claude Code、Codex CLI、Antigravity (agy)、Cursor、DeepSeek、OpenRouter** 等多个大模型工具和 API 账号时，最常见的问题是：写代码写到一半突然 429 限流，或者不知道 5 小时滚动窗口何时重置。

**余粮 (YuLiang)** 基于 **Tauri 2 + Rust** 构建，纯本地运行：

- **启动静默驻留**：默认不弹出主窗口，仅在顶部状态栏 / 系统托盘显示实时额度与桌宠；隐藏桌宠后仅保留状态栏信息。
- **不打扰的办公搭子**：拖到屏幕左/右/上/下任一边缘自动贴边偷看，不占工作区；鼠标靠近时跳出互动，移开自动缩回。
- **所有凭证仅留本机**：零云端服务器，密钥存入系统钥匙串（macOS Keychain / Windows Credential Manager / Linux Secret Service）。

## 核心功能

| 模块 | 说明 |
| :--- | :--- |
| **本地账号扫描** | 一键只读扫描环境变量、Shell 配置、Claude Code、Codex CLI、Antigravity (`agy`)、Gemini CLI、Cursor、Windsurf、Cherry Studio、Ollama、LM Studio 等，自动按 SHA-256 指纹去重与多账号分身识别。 |
| **四级额度读取** | 支持官方余额 API（DeepSeek / OpenRouter / 硅基流动 / Moonshot / OneAPI / NewAPI / AGY 双窗口）、响应头速率探测、Claude/Codex 离线日志计量与自定义 JSONPath 探针；全局支持 **余量 / 已用** 双视角切换。 |
| **状态栏 + 桌宠轮播** | 顶部状态栏与桌宠底部同步轮播所选账号，按钮精准翻页与暂停，支持自定义排序。 |
| **余额联动桌宠** | 内置 **粮宝 (LiangBao)** 与 **星巡 Nova-7**，支持导入 Live2D 与自定义素材包；动态同步全平台应用图标；单击/双击互动与自动动作直接与余额充裕、偏低、告急、重置状态挂钩。 |
| **四边磁吸贴边** | 原生系统指针驱动拖拽与悬停检测，靠边实时磁吸预览，松手吸附贴边偷看，悬停跳出，移开自动缩回。 |
| **系统通知代理与事件捕捉** | 托管 macOS / Windows / Linux 系统通知到桌宠气泡（支持白/黑名单、隐私词过滤与点击唤起源应用）；自动捕捉本地 AGY / Claude / Codex 日志与额度变动；本地 `0600` 信任握手实现零弹窗授权。 |
| **多语言与社区翻译** | 内置简体中文（默认）与 English，支持跟随系统语言，并在设置中支持导出模板与导入第三方 `.json` 语言包。 |
| **嵌入式 SDK** | 提供独立 Web Component `<yuliang-pet>`（[`packages/pet-embed`](packages/pet-embed)），可嵌入 React / Vue / Angular / Electron / Tauri 项目（如 Termexo）。 |

## 下载安装

前往 [Releases](https://github.com/gaosiming/yuliang/releases) 或 GitHub Actions 构建产物下载对应平台安装包：

- **macOS (Apple Silicon / Intel)**：`.dmg`
- **Windows (x64)**：`.msi` / `.exe`
- **Linux (x64)**：`.AppImage` / `.deb`

## 本地开发与构建

### 环境要求

- Node.js 22+ & `pnpm`
- Rust 1.80+ (`cargo`)
- Linux 需安装：`libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev libxdo-dev patchelf`

### 常用命令

```bash
pnpm install
pnpm tauri dev          # 本地热更新开发
pnpm tauri build        # 构建当前平台原生安装包
pnpm test:rust          # 运行 Rust 核心单元测试
pnpm build              # 前端 TypeScript 检查与构建
```

## 文档与扩展

- [多语言与翻译贡献指南](src/i18n/README.md)
- [自定义桌宠素材规范](docs/PET_CUSTOMIZATION.md)
- [外部项目嵌入 SDK 文档 (`<yuliang-pet>`)](docs/EMBEDDING.md)
- [安全与本地隐私说明](SECURITY.md)
- [参与贡献指南](CONTRIBUTING.md)

## License

[MIT](LICENSE) © 2026 YuLiang Contributors
