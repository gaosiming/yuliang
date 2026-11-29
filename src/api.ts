import { invoke } from "@tauri-apps/api/core";
import type {
  AccountRecord,
  AppSettings,
  AuthorizedBridgeApp,
  CapturedEventLog,
  CreateAccountInput,
  CreateBridgeAppInput,
  CustomLocalePack,
  CustomPetPackManifest,
  DashboardSummary,
  DiscoveredAccount,
  EventCaptureRule,
  GeneratePetPackInput,
  IssuedBridgeAppToken,
  Live2DModelInfo,
  LocalTrustInfo,
  OsNotificationProxyConfig,
  OsNotificationProxyStatus,
  PendingPairingRequest,
  PetBroadcastMessage,
  PetDockEdge,
  PetDockState,
  PetStatePayload,
  ProviderSpec,
  ProxiedOsNotification,
  QuotaWindow,
  RespondBroadcastInput,
  ScanOptions,
  ScanReport,
  WatchedAccountSource,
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
  showPetContextMenu: () => invoke<void>("show_pet_context_menu"),
  setPetIgnoreCursor: (ignore: boolean) =>
    invoke<void>("set_pet_ignore_cursor", { ignore }),
  listLive2dModels: () => invoke<Live2DModelInfo[]>("list_live2d_models"),
  importLive2dModel: (sourcePath: string) =>
    invoke<Live2DModelInfo>("import_live2d_model_cmd", { sourcePath }),
  generateCustomPetPack: (input: GeneratePetPackInput) =>
    invoke<Live2DModelInfo>("generate_custom_pet_pack_cmd", { input }),
  getActivePetPack: () => invoke<CustomPetPackManifest | null>("get_active_pet_pack"),
  getPetPackById: (modelId: string) =>
    invoke<CustomPetPackManifest | null>("get_pet_pack_by_id", { modelId }),
  selectLive2dModel: (modelId: string | null) =>
    invoke<void>("select_live2d_model", { modelId }),
  deleteLive2dModel: (modelId: string) =>
    invoke<void>("delete_live2d_model", { modelId }),
  testPetAlert: () => invoke<void>("test_pet_alert"),
  setPetBubbleExpanded: (expanded: boolean, extraHeight?: number) =>
    invoke<void>("set_pet_bubble_expanded", { expanded, extraHeight }),
  listBridgeApps: () => invoke<AuthorizedBridgeApp[]>("list_bridge_apps"),
  createBridgeApp: (input: CreateBridgeAppInput) =>
    invoke<IssuedBridgeAppToken>("create_bridge_app", { input }),
  toggleBridgeApp: (appId: string, enabled: boolean) =>
    invoke<void>("toggle_bridge_app", { appId, enabled }),
  deleteBridgeApp: (appId: string) => invoke<void>("delete_bridge_app", { appId }),
  listRecentBroadcasts: () => invoke<PetBroadcastMessage[]>("list_recent_broadcasts"),
  resetBroadcastRateLimits: () => invoke<void>("reset_broadcast_rate_limits"),
  respondPetBroadcast: (input: RespondBroadcastInput) =>
    invoke<PetBroadcastMessage | null>("respond_pet_broadcast", { input }),
  respondPairingRequest: (pairId: string, approved: boolean) =>
    invoke<AuthorizedBridgeApp | null>("respond_pairing_request", { pairId, approved }),
  getLocalTrustInfo: () => invoke<LocalTrustInfo>("get_local_trust_info"),
  rotateLocalTrustSecret: () => invoke<LocalTrustInfo>("rotate_local_trust_secret"),
  listPendingPairings: () => invoke<PendingPairingRequest[]>("list_pending_pairings"),
  listEventCaptureRules: () => invoke<EventCaptureRule[]>("list_event_capture_rules"),
  saveEventCaptureRules: (rules: EventCaptureRule[]) =>
    invoke<EventCaptureRule[]>("save_event_capture_rules", { rules }),
  listWatchedAccountSources: () =>
    invoke<WatchedAccountSource[]>("list_watched_account_sources"),
  listCapturedEvents: () => invoke<CapturedEventLog[]>("list_captured_events"),
  clearCapturedEvents: () => invoke<void>("clear_captured_events"),
  triggerTestCaptureEvent: (params: {
    ruleId?: string | null;
    accountId?: string | null;
    eventKind?: string | null;
    detail?: string | null;
  }) =>
    invoke<CapturedEventLog>("trigger_test_capture_event", {
      ruleId: params.ruleId ?? null,
      accountId: params.accountId ?? null,
      eventKind: params.eventKind ?? null,
      detail: params.detail ?? null,
    }),
  getOsNotificationProxyConfig: () =>
    invoke<OsNotificationProxyConfig>("get_os_notification_proxy_config"),
  saveOsNotificationProxyConfig: (config: OsNotificationProxyConfig) =>
    invoke<OsNotificationProxyConfig>("save_os_notification_proxy_config", { config }),
  getOsNotificationProxyStatus: () =>
    invoke<OsNotificationProxyStatus>("get_os_notification_proxy_status"),
  listProxiedOsNotifications: () =>
    invoke<ProxiedOsNotification[]>("list_proxied_os_notifications"),
  clearProxiedOsNotifications: () => invoke<void>("clear_proxied_os_notifications"),
  openOsNotificationPermissionSettings: () =>
    invoke<string>("open_os_notification_permission_settings_cmd"),
  triggerTestOsNotificationProxy: (params: {
    sourceAppId?: string | null;
    sourceAppName?: string | null;
    title?: string | null;
    body?: string | null;
    bypassFilter?: boolean;
  }) =>
    invoke<ProxiedOsNotification | null>("trigger_test_os_notification_proxy", {
      sourceAppId: params.sourceAppId ?? null,
      sourceAppName: params.sourceAppName ?? null,
      title: params.title ?? null,
      body: params.body ?? null,
      bypassFilter: params.bypassFilter ?? false,
    }),
  getPetDockState: () => invoke<PetDockState>("get_pet_dock_state"),
  beginPetDrag: () => invoke<PetDockState>("begin_pet_drag"),
  stepPetDrag: () => invoke<PetDockState>("step_pet_drag"),
  endPetDrag: () => invoke<PetDockState>("end_pet_drag"),
  setPetDockPopout: (poppedOut: boolean) =>
    invoke<PetDockState>("set_pet_dock_popout", { poppedOut }),
  setPetDockHold: (held: boolean) => invoke<void>("set_pet_dock_hold", { held }),
  dockPetToEdge: (edge: PetDockEdge) => invoke<PetDockState>("dock_pet_to_edge", { edge }),
  getSystemLocale: () => invoke<string>("get_system_locale"),
  listCustomLocales: () => invoke<CustomLocalePack[]>("list_custom_locales"),
  importCustomLocale: (sourcePath: string) =>
    invoke<CustomLocalePack>("import_custom_locale", { sourcePath }),
  deleteCustomLocale: (code: string) => invoke<void>("delete_custom_locale", { code }),
  exportLocaleTemplate: (targetPath: string, content: string) =>
    invoke<void>("export_locale_template", { targetPath, content }),
};

