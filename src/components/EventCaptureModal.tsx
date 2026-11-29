import React, { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  Activity,
  BellRing,
  Check,
  Copy,
  ExternalLink,
  FileSearch,
  KeyRound,
  Play,
  Plus,
  Radar,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  VolumeX,
  X,
} from "lucide-react";
import { api, isTauriRuntime } from "../api";
import { useI18n } from "../i18n";
import { PET_ACTIONS, PET_MOODS, type PetActionId } from "./petMotion";
import type {
  AccountRecord,
  AppSettings,
  BroadcastPairingMode,
  CapturedEventLog,
  EventCaptureRule,
  LocalTrustInfo,
  OsNotificationProxyConfig,
  OsNotificationProxyStatus,
  PendingPairingRequest,
  PetMood,
  ProxiedOsNotification,
  WatchedAccountSource,
} from "../types";

interface EventCaptureModalProps {
  settings: AppSettings;
  accounts: AccountRecord[];
  onSettingsChange: (next: AppSettings) => Promise<void>;
  onClose?: () => void;
  embedded?: boolean;
}

const DEFAULT_OS_PROXY_CONFIG: OsNotificationProxyConfig = {
  enabled: true,
  filterMode: "all_except_blocked",
  blockedApps: ["com.yuliang.app", "YuLiang", "余粮"],
  allowedApps: [],
  keywordExclude: [],
  dedupWindowSeconds: 15,
  clickToActivateSource: true,
  interactiveBubble: true,
  ttlSeconds: 24,
};

const EVENT_KIND_OPTIONS: Array<{ id: string; label: string; badge: string }> = [
  { id: "task.completed", label: "任务完成", badge: "emerald" },
  { id: "approval.required", label: "等待确认", badge: "amber" },
  { id: "agent.rate_limited", label: "429 限流", badge: "rose" },
  { id: "agent.error", label: "运行报错", badge: "rose" },
  { id: "account.auth_error", label: "鉴权失效", badge: "rose" },
  { id: "quota.reset", label: "额度重置", badge: "cyan" },
  { id: "quota.drop", label: "消耗骤增", badge: "amber" },
  { id: "quota.low", label: "低额预警", badge: "amber" },
  { id: "account.recovered", label: "恢复健康", badge: "emerald" },
  { id: "custom_regex", label: "日志正则命中", badge: "violet" },
];

const PROVIDER_SHORTCUTS: Array<{ id: string; label: string }> = [
  { id: "antigravity", label: "Antigravity (agy)" },
  { id: "claude_code", label: "Claude Code" },
  { id: "codex_cli", label: "Codex CLI" },
  { id: "cursor", label: "Cursor" },
  { id: "openai", label: "OpenAI" },
  { id: "anthropic", label: "Anthropic" },
  { id: "deepseek", label: "DeepSeek" },
];

