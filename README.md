# 余粮 (YuLiang) — 跨平台本地大模型账号管理与自定义桌宠

**余粮 (YuLiang)**是一款基于 **Tauri 2 (Rust + React/TypeScript)** 构建的跨平台（**Windows / macOS / Linux**）本地优先桌面常驻应用，核心解决**全市场大模型账号的自动识别、统一额度读取、多账号分身管理、重置提醒与多账号高效管理**，并提供**系统托盘 + 透明置顶 Live2D / 自定义素材桌面宠物**及**开源项目嵌入 SDK（适配 `gemron/Termexo` 等）**。

## 核心特性

1. **四层全系统大模型账号自动发现（只读 / Opt-in / SHA-256 指纹去重）**
   - **L1 环境变量 & Shell/PowerShell 配置**：覆盖 40+ 国内外主流模型前缀与变量名（支持 `~/.zshrc`、`~/.bashrc`、`fish`、Windows PowerShell Profile 及自定义项目 `.env` 目录）。
   - **L2 AI 编程工具与本地日志**：自动发现 Claude Code (`~/.claude`)、OpenAI Codex CLI (`~/.codex`)、Antigravity / `agy` (`~/.gemini/antigravity-cli` / `~/.gemini/antigravity`)、Gemini CLI (`~/.gemini`)、GitHub Copilot、Continue、OpenCode。
   - **L3 IDE / 桌面客户端 / 本地引擎**：自动识别 Antigravity IDE、Cursor、Windsurf、Cherry Studio、ChatBox、Ollama (`11434`)、LM Studio (`1234`)。
   - **L4 指纹合并与安全托管**：多来源同一账号自动合并去重，敏感密钥存入系统钥匙串（macOS Keychain / Windows Credential Manager / Linux Secret Service），并在无钥匙串守护进程的极简 Linux 下平滑降级至 `0600` 权限本地加密保险箱。

2. **四级统一额度读取引擎**
   - **Tier 1 官方实时余额/配额 API**：DeepSeek、OpenRouter、硅基流动 (SiliconFlow)、Moonshot (Kimi)、OneAPI / NewAPI / AiHubMix / 302.AI / LiteLLM 兼容中转站、GitHub Copilot、Antigravity (`agy` 本地 Hub / Language Server 实时 5h 与周配额)、Ollama/LM Studio。
   - **Tier 2 速率限制响应头 & 测活探针**：覆盖 OpenAI、Anthropic、Gemini、xAI、Groq、Mistral、智谱 GLM、阿里通义 DashScope、火山方舟 Ark、MiniMax、腾讯混元、百度千帆、零一万物、阶跃星辰等，支持提取 `x-ratelimit-*` 余量并及时发现 401/403 失效 Key。
   - **Tier 3 100% 离线本地日志计量**：直接解析 Claude Code / Codex CLI 本地会话 JSONL，结合内置模型单价表离线估算 5 小时滚动窗口消耗与重置倒计时。
   - **Tier 4 声明式 JSONPath 自定义探针 & 手动周期规则**：无需改代码即可在界面配置任意新模型/私有网关的余额接口与周期重置规则（滚动 N 小时 / 每日 / 每周 / 每月）。

3. **系统托盘 + Live2D 桌面宠物双形态**
   - 常驻系统托盘，悬停实时展示最低余量与最近重置倒计时，关闭主窗口自动隐藏到托盘不中断守护。
   - 透明无边框置顶桌宠：支持导入自定义 Live2D 模型（`.zip` / 文件夹 / `.model3.json` / `.model.json`，内置 Zip-Slip 路径穿越防护），未导入时开箱自带原创 2D 囤粮小仓鼠 **粮宝 (LiangBao)**（头顶发光 AI 稻穗、怀抱「粮」字小饭碗，随余额满度在满碗金光 / 半碗 / 倒扣空碗 / 撒花庆祝 / 打盹间切换 6 种表情并弹出气泡提醒）。
   - **顶部状态栏 + Live2D 双端额度循环轮播**：在 macOS 顶部状态栏（Menu Bar）图标旁、主界面顶部栏及桌宠下方同步轮播所选账号额度（支持滚轮切换、悬停暂停、左右翻页、托盘菜单快捷切下一条/暂停），可在「额度轮播列表」中自由选择「全选全滚动」或勾选自定义滚动账号与排序顺序。

## 本地开发与跨平台构建

### 环境要求
- Node.js 22+ & pnpm
- Rust 1.80+ (`cargo`)
- Linux 额外系统库：`libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev libxdo-dev patchelf`

### 运行与构建
```bash
pnpm install
pnpm tauri dev      # 本地开发运行（Windows / macOS / Linux）
pnpm tauri build    # 构建当前系统原生安装包 (.msi / .dmg / .AppImage / .deb)
pnpm test:rust      # 运行 Rust 核心扫描与额度引擎单元测试
```
