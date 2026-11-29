use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ProviderCategory {
    GlobalApi,
    ChinaApi,
    AggregatorRelay,
    CodingTool,
    CloudPlatform,
    LocalEngine,
    Custom,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum QuotaMode {
    Currency,
    Tokens,
    Requests,
    Percentage,
    UnlimitedLocal,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ResetPolicy {
    None,
    RollingHours,
    Daily,
    Weekly,
    Monthly,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum HealthStatus {
    Healthy,
    Warning,
    Critical,
    AuthError,
    OfflineCached,
    Unknown,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SyncMode {
    LiveApi,
    RateLimitProbe,
    LocalLogEstimate,
    CustomProbe,
    ManualRule,
    OfflineCached,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum QuotaTier {
    Tier1OfficialApi,
    Tier2RateLimitHeader,
    Tier3LocalLog,
    Tier4CustomOrManual,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderSpec {
    pub id: String,
    pub name: String,
    pub category: ProviderCategory,
    pub env_vars: Vec<String>,
    pub key_prefixes: Vec<String>,
    pub default_base_url: Option<String>,
    pub balance_endpoint: Option<String>,
    pub models_endpoint: Option<String>,
    pub default_currency: String,
    pub quota_tier: QuotaTier,
    pub docs_url: String,
    pub supports_oneapi_fallback: bool,
    pub badge_color: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredAccount {
    pub fingerprint: String,
    pub provider_id: String,
    pub provider_name: String,
    pub category: ProviderCategory,
    pub suggested_label: String,
    pub masked_secret: Option<String>,
    /// Transient secret kept in memory during scan -> import only, never persisted in plaintext SQLite
    #[serde(skip_serializing_if = "Option::is_none")]
    pub secret_token: Option<String>,
    pub base_url: Option<String>,
    pub profile_dir: Option<String>,
    pub sources: Vec<String>,
    pub already_imported: bool,
    pub local_estimate: Option<LocalUsageSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct QuotaWindow {
    /// Window identifier: "5h" | "1w" | custom
    pub window_id: String,
    /// Human-readable label, e.g. "5h 瞬时池", "1w 周粮仓"
    pub label: String,
    /// Kind for visual styling & grouping: "5h" | "1w" | "other"
    pub kind: String,
    /// Remaining percentage (0.0..=100.0) if known
    pub remaining_pct: Option<f64>,
    /// Remaining absolute amount if applicable
    pub remaining: Option<f64>,
    /// Total budget for this window if known
    pub total: Option<f64>,
    /// Used amount in this window if known
    pub used: Option<f64>,
    /// Unit: "%", "USD", "CNY", etc.
    pub unit: String,
    /// RFC3339 reset timestamp for this window
    pub reset_at: Option<String>,
    /// Optional breakdown detail (e.g. model groups)
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalUsageSummary {
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_tokens: u64,
    pub estimated_cost_usd: f64,
    pub session_count: u64,
    pub window_hours: Option<u32>,
    pub window_reset_at: Option<String>,
    pub models_seen: Vec<String>,
    #[serde(default)]
    pub weekly_estimated_cost_usd: Option<f64>,
    #[serde(default)]
    pub weekly_reset_at: Option<String>,
    #[serde(default)]
    pub five_hour_remaining_pct: Option<f64>,
    #[serde(default)]
    pub weekly_remaining_pct: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomProbeConfig {
    pub url: String,
    pub method: String,
    pub headers_json: String,
    pub body_template: Option<String>,
    pub remaining_path: Option<String>,
    pub total_path: Option<String>,
    pub used_path: Option<String>,
    pub reset_at_path: Option<String>,
    pub currency: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountRecord {
    pub id: String,
    pub fingerprint: String,
    pub provider_id: String,
    pub provider_name: String,
    pub category: ProviderCategory,
    pub label: String,
    pub account_group: Option<String>,
    pub profile_dir: Option<String>,
    pub tags: Vec<String>,
    pub masked_secret: Option<String>,
    pub base_url: Option<String>,
    pub sources: Vec<String>,
    pub quota_mode: QuotaMode,
    pub currency: String,
    pub remaining: Option<f64>,
    pub total: Option<f64>,
    pub used: Option<f64>,
    pub remaining_pct: Option<f64>,
    #[serde(default)]
    pub quota_windows: Vec<QuotaWindow>,
    pub reset_policy: ResetPolicy,
    pub reset_interval_hours: Option<u32>,
    pub reset_day_of_month: Option<u32>,
    pub next_reset_at: Option<String>,
    pub warn_threshold_pct: f64,
    pub warn_threshold_amount: Option<f64>,
    pub remind_before_minutes: u32,
    pub health: HealthStatus,
    pub sync_mode: SyncMode,
    pub last_synced_at: Option<String>,
    pub last_error: Option<String>,
    pub rate_limit_remaining_req: Option<u64>,
    pub rate_limit_remaining_tok: Option<u64>,
    pub rate_limit_reset: Option<String>,
    pub enabled: bool,
    pub custom_probe: Option<CustomProbeConfig>,
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateAccountInput {
    pub provider_id: String,
    pub provider_name: Option<String>,
    pub category: Option<ProviderCategory>,
    pub label: String,
    pub account_group: Option<String>,
    pub profile_dir: Option<String>,
    pub tags: Vec<String>,
    pub secret_token: Option<String>,
    pub base_url: Option<String>,
    pub sources: Vec<String>,
    pub quota_mode: QuotaMode,
    pub currency: String,
    pub remaining: Option<f64>,
    pub total: Option<f64>,
    pub used: Option<f64>,
    #[serde(default)]
    pub quota_windows: Vec<QuotaWindow>,
    pub reset_policy: ResetPolicy,
    pub reset_interval_hours: Option<u32>,
    pub reset_day_of_month: Option<u32>,
    pub next_reset_at: Option<String>,
    pub warn_threshold_pct: f64,
    pub warn_threshold_amount: Option<f64>,
    pub remind_before_minutes: u32,
    pub custom_probe: Option<CustomProbeConfig>,
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanOptions {
    pub scan_env_vars: bool,
    pub scan_shell_profiles: bool,
    pub scan_coding_tools: bool,
    pub scan_ide_clients: bool,
    pub scan_local_engines: bool,
    pub extra_env_paths: Vec<String>,
    #[serde(default)]
    pub extra_profile_dirs: Vec<String>,
}

impl Default for ScanOptions {
    fn default() -> Self {
        Self {
            scan_env_vars: true,
            scan_shell_profiles: true,
            scan_coding_tools: true,
            scan_ide_clients: true,
            scan_local_engines: true,
            extra_env_paths: vec![],
            extra_profile_dirs: vec![],
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanReport {
    pub scanned_at: String,
    pub platform: String,
    pub scanned_locations: Vec<String>,
    pub discovered: Vec<DiscoveredAccount>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotHistoryPoint {
    pub id: i64,
    pub account_id: String,
    pub remaining: Option<f64>,
    pub total: Option<f64>,
    pub used: Option<f64>,
    pub remaining_pct: Option<f64>,
    pub health: HealthStatus,
    pub recorded_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PetMood {
    Happy,
    Normal,
    Sleepy,
    Alert,
    Celebrate,
    Offline,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PetStatePayload {
    pub mood: PetMood,
    pub headline: String,
    pub subtext: String,
    pub lowest_account_label: Option<String>,
    pub lowest_pct: Option<f64>,
    pub next_reset_label: Option<String>,
    pub next_reset_seconds: Option<i64>,
    pub offline_mode: bool,
    pub active_model_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PetAlertEvent {
    pub id: String,
    pub account_id: String,
    pub account_label: String,
    pub kind: String, // "low_quota" | "reset_soon" | "reset_done" | "auth_error"
    pub title: String,
    pub message: String,
    pub mood: PetMood,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Live2DModelInfo {
    pub id: String,
    pub name: String,
    pub model_json_path: String,
    pub cubism_version: String, // "builtin" | "cubism2" | "cubism3_4" | "custom_pack"
    pub imported_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CustomPetStates {
    pub idle: String,
    pub happy: Option<String>,
    pub sleepy: Option<String>,
    pub alert: Option<String>,
    pub celebrate: Option<String>,
    pub offline: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomPetLines {
    pub happy: String,
    pub sleepy: String,
    pub alert: String,
    pub celebrate: String,
    pub offline: String,
}

impl Default for CustomPetLines {
    fn default() -> Self {
        Self {
            happy: "全部大模型额度充裕，今天也元气满满！✨".to_string(),
            sleepy: "有账号余量偏低啦，注意控制节奏哦~".to_string(),
            alert: "警报！有账号快耗尽或鉴权失效了！".to_string(),
            celebrate: "耶！新一轮额度已满血复活！🎉".to_string(),
            offline: "离线守护模式，本地缓存与倒计时正常运行中~".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpriteSheetSpec {
    pub frames: u32,
    pub fps: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomPetPackManifest {
    pub schema_version: u32,
    pub id: String,
    pub name: String,
    pub pack_type: String, // "state_sprites" | "sprite_sheet"
    pub animation: String, // "float" | "bounce" | "sway" | "none"
    pub scale: f32,
    pub sprite_sheet: Option<SpriteSheetSpec>,
    pub states: CustomPetStates,
    pub lines: CustomPetLines,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneratePetPackInput {
    pub name: String,
    pub pack_type: String,
    pub animation: String,
    pub scale: f32,
    pub sprite_sheet: Option<SpriteSheetSpec>,
    pub idle_path: String,
    pub happy_path: Option<String>,
    pub sleepy_path: Option<String>,
    pub alert_path: Option<String>,
    pub celebrate_path: Option<String>,
    pub offline_path: Option<String>,
    pub lines: Option<CustomPetLines>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub offline_mode: bool,
    pub refresh_interval_minutes: u32,
    pub enable_os_notifications: bool,
    pub enable_pet_bubbles: bool,
    pub pet_visible: bool,
    pub pet_always_on_top: bool,
    pub active_live2d_model_id: Option<String>,
    pub usd_to_cny_rate: f64,
    pub quiet_hours_start: Option<u32>,
    pub quiet_hours_end: Option<u32>,
    pub launch_at_login: bool,
    #[serde(default = "default_bridge_enabled")]
    pub embed_bridge_enabled: bool,
    #[serde(default = "default_bridge_port")]
    pub embed_bridge_port: u16,
    #[serde(default)]
    pub consent_accepted: bool,
    #[serde(default)]
    pub consent_version: Option<String>,
    #[serde(default)]
    pub consent_accepted_at: Option<String>,
    #[serde(default)]
    pub anonymous_install_id: Option<String>,
    #[serde(default)]
    pub telemetry_endpoint: Option<String>,
    #[serde(default = "default_pet_carousel_enabled")]
    pub pet_carousel_enabled: bool,
    #[serde(default = "default_tray_carousel_enabled")]
    pub tray_carousel_enabled: bool,
    #[serde(default = "default_pet_carousel_mode")]
    pub pet_carousel_mode: String, // "all" | "custom"
    #[serde(default)]
    pub pet_carousel_account_ids: Vec<String>,
    #[serde(default = "default_pet_carousel_interval_seconds")]
    pub pet_carousel_interval_seconds: u32,
    #[serde(default = "default_quota_display_mode")]
    pub quota_display_mode: String, // "remaining" | "used"
    #[serde(default = "default_pet_character_visible")]
    pub pet_character_visible: bool,
    /// "local_trust_silent" (0600 local secret silent handshake) | "manual_badge" (quiet in-app approval) | "pet_prompt" (interactive desktop bubble)
    #[serde(default = "default_broadcast_pairing_mode")]
    pub broadcast_pairing_mode: String,
    #[serde(default = "default_event_capture_enabled")]
    pub event_capture_enabled: bool,
    #[serde(default = "default_pet_edge_dock_enabled")]
    pub pet_edge_dock_enabled: bool,
    /// "zh-CN" (default) | "en" | "auto" (follow OS) | custom locale pack code
    #[serde(default = "default_language")]
    pub language: String,
    /// "interact" (default: play with pet) | "open_dashboard"
    #[serde(default = "default_pet_double_click_action")]
    pub pet_double_click_action: String,
}

fn default_bridge_enabled() -> bool {
    true
}

fn default_bridge_port() -> u16 {
    47821
}

fn default_pet_carousel_enabled() -> bool {
    true
}

fn default_tray_carousel_enabled() -> bool {
    true
}

fn default_pet_carousel_mode() -> String {
    "all".to_string()
}

fn default_pet_carousel_interval_seconds() -> u32 {
    4
}

fn default_quota_display_mode() -> String {
    "remaining".to_string()
}

fn default_pet_character_visible() -> bool {
    true
}

fn default_broadcast_pairing_mode() -> String {
    "local_trust_silent".to_string()
}

fn default_event_capture_enabled() -> bool {
    true
}

fn default_pet_edge_dock_enabled() -> bool {
    true
}

fn default_language() -> String {
    "zh-CN".to_string()
}

fn default_pet_double_click_action() -> String {
    "interact".to_string()
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            offline_mode: false,
            refresh_interval_minutes: 15,
            enable_os_notifications: true,
            enable_pet_bubbles: true,
            pet_visible: true,
            pet_always_on_top: true,
            active_live2d_model_id: None,
            usd_to_cny_rate: 7.25,
            quiet_hours_start: None,
            quiet_hours_end: None,
            launch_at_login: false,
            embed_bridge_enabled: true,
            embed_bridge_port: 47821,
            consent_accepted: false,
            consent_version: None,
            consent_accepted_at: None,
            anonymous_install_id: None,
            telemetry_endpoint: None,
            pet_carousel_enabled: true,
            tray_carousel_enabled: true,
            pet_carousel_mode: "all".to_string(),
            pet_carousel_account_ids: Vec::new(),
            pet_carousel_interval_seconds: 4,
            quota_display_mode: "remaining".to_string(),
            pet_character_visible: true,
            broadcast_pairing_mode: "local_trust_silent".to_string(),
            event_capture_enabled: true,
            pet_edge_dock_enabled: true,
            language: "zh-CN".to_string(),
            pet_double_click_action: "interact".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DashboardSummary {
    pub total_accounts: usize,
    pub healthy_count: usize,
    pub warning_count: usize,
    pub critical_count: usize,
    pub auth_error_count: usize,
    pub total_usd_equivalent: f64,
    pub total_cny_equivalent: f64,
    #[serde(default)]
    pub total_used_usd_equivalent: f64,
    #[serde(default)]
    pub total_used_cny_equivalent: f64,
    pub soonest_reset_account: Option<String>,
    pub soonest_reset_at: Option<String>,
    pub platform: String,
}