export const EventCaptureModal: React.FC<EventCaptureModalProps> = ({
  settings,
  accounts,
  onSettingsChange,
  onClose,
  embedded = false,
}) => {
  const { locale } = useI18n();
  const isZh = locale.toLowerCase().startsWith("zh");
  const [tab, setTab] = useState<"os_proxy" | "accounts" | "rules" | "live">("os_proxy");
  const [watchedAccounts, setWatchedAccounts] = useState<WatchedAccountSource[]>([]);
  const [rules, setRules] = useState<EventCaptureRule[]>([]);
  const [events, setEvents] = useState<CapturedEventLog[]>([]);
  const [trustInfo, setTrustInfo] = useState<LocalTrustInfo | null>(null);
  const [pendingPairings, setPendingPairings] = useState<PendingPairingRequest[]>([]);
  const [osProxyConfig, setOsProxyConfig] =
    useState<OsNotificationProxyConfig>(DEFAULT_OS_PROXY_CONFIG);
  const [osProxyStatus, setOsProxyStatus] = useState<OsNotificationProxyStatus | null>(null);
  const [proxiedHistory, setProxiedHistory] = useState<ProxiedOsNotification[]>([]);
  const [newFilterAppInput, setNewFilterAppInput] = useState("");
  const [newKeywordInput, setNewKeywordInput] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // New custom rule composer
  const [showNewForm, setShowNewForm] = useState(false);
  const [newName, setNewName] = useState("监听 AGY / Claude / Codex 自定义事件");
  const [newSourceKind, setNewSourceKind] = useState<"scanned_accounts" | "log_file" | "webhook">(
    "scanned_accounts"
  );
  const [newProviderIds, setNewProviderIds] = useState<string[]>([
    "antigravity",
    "claude_code",
    "codex_cli",
  ]);
  const [newAccountIds, setNewAccountIds] = useState<string[]>([]);
  const [newEventKinds, setNewEventKinds] = useState<string[]>([
    "task.completed",
    "approval.required",
    "agent.rate_limited",
  ]);
  const [newWatchPath, setNewWatchPath] = useState("~/logs/agent.log");
  const [newMatchPattern, setNewMatchPattern] = useState("");
  const [newCooldown, setNewCooldown] = useState(15);
  const [newMood, setNewMood] = useState<PetMood>("celebrate");
  const [newPetAction, setNewPetAction] = useState<PetActionId>("happy_spin");
  const [newTitleTpl, setNewTitleTpl] = useState("{{account}} · {{event}}");
  const [newMsgTpl, setNewMsgTpl] = useState("{{detail}}");
  const [newClickKind, setNewClickKind] = useState<
    "activate_app" | "open_yuliang" | "open_url" | "none"
  >("activate_app");
  const [newClickTarget, setNewClickTarget] = useState("");
  const [newInteractive, setNewInteractive] = useState(true);

  const flashToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3200);
  };

  const loadAll = async () => {
    if (!isTauriRuntime()) return;
    try {
      const [sources, ruleList, history, trust, pending, proxyCfg, proxySt, proxyList] =
        await Promise.all([
          api.listWatchedAccountSources(),
          api.listEventCaptureRules(),
          api.listCapturedEvents(),
          api.getLocalTrustInfo(),
          api.listPendingPairings(),
          api.getOsNotificationProxyConfig(),
          api.getOsNotificationProxyStatus(),
          api.listProxiedOsNotifications(),
        ]);
      setWatchedAccounts(sources);
      setRules(ruleList);
      setEvents(history);
      setTrustInfo(trust);
      setPendingPairings(pending);
      setOsProxyConfig(proxyCfg);
      setOsProxyStatus(proxySt);
      setProxiedHistory(proxyList);
    } catch (e) {
      flashToast(`加载失败: ${String(e)}`);
    }
  };

  const persistOsProxyConfig = async (
    next: OsNotificationProxyConfig,
    feedback?: string
  ) => {
    setOsProxyConfig(next);
    if (!isTauriRuntime()) return;
    try {
      const saved = await api.saveOsNotificationProxyConfig(next);
      setOsProxyConfig(saved);
      setOsProxyStatus(await api.getOsNotificationProxyStatus());
      if (feedback) flashToast(feedback);
    } catch (e) {
      flashToast(`保存系统通知代理配置失败: ${String(e)}`);
    }
  };

  useEffect(() => {
    loadAll();
    if (!isTauriRuntime()) return;
    const unsubs = [
      listen<CapturedEventLog>("pet://captured-event", (e) => {
        setEvents((prev) => [e.payload, ...prev.filter((i) => i.id !== e.payload.id)].slice(0, 60));
      }),
      listen<ProxiedOsNotification>("pet://os-notification-proxied", (e) => {
        setProxiedHistory((prev) =>
          [e.payload, ...prev.filter((i) => i.id !== e.payload.id)].slice(0, 60)
        );
        api.getOsNotificationProxyStatus().then(setOsProxyStatus).catch(() => {});
      }),
      listen<OsNotificationProxyConfig>("os-proxy://config-updated", (e) => {
        setOsProxyConfig(e.payload);
      }),
      listen("pet://pairing-queued", () => loadAll()),
      listen("pet://pairing-resolved", () => loadAll()),
    ];
    return () => {
      unsubs.forEach((p) => p.then((fn) => fn()));
    };
  }, [accounts.length]);

  const persistRules = async (next: EventCaptureRule[], feedback?: string) => {
    setRules(next);
    if (!isTauriRuntime()) return;
    setSaving(true);
    try {
      const saved = await api.saveEventCaptureRules(next);
      setRules(saved);
      if (feedback) flashToast(feedback);
    } catch (e) {
      flashToast(`保存规则失败: ${String(e)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleToggleRule = (id: string) => {
    const next = rules.map((r) => (r.id === id ? { ...r, enabled: !r.enabled } : r));
    persistRules(next, "已更新捕捉规则状态");
  };

  const handleDeleteRule = (id: string) => {
    const next = rules.filter((r) => r.id !== id);
    persistRules(next, "已删除捕捉规则");
  };

  const handleCreateRule = async () => {
    if (!newName.trim()) {
      flashToast("请填写规则名称");
      return;
    }
    if (newSourceKind === "log_file" && !newWatchPath.trim()) {
      flashToast("请填写要监听的日志文件路径或目录");
      return;
    }
    const created: EventCaptureRule = {
      id: `custom-${Date.now().toString(36)}`,
      name: newName.trim(),
      enabled: true,
      sourceKind: newSourceKind,
      providerIds: newSourceKind === "scanned_accounts" ? newProviderIds : [],
      accountIds: newSourceKind === "scanned_accounts" ? newAccountIds : [],
      eventKinds:
        newSourceKind === "log_file"
          ? ["custom_regex"]
          : newEventKinds.length > 0
          ? newEventKinds
          : ["*"],
      watchPath: newSourceKind === "log_file" ? newWatchPath.trim() : null,
      matchPattern: newMatchPattern.trim() || null,
      cooldownSeconds: Math.max(3, newCooldown),
      mood: newMood,
      petAction: newPetAction,
      titleTemplate: newTitleTpl.trim() || "{{account}} · {{event}}",
      messageTemplate: newMsgTpl.trim() || "{{detail}}",
      clickActionKind: newClickKind,
      clickActionTarget: newClickTarget.trim() || null,
      interactiveBubble: newInteractive,
    };
    await persistRules([created, ...rules], "已创建并立即启用自定义捕捉规则");
    setShowNewForm(false);
  };

  const handleTestAccountEvent = async (
    accountId: string | null,
    eventKind: string,
    ruleId?: string
  ) => {
    if (!isTauriRuntime()) {
      flashToast("请在 Tauri 桌面应用中测试桌宠提示");
      return;
    }
    try {
      await api.triggerTestCaptureEvent({
        accountId,
        ruleId: ruleId ?? null,
        eventKind,
      });
      flashToast("已触发测试事件，请查看桌面宠物气泡提示 ✨");
    } catch (e) {
      flashToast(`触发失败: ${String(e)}`);
    }
  };

  const handlePairingModeChange = async (mode: BroadcastPairingMode) => {
    await onSettingsChange({ ...settings, broadcastPairingMode: mode });
    if (isTauriRuntime()) {
      const info = await api.getLocalTrustInfo();
      setTrustInfo(info);
    }
    flashToast(
      mode === "local_trust_silent"
        ? "已启用「本机 0600 密钥静默握手」— 本地可信应用 0 弹窗免打扰"
        : mode === "manual_badge"
        ? "已切换为「主面板静默队列」— 不再弹出桌面配对窗"
        : "已切换为「桌宠弹窗确认」严格模式"
    );
  };

  const handleRotateTrustSecret = async () => {
    if (!isTauriRuntime()) return;
    try {
      const info = await api.rotateLocalTrustSecret();
      setTrustInfo(info);
      flashToast("已轮换本机 0600 信任密钥并更新 bridge-trust.json");
    } catch (e) {
      flashToast(`轮换失败: ${String(e)}`);
    }
  };

  const handleApprovePending = async (pairId: string, approved: boolean) => {
    if (!isTauriRuntime()) return;
    try {
      await api.respondPairingRequest(pairId, approved);
      flashToast(approved ? "已静默批准配对请求" : "已拒绝该配对请求");
      await loadAll();
    } catch (e) {
      flashToast(`处理失败: ${String(e)}`);
    }
  };

  const pairingMode: BroadcastPairingMode =
    settings.broadcastPairingMode || "local_trust_silent";
  const captureEnabled = settings.eventCaptureEnabled !== false;

  const silentHandshakeSnippet = `// 任意本地集成应用（Termexo / Claude Hook / Codex Hook / AGY 脚本）
// 读取本机仅当前用户可读 (0600) 的发现文件，实现 0 弹窗安全握手：
const trust = JSON.parse(fs.readFileSync("${trustInfo?.trustFilePath || "~/.yuliang/bridge-trust.json"}", "utf8"));
const res = await fetch(\`\${trust.baseUrl}/api/v1/broadcast/pair\`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    appId: "termexo",
    name: "Termexo",
    handshakeSecret: trust.handshakeSecret,
    requestedSchemes: ["termexo", "https"],
    requestedApps: ["Termexo"],
  }),
});
const { token } = await res.json(); // HTTP 200 立即返回，零弹窗打扰，保存复用`;

  return (
    <div
      className={
        embedded
          ? "w-full max-w-5xl space-y-4 pb-10"
          : "fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4"
      }
    >
      <div
        className={
          embedded
            ? "w-full bg-[#111622] border border-white/[0.07] rounded-2xl flex flex-col overflow-hidden"
            : "w-full max-w-5xl max-h-[90vh] bg-slate-900 border border-slate-700/80 rounded-2xl shadow-2xl flex flex-col overflow-hidden"
        }
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-white/[0.06] flex items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold tracking-tight text-slate-100">
              {isZh ? "通知与事件" : "Notifications & Events"}
            </h2>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() =>
                onSettingsChange({ ...settings, eventCaptureEnabled: !captureEnabled })
              }
              className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition ${
                captureEnabled
                  ? "bg-emerald-500/12 border-emerald-500/35 text-emerald-300"
                  : "bg-white/[0.04] border-white/[0.08] text-slate-400"
              }`}
            >
              {captureEnabled
                ? isZh
                  ? "运行中"
                  : "Active"
                : isZh
                ? "已暂停"
                : "Paused"}
            </button>
            {!embedded && onClose && (
              <button
                onClick={onClose}
                className="p-2 rounded-lg hover:bg-white/[0.08] text-slate-400 hover:text-white transition"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {/* Toast */}
        {toast && (
          <div className="mx-5 mt-3 px-3.5 py-2 rounded-xl bg-sky-500/12 border border-sky-400/25 text-xs text-sky-100 flex items-center gap-2">
            <Sparkles className="w-3.5 h-3.5 text-sky-300 shrink-0" />
            <span>{toast}</span>
          </div>
        )}

        {/* Tabs */}
        <div className="px-5 pt-2.5 border-b border-white/[0.06] flex flex-wrap items-center gap-1.5">
          <button
            onClick={() => setTab("os_proxy")}
            className={`px-3 py-2 text-xs font-medium border-b-2 transition flex items-center gap-1.5 ${
              tab === "os_proxy"
                ? "border-sky-400 text-slate-100"
                : "border-transparent text-slate-400 hover:text-slate-200"
            }`}
          >
            <BellRing className="w-3.5 h-3.5" />
            {isZh ? "系统通知代理" : "System Proxy"}
            {osProxyStatus && osProxyStatus.proxiedCount > 0 && (
              <span className="ml-0.5 px-1.5 py-0.2 rounded-full bg-white/[0.08] text-slate-200 text-[10px] font-mono">
                {osProxyStatus.proxiedCount}
              </span>
            )}
          </button>
          <button
            onClick={() => setTab("accounts")}
            className={`px-3 py-2 text-xs font-medium border-b-2 transition flex items-center gap-1.5 ${
              tab === "accounts"
                ? "border-sky-400 text-slate-100"
                : "border-transparent text-slate-400 hover:text-slate-200"
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            {isZh ? "账号监听" : "Accounts"} ({watchedAccounts.length})
          </button>
          <button
            onClick={() => setTab("rules")}
            className={`px-3 py-2 text-xs font-medium border-b-2 transition flex items-center gap-1.5 ${
              tab === "rules"
                ? "border-sky-400 text-slate-100"
                : "border-transparent text-slate-400 hover:text-slate-200"
            }`}
          >
            <FileSearch className="w-3.5 h-3.5" />
            {isZh ? "捕捉规则" : "Rules"} ({rules.filter((r) => r.enabled).length}/{rules.length})
          </button>
          <button
            onClick={() => setTab("live")}
            className={`px-3 py-2 text-xs font-medium border-b-2 transition flex items-center gap-1.5 ${
              tab === "live"
                ? "border-sky-400 text-slate-100"
                : "border-transparent text-slate-400 hover:text-slate-200"
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            {isZh ? "授权与日志" : "Trust & Log"}
            {pendingPairings.length > 0 && (
              <span className="ml-1 px-1.5 py-0.2 rounded-full bg-amber-500 text-slate-950 text-[10px] font-bold">
                {pendingPairings.length}
              </span>
            )}
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {tab === "os_proxy" && (
            <div className="space-y-4">
              {/* Live OS Backend Status & Master Switch */}
              <div className="p-4 rounded-2xl bg-slate-950/85 border border-slate-800 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-white">
                        系统通知托管到余粮桌宠
                      </span>
                      <span
                        className={`text-[10px] px-2 py-0.5 rounded-full font-semibold border ${
                          osProxyStatus?.state === "active"
                            ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
                            : osProxyStatus?.state === "needs_permission"
                            ? "bg-amber-500/15 border-amber-500/45 text-amber-200"
                            : "bg-slate-800 border-slate-700 text-slate-400"
                        }`}
                      >
                        {osProxyStatus?.state === "active"
                          ? "● 实时监听代理中"
                          : osProxyStatus?.state === "needs_permission"
                          ? "需要系统隐私授权"
                          : osProxyStatus?.state === "paused"
                          ? "已暂停代理"
                          : "等待系统通知通道"}
                      </span>
                      {osProxyStatus && (
                        <span className="text-[10px] px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 font-mono">
                          {osProxyStatus.backend}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-400 leading-relaxed">
                      {osProxyStatus?.detail ||
                        "任意桌面应用发送系统通知时，自动代理为余粮桌宠交互气泡；内置防自循环保护，点击气泡可直达原应用或一键屏蔽该应用。"}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      onClick={() =>
                        persistOsProxyConfig(
                          { ...osProxyConfig, enabled: !osProxyConfig.enabled },
                          osProxyConfig.enabled
                            ? "已暂停系统通知代理"
                            : "已开启全系统通知代理到桌宠"
                        )
                      }
                      className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition ${
                        osProxyConfig.enabled
                          ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
                          : "bg-slate-800 border-slate-700 text-slate-400"
                      }`}
                    >
                      {osProxyConfig.enabled ? "已开启托管" : "开启托管"}
                    </button>
                    {osProxyStatus?.canOpenPermissionSettings && (
                      <button
                        onClick={async () => {
                          try {
                            const msg = await api.openOsNotificationPermissionSettings();
                            flashToast(msg);
                          } catch (e) {
                            flashToast(String(e));
                          }
                        }}
                        className="px-3 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/40 text-xs font-medium text-amber-200 flex items-center gap-1"
                      >
                        <ExternalLink className="w-3.5 h-3.5" /> 系统授权设置
                      </button>
                    )}
                  </div>
                </div>

                {osProxyStatus?.permissionHint && (
                  <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-400/35 text-xs text-amber-100 leading-relaxed">
                    {osProxyStatus.permissionHint}
                  </div>
                )}

                {/* Proxy behavior switches */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 pt-2 border-t border-slate-800/80 text-xs">
                  <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={osProxyConfig.clickToActivateSource}
                      onChange={(e) =>
                        persistOsProxyConfig(
                          { ...osProxyConfig, clickToActivateSource: e.target.checked },
                          "已更新气泡点击唤起源应用设置"
                        )
                      }
                    />
                    点击桌宠气泡自动唤起源应用
                  </label>
                  <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={osProxyConfig.interactiveBubble}
                      onChange={(e) =>
                        persistOsProxyConfig(
                          { ...osProxyConfig, interactiveBubble: e.target.checked },
                          "已更新桌宠展示样式"
                        )
                      }
                    />
                    使用交互气泡（附带「打开」「屏蔽」）
                  </label>
                  <div className="flex items-center gap-2 text-slate-400">
                    <span>去重窗口:</span>
                    <input
                      type="number"
                      min={1}
                      max={300}
                      value={osProxyConfig.dedupWindowSeconds}
                      onChange={(e) =>
                        persistOsProxyConfig({
                          ...osProxyConfig,
                          dedupWindowSeconds: Math.max(1, Number(e.target.value) || 15),
                        })
                      }
                      className="w-16 px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-slate-100 font-mono"
                    />
                    <span>秒</span>
                  </div>
                </div>

                {/* Quick simulation bar */}
                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-800/80">
                  <span className="text-[11px] text-slate-400">一键模拟系统通知代理测试:</span>
                  {[
                    {
                      label: "模拟 Termexo 完成通知",
                      appId: "com.termexo.app",
                      appName: "Termexo",
                      title: "Agent 任务「发布打包」已完成",
                      body: "全平台构建成功，点击桌宠气泡可直接切换回 Termexo",
                    },
                    {
                      label: "模拟 Slack 新消息",
                      appId: "com.tinyspeck.slackmacgap",
                      appName: "Slack",
                      title: "#dev-ops 新消息",
                      body: "提醒：生产环境发布等待你审批确认",
                    },
                    {
                      label: "模拟 Antigravity 429 告警",
                      appId: "com.google.antigravity",
                      appName: "Antigravity",
                      title: "模型额度触发 429 限流",
                      body: "建议稍候或切换备用账号继续执行",
                    },
                  ].map((demo) => (
                    <button
                      key={demo.label}
                      onClick={async () => {
                        if (!isTauriRuntime()) {
                          flashToast("请在 Tauri 桌面端中点击测试");
                          return;
                        }
                        const res = await api.triggerTestOsNotificationProxy({
                          sourceAppId: demo.appId,
                          sourceAppName: demo.appName,
                          title: demo.title,
                          body: demo.body,
                        });
                        if (res?.filteredReason) {
                          flashToast(`已按当前规则拦截：${res.filteredReason}`);
                        } else {
                          flashToast(`已将「${demo.appName}」系统通知代理至桌宠 ✨`);
                        }
                      }}
                      className="px-2.5 py-1 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/35 text-[11px] text-cyan-200 flex items-center gap-1"
                    >
                      <Play className="w-2.5 h-2.5" /> {demo.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Filter & Privacy Rules */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-white">应用过滤模式</span>
                    <div className="flex items-center gap-1 bg-slate-900 p-0.5 rounded-lg border border-slate-800 text-[11px]">
                      <button
                        onClick={() =>
                          persistOsProxyConfig(
                            { ...osProxyConfig, filterMode: "all_except_blocked" },
                            "已切换为「代理全部应用（排除屏蔽名单）」"
                          )
                        }
                        className={`px-2 py-1 rounded-md transition ${
                          osProxyConfig.filterMode !== "only_allowed"
                            ? "bg-cyan-500 text-slate-950 font-semibold"
                            : "text-slate-400"
                        }`}
                      >
                        全部代理（除屏蔽）
                      </button>
                      <button
                        onClick={() =>
                          persistOsProxyConfig(
                            { ...osProxyConfig, filterMode: "only_allowed" },
                            "已切换为「仅代理白名单应用」"
                          )
                        }
                        className={`px-2 py-1 rounded-md transition ${
                          osProxyConfig.filterMode === "only_allowed"
                            ? "bg-cyan-500 text-slate-950 font-semibold"
                            : "text-slate-400"
                        }`}
                      >
                        仅代理白名单
                      </button>
                    </div>
                  </div>

                  {(() => {
                    const isAllowMode = osProxyConfig.filterMode === "only_allowed";
                    const list = isAllowMode
                      ? osProxyConfig.allowedApps
                      : osProxyConfig.blockedApps;
                    return (
                      <div className="space-y-2">
                        <div className="flex gap-1.5">
                          <input
                            value={newFilterAppInput}
                            onChange={(e) => setNewFilterAppInput(e.target.value)}
                            placeholder={
                              isAllowMode
                                ? "输入允许代理的应用名或 Bundle ID，如 Termexo / Slack"
                                : "输入要屏蔽的应用名或 Bundle ID，如 Calendar / 音乐"
                            }
                            className="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
                          />
                          <button
                            onClick={() => {
                              const v = newFilterAppInput.trim();
                              if (!v) return;
                              if (list.some((x) => x.toLowerCase() === v.toLowerCase())) return;
                              const next = isAllowMode
                                ? { ...osProxyConfig, allowedApps: [...list, v] }
                                : { ...osProxyConfig, blockedApps: [...list, v] };
                              setNewFilterAppInput("");
                              persistOsProxyConfig(next, `已添加到${isAllowMode ? "白名单" : "屏蔽名单"}`);
                            }}
                            className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-cyan-200 border border-slate-700"
                          >
                            添加
                          </button>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {list.map((item) => (
                            <span
                              key={item}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-slate-900 border border-slate-700 text-slate-200"
                            >
                              {item}
                              {!["com.yuliang.app", "YuLiang", "余粮"].includes(item) && (
                                <button
                                  onClick={() => {
                                    const filtered = list.filter((x) => x !== item);
                                    const next = isAllowMode
                                      ? { ...osProxyConfig, allowedApps: filtered }
                                      : { ...osProxyConfig, blockedApps: filtered };
                                    persistOsProxyConfig(next);
                                  }}
                                  className="text-slate-500 hover:text-rose-300"
                                >
                                  <X className="w-3 h-3" />
                                </button>
                              )}
                            </span>
                          ))}
                        </div>
                      </div>
                    );
                  })()}
                </div>

                {/* Privacy keyword exclusion + discovered apps */}
                <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 space-y-3">
                  <div className="text-xs font-bold text-white">
                    隐私敏感词排除（命中后不展示在桌面气泡）
                  </div>
                  <div className="flex gap-1.5">
                    <input
                      value={newKeywordInput}
                      onChange={(e) => setNewKeywordInput(e.target.value)}
                      placeholder="例如：验证码、OTP、密码、银行卡"
                      className="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
                    />
                    <button
                      onClick={() => {
                        const kw = newKeywordInput.trim();
                        if (!kw) return;
                        if (osProxyConfig.keywordExclude.includes(kw)) return;
                        setNewKeywordInput("");
                        persistOsProxyConfig(
                          {
                            ...osProxyConfig,
                            keywordExclude: [...osProxyConfig.keywordExclude, kw],
                          },
                          `已添加隐私排除词「${kw}」`
                        );
                      }}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-emerald-200 border border-slate-700"
                    >
                      添加
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {osProxyConfig.keywordExclude.length === 0 ? (
                      <span className="text-[11px] text-slate-500">
                        未设置排除词（推荐添加「验证码」「OTP」避免投屏时暴露）
                      </span>
                    ) : (
                      osProxyConfig.keywordExclude.map((kw) => (
                        <span
                          key={kw}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-emerald-500/15 border border-emerald-500/35 text-emerald-200"
                        >
                          {kw}
                          <button
                            onClick={() =>
                              persistOsProxyConfig({
                                ...osProxyConfig,
                                keywordExclude: osProxyConfig.keywordExclude.filter(
                                  (x) => x !== kw
                                ),
                              })
                            }
                            className="text-emerald-300/70 hover:text-rose-300"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </span>
                      ))
                    )}
                  </div>

                  {osProxyStatus && osProxyStatus.discoveredApps.length > 0 && (
                    <div className="pt-2 border-t border-slate-800/80 space-y-1.5">
                      <div className="text-[11px] text-slate-400">
                        已发现的通知来源应用（点击快速屏蔽/放行）:
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {osProxyStatus.discoveredApps.map((d) => {
                          const isBlocked = osProxyConfig.blockedApps.some(
                            (b) =>
                              b.toLowerCase() === d.appId.toLowerCase() ||
                              b.toLowerCase() === d.displayName.toLowerCase()
                          );
                          return (
                            <button
                              key={d.appId}
                              onClick={() => {
                                const nextBlocked = isBlocked
                                  ? osProxyConfig.blockedApps.filter(
                                      (b) =>
                                        b.toLowerCase() !== d.appId.toLowerCase() &&
                                        b.toLowerCase() !== d.displayName.toLowerCase()
                                    )
                                  : [...osProxyConfig.blockedApps, d.appId];
                                persistOsProxyConfig(
                                  { ...osProxyConfig, blockedApps: nextBlocked },
                                  isBlocked
                                    ? `已恢复代理「${d.displayName}」通知`
                                    : `已屏蔽「${d.displayName}」系统通知`
                                );
                              }}
                              className={`px-2 py-0.5 rounded-lg text-[11px] border flex items-center gap-1 transition ${
                                isBlocked
                                  ? "bg-rose-500/15 border-rose-500/40 text-rose-200 line-through"
                                  : "bg-slate-900 border-slate-700 text-slate-200 hover:border-cyan-500/40"
                              }`}
                            >
                              {isBlocked && <VolumeX className="w-2.5 h-2.5" />}
                              {d.displayName} ({d.seenCount})
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Proxied System Notification History */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-white">
                    最近托管的系统通知记录 ({proxiedHistory.length})
                  </span>
                  {proxiedHistory.length > 0 && (
                    <button
                      onClick={async () => {
                        await api.clearProxiedOsNotifications();
                        setProxiedHistory([]);
                      }}
                      className="text-xs text-slate-400 hover:text-slate-200"
                    >
                      清空记录
                    </button>
                  )}
                </div>
                {proxiedHistory.length === 0 ? (
                  <div className="p-5 rounded-xl bg-slate-950/50 border border-slate-800 text-center text-xs text-slate-500">
                    尚未收到其他应用的系统通知。当本机其他应用发出系统通知（或点击上方「一键模拟测试」）时，会自动代理到桌宠并显示在这里。
                  </div>
                ) : (
                  <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                    {proxiedHistory.map((item) => (
                      <div
                        key={item.id}
                        className="p-3 rounded-xl bg-slate-950/75 border border-slate-800 flex items-start justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-slate-800 text-cyan-200">
                              {item.sourceAppName}
                            </span>
                            <span className="text-xs font-semibold text-white">{item.title}</span>
                            <span
                              className={`text-[10px] px-1.5 py-0.5 rounded-full ${
                                item.deliveredToPet
                                  ? "bg-emerald-500/15 text-emerald-300"
                                  : "bg-slate-800 text-slate-400"
                              }`}
                            >
                              {item.deliveredToPet
                                ? "已代理到桌宠"
                                : `已过滤: ${item.filteredReason}`}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-300 mt-1 break-words">{item.body}</p>
                        </div>
                        <span className="text-[10px] text-slate-500 shrink-0 font-mono">
                          {new Date(item.createdAt).toLocaleTimeString()}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === "accounts" && (
            <div className="space-y-4">
              <div className="p-3.5 rounded-xl bg-slate-800/60 border border-slate-700/70 text-xs text-slate-300 leading-relaxed flex items-start justify-between gap-3">
                <div>
                  <span className="font-semibold text-cyan-300">自动绑定所有已扫描/已添加账号：</span>
                  余粮每 3 秒轻量增量监听 <span className="text-white font-medium">Antigravity (agy)</span>、
                  <span className="text-white font-medium">Claude Code</span>、
                  <span className="text-white font-medium">Codex CLI</span> 的本地会话日志新增行（启动不重放历史），
                  并实时捕捉全部已添加账号的额度重置、骤降、429 限流与鉴权失效事件，直接推送给桌宠播报。
                </div>
                <button
                  onClick={loadAll}
                  className="shrink-0 px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 flex items-center gap-1"
                >
                  <RefreshCw className="w-3 h-3" /> 刷新
                </button>
              </div>

              {watchedAccounts.length === 0 ? (
                <div className="p-8 rounded-2xl border border-dashed border-slate-700 text-center space-y-2">
                  <p className="text-sm text-slate-300 font-medium">
                    当前还没有已扫描或已添加的大模型账号
                  </p>
                  <p className="text-xs text-slate-500">
                    点击主界面顶部「一键扫描本机」导入 AGY / Claude Code / Codex 或其他 API 账号后，这里会自动纳入事件捕捉。
                  </p>
                  <button
                    onClick={() => handleTestAccountEvent(null, "task.completed")}
                    className="mt-2 px-3.5 py-1.5 rounded-xl bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-500/40 text-cyan-200 text-xs font-medium"
                  >
                    先用演示账号测试桌宠提示
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {watchedAccounts.map((src) => (
                    <div
                      key={src.accountId}
                      className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 hover:border-slate-700 transition space-y-2.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-semibold text-white truncate">
                              {src.label}
                            </span>
                            <span className="text-[10px] px-2 py-0.5 rounded-full bg-slate-800 border border-slate-700 text-slate-300">
                              {src.providerName}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-400 mt-1">{src.watchSummary}</p>
                          {src.profileDir && (
                            <p className="text-[10px] text-slate-500 font-mono truncate mt-0.5">
                              目录: {src.profileDir}
                            </p>
                          )}
                        </div>
                        <span
                          className={`shrink-0 text-[10px] px-2 py-0.5 rounded-full font-medium border ${
                            !src.enabled
                              ? "bg-slate-800 border-slate-700 text-slate-500"
                              : src.logWatchActive
                              ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
                              : "bg-cyan-500/15 border-cyan-500/35 text-cyan-300"
                          }`}
                        >
                          {!src.enabled
                            ? "已暂停"
                            : src.logWatchActive
                            ? "日志+状态实时监听"
                            : "状态捕捉中"}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-slate-800/80">
                        <span className="text-[10px] text-slate-500 mr-1">模拟触发桌宠:</span>
                        <button
                          onClick={() =>
                            handleTestAccountEvent(
                              src.accountId,
                              "task.completed",
                              "builtin-coding-agents-done"
                            )
                          }
                          className="px-2 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-[11px] text-emerald-200 flex items-center gap-1"
                        >
                          <Play className="w-2.5 h-2.5" /> 任务完成
                        </button>
                        <button
                          onClick={() =>
                            handleTestAccountEvent(
                              src.accountId,
                              "approval.required",
                              "builtin-coding-agents-done"
                            )
                          }
                          className="px-2 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-[11px] text-amber-200"
                        >
                          等待确认
                        </button>
                        <button
                          onClick={() =>
                            handleTestAccountEvent(
                              src.accountId,
                              "agent.rate_limited",
                              "builtin-accounts-errors"
                            )
                          }
                          className="px-2 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-[11px] text-rose-200"
                        >
                          429 限流
                        </button>
                        <button
                          onClick={() =>
                            handleTestAccountEvent(
                              src.accountId,
                              "quota.reset",
                              "builtin-accounts-quota"
                            )
                          }
                          className="px-2 py-1 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/30 text-[11px] text-cyan-200"
                        >
                          额度重置
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === "rules" && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <p className="text-xs text-slate-400">
                  支持对「已扫描/添加的大模型账号」「本地自定义日志文件（支持正则）」「外部 Webhook」配置桌宠动作与点击联动。
                </p>
                <button
                  onClick={() => setShowNewForm((v) => !v)}
                  className="px-3 py-1.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold text-xs flex items-center gap-1.5 transition"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {showNewForm ? "收起表单" : "新建捕捉规则"}
                </button>
              </div>

              {showNewForm && (
                <div className="p-4 rounded-2xl bg-slate-950/90 border border-cyan-500/35 space-y-3.5">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                      <label className="text-[11px] text-slate-400 block mb-1">规则名称</label>
                      <input
                        value={newName}
                        onChange={(e) => setNewName(e.target.value)}
                        className="w-full px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] text-slate-400 block mb-1">事件来源</label>
                      <select
                        value={newSourceKind}
                        onChange={(e) =>
                          setNewSourceKind(
                            e.target.value as "scanned_accounts" | "log_file" | "webhook"
                          )
                        }
                        className="w-full px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
                      >
                        <option value="scanned_accounts">已扫描 / 已添加大模型账号</option>
                        <option value="log_file">自定义本地日志文件 / 目录（增量 Tail + 正则）</option>
                        <option value="webhook">外部 Webhook (/api/v1/external-event)</option>
                      </select>
                    </div>
                  </div>

                  {newSourceKind === "scanned_accounts" && (
                    <div className="space-y-2">
                      <label className="text-[11px] text-slate-400 block">
                        绑定模型厂商（不选 = 捕捉全部已扫描/已添加账号）
                      </label>
                      <div className="flex flex-wrap gap-1.5">
                        {PROVIDER_SHORTCUTS.map((p) => {
                          const active = newProviderIds.includes(p.id);
                          return (
                            <button
                              key={p.id}
                              type="button"
                              onClick={() =>
                                setNewProviderIds((prev) =>
                                  active ? prev.filter((x) => x !== p.id) : [...prev, p.id]
                                )
                              }
                              className={`px-2.5 py-1 rounded-lg text-[11px] border transition ${
                                active
                                  ? "bg-cyan-500/20 border-cyan-400/50 text-cyan-200"
                                  : "bg-slate-900 border-slate-700 text-slate-400"
                              }`}
                            >
                              {p.label}
                            </button>
                          );
                        })}
                      </div>

                      {accounts.length > 0 && (
                        <div>
                          <label className="text-[11px] text-slate-400 block mb-1">
                            或精确指定已添加账号（可选，不选则按上方厂商过滤）
                          </label>
                          <div className="flex flex-wrap gap-1.5">
                            {accounts.map((acc) => {
                              const active = newAccountIds.includes(acc.id);
                              return (
                                <button
                                  key={acc.id}
                                  type="button"
                                  onClick={() =>
                                    setNewAccountIds((prev) =>
                                      active ? prev.filter((x) => x !== acc.id) : [...prev, acc.id]
                                    )
                                  }
                                  className={`px-2 py-0.5 rounded-lg text-[11px] border transition ${
                                    active
                                      ? "bg-violet-500/20 border-violet-400/50 text-violet-200"
                                      : "bg-slate-900 border-slate-700 text-slate-400"
                                  }`}
                                >
                                  {acc.label}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {newSourceKind === "log_file" && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div>
                        <label className="text-[11px] text-slate-400 block mb-1">
                          监听路径（文件或目录，支持 ~/）
                        </label>
                        <input
                          value={newWatchPath}
                          onChange={(e) => setNewWatchPath(e.target.value)}
                          placeholder="~/.claude/projects 或 ~/my-agent.log"
                          className="w-full px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white font-mono"
                        />
                      </div>
                      <div>
                        <label className="text-[11px] text-slate-400 block mb-1">
                          关键词 / 正则表达式
                        </label>
                        <input
                          value={newMatchPattern}
                          onChange={(e) => setNewMatchPattern(e.target.value)}
                          placeholder="(?i)(done|finished|429|approval)"
                          className="w-full px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white font-mono"
                        />
                      </div>
                    </div>
                  )}

                  {newSourceKind !== "log_file" && (
                    <div className="space-y-1.5">
                      <label className="text-[11px] text-slate-400 block">
                        捕捉事件类型（不选 = 全部事件）
                      </label>
                      <div className="flex flex-wrap gap-1.5">
                        {EVENT_KIND_OPTIONS.filter((o) => o.id !== "custom_regex").map((opt) => {
                          const active = newEventKinds.includes(opt.id);
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() =>
                                setNewEventKinds((prev) =>
                                  active ? prev.filter((x) => x !== opt.id) : [...prev, opt.id]
                                )
                              }
                              className={`px-2.5 py-1 rounded-lg text-[11px] border transition ${
                                active
                                  ? "bg-emerald-500/20 border-emerald-400/50 text-emerald-200"
                                  : "bg-slate-900 border-slate-700 text-slate-400"
                              }`}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                    <div>
                      <label className="text-[11px] text-slate-400 block mb-1">桌宠情绪</label>
                      <select
                        value={newMood}
                        onChange={(e) => setNewMood(e.target.value as PetMood)}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
                      >
                        {PET_MOODS.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="text-[11px] text-slate-400 block mb-1">Live2D 动作</label>
                      <select
                        value={newPetAction}
                        onChange={(e) => setNewPetAction(e.target.value as PetActionId)}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
                      >
                        {PET_ACTIONS.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="text-[11px] text-slate-400 block mb-1">点击气泡联动</label>
                      <select
                        value={newClickKind}
                        onChange={(e) =>
                          setNewClickKind(
                            e.target.value as "activate_app" | "open_yuliang" | "open_url" | "none"
                          )
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
                      >
                        <option value="activate_app">自动唤起对应应用 (AGY/终端)</option>
                        <option value="open_yuliang">打开余粮主面板</option>
                        <option value="open_url">打开指定链接</option>
                        <option value="none">仅展示提醒</option>
                      </select>
                    </div>
                    <div>
                      <label className="text-[11px] text-slate-400 block mb-1">冷却防刷屏 (秒)</label>
                      <input
                        type="number"
                        min={3}
                        max={3600}
                        value={newCooldown}
                        onChange={(e) => setNewCooldown(Number(e.target.value) || 15)}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <div>
                      <label className="text-[11px] text-slate-400 block mb-1">
                        标题模板（支持 {"{{account}} {{event}}"}）
                      </label>
                      <input
                        value={newTitleTpl}
                        onChange={(e) => setNewTitleTpl(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] text-slate-400 block mb-1">
                        内容模板（支持 {"{{detail}}"}）
                      </label>
                      <input
                        value={newMsgTpl}
                        onChange={(e) => setNewMsgTpl(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] text-slate-400 block mb-1">
                        目标应用/链接（留空自动识别）
                      </label>
                      <input
                        value={newClickTarget}
                        onChange={(e) => setNewClickTarget(e.target.value)}
                        placeholder="Antigravity / Terminal / https://..."
                        className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-between pt-1">
                    <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={newInteractive}
                        onChange={(e) => setNewInteractive(e.target.checked)}
                      />
                      使用交互式桌宠对话气泡（可点击跳转应用/查看面板）
                    </label>
                    <button
                      disabled={saving}
                      onClick={handleCreateRule}
                      className="px-4 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs transition"
                    >
                      保存并启用规则
                    </button>
                  </div>
                </div>
              )}

              <div className="space-y-2.5">
                {rules.map((rule) => (
                  <div
                    key={rule.id}
                    className={`p-4 rounded-xl border transition flex items-start justify-between gap-3 ${
                      rule.enabled
                        ? "bg-slate-950/75 border-slate-800"
                        : "bg-slate-950/35 border-slate-800/50 opacity-65"
                    }`}
                  >
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-white">{rule.name}</span>
                        <span className="text-[10px] px-2 py-0.5 rounded-full bg-cyan-500/15 border border-cyan-500/30 text-cyan-300">
                          {rule.sourceKind === "scanned_accounts"
                            ? "本地大模型账号"
                            : rule.sourceKind === "log_file"
                            ? "本地日志正则"
                            : "Webhook"}
                        </span>
                        <span className="text-[10px] px-2 py-0.5 rounded-full bg-slate-800 text-slate-300">
                          冷却 {rule.cooldownSeconds}s · {rule.interactiveBubble ? "交互气泡" : "轻提示"}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-400 flex flex-wrap gap-x-3 gap-y-1">
                        <span>
                          范围:{" "}
                          {rule.sourceKind === "log_file"
                            ? `${rule.watchPath || ""} (匹配: ${rule.matchPattern || "*"})`
                            : rule.accountIds.length > 0
                            ? `${rule.accountIds.length} 个指定账号`
                            : rule.providerIds.length > 0
                            ? rule.providerIds.join(", ")
                            : "全部已扫描/已添加账号"}
                        </span>
                        <span>
                          事件:{" "}
                          {rule.eventKinds
                            .map(
                              (k) =>
                                EVENT_KIND_OPTIONS.find((o) => o.id === k)?.label || k
                            )
                            .join(" / ")}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        onClick={() =>
                          handleTestAccountEvent(
                            rule.accountIds[0] || null,
                            rule.eventKinds[0] || "task.completed",
                            rule.id
                          )
                        }
                        className="px-2.5 py-1 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/35 text-cyan-200 text-xs flex items-center gap-1"
                      >
                        <Play className="w-3 h-3" /> 测试
                      </button>
                      <button
                        onClick={() => handleToggleRule(rule.id)}
                        className={`px-2.5 py-1 rounded-lg text-xs border ${
                          rule.enabled
                            ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
                            : "bg-slate-800 border-slate-700 text-slate-400"
                        }`}
                      >
                        {rule.enabled ? "已开启" : "已停用"}
                      </button>
                      {!rule.id.startsWith("builtin-") && (
                        <button
                          onClick={() => handleDeleteRule(rule.id)}
                          className="p-1.5 rounded-lg hover:bg-rose-500/20 text-slate-400 hover:text-rose-300"
                          title="删除规则"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {tab === "live" && (
            <div className="space-y-5">
              {/* Zero-interruption Pairing Policy */}
              <div className="p-4 rounded-2xl bg-slate-950/80 border border-slate-800 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <KeyRound className="w-4 h-4 text-emerald-400" />
                    <h3 className="text-sm font-bold text-white">
                      广播授权与免打扰配对策略（无需每次重启弹窗）
                    </h3>
                  </div>
                  {trustInfo && (
                    <button
                      onClick={handleRotateTrustSecret}
                      className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] text-slate-200 flex items-center gap-1"
                    >
                      <RefreshCw className="w-3 h-3" /> 轮换本机密钥
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                  {[
                    {
                      id: "local_trust_silent" as BroadcastPairingMode,
                      title: "本机 0600 密钥静默握手（推荐）",
                      desc: "同机同用户程序读取 ~/.yuliang/bridge-trust.json 自动静默签发 Token，零弹窗；网页/未知来源无权读取该文件，仍被拦截。",
                    },
                    {
                      id: "manual_badge" as BroadcastPairingMode,
                      title: "仅主面板静默审批（零弹窗）",
                      desc: "绝不在桌面弹出配对确认窗，所有新应用请求静默进入下方待审批队列，由你随时在面板内一键批准。",
                    },
                    {
                      id: "pet_prompt" as BroadcastPairingMode,
                      title: "桌宠弹窗确认（严格交互）",
                      desc: "新应用首次配对时由桌宠气泡弹窗确认（配对一次后客户端持久化 Token 即可长期复用，不会每次启动重复弹窗）。",
                    },
                  ].map((opt) => (
                    <button
                      key={opt.id}
                      onClick={() => handlePairingModeChange(opt.id)}
                      className={`text-left p-3 rounded-xl border transition ${
                        pairingMode === opt.id
                          ? "bg-emerald-500/12 border-emerald-400/50 text-white"
                          : "bg-slate-900/80 border-slate-800 text-slate-400 hover:border-slate-700"
                      }`}
                    >
                      <div className="text-xs font-semibold flex items-center justify-between">
                        <span>{opt.title}</span>
                        {pairingMode === opt.id && (
                          <Check className="w-3.5 h-3.5 text-emerald-400" />
                        )}
                      </div>
                      <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">
                        {opt.desc}
                      </p>
                    </button>
                  ))}
                </div>

                {trustInfo && (
                  <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <span className="text-slate-400">
                        本机 0600 信任文件:{" "}
                        <code className="text-cyan-300 font-mono">{trustInfo.trustFilePath}</code>
                      </span>
                      <span className="text-slate-400">
                        密钥预览:{" "}
                        <code className="text-emerald-300 font-mono">{trustInfo.secretPreview}</code>
                      </span>
                    </div>
                    <div className="relative">
                      <pre className="p-2.5 rounded-lg bg-slate-950 text-[10px] text-slate-300 font-mono overflow-x-auto leading-relaxed">
                        {silentHandshakeSnippet}
                      </pre>
                      <button
                        onClick={() => {
                          navigator.clipboard?.writeText(silentHandshakeSnippet);
                          flashToast("已复制无打扰本地握手接入代码");
                        }}
                        className="absolute top-2 right-2 px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[10px] text-slate-200 flex items-center gap-1"
                      >
                        <Copy className="w-3 h-3" /> 复制
                      </button>
                    </div>
                  </div>
                )}

                {pendingPairings.length > 0 && (
                  <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/35 space-y-2">
                    <div className="text-xs font-semibold text-amber-200">
                      待静默审批的外部配对请求 ({pendingPairings.length})
                    </div>
                    {pendingPairings.map((p) => (
                      <div
                        key={p.pairId}
                        className="flex items-center justify-between gap-2 p-2.5 rounded-lg bg-slate-950/70 border border-slate-800"
                      >
                        <div className="text-xs">
                          <span className="font-semibold text-white">{p.name}</span>{" "}
                          <span className="text-slate-400 font-mono">({p.appId})</span>
                          {p.reason && (
                            <p className="text-[11px] text-slate-400 mt-0.5">{p.reason}</p>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            onClick={() => handleApprovePending(p.pairId, true)}
                            className="px-2.5 py-1 rounded-lg bg-emerald-500 text-slate-950 font-semibold text-xs"
                          >
                            批准
                          </button>
                          <button
                            onClick={() => handleApprovePending(p.pairId, false)}
                            className="px-2.5 py-1 rounded-lg bg-slate-800 text-slate-300 text-xs"
                          >
                            拒绝
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Recent captured events stream */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Terminal className="w-4 h-4 text-cyan-400" />
                    <h3 className="text-sm font-bold text-white">
                      实时捕捉事件流 ({events.length})
                    </h3>
                  </div>
                  {events.length > 0 && (
                    <button
                      onClick={async () => {
                        await api.clearCapturedEvents();
                        setEvents([]);
                      }}
                      className="text-xs text-slate-400 hover:text-slate-200"
                    >
                      清空记录
                    </button>
                  )}
                </div>

                {events.length === 0 ? (
                  <div className="p-6 rounded-xl bg-slate-950/50 border border-slate-800 text-center text-xs text-slate-500">
                    暂无捕捉记录。你可以在「已关联本地大模型账号」中点击模拟触发，或正常使用 AGY / Claude Code / Codex 后自动捕捉。
                  </div>
                ) : (
                  <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                    {events.map((ev) => (
                      <div
                        key={ev.id}
                        className="p-3 rounded-xl bg-slate-950/75 border border-slate-800 flex items-start justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-semibold text-white">{ev.title}</span>
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-cyan-300 font-mono">
                              {ev.eventKind}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-300 mt-1 break-words">
                            {ev.message}
                          </p>
                          <p className="text-[10px] text-slate-500 mt-1">
                            规则: {ev.ruleName} · 账号: {ev.accountLabel}
                          </p>
                        </div>
                        <span className="text-[10px] text-slate-500 shrink-0 font-mono">
                          {new Date(ev.createdAt).toLocaleTimeString()}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
