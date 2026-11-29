import { invoke } from "@tauri-apps/api/core";
import type {
  AccountRecord,
  AppSettings,
  CreateAccountInput,
  CustomPetPackManifest,
  DashboardSummary,
  DiscoveredAccount,
  GeneratePetPackInput,
  Live2DModelInfo,
  PetStatePayload,
  ProviderSpec,
  QuotaWindow,
  ScanOptions,
  ScanReport,
} from "./types";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export const api = {
  getProviderRegistry: () => invoke<ProviderSpec[]>("get_provider_registry"),
  listAccounts: () => invoke<AccountRecord[]>("list_accounts"),
  getDashboardSummary: () => invoke<DashboardSummary>("get_dashboard_summary"),
  getPetState: () => invoke<PetStatePayload>("get_pet_state"),
  scanSystemAccounts: (options: ScanOptions) =>
    invoke<ScanReport>("scan_system_accounts", { options }),
  importDiscoveredAccounts: (items: DiscoveredAccount[]) =>
    invoke<AccountRecord[]>("import_discovered_accounts", { items }),
  addAccount: (input: CreateAccountInput) =>
    invoke<AccountRecord>("add_account", { input }),
  updateAccount: (account: AccountRecord, newSecret?: string | null) =>
    invoke<AccountRecord>("update_account", {
      account,
      newSecret: newSecret ?? null,
    }),
  deleteAccount: (id: string) => invoke<void>("delete_account", { id }),
  refreshAccount: (id: string) => invoke<AccountRecord>("refresh_account", { id }),
  refreshAllAccounts: () => invoke<AccountRecord[]>("refresh_all_accounts"),
  getSettings: () => invoke<AppSettings>("get_settings"),
  updateSettings: (settings: AppSettings) =>
    invoke<AppSettings>("update_settings", { settings }),
  acceptUserConsent: () => invoke<AppSettings>("accept_user_consent"),
  declineConsentAndExit: () => invoke<void>("decline_consent_and_exit"),
  togglePetWindow: () => invoke<boolean>("toggle_pet_window"),
  showMainWindow: () => invoke<void>("show_main_window"),
  openPetCarouselSettings: () => invoke<void>("open_pet_carousel_settings"),
  setPetIgnoreCursor: (ignore: boolean) =>
    invoke<void>("set_pet_ignore_cursor", { ignore }),
  listLive2dModels: () => invoke<Live2DModelInfo[]>("list_live2d_models"),
  importLive2dModel: (sourcePath: string) =>
    invoke<Live2DModelInfo>("import_live2d_model_cmd", { sourcePath }),
  generateCustomPetPack: (input: GeneratePetPackInput) =>
    invoke<Live2DModelInfo>("generate_custom_pet_pack_cmd", { input }),
  getActivePetPack: () => invoke<CustomPetPackManifest | null>("get_active_pet_pack"),
  selectLive2dModel: (modelId: string | null) =>
    invoke<void>("select_live2d_model", { modelId }),
  deleteLive2dModel: (modelId: string) =>
    invoke<void>("delete_live2d_model", { modelId }),
  testPetAlert: () => invoke<void>("test_pet_alert"),
};

