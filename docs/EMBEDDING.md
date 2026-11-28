# 嵌入其他开源项目集成指南（以 `gemron/Termexo` 为例）

LLM Dock 提供**三种零冲突的跨框架嵌入方式**，支持将桌宠模式（含实时额度速览、低余量气泡、重置提醒、拖拽与事件回调）无缝嵌入 **Angular、React、Vue、Svelte、Electron、Tauri 2 或纯 Web 应用**：

| 嵌入方式 | 适用场景 | 是否需要独立运行 LLM Dock | 样式隔离 |
| --- | --- | --- | --- |
| **方式一：`<llm-dock-pet>` Web Component（推荐）** | `gemron/Termexo` (Angular 22 + Tauri 2)、React、Vue、Electron | 可选（`mode="bridge"` 自动连本机；`mode="manual"` 完全由宿主驱动） | Shadow DOM 完全隔离（不与 Tailwind/DaisyUI 冲突） |
| **方式二：透明 `<iframe>` 嵌入** | 任何支持网页视图的桌面/Web 宿主 | 需要（连接 `http://127.0.0.1:47821/embed/pet`） | 浏览器级完全隔离 |
| **方式三：本地 HTTP + SSE Bridge API** | 宿主想用自己的 UI 组件渲染大模型余额 | 需要（连接 `http://127.0.0.1:47821/api/v1/*`） | 宿主完全自控 |

---

## 1. 在 `gemron/Termexo`（Angular 22 + Tauri 2）中嵌入桌宠模式

`gemron/Termexo` 前端基于 **Angular 22 + DaisyUI + Tailwind v4**，后端基于 **Tauri 2**，非常适合直接引入 `@llm-dock/pet-embed` 的 `<llm-dock-pet>` Web Component：

### 步骤 1：在 `apps/desktop-ui` 中安装或链接 SDK
```bash
# 方式 A：发布 npm 后安装
npm --prefix apps/desktop-ui install @llm-dock/pet-embed

# 方式 B：本地联调
npm --prefix apps/desktop-ui install ../llm-dock/packages/pet-embed
```

### 步骤 2：在 Termexo 的根组件（如 `AppComponent`）注册并放置桌宠
```ts
import { Component, CUSTOM_ELEMENTS_SCHEMA } from "@angular/core";
import "@llm-dock/pet-embed"; // 自动注册 <llm-dock-pet>

@Component({
  selector: "app-root",
  standalone: true,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `
    <!-- Termexo 原有工作台布局 -->
    <router-outlet></router-outlet>

    <!-- 嵌入 LLM Dock 桌宠：自动连接本机 127.0.0.1:47821 桥接服务 -->
    <llm-dock-pet
      bridge-url="http://127.0.0.1:47821"
      position="bottom-right"
      draggable="true"
      (llmdock:open-dashboard)="onOpenQuotaDrawer()"
      (llmdock:account-click)="onSelectAgentAccount($event)"
    ></llm-dock-pet>
  `,
})
export class AppComponent {
  onOpenQuotaDrawer() {
    // 可选：打开 Termexo 内部额度抽屉，或直接让 LLM Dock 弹出主面板
  }

  onSelectAgentAccount(event: Event) {
    const account = (event as CustomEvent).detail;
    console.log("用户在桌宠点击了大模型账号：", account);
  }
}
```

### 步骤 3（可选）：宿主离线/直推模式（无需启动独立 LLM Dock）
如果 Termexo 希望直接在自身 Tauri 进程内提供数据给桌宠，只需设置 `mode="manual"` 并推送状态：
```ts
import { mountLLMDockPet } from "@llm-dock/pet-embed";

const pet = mountLLMDockPet({
  mode: "manual",
  position: "bottom-right",
  onRefresh: () => syncTermexoAgentQuotas(),
});

pet.setAccounts([
  { id: "claude", label: "Claude Code", providerName: "Claude Code", remainingPct: 68, health: "healthy" },
  { id: "codex", label: "Codex CLI", providerName: "OpenAI Codex CLI", remainingPct: 18, health: "warning" },
]);

pet.pushAlert({
  title: "⏰ Claude Code 即将重置",
  message: "5 小时滚动窗口还剩 15 分钟重置！",
  mood: "celebrate",
});
```

---

## 2. 在 React / Vue / Electron 中嵌入

### React / Next.js / Vite
```tsx
import { useEffect, useRef } from "react";
import "@llm-dock/pet-embed";

export function WorkspaceWithPet() {
  const petRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const el = petRef.current;
    const handler = () => console.log("打开账号面板");
    el?.addEventListener("llmdock:open-dashboard", handler);
    return () => el?.removeEventListener("llmdock:open-dashboard", handler);
  }, []);

  return <llm-dock-pet ref={petRef} bridge-url="http://127.0.0.1:47821" position="bottom-right" />;
}
```

### 零依赖 1 行 `<iframe>` 嵌入
```html
<iframe
  src="http://127.0.0.1:47821/embed/pet"
  style="position:fixed;right:16px;bottom:16px;width:260px;height:260px;border:0;background:transparent;z-index:9999"
  allowtransparency="true"
></iframe>
```

---

## 3. 本地回环桥接 API 规范（仅监听 `127.0.0.1`）

LLM Dock 默认开启本机嵌入桥接（可在设置中关闭或修改端口，绝不暴露明文 API Key，CORS 仅放行 `localhost` / `127.0.0.1` / `tauri://`）：

| 端点 | 方法 | 说明 |
| --- | --- | --- |
| `/api/v1/health` | `GET` | 桥接服务探活与版本信息 |
| `/api/v1/pet-state` | `GET` | 获取当前桌宠情绪、最低余量与最近重置倒计时 |
| `/api/v1/summary` | `GET` | 获取全局账号健康度与折合总余额汇总 |
| `/api/v1/accounts` | `GET` | 获取脱敏后的所有大模型账号额度列表（无明文密钥） |
| `/api/v1/events` | `GET` (SSE) | 实时订阅 `mood-update`、`accounts-updated`、`alert` 事件流 |
| `/api/v1/refresh` | `POST` | 触发立即刷新所有大模型账号额度 |
| `/api/v1/open-dashboard` | `POST` | 唤起 LLM Dock 主管理窗口 |
| `/embed/pet` | `GET` | 内置免依赖透明桌宠 iframe 页面 |
