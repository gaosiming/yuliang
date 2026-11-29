import React, { useEffect, useMemo, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  CopyPlus,
  Edit3,
  FlaskConical,
  FolderGit2,
  LayoutGrid,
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
import { PetStudioView } from "./components/PetStudioView";
import {
  CompactDualWindowPills,
  QuotaDualWindowPanel,
} from "./components/QuotaDualWindowPanel";
import { ScanModal } from "./components/ScanModal";
import { SettingsView } from "./components/SettingsView";
import { StarfleetMascot } from "./components/StarfleetMascot";
import { YuLiangMascot } from "./components/YuLiangMascot";
import { useI18n } from "./i18n";
import type {
  AccountRecord,
  AppSettings,
  DashboardSummary,
  ProviderCategory,
  ProviderSpec,
  QuotaDisplayMode,
} from "./types";

const LazyPetDebugStudio = React.lazy(() =>
  import("./components/PetDebugStudio").then((m) => ({ default: m.PetDebugStudio }))
);

type MainNavSection = "overview" | "pet" | "events" | "settings";

const CATEGORY_IDS: Array<"all" | ProviderCategory> = [
  "all",
  "coding_tool",
  "global_api",
  "china_api",
  "aggregator_relay",
  "local_engine",
  "cloud_platform",
];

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
  petEdgeDockEnabled: true,
  language: "zh-CN",
  petDoubleClickAction: "interact",
};