export function formatCountdown(isoDate: string | null, nowMs: number): string {
  if (!isoDate) return "无周期重置";
  const target = new Date(isoDate).getTime();
  if (Number.isNaN(target)) return "未知";
  const diffSec = Math.floor((target - nowMs) / 1000);
  if (diffSec <= 0) return "即将重置";
  const days = Math.floor(diffSec / 86400);
  const hours = Math.floor((diffSec % 86400) / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  const secs = diffSec % 60;
  if (days > 0) return `${days}天 ${hours}时 ${mins}分`;
  if (hours > 0) return `${hours}时 ${mins}分 ${secs}秒`;
  return `${mins}分 ${secs}秒`;
}

export function formatShortCountdown(isoDate: string | null, nowMs: number): string | null {
  if (!isoDate) return null;
  const target = new Date(isoDate).getTime();
  if (Number.isNaN(target)) return null;
  const diffSec = Math.floor((target - nowMs) / 1000);
  if (diffSec <= 0) return "即将刷新";
  const days = Math.floor(diffSec / 86400);
  const hours = Math.floor((diffSec % 86400) / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${Math.max(1, mins)}m`;
}

const WEEKDAY_ZH = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

export function formatResetClock(isoDate: string | null, nowMs: number): string | null {
  if (!isoDate) return null;
  const dt = new Date(isoDate);
  if (Number.isNaN(dt.getTime())) return null;
  const now = new Date(nowMs);
  const hh = String(dt.getHours()).padStart(2, "0");
  const mm = String(dt.getMinutes()).padStart(2, "0");
  const timeStr = `${hh}:${mm}`;

  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfTarget = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate()).getTime();
  const dayDiff = Math.round((startOfTarget - startOfToday) / 86400000);

  if (dayDiff === 0) return `今天 ${timeStr}`;
  if (dayDiff === 1) return `明天 ${timeStr}`;
  if (dayDiff > 1 && dayDiff <= 6) return `${WEEKDAY_ZH[dt.getDay()]} ${timeStr}`;
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const d = String(dt.getDate()).padStart(2, "0");
  return `${m}/${d} ${timeStr}`;
}

export function formatMoney(amount: number | null, currency: string): string {
  if (amount === null || amount === undefined) return "--";
  const sym = currency === "CNY" ? "¥" : currency === "USD" ? "$" : `${currency} `;
  return `${sym}${amount.toFixed(2)}`;
}

export function formatWindowValue(w: QuotaWindow): string {
  if (w.remainingPct !== null && w.remainingPct !== undefined) {
    return `${w.remainingPct % 1 === 0 ? w.remainingPct.toFixed(0) : w.remainingPct.toFixed(1)}%`;
  }
  if (w.remaining !== null && w.remaining !== undefined) {
    if (w.unit === "USD" || w.unit === "CNY" || w.unit === "EUR") {
      return formatMoney(w.remaining, w.unit);
    }
    return `${w.remaining.toLocaleString()}${w.unit === "%" ? "%" : ` ${w.unit}`}`;
  }
  if (w.used !== null && w.used !== undefined) {
    if (w.unit === "USD" || w.unit === "CNY" || w.unit === "EUR") {
      return `已用 ${formatMoney(w.used, w.unit)}`;
    }
    return `已用 ${w.used.toLocaleString()}`;
  }
  return "--";
}

export interface ResolvedDualWindows {
  fiveHour: QuotaWindow | null;
  weekly: QuotaWindow | null;
  hasAnyExplicit: boolean;
}

export function resolveDualQuotaWindows(acc: AccountRecord): ResolvedDualWindows {
  const list = acc.quotaWindows || [];
  let fiveHour: QuotaWindow | null =
    list.find((w) => w.kind === "5h" || w.windowId === "5h") || null;
  let weekly: QuotaWindow | null =
    list.find((w) => w.kind === "1w" || w.windowId === "1w") || null;
  const hasAnyExplicit = Boolean(fiveHour || weekly);

  // Gracefully map single-window accounts whose resetPolicy is 5h rolling or weekly
  if (!fiveHour && acc.resetPolicy === "rolling_hours" && (acc.resetIntervalHours ?? 0) <= 6) {
    if (acc.remainingPct !== null || acc.remaining !== null || acc.used !== null || acc.nextResetAt) {
      fiveHour = {
        windowId: "5h",
        label: "5h 瞬时池",
        kind: "5h",
        remainingPct: acc.remainingPct,
        remaining: acc.remaining,
        total: acc.total,
        used: acc.used,
        unit: acc.quotaMode === "percentage" ? "%" : acc.currency,
        resetAt: acc.nextResetAt,
        detail: null,
      };
    }
  }
  if (
    !weekly &&
    (acc.resetPolicy === "weekly" ||
      (acc.resetPolicy === "rolling_hours" && (acc.resetIntervalHours ?? 0) >= 120))
  ) {
    if (acc.remainingPct !== null || acc.remaining !== null || acc.used !== null || acc.nextResetAt) {
      weekly = {
        windowId: "1w",
        label: "1w 周粮仓",
        kind: "1w",
        remainingPct: acc.remainingPct,
        remaining: acc.remaining,
        total: acc.total,
        used: acc.used,
        unit: acc.quotaMode === "percentage" ? "%" : acc.currency,
        resetAt: acc.nextResetAt,
        detail: null,
      };
    }
  }

  return { fiveHour, weekly, hasAnyExplicit };
}
