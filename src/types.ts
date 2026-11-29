export type ProviderCategory =
  | "global_api"
  | "china_api"
  | "aggregator_relay"
  | "coding_tool"
  | "cloud_platform"
  | "local_engine"
  | "custom";

export type QuotaMode =
  | "currency"
  | "tokens"
  | "requests"
  | "percentage"
  | "unlimited_local";

export type ResetPolicy = "none" | "rolling_hours" | "daily" | "weekly" | "monthly";

export type HealthStatus =
  | "healthy"
  | "warning"
  | "critical"
  | "auth_error"
  | "offline_cached"
  | "unknown";

export type SyncMode =
  | "live_api"
  | "rate_limit_probe"
  | "local_log_estimate"
  | "custom_probe"
  | "manual_rule"
  | "offline_cached";

export type QuotaTier =
  | "tier1_official_api"
  | "tier2_rate_limit_header"
  | "tier3_local_log"
  | "tier4_custom_or_manual";

export interface ProviderSpec {
  id: string;
  name: string;
  category: ProviderCategory;
  envVars: string[];
  keyPrefixes: string[];
  defaultBaseUrl: string | null;
  balanceEndpoint: string | null;
  modelsEndpoint: string | null;
  defaultCurrency: string;
  quotaTier: QuotaTier;
  docsUrl: string;
  supportsOneapiFallback: boolean;
  badgeColor: string;
}

export interface LocalUsageSummary {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  estimatedCostUsd: number;
  sessionCount: number;
  windowHours: number | null;
  windowResetAt: string | null;
  modelsSeen: string[];
  weeklyEstimatedCostUsd?: number | null;
  weeklyResetAt?: string | null;
  fiveHourRemainingPct?: number | null;
  weeklyRemainingPct?: number | null;
}

export interface QuotaWindow {
  windowId: string;
  label: string;
  kind: "5h" | "1w" | "other" | string;
  remainingPct: number | null;
  remaining: number | null;
  total: number | null;
  used: number | null;
  unit: string;
  resetAt: string | null;
  detail: string | null;
}

export interface DiscoveredAccount {
  fingerprint: string;
  providerId: string;
  providerName: string;
  category: ProviderCategory;
  suggestedLabel: string;
  maskedSecret: string | null;
  secretToken?: string | null;
  baseUrl: string | null;
  profileDir: string | null;
  sources: string[];
  alreadyImported: boolean;
  localEstimate: LocalUsageSummary | null;
}

export interface CustomProbeConfig {
  url: string;
  method: string;
  headersJson: string;
  bodyTemplate: string | null;
  remainingPath: string | null;
  totalPath: string | null;
  usedPath: string | null;
  resetAtPath: string | null;
  currency: string | null;
}

export interface AccountRecord {
  id: string;
  fingerprint: string;
  providerId: string;
  providerName: string;
  category: ProviderCategory;
  label: string;
  accountGroup: string | null;
  profileDir: string | null;
  tags: string[];
  maskedSecret: string | null;
  baseUrl: string | null;
  sources: string[];
  quotaMode: QuotaMode;
  currency: string;
  remaining: number | null;
  total: number | null;
  used: number | null;
  remainingPct: number | null;
  quotaWindows?: QuotaWindow[];
  resetPolicy: ResetPolicy;
  resetIntervalHours: number | null;
  resetDayOfMonth: number | null;
  nextResetAt: string | null;
  warnThresholdPct: number;
  warnThresholdAmount: number | null;
  remindBeforeMinutes: number;
  health: HealthStatus;
  syncMode: SyncMode;
  lastSyncedAt: string | null;
  lastError: string | null;
  rateLimitRemainingReq: number | null;
  rateLimitRemainingTok: number | null;
  rateLimitReset: string | null;
  enabled: boolean;
  customProbe: CustomProbeConfig | null;
  notes: string | null;
}

export interface CreateAccountInput {
  providerId: string;
  providerName: string | null;
  category: ProviderCategory | null;
  label: string;
  accountGroup: string | null;
  profileDir: string | null;
  tags: string[];
  secretToken: string | null;
  baseUrl: string | null;
  sources: string[];
  quotaMode: QuotaMode;
  currency: string;
  remaining: number | null;
  total: number | null;
  used: number | null;
  quotaWindows?: QuotaWindow[];
  resetPolicy: ResetPolicy;
  resetIntervalHours: number | null;
  resetDayOfMonth: number | null;
  nextResetAt: string | null;
  warnThresholdPct: number;
  warnThresholdAmount: number | null;
  remindBeforeMinutes: number;
  customProbe: CustomProbeConfig | null;
  notes: string | null;
}

