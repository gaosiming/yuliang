# 开放本地额度桥接协议（Open Local Quota Bridge v1）与 Termexo 解耦接入指南

**余粮 (YuLiang)** 与 [`gemron/Termexo`](https://github.com/gemron/Termexo) 等开源桌面工作台遵循**业务完全解耦、零明文密钥暴露、严格回环 (`127.0.0.1`)** 的开放本地桥接协议：

* **宿主侧零强依赖**：Termexo 等宿主无需在 `package.json` 引入任何余粮私有包，仅通过标准 `127.0.0.1` HTTP + SSE 接口即可接入。
* **默认关闭、按需开启**：未启用桥接或余粮未运行时，宿主零报错、零性能损耗，在手机远程只读模式下自动静默禁用。
* **数据契约直通**：余粮 `/api/v1/provider-quotas`（别名 `/api/v1/termexo/quotas`）直接输出符合 Termexo `ProviderQuota[]` 契约的 JSON（已自动将余粮的“剩余 %”转换为 Termexo 的“已用 `percent`”，将 ISO 时间转换为 Unix 毫秒 `resetsAt`，并拆分 `5h 瞬时池` 与 `1w 周粮仓` 双条目）。

---

## 1. 本地回环桥接 API 规范（v1，仅监听 `127.0.0.1:47821`）

CORS 仅放行 `http(s)://127.0.0.1*`、`http(s)://localhost*`、`tauri://*`、`http(s)://tauri.localhost*` 与 `app://*`，绝不返回明文 API Key。

| 端点 | 方法 | 说明 |
| --- | --- | --- |
| `/api/v1/health` | `GET` | 探活与能力声明（返回 `protocolVersion: 1`、`capabilities`） |
| `/api/v1/provider-quotas` | `GET` | **推荐（解耦协议）**：输出标准 `ProviderQuota[]`（含 5h / 1w 双窗口、`percent` 为已用占比、`resetsAt` 为毫秒时间戳、`profileId` 带 `yuliang:` 前缀） |
| `/api/v1/termexo/quotas` | `GET` | `/api/v1/provider-quotas` 兼容别名 |
| `/api/v1/carousel` | `GET` | 返回用户配置的「额度轮播列表」与切换间隔，供宿主同步轮播 |
| `/api/v1/accounts` | `GET` | 返回余粮原生脱敏 `AccountRecord[]`（含 `quotaWindows`） |
| `/api/v1/pet-state` | `GET` | 返回当前桌宠情绪、最低余量与最近重置倒计时 |
| `/api/v1/summary` | `GET` | 返回全局账号健康度与折合总余额汇总 |
| `/api/v1/events` | `GET` (SSE) | 实时推送 `mood-update`、`quotas-updated`、`accounts-updated`、`alert` 事件流 |
| `/api/v1/refresh` | `POST` | 触发立即刷新所有大模型账号额度 |
| `/api/v1/open-dashboard` | `POST` | 唤起余粮主管理窗口 |
| `/api/v1/open-carousel` | `POST` | 唤起余粮「额度轮播列表」配置页 |
| `/api/v1/external-event` | `POST` | 接收宿主推送的状态事件（如 `agent.rate_limited`、`task.completed`）并联动粮宝桌宠提醒 |
| `/embed/pet` | `GET` | 自包含透明伴侣桌宠 iframe（内置粮宝 + 5h/1w 轮播条，零宿主依赖） |

---

## 2. 在 `gemron/Termexo` 中接入余粮（完全解耦模式）

Termexo 已支持通过「外部额度桥接（External Quota Bridge）」接入任何符合上述开放协议的本地额度工具：

1. 启动余粮桌面端（默认监听 `http://127.0.0.1:47821`，可在余粮设置中调整端口或开关）。
2. 在 Termexo 中打开 **设置 → 外部额度桥接**，点击 **「余粮 (YuLiang)」** 预设（或填入任意 `http://127.0.0.1:<port>`），开启桥接。
3. **数据合并规则**：Termexo 原生读取成功的供应商卡片保持优先；余粮扫描到的中转站（OneAPI / NewAPI / OpenRouter / 硅基流动 / 302.AI / AiHubMix）、本地引擎与多账号分身自动并入右侧 Inspector「供应商余量」；若 Termexo 原生条目因报错无法读取，也会自动由余粮数据补位。
4. **可选伴侣浮窗**：开启「显示伴侣桌宠浮窗」后，Termexo 仅在本地桌面模式懒加载一个透明 `<iframe src="http://127.0.0.1:47821/embed/pet">`，零样式冲突、零打包体积增量，关闭余粮或切换手机远程模式时自动隐藏。

---

## 3. 在其他 Web / React / Vue / Electron 项目中嵌入 `<yuliang-pet>`

如需直接在任意前端应用中嵌入 Web Component，可使用 `@yuliang/pet-embed`（Shadow DOM 样式完全隔离，并导出 `fromProviderQuotas` / `toProviderQuotas` 双向协议转换器）：

```tsx
import "@yuliang/pet-embed";

export function WorkspaceWithPet() {
  return (
    <yuliang-pet
      bridge-url="http://127.0.0.1:47821"
      position="bottom-right"
      draggable="true"
    />
  );
}
```

或使用 1 行零依赖 `<iframe>`：

```html
<iframe
  src="http://127.0.0.1:47821/embed/pet"
  style="position:fixed;right:16px;bottom:16px;width:248px;height:248px;border:0;background:transparent;z-index:9999"
  allowtransparency="true"
></iframe>
```