export function formatCountdown(isoDate: string | null, nowMs: number, locale = "zh-CN"): string {
  const isZh = locale.toLowerCase().startsWith("zh");
  if (!isoDate) return isZh ? "无" : "None";
  const target = new Date(isoDate).getTime();
  if (Number.isNaN(target)) return isZh ? "未知" : "Unknown";
  const diffSec = Math.floor((target - nowMs) / 1000);
  if (diffSec <= 0) return isZh ? "即将重置" : "Resetting";
  const days = Math.floor(diffSec / 86400);
  const hours = Math.floor((diffSec % 86400) / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  const secs = diffSec % 60;
  if (isZh) {
    if (days > 0) return `${days}天 ${hours}时 ${mins}分`;
    if (hours > 0) return `${hours}时 ${mins}分 ${secs}秒`;
    return `${mins}分 ${secs}秒`;
  }
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m ${secs}s`;
  return `${mins}m ${secs}s`;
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

export function getEffectiveUsedAmount(
  used: number | null | undefined,
  total: number | null | undefined,
  remaining: number | null | undefined
): number | null {
  if (used !== null && used !== undefined && Number.isFinite(used)) return used;
  if (
    total !== null &&
    total !== undefined &&
    remaining !== null &&
    remaining !== undefined &&
    Number.isFinite(total) &&
    Number.isFinite(remaining)
  ) {
    return Math.max(0, total - remaining);
  }
  return null;
}

export function getWindowUsedPct(w: QuotaWindow): number | null {
  if (w.remainingPct !== null && w.remainingPct !== undefined) {
    return Math.max(0, Math.min(100, 100 - w.remainingPct));
  }
  const effUsed = getEffectiveUsedAmount(w.used, w.total, w.remaining);
  if (effUsed !== null && w.total !== null && w.total !== undefined && w.total > 0) {
    return Math.max(0, Math.min(100, (effUsed / w.total) * 100));
  }
  return null;
}

export function getAccountUsedPct(acc: AccountRecord): number | null {
  if (acc.remainingPct !== null && acc.remainingPct !== undefined) {
    return Math.max(0, Math.min(100, 100 - acc.remainingPct));
  }
  const effUsed = getEffectiveUsedAmount(acc.used, acc.total, acc.remaining);
  if (effUsed !== null && acc.total !== null && acc.total !== undefined && acc.total > 0) {
    return Math.max(0, Math.min(100, (effUsed / acc.total) * 100));
  }
  return null;
}

export function formatWindowValue(
  w: QuotaWindow,
  displayMode: "remaining" | "used" = "remaining"
): string {
  const isCurrency = w.unit === "USD" || w.unit === "CNY" || w.unit === "EUR";
  if (displayMode === "used") {
    const usedPct = getWindowUsedPct(w);
    if (usedPct !== null && w.unit === "%") {
      return `${usedPct % 1 === 0 ? usedPct.toFixed(0) : usedPct.toFixed(1)}%`;
    }
    const effUsed = getEffectiveUsedAmount(w.used, w.total, w.remaining);
    if (effUsed !== null) {
      if (isCurrency) return formatMoney(effUsed, w.unit);
      return `${effUsed.toLocaleString()}${w.unit === "%" ? "%" : ` ${w.unit}`}`;
    }
    if (usedPct !== null) {
      return `${usedPct % 1 === 0 ? usedPct.toFixed(0) : usedPct.toFixed(1)}%`;
    }
    if (w.remaining !== null && w.remaining !== undefined) {
      return isCurrency ? `剩 ${formatMoney(w.remaining, w.unit)}` : `剩 ${w.remaining.toLocaleString()}`;
    }
    return "--";
  }

  if (w.remainingPct !== null && w.remainingPct !== undefined) {
    return `${w.remainingPct % 1 === 0 ? w.remainingPct.toFixed(0) : w.remainingPct.toFixed(1)}%`;
  }
  if (w.remaining !== null && w.remaining !== undefined) {
    if (isCurrency) {
      return formatMoney(w.remaining, w.unit);
    }
    return `${w.remaining.toLocaleString()}${w.unit === "%" ? "%" : ` ${w.unit}`}`;
  }
  if (w.used !== null && w.used !== undefined) {
    if (isCurrency) {
      return `已用 ${formatMoney(w.used, w.unit)}`;
    }
    return `已用 ${w.used.toLocaleString()}`;
  }
  return "--";
}

export function formatAccountCompactMetric(
  acc: AccountRecord,
  displayMode: "remaining" | "used" = "remaining",
  withPrefix = true
): string {
  if (acc.quotaMode === "unlimited_local") {
    return `${acc.remaining ?? 0} 模型`;
  }
  if (displayMode === "used") {
    const pre = withPrefix ? "用 " : "";
    if (acc.quotaMode === "percentage") {
      const usedPct = getAccountUsedPct(acc);
      return usedPct !== null ? `${pre}${usedPct.toFixed(0)}%` : "--";
    }
    const effUsed = getEffectiveUsedAmount(acc.used, acc.total, acc.remaining);
    if (acc.quotaMode === "currency") {
      if (effUsed !== null) return `${pre}${formatMoney(effUsed, acc.currency)}`;
      if (acc.remaining !== null) return `剩 ${formatMoney(acc.remaining, acc.currency)}`;
      return "--";
    }
    if (effUsed !== null) return `${pre}${effUsed.toLocaleString()}`;
    if (acc.remaining !== null) return `剩 ${acc.remaining.toLocaleString()}`;
    return "--";
  }

  if (acc.quotaMode === "percentage") {
    return acc.remaining !== null ? `${acc.remaining.toFixed(0)}%` : "--";
  }
  if (acc.quotaMode === "currency") {
    if (acc.remaining !== null) return formatMoney(acc.remaining, acc.currency);
    if (acc.used !== null) return `已用 ${formatMoney(acc.used, acc.currency)}`;
    return "--";
  }
  return acc.remaining !== null ? acc.remaining.toLocaleString() : "--";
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