export interface ScanOptions {
  scanEnvVars: boolean;
  scanShellProfiles: boolean;
  scanCodingTools: boolean;
  scanIdeClients: boolean;
  scanLocalEngines: boolean;
  extraEnvPaths: string[];
  extraProfileDirs: string[];
}

export interface ScanReport {
  scannedAt: string;
  platform: string;
  scannedLocations: string[];
  discovered: DiscoveredAccount[];
}

export type PetMood =
  | "happy"
  | "normal"
  | "sleepy"
  | "alert"
  | "celebrate"
  | "offline";

export interface PetStatePayload {
  mood: PetMood;
  headline: string;
  subtext: string;
  lowestAccountLabel: string | null;
  lowestPct: number | null;
  nextResetLabel: string | null;
  nextResetSeconds: number | null;
  offlineMode: boolean;
  activeModelId: string | null;
}

export interface PetAlertEvent {
  id: string;
  accountId: string;
  accountLabel: string;
  kind: string;
  title: string;
  message: string;
  mood: PetMood;
  createdAt: string;
}

export interface Live2DModelInfo {
  id: string;
  name: string;
  modelJsonPath: string;
  cubismVersion: string;
  importedAt: string;
}

export interface CustomPetStates {
  idle: string;
  happy: string | null;
  sleepy: string | null;
  alert: string | null;
  celebrate: string | null;
  offline: string | null;
}

export interface CustomPetLines {
  happy: string;
  sleepy: string;
  alert: string;
  celebrate: string;
  offline: string;
}

export interface SpriteSheetSpec {
  frames: number;
  fps: number;
}

export interface CustomPetPackManifest {
  schemaVersion: number;
  id: string;
  name: string;
  packType: "state_sprites" | "sprite_sheet" | string;
  animation: "float" | "bounce" | "sway" | "none" | string;
  scale: number;
  spriteSheet: SpriteSheetSpec | null;
  states: CustomPetStates;
  lines: CustomPetLines;
}

export interface GeneratePetPackInput {
  name: string;
  packType: "state_sprites" | "sprite_sheet";
  animation: "float" | "bounce" | "sway" | "none";
  scale: number;
  spriteSheet: SpriteSheetSpec | null;
  idlePath: string;
  happyPath: string | null;
  sleepyPath: string | null;
  alertPath: string | null;
  celebratePath: string | null;
  offlinePath: string | null;
  lines: CustomPetLines | null;
}

export type QuotaDisplayMode = "remaining" | "used";

export type BroadcastPairingMode = "local_trust_silent" | "manual_badge" | "pet_prompt";

export interface AppSettings {
  offlineMode: boolean;
  refreshIntervalMinutes: number;
  enableOsNotifications: boolean;
  enablePetBubbles: boolean;
  petVisible: boolean;
  petAlwaysOnTop: boolean;
  activeLive2dModelId: string | null;
  usdToCnyRate: number;
  quietHoursStart: number | null;
  quietHoursEnd: number | null;
  launchAtLogin: boolean;
  embedBridgeEnabled: boolean;
  embedBridgePort: number;
  consentAccepted: boolean;
  consentVersion: string | null;
  consentAcceptedAt: string | null;
  anonymousInstallId: string | null;
  telemetryEndpoint: string | null;
  petCarouselEnabled: boolean;
  trayCarouselEnabled: boolean;
  petCarouselMode: "all" | "custom";
  petCarouselAccountIds: string[];
  petCarouselIntervalSeconds: number;
  quotaDisplayMode: QuotaDisplayMode;
  petCharacterVisible: boolean;
  broadcastPairingMode?: BroadcastPairingMode;
  eventCaptureEnabled?: boolean;
  petEdgeDockEnabled?: boolean;
  language?: string;
  petDoubleClickAction?: "interact" | "open_dashboard";
}

export interface DashboardSummary {
  totalAccounts: number;
  healthyCount: number;
  warningCount: number;
  criticalCount: number;
  authErrorCount: number;
  totalUsdEquivalent: number;
  totalCnyEquivalent: number;
  totalUsedUsdEquivalent: number;
  totalUsedCnyEquivalent: number;
  soonestResetAccount: string | null;
  soonestResetAt: string | null;
  platform: string;
}

