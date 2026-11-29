import React, { useEffect, useMemo, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  CopyPlus,
  Edit3,
  FlaskConical,
  FolderGit2,
  Globe,
  Layers,
  ListFilter,
  Pause,
  Play,
  Plus,
  Radar,
  RefreshCw,
  Search,
  Settings,
  ShieldAlert,
  Sparkles,
  Trash2,
  Wifi,
  WifiOff,
} from "lucide-react";
import {
  api,
  formatAccountCompactMetric,
  formatCountdown,
  getAccountUsedPct,
  isTauriRuntime,
  resolveDualQuotaWindows,
} from "./api";
import { AccountModal } from "./components/AccountModal";
import { ConsentModal } from "./components/ConsentModal";
import { EventCaptureModal } from "./components/EventCaptureModal";
import { Live2DManagerModal } from "./components/Live2DManagerModal";
import { BUILTIN_STARFLEET_ID, resolveBuiltInMascotId } from "./components/petMotion";
import {
  CompactDualWindowPills,
  QuotaDualWindowPanel,
} from "./components/QuotaDualWindowPanel";
import { ScanModal } from "./components/ScanModal";
import { StarfleetMascot } from "./components/StarfleetMascot";
import { YuLiangMascot } from "./components/YuLiangMascot";

const LazyPetDebugStudio = React.lazy(() =>
  import("./components/PetDebugStudio").then((m) => ({ default: m.PetDebugStudio }))
);
import type {
  AccountRecord,
  AppSettings,
  DashboardSummary,
  ProviderCategory,
  ProviderSpec,
  QuotaDisplayMode,
} from "./types";

const CATEGORY_TABS: { id: "all" | ProviderCategory; label: string }[] = [
  { id: "all", label: "全部账号" },
  { id: "coding_tool", label: "AI 编程工具" },
  { id: "global_api", label: "海外 API" },
  { id: "china_api", label: "国内 API" },
  { id: "aggregator_relay", label: "中转 / 聚合" },
  { id: "local_engine", label: "本地模型" },
  { id: "cloud_platform", label: "云平台" },
];

const SYNC_MODE_LABELS: Record<AccountRecord["syncMode"], string> = {
  live_api: "Tier 1 实时 API",
  rate_limit_probe: "Tier 2 速率探活",
  local_log_estimate: "Tier 3 离线日志",
  custom_probe: "Tier 4 自定义探针",
  manual_rule: "手动周期规则",
  offline_cached: "离线缓存",
};

const DEFAULT_SETTINGS: AppSettings = {
  offlineMode: false,
  refreshIntervalMinutes: 15,
  enableOsNotifications: true,
  enablePetBubbles: true,
  petVisible: true,
  petAlwaysOnTop: true,
  activeLive2dModelId: null,
  usdToCnyRate: 7.25,
  quietHoursStart: null,
  quietHoursEnd: null,
  launchAtLogin: false,
  embedBridgeEnabled: true,
  embedBridgePort: 47821,
  consentAccepted: false,
  consentVersion: null,
  consentAcceptedAt: null,
  anonymousInstallId: null,
  telemetryEndpoint: null,
  petCarouselEnabled: true,
  trayCarouselEnabled: true,
  petCarouselMode: "all",
  petCarouselAccountIds: [],
  petCarouselIntervalSeconds: 4,
  quotaDisplayMode: "remaining",
  petCharacterVisible: true,
};