export const App: React.FC = () => {
  const { t, locale } = useI18n();

  const [accounts, setAccounts] = useState<AccountRecord[]>([]);
  const [providers, setProviders] = useState<ProviderSpec[]>([]);
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [settingsLoaded, setSettingsLoaded] = useState(!isTauriRuntime());

  const [navSection, setNavSection] = useState<MainNavSection>("overview");
  const [petSubTab, setPetSubTab] = useState<"appearance" | "carousel">("appearance");
  const [overviewTab, setOverviewTab] = useState<"accounts" | "platforms">("accounts");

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
  const [showCustomPackModal, setShowCustomPackModal] = useState(false);
  const [pendingPairingCount, setPendingPairingCount] = useState(0);
  const [showPetDebugModal, setShowPetDebugModal] = useState(false);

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
          setNavSection("pet");
          setPetSubTab("carousel");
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

  const navItems: Array<{
    id: MainNavSection;
    label: string;
    icon: React.ReactNode;
    badge?: number;
  }> = [
    { id: "overview", label: t("nav.overview"), icon: <LayoutGrid className="w-4 h-4" /> },
    { id: "pet", label: t("nav.pet"), icon: <Sparkles className="w-4 h-4" /> },
    {
      id: "events",
      label: t("nav.events"),
      icon: <Bell className="w-4 h-4" />,
      badge: pendingPairingCount > 0 ? pendingPairingCount : undefined,
    },
    { id: "settings", label: t("nav.settings"), icon: <Settings className="w-4 h-4" /> },
  ];

  return (
    <div className="min-h-screen bg-[#0B0F17] text-slate-100 flex flex-col md:flex-row">
      {/* Left Navigation Sidebar (Desktop) / Compact Top Nav (Narrow) */}
      <aside className="md:w-52 md:shrink-0 border-b md:border-b-0 md:border-r border-white/[0.06] bg-[#0D111A] flex md:flex-col justify-between px-3 py-3 md:py-4 gap-3">
        <div className="flex md:flex-col items-center md:items-stretch gap-3 md:gap-5 flex-1">
          {/* Brand */}
          <div className="flex items-center gap-2.5 px-1.5">
            <div className="w-8 h-8 rounded-lg bg-white/[0.04] border border-white/[0.08] flex items-center justify-center overflow-hidden shrink-0">
              {isStarfleetActive ? (
                <StarfleetMascot
                  mood="happy"
                  sizeClass="w-8 h-8"
                  showAura={false}
                  animated={false}
                  interactive={false}
                  autoIdleActions={false}
                />
              ) : (
                <YuLiangMascot
                  mood="happy"
                  sizeClass="w-8 h-8"
                  showAura={false}
                  animated={false}
                  interactive={false}
                  autoIdleActions={false}
                />
              )}
            </div>
            <div className="leading-tight hidden sm:block">
              <div className="text-sm font-semibold tracking-tight text-slate-100">
                {t("app.name")}
              </div>
              {locale.startsWith("zh") && (
                <div className="text-[10px] text-slate-500 tracking-wide">{t("app.enName")}</div>
              )}
            </div>
          </div>

          {/* Primary Navigation */}
          <nav className="flex md:flex-col items-center md:items-stretch gap-1">
            {navItems.map((item) => {
              const active = navSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setNavSection(item.id)}
                  className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-xs font-medium transition ${
                    active
                      ? "bg-white/[0.09] text-white"
                      : "text-slate-400 hover:text-slate-200 hover:bg-white/[0.04]"
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <span className={active ? "text-sky-400" : "text-slate-500"}>{item.icon}</span>
                    <span>{item.label}</span>
                  </span>
                  {item.badge !== undefined && (
                    <span className="px-1.5 py-0.2 rounded-full bg-amber-400 text-slate-950 text-[10px] font-bold">
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Sidebar Footer Quick Controls */}
        <div className="hidden md:flex flex-col gap-1.5 pt-3 border-t border-white/[0.06]">
          <button
            type="button"
            onClick={handleTogglePet}
            className="flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs text-slate-300 hover:bg-white/[0.04] transition"
          >
            <span className="flex items-center gap-2">
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  settings.petVisible ? "bg-emerald-400" : "bg-slate-600"
                }`}
              />
              {settings.petVisible ? t("status.petOn") : t("status.petOff")}
            </span>
            <Sparkles className="w-3.5 h-3.5 text-slate-500" />
          </button>

          <button
            type="button"
            onClick={handleToggleOffline}
            className="flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs text-slate-300 hover:bg-white/[0.04] transition"
          >
            <span className="flex items-center gap-2">
              {settings.offlineMode ? (
                <WifiOff className="w-3.5 h-3.5 text-amber-400" />
              ) : (
                <Wifi className="w-3.5 h-3.5 text-emerald-400" />
              )}
              {settings.offlineMode ? t("status.offline") : t("status.online")}
            </span>
          </button>

          {import.meta.env.DEV && (
            <button
              type="button"
              onClick={() => setShowPetDebugModal(true)}
              className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs text-amber-300/90 hover:bg-white/[0.04] transition"
            >
              <FlaskConical className="w-3.5 h-3.5" />
              {t("nav.debug")}
            </button>
          )}
        </div>
      </aside>

      {/* Main Content Workspace */}
      <main className="flex-1 min-w-0 px-5 md:px-7 py-5 overflow-y-auto">
        {navSection === "overview" && (
          <div className="max-w-6xl space-y-5 pb-8">
            {/* Page Header */}
            <header className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3 flex-wrap">
                <h1 className="text-lg font-semibold tracking-tight text-slate-100">
                  {t("overview.title")}
                </h1>

                <div className="inline-flex p-0.5 rounded-lg bg-[#111622] border border-white/[0.08]">
                  <button
                    type="button"
                    onClick={() => setOverviewTab("accounts")}
                    className={`px-2.5 py-1 rounded-md text-xs font-medium transition ${
                      overviewTab === "accounts"
                        ? "bg-white/[0.12] text-white"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {t("overview.tab.accounts")} ({accounts.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setOverviewTab("platforms")}
                    className={`px-2.5 py-1 rounded-md text-xs font-medium transition ${
                      overviewTab === "platforms"
                        ? "bg-white/[0.12] text-white"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {t("overview.tab.platforms")} ({providers.length})
                  </button>
                </div>

                {overviewTab === "accounts" && (
                  <div className="inline-flex p-0.5 rounded-lg bg-[#111622] border border-white/[0.08]">
                    <button
                      type="button"
                      onClick={() => handleChangeQuotaDisplayMode("remaining")}
                      className={`px-2.5 py-1 rounded-md text-xs font-medium transition ${
                        quotaDisplayMode === "remaining"
                          ? "bg-white/[0.12] text-emerald-300"
                          : "text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      {t("overview.view.remaining")}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleChangeQuotaDisplayMode("used")}
                      className={`px-2.5 py-1 rounded-md text-xs font-medium transition ${
                        quotaDisplayMode === "used"
                          ? "bg-white/[0.12] text-sky-300"
                          : "text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      {t("overview.view.used")}
                    </button>
                  </div>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleRefreshAll}
                  disabled={refreshingAll}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.09] disabled:opacity-50 text-xs font-medium text-slate-200 transition"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${refreshingAll ? "animate-spin" : ""}`} />
                  {t("overview.action.refresh")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditingAccount(null);
                    setCloningAccount(null);
                    setQuickProviderId(undefined);
                    setShowAccountModal(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.09] text-xs font-medium text-slate-200 transition"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {t("overview.action.add")}
                </button>
                <button
                  type="button"
                  onClick={() => setShowScanModal(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-white text-xs font-medium text-slate-950 transition"
                >
                  <Radar className="w-3.5 h-3.5" />
                  {t("overview.action.scan")}
                </button>
              </div>
            </header>

            {/* Compact Carousel Strip (button-only switching; no runaway wheel scroll) */}
            {settings.trayCarouselEnabled && accounts.length > 0 && (
              <div
                onMouseEnter={() => setTopCarouselHovered(true)}
                onMouseLeave={() => setTopCarouselHovered(false)}
                className="px-3.5 py-2 rounded-xl border border-white/[0.07] bg-[#111622] flex items-center justify-between gap-3 text-xs"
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
                    <span
                      className={`w-2 h-2 rounded-full shrink-0 ${
                        currentTopCarouselAccount.health === "critical" ||
                        currentTopCarouselAccount.health === "auth_error"
                          ? "bg-rose-500 animate-pulse"
                          : currentTopCarouselAccount.health === "warning"
                          ? "bg-amber-400"
                          : currentTopCarouselAccount.health === "healthy"
                          ? "bg-emerald-400"
                          : "bg-slate-500"
                      }`}
                    />
                    <span className="font-medium text-slate-100 group-hover:text-sky-300 truncate transition">
                      {currentTopCarouselAccount.label}
                    </span>
                    {currentTopCarouselAccount.accountGroup && (
                      <span className="hidden sm:inline-block px-1.5 py-0.5 rounded bg-white/[0.06] text-[10px] text-slate-400 shrink-0">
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
                            className={`font-mono font-semibold shrink-0 tabular-nums ${
                              currentTopCarouselAccount.health === "critical" ||
                              currentTopCarouselAccount.health === "auth_error"
                                ? "text-rose-300"
                                : currentTopCarouselAccount.health === "warning"
                                ? "text-amber-300"
                                : "text-emerald-300"
                            }`}
                          >
                            {formatAccountCompactMetric(
                              currentTopCarouselAccount,
                              quotaDisplayMode
                            )}
                          </span>
                          {topBarPct !== null && (
                            <div className="hidden md:flex items-center w-24 shrink-0">
                              <div className="flex-1 h-1.5 rounded-full bg-white/[0.07] overflow-hidden">
                                <div
                                  className={`h-full transition-all duration-300 ${
                                    currentTopCarouselAccount.health === "critical" ||
                                    currentTopCarouselAccount.health === "auth_error"
                                      ? "bg-rose-500"
                                      : currentTopCarouselAccount.health === "warning"
                                      ? "bg-amber-400"
                                      : quotaDisplayMode === "used"
                                      ? "bg-sky-400"
                                      : "bg-emerald-400"
                                  }`}
                                  style={{
                                    width: `${Math.max(4, Math.min(100, topBarPct))}%`,
                                  }}
                                />
                              </div>
                            </div>
                          )}
                          {currentTopCarouselAccount.nextResetAt && (
                            <span className="hidden lg:inline-flex items-center gap-1 text-[11px] text-slate-500 font-mono shrink-0">
                              <Clock className="w-3 h-3" />
                              {formatCountdown(
                                currentTopCarouselAccount.nextResetAt,
                                nowMs,
                                locale
                              )}
                            </span>
                          )}
                        </>
                      );
                    })()}
                  </button>
                ) : (
                  <span className="text-slate-500 truncate">{t("overview.carousel.empty")}</span>
                )}

                <div className="flex items-center gap-1 shrink-0">
                  {topCarouselAccounts.length > 0 && (
                    <span className="text-[11px] font-mono text-slate-500 px-1 tabular-nums">
                      {(topCarouselIndex % topCarouselAccounts.length) + 1}/
                      {topCarouselAccounts.length}
                    </span>
                  )}
                  {topCarouselAccounts.length > 1 && (
                    <>
                      <button
                        type="button"
                        onClick={() => stepTopCarousel(-1)}
                        className="p-1.5 rounded-lg hover:bg-white/[0.08] text-slate-400 hover:text-white transition"
                        title={t("overview.carousel.prev")}
                      >
                        <ChevronLeft className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setTopCarouselPaused((p) => !p)}
                        className="p-1.5 rounded-lg hover:bg-white/[0.08] text-slate-400 hover:text-white transition"
                        title={
                          topCarouselPaused
                            ? t("overview.carousel.resume")
                            : t("overview.carousel.pause")
                        }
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
                        className="p-1.5 rounded-lg hover:bg-white/[0.08] text-slate-400 hover:text-white transition"
                        title={t("overview.carousel.next")}
                      >
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setNavSection("pet");
                      setPetSubTab("carousel");
                    }}
                    className="p-1.5 rounded-lg hover:bg-white/[0.08] text-slate-400 hover:text-slate-100 transition"
                    title={t("overview.carousel.config")}
                  >
                    <ListFilter className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

            {/* Summary Strip (clean numbers, low visual noise) */}
            {overviewTab === "accounts" && (
              <section className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="rounded-xl border border-white/[0.07] bg-[#111622] px-4 py-3.5">
                  <div className="text-xs text-slate-500">{t("overview.kpi.accounts")}</div>
                  <div className="mt-1.5 text-2xl font-semibold text-slate-100 tabular-nums">
                    {summary?.totalAccounts ?? accounts.length}
                  </div>
                </div>

                <div className="rounded-xl border border-white/[0.07] bg-[#111622] px-4 py-3.5">
                  <div className="text-xs text-slate-500">
                    {quotaDisplayMode === "used"
                      ? t("overview.kpi.usedTotal")
                      : t("overview.kpi.remainingTotal")}
                  </div>
                  <div className="mt-1.5 flex items-baseline gap-2">
                    <span
                      className={`text-2xl font-semibold tabular-nums ${
                        quotaDisplayMode === "used" ? "text-sky-300" : "text-emerald-300"
                      }`}
                    >
                      ¥
                      {(quotaDisplayMode === "used"
                        ? summary?.totalUsedCnyEquivalent ?? 0
                        : summary?.totalCnyEquivalent ?? 0
                      ).toFixed(2)}
                    </span>
                    <span className="text-xs text-slate-500 tabular-nums">
                      $
                      {(quotaDisplayMode === "used"
                        ? summary?.totalUsedUsdEquivalent ?? 0
                        : summary?.totalUsdEquivalent ?? 0
                      ).toFixed(2)}
                    </span>
                  </div>
                </div>

                <div className="rounded-xl border border-white/[0.07] bg-[#111622] px-4 py-3.5">
                  <div className="text-xs text-slate-500">{t("overview.kpi.health")}</div>
                  <div className="mt-2.5 flex items-center gap-3 text-xs tabular-nums">
                    <span className="text-emerald-400 font-medium">
                      {t("overview.kpi.healthy", { count: summary?.healthyCount ?? 0 })}
                    </span>
                    <span className="text-amber-400 font-medium">
                      {t("overview.kpi.warning", {
                        count: (summary?.warningCount ?? 0) + (summary?.criticalCount ?? 0),
                      })}
                    </span>
                    {(summary?.authErrorCount ?? 0) > 0 && (
                      <span className="text-rose-400 font-medium">
                        {t("overview.kpi.error", { count: summary?.authErrorCount ?? 0 })}
                      </span>
                    )}
                  </div>
                </div>

                <div className="rounded-xl border border-white/[0.07] bg-[#111622] px-4 py-3.5">
                  <div className="text-xs text-slate-500">{t("overview.kpi.nextReset")}</div>
                  <div className="mt-1.5 text-base font-semibold text-slate-100 font-mono truncate">
                    {summary?.soonestResetAt
                      ? formatCountdown(summary.soonestResetAt, nowMs, locale)
                      : t("overview.kpi.noReset")}
                  </div>
                  {summary?.soonestResetAccount && (
                    <div className="text-[11px] text-slate-500 truncate mt-0.5">
                      {summary.soonestResetAccount}
                    </div>
                  )}
                </div>
              </section>
            )}

            {/* Filter Bar */}
            <section className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
                {CATEGORY_IDS.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCategoryFilter(cat)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-medium shrink-0 transition ${
                      categoryFilter === cat
                        ? "bg-white/[0.12] text-white"
                        : "text-slate-400 hover:text-slate-200 hover:bg-white/[0.04]"
                    }`}
                  >
                    {t(`category.${cat}`)}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={t("overview.filter.search")}
                    className="pl-8 pr-3 py-1.5 rounded-lg bg-[#111622] border border-white/[0.08] text-xs text-slate-100 w-48 focus:outline-none focus:border-slate-500"
                  />
                </div>

                {overviewTab === "accounts" && (
                  <>
                    {availableGroups.length > 0 && (
                      <select
                        value={groupFilter}
                        onChange={(e) => setGroupFilter(e.target.value)}
                        className="px-2.5 py-1.5 rounded-lg bg-[#111622] border border-white/[0.08] text-xs text-slate-200 focus:outline-none"
                      >
                        <option value="all">{t("overview.filter.allGroups")}</option>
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
                      className="px-2.5 py-1.5 rounded-lg bg-[#111622] border border-white/[0.08] text-xs text-slate-200 focus:outline-none"
                    >
                      <option value="all">{t("overview.filter.allHealth")}</option>
                      <option value="issues">{t("overview.filter.issuesOnly")}</option>
                      <option value="healthy">{t("overview.filter.healthyOnly")}</option>
                    </select>
                    <select
                      value={sortBy}
                      onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
                      className="px-2.5 py-1.5 rounded-lg bg-[#111622] border border-white/[0.08] text-xs text-slate-200 focus:outline-none"
                    >
                      <option value="urgency">{t("overview.sort.urgency")}</option>
                      <option value="reset">{t("overview.sort.reset")}</option>
                      <option value="pct">
                        {quotaDisplayMode === "used"
                          ? t("overview.sort.used")
                          : t("overview.sort.remaining")}
                      </option>
                      <option value="name">{t("overview.sort.name")}</option>
                    </select>
                  </>
                )}
              </div>
            </section>

            {/* Account Cards OR Platforms Grid */}
            {overviewTab === "accounts" ? (
              filteredAccounts.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-white/[0.08] bg-[#111622]/50 py-14 px-6 text-center space-y-3">
                  <div className="text-sm font-medium text-slate-200">
                    {accounts.length === 0
                      ? t("empty.noAccountsTitle")
                      : t("empty.noMatchesTitle")}
                  </div>
                  <p className="text-xs text-slate-500">
                    {accounts.length === 0 ? t("empty.noAccountsDesc") : t("empty.noMatchesDesc")}
                  </p>
                  {accounts.length === 0 && (
                    <div className="flex items-center justify-center gap-2 pt-2">
                      <button
                        type="button"
                        onClick={() => setShowScanModal(true)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-slate-100 hover:bg-white text-xs font-medium text-slate-950 transition"
                      >
                        <Radar className="w-3.5 h-3.5" />
                        {t("empty.scanBtn")}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingAccount(null);
                          setCloningAccount(null);
                          setShowAccountModal(true);
                        }}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.11] text-xs font-medium text-slate-200 transition"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        {t("empty.addBtn")}
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
                  {filteredAccounts.map((acc) => {
                    const spec = providerMap.get(acc.providerId);
                    return (
                      <div
                        key={acc.id}
                        className="rounded-xl border border-white/[0.07] bg-[#111622] hover:border-white/[0.13] transition p-4 flex flex-col justify-between gap-3"
                      >
                        <div className="space-y-3">
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span
                                className="w-1.5 h-7 rounded-full shrink-0"
                                style={{ backgroundColor: spec?.badgeColor || "#64748b" }}
                              />
                              <div className="min-w-0">
                                <div className="font-medium text-sm text-slate-100 truncate flex items-center gap-1.5">
                                  <span className="truncate">{acc.label}</span>
                                  {acc.accountGroup && (
                                    <span className="px-1.5 py-0.2 rounded text-[10px] bg-white/[0.06] text-slate-300 shrink-0">
                                      {acc.accountGroup}
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-slate-500 flex items-center gap-1.5">
                                  <span>{acc.providerName}</span>
                                  <span>·</span>
                                  <span>{t(`sync.${acc.syncMode}`)}</span>
                                </div>
                              </div>
                            </div>

                            <HealthPill health={acc.health} t={t} />
                          </div>

                          <QuotaDualWindowPanel
                            account={acc}
                            nowMs={nowMs}
                            displayMode={quotaDisplayMode}
                          />

                          {acc.maskedSecret && (
                            <div className="flex items-center justify-between text-[11px] text-slate-500">
                              <span>{t("card.credential")}</span>
                              <span className="font-mono text-slate-400">{acc.maskedSecret}</span>
                            </div>
                          )}

                          {acc.profileDir && (
                            <div
                              className="text-[10px] font-mono text-slate-400 bg-white/[0.03] border border-white/[0.06] rounded-lg px-2 py-1 flex items-center gap-1.5 truncate"
                              title={acc.profileDir}
                            >
                              <FolderGit2 className="w-3 h-3 shrink-0 text-slate-500" />
                              <span className="truncate">{acc.profileDir}</span>
                            </div>
                          )}

                          {acc.lastError && (
                            <div className="text-[11px] text-rose-300 bg-rose-500/10 border border-rose-500/20 rounded-lg px-2.5 py-1.5 break-words">
                              {acc.lastError}
                            </div>
                          )}
                        </div>

                        <div className="flex items-center justify-between pt-2.5 border-t border-white/[0.05] text-xs">
                          <span className="text-[11px] text-slate-500">
                            {acc.lastSyncedAt
                              ? t("card.updatedAt", {
                                  time: new Date(acc.lastSyncedAt).toLocaleTimeString(),
                                })
                              : t("card.notSynced")}
                          </span>
                          <div className="flex items-center gap-0.5">
                            <button
                              type="button"
                              onClick={() => handleRefreshOne(acc.id)}
                              disabled={!!refreshingIds[acc.id]}
                              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/[0.06] transition"
                              title={t("card.refresh")}
                            >
                              <RefreshCw
                                className={`w-3.5 h-3.5 ${
                                  refreshingIds[acc.id] ? "animate-spin" : ""
                                }`}
                              />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingAccount(null);
                                setCloningAccount(acc);
                                setShowAccountModal(true);
                              }}
                              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/[0.06] transition"
                              title={t("card.clone")}
                            >
                              <CopyPlus className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setCloningAccount(null);
                                setEditingAccount(acc);
                                setShowAccountModal(true);
                              }}
                              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/[0.06] transition"
                              title={t("card.edit")}
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDelete(acc.id)}
                              className="p-1.5 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-white/[0.06] transition"
                              title={t("card.delete")}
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
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {filteredProviders.map((p) => (
                  <div
                    key={p.id}
                    className="rounded-xl border border-white/[0.07] bg-[#111622] p-3.5 flex items-start justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: p.badgeColor }}
                        />
                        <span className="text-sm font-medium text-slate-100 truncate">
                          {p.name}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 mt-1">
                        {p.defaultCurrency}
                        {p.envVars.length > 0 ? ` · ${p.envVars[0]}` : ""}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingAccount(null);
                        setCloningAccount(null);
                        setQuickProviderId(p.id);
                        setShowAccountModal(true);
                      }}
                      className="shrink-0 px-2.5 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-xs font-medium text-slate-200 transition"
                    >
                      {t("platforms.add")}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {navSection === "pet" && (
          <PetStudioView
            settings={settings}
            accounts={accounts}
            initialSubTab={petSubTab}
            onSettingsChange={handleUpdateSettings}
            onOpenCustomGenerator={() => setShowCustomPackModal(true)}
          />
        )}

        {navSection === "events" && (
          <EventCaptureModal
            embedded
            settings={settings}
            accounts={accounts}
            onSettingsChange={handleUpdateSettings}
          />
        )}

        {navSection === "settings" && (
          <SettingsView
            settings={settings}
            summary={summary}
            onSettingsChange={handleUpdateSettings}
          />
        )}
      </main>

      {/* Modals */}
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
      {showCustomPackModal && (
        <Live2DManagerModal
          settings={settings}
          accounts={accounts}
          initialTab="generator"
          onSettingsChange={handleUpdateSettings}
          onClose={() => setShowCustomPackModal(false)}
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

const HealthPill: React.FC<{
  health: AccountRecord["health"];
  t: (key: string) => string;
}> = ({ health, t }) => {
  switch (health) {
    case "healthy":
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-medium bg-emerald-500/12 text-emerald-300">
          <CheckCircle2 className="w-3 h-3" /> {t("health.healthy")}
        </span>
      );
    case "warning":
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-medium bg-amber-500/12 text-amber-300">
          <AlertTriangle className="w-3 h-3" /> {t("health.warning")}
        </span>
      );
    case "critical":
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-medium bg-rose-500/12 text-rose-300">
          <AlertTriangle className="w-3 h-3" /> {t("health.critical")}
        </span>
      );
    case "auth_error":
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-medium bg-rose-500/15 text-rose-300">
          <ShieldAlert className="w-3 h-3" /> {t("health.auth_error")}
        </span>
      );
    case "offline_cached":
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-medium bg-white/[0.06] text-slate-400">
          {t("health.offline_cached")}
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-medium bg-white/[0.05] text-slate-400">
          {t("health.unknown")}
        </span>
      );
  }
};

export default App;