export interface AuthorizedBridgeApp {
  appId: string;
  name: string;
  tokenPreview: string;
  enabled: boolean;
  allowedSchemes: string[];
  allowedApps: string[];
  maxPerMinute: number;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface CreateBridgeAppInput {
  appId: string;
  name: string;
  allowedSchemes: string[];
  allowedApps: string[];
  maxPerMinute: number;
}

export interface IssuedBridgeAppToken {
  app: AuthorizedBridgeApp;
  token: string;
}

export interface PetBroadcastNextAction {
  kind: "callback_only" | "activate_app" | "open_url" | "open_yuliang" | string;
  target?: string | null;
  label?: string | null;
}

export interface PetBroadcastOption {
  id: string;
  label: string;
  style: "primary" | "danger" | "default" | string;
  petAction?: string | null;
  nextAction?: PetBroadcastNextAction | null;
}

export interface PetBroadcastResult {
  broadcastId: string;
  appId: string;
  outcome: "action_clicked" | "bubble_clicked" | "replied" | "dismissed" | "expired" | string;
  actionId: string | null;
  actionLabel: string | null;
  replyText: string | null;
  nextActionExecuted: string | null;
  respondedAt: string;
  metadata?: unknown;
}

export interface PetBroadcastMessage {
  id: string;
  appId: string;
  appName: string;
  title: string;
  message: string;
  mood: PetMood;
  petAction: string;
  options: PetBroadcastOption[];
  allowReply: boolean;
  replyPlaceholder: string | null;
  onBubbleClick: PetBroadcastNextAction | null;
  ttlSeconds: number;
  createdAt: string;
  expiresAt: string;
  status: "pending" | "responded" | "expired" | string;
  result: PetBroadcastResult | null;
  metadata?: unknown;
}

export interface RespondBroadcastInput {
  broadcastId: string;
  outcome: "action_clicked" | "bubble_clicked" | "replied" | "dismissed" | "expired";
  actionId?: string | null;
  replyText?: string | null;
}

export interface PendingPairingRequest {
  pairId: string;
  appId: string;
  name: string;
  requestedSchemes: string[];
  requestedApps: string[];
  reason: string | null;
  createdAt: string;
  status: "pending" | "approved" | "rejected" | "expired" | string;
}

export interface LocalTrustInfo {
  trustFilePath: string;
  secretPreview: string;
  handshakeSecret: string;
  pairingMode: BroadcastPairingMode | string;
  port: number;
  baseUrl: string;
}

export interface EventCaptureRule {
  id: string;
  name: string;
  enabled: boolean;
  sourceKind: "scanned_accounts" | "log_file" | "webhook" | string;
  providerIds: string[];
  accountIds: string[];
  eventKinds: string[];
  watchPath?: string | null;
  matchPattern?: string | null;
  cooldownSeconds: number;
  mood: PetMood;
  petAction: string;
  titleTemplate: string;
  messageTemplate: string;
  clickActionKind: "none" | "activate_app" | "open_yuliang" | "open_url" | string;
  clickActionTarget?: string | null;
  interactiveBubble: boolean;
}

export interface CapturedEventLog {
  id: string;
  ruleId: string;
  ruleName: string;
  sourceKind: string;
  providerId: string;
  accountId: string | null;
  accountLabel: string;
  eventKind: string;
  title: string;
  message: string;
  mood: PetMood;
  petAction: string;
  createdAt: string;
}

export interface WatchedAccountSource {
  accountId: string;
  label: string;
  providerId: string;
  providerName: string;
  enabled: boolean;
  profileDir: string | null;
  logWatchActive: boolean;
  stateWatchActive: boolean;
  watchSummary: string;
}

export interface OsNotificationProxyConfig {
  enabled: boolean;
  filterMode: "all_except_blocked" | "only_allowed" | string;
  blockedApps: string[];
  allowedApps: string[];
  keywordExclude: string[];
  dedupWindowSeconds: number;
  clickToActivateSource: boolean;
  interactiveBubble: boolean;
  ttlSeconds: number;
}

export interface ProxiedOsNotification {
  id: string;
  sourceAppId: string;
  sourceAppName: string;
  title: string;
  body: string;
  mood: PetMood;
  petAction: string;
  activateTarget: string | null;
  deliveredToPet: boolean;
  filteredReason: string | null;
  createdAt: string;
}

export interface DiscoveredNotifyApp {
  appId: string;
  displayName: string;
  seenCount: number;
  lastSeenAt: string;
}

export interface OsNotificationProxyStatus {
  platform: "macos" | "windows" | "linux" | string;
  backend: string;
  state: "active" | "paused" | "needs_permission" | "unavailable" | string;
  detail: string;
  permissionHint: string | null;
  canOpenPermissionSettings: boolean;
  proxiedCount: number;
  discoveredApps: DiscoveredNotifyApp[];
}

export type PetDockEdge = "none" | "left" | "right" | "top" | "bottom";

export interface PetDockState {
  edge: PetDockEdge;
  peeking: boolean;
  previewEdge?: PetDockEdge;
  dragging?: boolean;
  triggeredBy?: string;
}

export interface CustomLocalePack {
  code: string;
  name: string;
  nativeName: string;
  author?: string | null;
  version?: string | null;
  messages: Record<string, string>;
}