export const App: React.FC = () => {
  const [accounts, setAccounts] = useState<AccountRecord[]>([]);
  const [providers, setProviders] = useState<ProviderSpec[]>([]);
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [settingsLoaded, setSettingsLoaded] = useState(!isTauriRuntime());

  const [activeView, setActiveView] = useState<"accounts" | "ecosystem">("accounts");
  const [categoryFilter, setCategoryFilter] = useState<"all" | ProviderCategory>("all");
  const [groupFilter, setGroupFilter] = useState<string>("all");
  const [healthFilter, setHealthFilter] = useState<"all" | "issues" | "healthy">("all");
  const [sortBy, setSortBy] = useState<"urgency" | "reset" | "pct" | "name">("urgency");
  const [search, setSearch] = useState("");

  const [refreshingAll, setRefreshingAll] = useState(false);
  const [refreshingIds, setRefreshingIds] = useState<Record<string, boolean>>({});
  const [nowMs, setNowMs] = useState(Date.now());
  const [topCarouselIndex, setTopCarouselIndex] = useState(0);
  const [topCarouselPaused, setTopCarouselPaused] = useState(false);
  const [topCarouselHovered, setTopCarouselHovered] = useState(false);

  const [showScanModal, setShowScanModal] = useState(false);
  const [showAccountModal, setShowAccountModal] = useState(false);
  const [editingAccount, setEditingAccount] = useState<AccountRecord | null>(null);
  const [cloningAccount, setCloningAccount] = useState<AccountRecord | null>(null);
  const [quickProviderId, setQuickProviderId] = useState<string | undefined>(undefined);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [showEventCaptureModal, setShowEventCaptureModal] = useState(false);
  const [pendingPairingCount, setPendingPairingCount] = useState(0);
  const [showPetDebugModal, setShowPetDebugModal] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<
    "library" | "carousel" | "generator"
  >("library");

  const refreshPendingPairingCount = async () => {
    if (!isTauriRuntime()) return;
    try {
      const pending = await api.listPendingPairings();
      setPendingPairingCount(pending.length);
    } catch {
      // ignore
    }
  };

  const loadAll = async () => {
    if (!isTauriRuntime()) return;
    const [provs, accs, sum, cfg] = await Promise.all([
      api.getProviderRegistry(),
      api.listAccounts(),
      api.getDashboardSummary(),
      api.getSettings(),
    ]);
    setProviders(provs);
    setAccounts(accs);
    setSummary(sum);
    setSettings(cfg);
    setSettingsLoaded(true);
    refreshPendingPairingCount();
  };

  const handleAcceptConsent = async () => {
    if (isTauriRuntime()) {
      const next = await api.acceptUserConsent();
      setSettings(next);
    } else {
      setSettings((s) => ({ ...s, consentAccepted: true }));
    }
  };

  const handleDeclineConsent = async () => {
    if (isTauriRuntime()) {
      await api.declineConsentAndExit();
    }
  };

  useEffect(() => {
    loadAll();
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    const unsubs: Array<Promise<() => void>> = [];
    if (isTauriRuntime()) {
      unsubs.push(
        listen<AccountRecord[]>("accounts://updated", (event) => {
          setAccounts(event.payload);
          api.getDashboardSummary().then(setSummary).catch(() => {});
        }),
        listen<AppSettings>("settings://updated", (event) => {
          setSettings(event.payload);
        }),
        listen("ui://open-pet-carousel", () => {
          setSettingsInitialTab("carousel");
          setShowSettingsModal(true);
        }),
        listen("pet://pairing-queued", () => {
          refreshPendingPairingCount();
        }),
        listen("pet://pairing-resolved", () => {
          refreshPendingPairingCount();
        })
      );
    }
    return () => {
      window.clearInterval(timer);
      unsubs.forEach((p) => p.then((fn) => fn()));
    };
  }, []);

  const handleRefreshAll = async () => {
    if (!isTauriRuntime()) return;
    setRefreshingAll(true);
    try {
      const updated = await api.refreshAllAccounts();
      setAccounts(updated);
      setSummary(await api.getDashboardSummary());
    } finally {
      setRefreshingAll(false);
    }
  };

  const handleRefreshOne = async (id: string) => {
    if (!isTauriRuntime()) return;
    setRefreshingIds((m) => ({ ...m, [id]: true }));
    try {
      await api.refreshAccount(id);
      await loadAll();
    } finally {
      setRefreshingIds((m) => ({ ...m, [id]: false }));
    }
  };

  const handleDelete = async (id: string) => {
    if (!isTauriRuntime()) return;
    await api.deleteAccount(id);
    await loadAll();
  };

  const handleToggleOffline = async () => {
    const next = { ...settings, offlineMode: !settings.offlineMode };
    setSettings(next);
    if (isTauriRuntime()) {
      await api.updateSettings(next);
      setSummary(await api.getDashboardSummary());
    }
  };

  const handleTogglePet = async () => {
    if (!isTauriRuntime()) return;
    const visible = await api.togglePetWindow();
    setSettings((s) => ({ ...s, petVisible: visible }));
  };

  const quotaDisplayMode: QuotaDisplayMode =
    settings.quotaDisplayMode === "used" ? "used" : "remaining";

  const handleUpdateSettings = async (next: AppSettings) => {
    setSettings(next);
    if (isTauriRuntime()) {
      await api.updateSettings(next);
      await loadAll();
    }
  };

  const handleChangeQuotaDisplayMode = async (mode: QuotaDisplayMode) => {
    if (quotaDisplayMode === mode) return;
    const next: AppSettings = { ...settings, quotaDisplayMode: mode };
    setSettings(next);
    if (isTauriRuntime()) {
      await api.updateSettings(next);
      setSummary(await api.getDashboardSummary());
    }
  };

  const providerMap = useMemo(() => {
    const map = new Map<string, ProviderSpec>();
    for (const p of providers) map.set(p.id, p);
    return map;
  }, [providers]);

  const availableGroups = useMemo(() => {
    const set = new Set<string>();
    for (const a of accounts) {
      if (a.accountGroup) set.add(a.accountGroup);
    }
    return Array.from(set);
  }, [accounts]);

  const filteredAccounts = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = accounts.filter((a) => {
      if (categoryFilter !== "all" && a.category !== categoryFilter) return false;
      if (groupFilter !== "all" && (a.accountGroup || "") !== groupFilter) return false;
      if (
        healthFilter === "issues" &&
        !["warning", "critical", "auth_error"].includes(a.health)
      ) {
        return false;
      }
      if (healthFilter === "healthy" && a.health !== "healthy") return false;
      if (q) {
        const hay = `${a.label} ${a.providerName} ${a.providerId} ${a.accountGroup || ""} ${a.profileDir || ""} ${a.tags.join(" ")} ${a.sources.join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const healthRank: Record<AccountRecord["health"], number> = {
      auth_error: 0,
      critical: 1,
      warning: 2,
      offline_cached: 3,
      unknown: 4,
      healthy: 5,
    };

    return list.sort((a, b) => {
      if (sortBy === "urgency") {
        const diff = healthRank[a.health] - healthRank[b.health];
        if (diff !== 0) return diff;
        return (a.remainingPct ?? 999) - (b.remainingPct ?? 999);
      }
      if (sortBy === "reset") {
        const ta = a.nextResetAt ? new Date(a.nextResetAt).getTime() : Number.MAX_SAFE_INTEGER;
        const tb = b.nextResetAt ? new Date(b.nextResetAt).getTime() : Number.MAX_SAFE_INTEGER;
        return ta - tb;
      }
      if (sortBy === "pct") {
        return (a.remainingPct ?? 999) - (b.remainingPct ?? 999);
      }
      return a.label.localeCompare(b.label);
    });
  }, [accounts, categoryFilter, groupFilter, healthFilter, search, sortBy]);

  const filteredProviders = useMemo(() => {
    const q = search.trim().toLowerCase();
    return providers.filter((p) => {
      if (categoryFilter !== "all" && p.category !== categoryFilter) return false;
      if (q) {
        const hay = `${p.name} ${p.id} ${p.envVars.join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [providers, categoryFilter, search]);

  const topCarouselAccounts = useMemo(() => {
    const enabled = accounts.filter((a) => a.enabled);
    if (settings.petCarouselMode === "custom") {
      const byId = new Map(enabled.map((a) => [a.id, a]));
      return settings.petCarouselAccountIds
        .map((id) => byId.get(id))
        .filter((a): a is AccountRecord => Boolean(a));
    }
    return enabled;
  }, [accounts, settings.petCarouselMode, settings.petCarouselAccountIds]);

  const topCarouselIntervalMs = Math.max(2, settings.petCarouselIntervalSeconds || 4) * 1000;

  useEffect(() => {
    if (topCarouselAccounts.length === 0 || topCarouselIndex >= topCarouselAccounts.length) {
      setTopCarouselIndex(0);
    }
  }, [topCarouselAccounts.length, topCarouselIndex]);

  useEffect(() => {
    if (
      !settings.trayCarouselEnabled ||
      topCarouselAccounts.length <= 1 ||
      topCarouselPaused ||
      topCarouselHovered
    ) {
      return;
    }
    const id = window.setInterval(() => {
      setTopCarouselIndex((prev) => (prev + 1) % topCarouselAccounts.length);
    }, topCarouselIntervalMs);
    return () => window.clearInterval(id);
  }, [
    settings.trayCarouselEnabled,
    topCarouselAccounts.length,
    topCarouselPaused,
    topCarouselHovered,
    topCarouselIntervalMs,
  ]);

  const currentTopCarouselAccount =
    topCarouselAccounts.length > 0
      ? topCarouselAccounts[topCarouselIndex % topCarouselAccounts.length]
      : null;

  const stepTopCarousel = (delta: number) => {
    if (topCarouselAccounts.length <= 1) return;
    setTopCarouselIndex(
      (prev) => (prev + delta + topCarouselAccounts.length) % topCarouselAccounts.length
    );
  };

  const isStarfleetActive = settings.activeLive2dModelId === BUILTIN_STARFLEET_ID;

  useEffect(() => {
    const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (link) {
      link.href = isStarfleetActive ? "/favicon-starfleet.png" : "/favicon.png";
    }
  }, [isStarfleetActive]);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      {/* Top Header */}
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-slate-950/90 backdrop-blur-md px-6 py-3">
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center shadow-lg overflow-hidden border ${
                isStarfleetActive
                  ? "bg-gradient-to-br from-cyan-500/20 via-slate-900 to-indigo-500/25 border-cyan-400/40 shadow-cyan-500/10"
                  : "bg-gradient-to-br from-amber-500/20 via-slate-900 to-cyan-500/20 border-amber-400/30 shadow-amber-500/10"
              }`}
            >
              {isStarfleetActive ? (
                <StarfleetMascot
                  mood="happy"
                  sizeClass="w-10 h-10"
                  showAura={false}
                  animated={false}
                  interactive={false}
                  autoIdleActions={false}
                />
              ) : (
                <YuLiangMascot
                  mood="happy"
                  sizeClass="w-10 h-10"
                  showAura={false}
                  animated={false}
                  interactive={false}
                  autoIdleActions={false}
                />
              )}
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base font-bold tracking-tight text-white">余粮</h1>
                <span className="px-1.5 py-0.5 rounded-md text-[10px] font-semibold tracking-wide bg-cyan-500/15 text-cyan-300 border border-cyan-500/25">
                  YuLiang
                </span>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-slate-800 text-slate-300 border border-slate-700">
                  {summary?.platform || "Win / macOS / Linux"}
                </span>
              </div>
              <p className="text-xs text-slate-400">
                全市场大模型账号识别 · 统一额度读取 · 离线重置守护 · Live2D 桌宠
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              onClick={handleToggleOffline}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium border transition ${
                settings.offlineMode
                  ? "border-amber-500/40 bg-amber-500/15 text-amber-300"
                  : "border-emerald-500/30 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/15"
              }`}
              title="切换本地优先在线同步 / 严格纯离线模式"
            >
              {settings.offlineMode ? (
                <>
                  <WifiOff className="w-3.5 h-3.5" /> 纯离线模式
                </>
              ) : (
                <>
                  <Wifi className="w-3.5 h-3.5" /> 本地直连中
                </>
              )}
            </button>

            <button
              onClick={() => setShowScanModal(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-medium text-white shadow-sm"
            >
              <Radar className="w-3.5 h-3.5" /> 一键扫描本机账号
            </button>

            <button
              onClick={() => {
                setEditingAccount(null);
                setQuickProviderId(undefined);
                setShowAccountModal(true);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-100"
            >
              <Plus className="w-3.5 h-3.5" /> 添加账号
            </button>

            <button
              onClick={handleRefreshAll}
              disabled={refreshingAll}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-xs font-medium text-slate-200"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshingAll ? "animate-spin" : ""}`} />
              刷新全部
            </button>

            <button
              onClick={handleTogglePet}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium border transition ${
                settings.petVisible
                  ? "border-cyan-500/40 bg-cyan-500/15 text-cyan-300"
                  : "border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200"
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              {settings.petVisible ? "桌宠已开启" : "开启桌宠"}
            </button>

            <button
              onClick={() => setShowEventCaptureModal(true)}
              className={`relative inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium border transition ${
                settings.eventCaptureEnabled !== false
                  ? "border-violet-400/40 bg-violet-500/15 text-violet-200 hover:bg-violet-500/25"
                  : "border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200"
              }`}
              title="系统通知托管代理、自定义事件捕捉、本地大模型账号通知 (AGY/Claude/Codex) 与无打扰授权策略"
            >
              <Radar className="w-3.5 h-3.5" />
              通知代理 & 事件
              {pendingPairingCount > 0 && (
                <span className="ml-0.5 px-1.5 py-0.2 rounded-full bg-amber-400 text-slate-950 text-[10px] font-bold">
                  {pendingPairingCount}
                </span>
              )}
            </button>

            {import.meta.env.DEV && (
              <button
                onClick={() => setShowPetDebugModal(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium border border-amber-400/40 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25 transition"
                title="开发模式专属：Live2D / 桌宠动作预览调试器（亦可通过 /pet-debug.html 独立访问）"
              >
                <FlaskConical className="w-3.5 h-3.5" />
                桌宠调试
              </button>
            )}

            <button
              onClick={() => {
                setSettingsInitialTab("library");
                setShowSettingsModal(true);
              }}
              className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300"
              title="Live2D 模型、额度轮播与系统设置"
            >
              <Settings className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Synchronized Top Bar Quota Preview Carousel (also mirrored to macOS top Menu Bar) */}
        {settings.trayCarouselEnabled && accounts.length > 0 && (
          <div
            onMouseEnter={() => setTopCarouselHovered(true)}
            onMouseLeave={() => setTopCarouselHovered(false)}
            onWheel={(e) => {
              if (topCarouselAccounts.length <= 1) return;
              e.preventDefault();
              stepTopCarousel(e.deltaY > 0 ? 1 : -1);
            }}
            className="max-w-7xl mx-auto mt-2.5 px-3 py-1.5 rounded-xl border border-slate-800/90 bg-slate-900/75 flex items-center justify-between gap-3 text-xs"
            title="同步展示于 macOS 顶部状态栏（Menu Bar）· 悬停暂停 · 滚轮切换"
          >
            {currentTopCarouselAccount ? (
              <button
                type="button"
                onClick={() => {
                  setEditingAccount(currentTopCarouselAccount);
                  setCloningAccount(null);
                  setShowAccountModal(true);
                }}
                className="flex items-center gap-2.5 min-w-0 flex-1 text-left group"
              >
                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-cyan-500/10 border border-cyan-500/20 text-[10px] font-medium text-cyan-300 shrink-0">
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      currentTopCarouselAccount.health === "critical" ||
                      currentTopCarouselAccount.health === "auth_error"
                        ? "bg-rose-500 animate-pulse"
                        : currentTopCarouselAccount.health === "warning"
                        ? "bg-amber-400"
                        : currentTopCarouselAccount.health === "healthy"
                        ? "bg-emerald-400"
                        : "bg-slate-400"
                    }`}
                  />
                  顶部轮播
                </span>
                <span className="font-medium text-slate-100 group-hover:text-cyan-200 truncate">
                  {currentTopCarouselAccount.label}
                </span>
                {currentTopCarouselAccount.accountGroup && (
                  <span className="hidden sm:inline-block px-1.5 py-0.5 rounded bg-slate-800 text-[10px] text-slate-400 shrink-0">
                    {currentTopCarouselAccount.accountGroup}
                  </span>
                )}
                {(() => {
                  const dual = resolveDualQuotaWindows(currentTopCarouselAccount);
                  if (dual.fiveHour || dual.weekly) {
                    return (
                      <CompactDualWindowPills
                        account={currentTopCarouselAccount}
                        nowMs={nowMs}
                        size="topbar"
                        displayMode={quotaDisplayMode}
                      />
                    );
                  }
                  const topBarPct =
                    quotaDisplayMode === "used"
                      ? getAccountUsedPct(currentTopCarouselAccount)
                      : currentTopCarouselAccount.remainingPct;
                  return (
                    <>
                      <span
                        className={`font-mono font-semibold shrink-0 ${
                          currentTopCarouselAccount.health === "critical" ||
                          currentTopCarouselAccount.health === "auth_error"
                            ? "text-rose-300"
                            : currentTopCarouselAccount.health === "warning"
                            ? "text-amber-300"
                            : "text-emerald-300"
                        }`}
                      >
                        {formatAccountCompactMetric(currentTopCarouselAccount, quotaDisplayMode)}
                      </span>
                      {topBarPct !== null && (
                        <div className="hidden md:flex items-center gap-1.5 w-24 shrink-0">
                          <div className="flex-1 h-1.5 rounded-full bg-slate-800 overflow-hidden">
                            <div
                              className={`h-full transition-all duration-300 ${
                                currentTopCarouselAccount.health === "critical" ||
                                currentTopCarouselAccount.health === "auth_error"
                                  ? "bg-rose-500"
                                  : currentTopCarouselAccount.health === "warning"
                                  ? "bg-amber-400"
                                  : quotaDisplayMode === "used"
                                  ? "bg-cyan-500"
                                  : "bg-emerald-500"
                              }`}
                              style={{
                                width: `${Math.max(4, Math.min(100, topBarPct))}%`,
                              }}
                            />
                          </div>
                        </div>
                      )}
                      {currentTopCarouselAccount.nextResetAt && (
                        <span className="hidden lg:inline-flex items-center gap-1 text-[11px] text-slate-400 font-mono shrink-0">
                          <Clock className="w-3 h-3 text-amber-400/80" />
                          {formatCountdown(currentTopCarouselAccount.nextResetAt, nowMs)}
                        </span>
                      )}
                    </>
                  );
                })()}
              </button>
            ) : (
              <span className="text-slate-400 truncate">
                当前自定义轮播列表为空，点击右侧按钮勾选需要轮播的账号
              </span>
            )}

            <div className="flex items-center gap-1 shrink-0">
              {topCarouselAccounts.length > 0 && (
                <span className="text-[10px] font-mono text-slate-400 px-1.5">
                  {(topCarouselIndex % topCarouselAccounts.length) + 1}/
                  {topCarouselAccounts.length}
                </span>
              )}
              {topCarouselAccounts.length > 1 && (
                <>
                  <button
                    type="button"
                    onClick={() => stepTopCarousel(-1)}
                    className="p-1 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white transition"
                    title="上一条"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setTopCarouselPaused((p) => !p)}
                    className="p-1 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white transition"
                    title={topCarouselPaused ? "恢复轮播" : "暂停轮播"}
                  >
                    {topCarouselPaused ? (
                      <Play className="w-3 h-3" />
                    ) : (
                      <Pause className="w-3 h-3" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => stepTopCarousel(1)}
                    className="p-1 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white transition"
                    title="下一条"
                  >
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => {
                  setSettingsInitialTab("carousel");
                  setShowSettingsModal(true);
                }}
                className="inline-flex items-center gap-1 ml-1 px-2 py-0.5 rounded-lg bg-slate-800/90 hover:bg-slate-700 text-[11px] text-slate-300 hover:text-white transition"
                title="配置顶部状态栏与桌宠轮播列表"
              >
                <ListFilter className="w-3 h-3 text-emerald-400" />
                轮播列表
              </button>
            </div>
          </div>
        )}
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-6 py-5 space-y-5">
        {/* KPI Summary Strip */}
        <section className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
          <div className="rounded-2xl border border-slate-800/90 bg-slate-900/70 p-4">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>托管大模型账号</span>
              <Layers className="w-4 h-4 text-indigo-400" />
            </div>
            <div className="mt-2 flex items-baseline gap-2">
              <span className="text-2xl font-bold text-white">
                {summary?.totalAccounts ?? accounts.length}
              </span>
              <span className="text-xs text-slate-400">
                支持 {providers.length}+ 主流厂商与中转
              </span>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-800/90 bg-slate-900/70 p-4">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>
                {quotaDisplayMode === "used" ? "折合累计总用量" : "折合可用总余额"}
              </span>
              <Globe
                className={`w-4 h-4 ${
                  quotaDisplayMode === "used" ? "text-cyan-400" : "text-emerald-400"
                }`}
              />
            </div>
            <div className="mt-2 flex items-baseline gap-2">
              <span
                className={`text-2xl font-bold tabular-nums ${
                  quotaDisplayMode === "used" ? "text-cyan-300" : "text-emerald-300"
                }`}
              >
                ¥
                {(quotaDisplayMode === "used"
                  ? summary?.totalUsedCnyEquivalent ?? 0
                  : summary?.totalCnyEquivalent ?? 0
                ).toFixed(2)}
              </span>
              <span className="text-xs text-slate-400 tabular-nums">
                ($
                {(quotaDisplayMode === "used"
                  ? summary?.totalUsedUsdEquivalent ?? 0
                  : summary?.totalUsdEquivalent ?? 0
                ).toFixed(2)}
                )
              </span>
            </div>
            <div className="text-[10px] text-slate-500 mt-1 tabular-nums">
              {quotaDisplayMode === "used"
                ? `剩余可用 ¥${(summary?.totalCnyEquivalent ?? 0).toFixed(2)}`
                : `累计已用 ¥${(summary?.totalUsedCnyEquivalent ?? 0).toFixed(2)}`}
            </div>
          </div>

          <div className="rounded-2xl border border-slate-800/90 bg-slate-900/70 p-4">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>账号健康诊断</span>
              <Activity className="w-4 h-4 text-cyan-400" />
            </div>
            <div className="mt-2 flex items-center gap-3 text-xs">
              <span className="text-emerald-400 font-semibold">
                健康 {summary?.healthyCount ?? 0}
              </span>
              <span className="text-amber-400 font-semibold">
                预警 {(summary?.warningCount ?? 0) + (summary?.criticalCount ?? 0)}
              </span>
              <span className="text-rose-400 font-semibold">
                失效 {summary?.authErrorCount ?? 0}
              </span>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-800/90 bg-slate-900/70 p-4">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>最近重置倒计时</span>
              <Clock className="w-4 h-4 text-amber-400" />
            </div>
            <div className="mt-2">
              <div className="text-lg font-bold text-amber-300 font-mono">
                {summary?.soonestResetAt
                  ? formatCountdown(summary.soonestResetAt, nowMs)
                  : "暂无周期重置"}
              </div>
              {summary?.soonestResetAccount && (
                <div className="text-[11px] text-slate-400 truncate">
                  {summary.soonestResetAccount}
                </div>
              )}
            </div>
          </div>
        </section>

        {/* View Switcher + Filters */}
        <section className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 bg-slate-900 p-1 rounded-xl border border-slate-800">
              <button
                onClick={() => setActiveView("accounts")}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-medium transition ${
                  activeView === "accounts"
                    ? "bg-indigo-600 text-white"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                我的账号 ({accounts.length})
              </button>
              <button
                onClick={() => setActiveView("ecosystem")}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-medium transition ${
                  activeView === "ecosystem"
                    ? "bg-indigo-600 text-white"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                全市场模型生态库 ({providers.length})
              </button>
            </div>

            {/* Quick Dual-Dimension Switcher: Balance / Remaining vs Usage / Consumed */}
            <div
              className="inline-flex items-center gap-1 bg-slate-900 p-1 rounded-xl border border-slate-800"
              role="group"
              aria-label="切换余量或用量展示维度"
              title="切换全局展示维度（同步至账号卡片、顶部状态栏、Live2D 桌宠与外部嵌入组件）"
            >
              <button
                type="button"
                onClick={() => handleChangeQuotaDisplayMode("remaining")}
                className={`px-2.5 py-1 rounded-lg text-xs font-medium transition ${
                  quotaDisplayMode === "remaining"
                    ? "bg-emerald-600/90 text-white shadow-sm"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                余量视角
              </button>
              <button
                type="button"
                onClick={() => handleChangeQuotaDisplayMode("used")}
                className={`px-2.5 py-1 rounded-lg text-xs font-medium transition ${
                  quotaDisplayMode === "used"
                    ? "bg-cyan-600/90 text-white shadow-sm"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                用量视角
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索模型、别名、标签或来源..."
                className="pl-8 pr-3 py-1.5 rounded-xl bg-slate-900 border border-slate-800 text-xs text-slate-100 w-56 focus:outline-none focus:border-indigo-500"
              />
            </div>

            {activeView === "accounts" && (
              <>
                {availableGroups.length > 0 && (
                  <select
                    value={groupFilter}
                    onChange={(e) => setGroupFilter(e.target.value)}
                    className="px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-800 text-xs text-cyan-200"
                  >
                    <option value="all">全部分组 / 分身</option>
                    {availableGroups.map((g) => (
                      <option key={g} value={g}>
                        {g}
                      </option>
                    ))}
                  </select>
                )}
                <select
                  value={healthFilter}
                  onChange={(e) => setHealthFilter(e.target.value as typeof healthFilter)}
                  className="px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-800 text-xs text-slate-200"
                >
                  <option value="all">全部状态</option>
                  <option value="issues">仅看预警 / 失效</option>
                  <option value="healthy">仅看健康</option>
                </select>
                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
                  className="px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-800 text-xs text-slate-200"
                >
                  <option value="urgency">按紧迫度排序</option>
                  <option value="reset">按最早重置排序</option>
                  <option value="pct">
                    {quotaDisplayMode === "used" ? "按已用比例排序" : "按剩余比例排序"}
                  </option>
                  <option value="name">按名称排序</option>
                </select>
              </>
            )}
          </div>
        </section>

        {/* Category Pills */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          {CATEGORY_TABS.map((tab) => (
            <button
              key={tab.id}
              onClick={() => setCategoryFilter(tab.id)}
              className={`px-3 py-1 rounded-full text-xs font-medium shrink-0 border transition ${
                categoryFilter === tab.id
                  ? "border-indigo-500/60 bg-indigo-500/15 text-indigo-300"
                  : "border-slate-800 bg-slate-900/60 text-slate-400 hover:text-slate-200"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Main Content */}
        {activeView === "accounts" ? (
          filteredAccounts.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/40 p-12 text-center space-y-4">
              <div className="w-12 h-12 rounded-2xl bg-indigo-500/15 text-indigo-400 flex items-center justify-center mx-auto">
                <Radar className="w-6 h-6" />
              </div>
              <div>
                <h3 className="text-base font-semibold text-white">
                  {accounts.length === 0
                    ? "开始扫描并纳管你本机的所有大模型账号"
                    : "当前筛选条件下没有匹配的账号"}
                </h3>
                <p className="text-xs text-slate-400 mt-1 max-w-md mx-auto">
                  一键扫描环境变量、Shell/PowerShell 配置、Claude Code / Codex / Antigravity (agy) /
                  Gemini CLI / Cursor / Cherry Studio 等本机工具及多账号分身目录，或手动添加任意中转站与独立配置路径。
                </p>
              </div>
              <div className="flex items-center justify-center gap-3">
                <button
                  onClick={() => setShowScanModal(true)}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-medium text-white"
                >
                  <Radar className="w-4 h-4" /> 一键扫描本机账号
                </button>
                <button
                  onClick={() => {
                    setEditingAccount(null);
                    setCloningAccount(null);
                    setShowAccountModal(true);
                  }}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200"
                >
                  <Plus className="w-4 h-4" /> 手动添加账号 / 分身
                </button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {filteredAccounts.map((acc) => {
                const spec = providerMap.get(acc.providerId);

                return (
                  <div
                    key={acc.id}
                    className="rounded-2xl border border-slate-800/90 bg-slate-900/75 hover:border-slate-700 transition p-4 flex flex-col justify-between gap-3"
                  >
                    <div className="space-y-3">
                      {/* Card Header */}
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span
                            className="w-2.5 h-8 rounded-full shrink-0"
                            style={{ backgroundColor: spec?.badgeColor || "#6366f1" }}
                          />
                          <div className="min-w-0">
                            <div className="font-semibold text-sm text-white truncate flex items-center gap-1.5">
                              <span className="truncate">{acc.label}</span>
                              {acc.accountGroup && (
                                <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-cyan-500/15 text-cyan-300 border border-cyan-500/25 shrink-0">
                                  {acc.accountGroup}
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-400 flex items-center gap-1.5">
                              <span>{acc.providerName}</span>
                              <span>·</span>
                              <span className="text-indigo-300/90">
                                {SYNC_MODE_LABELS[acc.syncMode]}
                              </span>
                            </div>
                          </div>
                        </div>

                        <HealthPill health={acc.health} />
                      </div>

                      {/* Dual-Window (5h + 1w) Telemetry Panel */}
                      <QuotaDualWindowPanel
                        account={acc}
                        nowMs={nowMs}
                        displayMode={quotaDisplayMode}
                      />

                      {/* Masked Secret / Sync Metadata */}
                      {acc.maskedSecret && (
                        <div className="flex items-center justify-between text-[11px] text-slate-500">
                          <span>已托管凭证</span>
                          <span className="font-mono">{acc.maskedSecret}</span>
                        </div>
                      )}

                      {acc.profileDir && (
                        <div
                          className="text-[10px] font-mono text-cyan-300/80 bg-cyan-500/5 border border-cyan-500/20 rounded-lg px-2 py-1 flex items-center gap-1.5 truncate"
                          title={`独立分身配置路径: ${acc.profileDir}`}
                        >
                          <FolderGit2 className="w-3 h-3 shrink-0" />
                          <span className="truncate">{acc.profileDir}</span>
                        </div>
                      )}

                      {acc.lastError && (
                        <div className="text-[11px] text-rose-300 bg-rose-500/10 border border-rose-500/20 rounded-lg px-2.5 py-1.5">
                          {acc.lastError}
                        </div>
                      )}

                      <div className="flex items-center gap-1.5 flex-wrap">
                        {acc.tags.map((tag) => (
                          <span
                            key={tag}
                            className="px-2 py-0.5 rounded-md text-[10px] bg-slate-800 text-slate-300"
                          >
                            {tag}
                          </span>
                        ))}
                        {acc.sources.length > 0 && (
                          <span
                            className="text-[10px] text-slate-500 truncate max-w-[200px]"
                            title={acc.sources.join("\n")}
                          >
                            来源: {acc.sources[0]}
                            {acc.sources.length > 1 ? ` +${acc.sources.length - 1}` : ""}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Card Footer Actions */}
                    <div className="flex items-center justify-between pt-2.5 border-t border-slate-800/80 text-xs">
                      <span className="text-[10px] text-slate-500">
                        {acc.lastSyncedAt
                          ? `更新于 ${new Date(acc.lastSyncedAt).toLocaleTimeString()}`
                          : "尚未同步"}
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => handleRefreshOne(acc.id)}
                          disabled={!!refreshingIds[acc.id]}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-indigo-300 hover:bg-slate-800"
                          title="刷新额度 / 测活"
                        >
                          <RefreshCw
                            className={`w-3.5 h-3.5 ${refreshingIds[acc.id] ? "animate-spin" : ""}`}
                          />
                        </button>
                        <button
                          onClick={() => {
                            setEditingAccount(null);
                            setCloningAccount(acc);
                            setShowAccountModal(true);
                          }}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-cyan-300 hover:bg-slate-800"
                          title="以此账号为模板新增多账号分身"
                        >
                          <CopyPlus className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => {
                            setCloningAccount(null);
                            setEditingAccount(acc);
                            setShowAccountModal(true);
                          }}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
                          title="编辑账号与重置规则"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => handleDelete(acc.id)}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-slate-800"
                          title="移除账号"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )
        ) : (
          /* Universal Provider Ecosystem Browser */
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {filteredProviders.map((p) => (
              <div
                key={p.id}
                className="rounded-xl border border-slate-800 bg-slate-900/60 p-3.5 flex items-start justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: p.badgeColor }}
                    />
                    <span className="text-sm font-medium text-white truncate">{p.name}</span>
                  </div>
                  <div className="text-[11px] text-slate-400 mt-1">
                    识别层级：{tierLabel(p.quotaTier)} · 币种 {p.defaultCurrency}
                  </div>
                  {p.envVars.length > 0 && (
                    <div className="text-[10px] font-mono text-slate-500 mt-1 truncate">
                      ENV: {p.envVars.join(", ")}
                    </div>
                  )}
                </div>
                <button
                  onClick={() => {
                    setEditingAccount(null);
                    setCloningAccount(null);
                    setQuickProviderId(p.id);
                    setShowAccountModal(true);
                  }}
                  className="shrink-0 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-indigo-600 text-[11px] font-medium text-slate-200 hover:text-white transition"
                >
                  + 接入
                </button>
              </div>
            ))}
          </div>
        )}
      </main>

      {showScanModal && (
        <ScanModal onClose={() => setShowScanModal(false)} onImported={loadAll} />
      )}
      {showAccountModal && (
        <AccountModal
          providers={providers}
          editing={editingAccount}
          cloningFrom={cloningAccount}
          initialProviderId={quickProviderId}
          onClose={() => {
            setShowAccountModal(false);
            setCloningAccount(null);
          }}
          onSaved={loadAll}
        />
      )}
      {showSettingsModal && (
        <Live2DManagerModal
          settings={settings}
          accounts={accounts}
          initialTab={settingsInitialTab}
          onSettingsChange={handleUpdateSettings}
          onClose={() => setShowSettingsModal(false)}
        />
      )}
      {showEventCaptureModal && (
        <EventCaptureModal
          settings={settings}
          accounts={accounts}
          onSettingsChange={handleUpdateSettings}
          onClose={() => {
            setShowEventCaptureModal(false);
            refreshPendingPairingCount();
          }}
        />
      )}
      {import.meta.env.DEV && showPetDebugModal && (
        <React.Suspense fallback={null}>
          <LazyPetDebugStudio
            initialMascot={resolveBuiltInMascotId(settings.activeLive2dModelId)}
            onAppliedModelId={(modelId) =>
              setSettings((s) => ({ ...s, activeLive2dModelId: modelId }))
            }
            onClose={() => setShowPetDebugModal(false)}
          />
        </React.Suspense>
      )}
      {settingsLoaded && !settings.consentAccepted && (
        <ConsentModal onAccept={handleAcceptConsent} onDecline={handleDeclineConsent} />
      )}
    </div>
  );
};

const HealthPill: React.FC<{ health: AccountRecord["health"] }> = ({ health }) => {
  switch (health) {
    case "healthy":
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-500/15 text-emerald-300 border border-emerald-500/20">
          <CheckCircle2 className="w-3 h-3" /> 健康
        </span>
      );
    case "warning":
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-amber-500/15 text-amber-300 border border-amber-500/20">
          <AlertTriangle className="w-3 h-3" /> 偏低
        </span>
      );
    case "critical":
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-rose-500/15 text-rose-300 border border-rose-500/20">
          <AlertTriangle className="w-3 h-3" /> 告急
        </span>
      );
    case "auth_error":
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-rose-500/20 text-rose-300 border border-rose-500/30">
          <ShieldAlert className="w-3 h-3" /> 鉴权失效
        </span>
      );
    case "offline_cached":
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-slate-700/60 text-slate-300">
          离线缓存
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-slate-800 text-slate-400">
          待同步
        </span>
      );
  }
};

function tierLabel(tier: ProviderSpec["quotaTier"]): string {
  switch (tier) {
    case "tier1_official_api":
      return "Tier 1 官方余额API";
    case "tier2_rate_limit_header":
      return "Tier 2 速率头/测活";
    case "tier3_local_log":
      return "Tier 3 本地离线日志";
    default:
      return "Tier 4 自定义/手动";
  }
}

export default App;
