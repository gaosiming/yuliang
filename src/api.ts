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

export function formatMoney(amount: number | null, currency: string): string {
  if (amount === null || amount === undefined) return "--";
  const sym = currency === "CNY" ? "¥" : currency === "USD" ? "$" : `${currency} `;
  return `${sym}${amount.toFixed(2)}`;
}
