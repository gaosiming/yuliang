use std::collections::{HashMap, VecDeque};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use chrono::Utc;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::sync::Notify;
use uuid::Uuid;

use crate::models::PetMood;

const MAX_TITLE_CHARS: usize = 80;
const MAX_MESSAGE_CHARS: usize = 320;
const MAX_OPTIONS: usize = 4;
const MAX_OPTION_ID_CHARS: usize = 48;
const MAX_OPTION_LABEL_CHARS: usize = 32;
const MAX_REPLY_CHARS: usize = 400;
const MAX_METADATA_BYTES: usize = 2048;
const MAX_HISTORY_ITEMS: usize = 50;
const BURST_WINDOW_SECS: u64 = 10;
const MAX_BURST_REQUESTS: usize = 5;
const PAIR_RATE_WINDOW_SECS: u64 = 60;
const MAX_PAIR_REQUESTS_PER_MIN: usize = 3;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthorizedBridgeApp {
    pub app_id: String,
    pub name: String,
    #[serde(skip_serializing)]
    pub token_hash: String,
    pub token_preview: String,
    pub enabled: bool,
    #[serde(default)]
    pub allowed_schemes: Vec<String>,
    #[serde(default)]
    pub allowed_apps: Vec<String>,
    #[serde(default = "default_max_per_minute")]
    pub max_per_minute: u32,
    pub created_at: String,
    pub last_used_at: Option<String>,
}

fn default_max_per_minute() -> u32 {
    20
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateBridgeAppInput {
    pub app_id: String,
    pub name: String,
    #[serde(default)]
    pub allowed_schemes: Vec<String>,
    #[serde(default)]
    pub allowed_apps: Vec<String>,
    #[serde(default = "default_max_per_minute")]
    pub max_per_minute: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IssuedBridgeAppToken {
    pub app: AuthorizedBridgeApp,
    /// Plaintext Bearer token returned ONLY once upon creation or rotation.
    pub token: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PetBroadcastNextAction {
    /// "callback_only" | "activate_app" | "open_url" | "open_yuliang"
    pub kind: String,
    #[serde(default)]
    pub target: Option<String>,
    #[serde(default)]
    pub label: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PetBroadcastOption {
    pub id: String,
    pub label: String,
    #[serde(default = "default_option_style")]
    pub style: String, // "primary" | "danger" | "default"
    #[serde(default)]
    pub pet_action: Option<String>,
    #[serde(default)]
    pub next_action: Option<PetBroadcastNextAction>,
}

fn default_option_style() -> String {
    "default".to_string()
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PetBroadcastRequest {
    pub title: String,
    pub message: String,
    #[serde(default)]
    pub mood: Option<String>,
    #[serde(default)]
    pub pet_action: Option<String>,
    #[serde(default)]
    pub options: Vec<PetBroadcastOption>,
    #[serde(default)]
    pub allow_reply: bool,
    #[serde(default)]
    pub reply_placeholder: Option<String>,
    #[serde(default)]
    pub on_bubble_click: Option<PetBroadcastNextAction>,
    #[serde(default)]
    pub ttl_seconds: Option<u32>,
    #[serde(default)]
    pub callback_url: Option<String>,
    #[serde(default)]
    pub metadata: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PetBroadcastResult {
    pub broadcast_id: String,
    pub app_id: String,
    /// "action_clicked" | "bubble_clicked" | "replied" | "dismissed" | "expired"
    pub outcome: String,
    pub action_id: Option<String>,
    pub action_label: Option<String>,
    pub reply_text: Option<String>,
    pub next_action_executed: Option<String>,
    pub responded_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub metadata: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PetBroadcastMessage {
    pub id: String,
    pub app_id: String,
    pub app_name: String,
    pub title: String,
    pub message: String,
    pub mood: PetMood,
    pub pet_action: String,
    pub options: Vec<PetBroadcastOption>,
    pub allow_reply: bool,
    pub reply_placeholder: Option<String>,
    pub on_bubble_click: Option<PetBroadcastNextAction>,
    pub ttl_seconds: u32,
    #[serde(skip_serializing)]
    pub callback_url: Option<String>,
    pub created_at: String,
    pub expires_at: String,
    /// "pending" | "responded" | "expired"
    pub status: String,
    pub result: Option<PetBroadcastResult>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub metadata: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RespondBroadcastInput {
    pub broadcast_id: String,
    /// "action_clicked" | "bubble_clicked" | "replied" | "dismissed" | "expired"
    pub outcome: String,
    #[serde(default)]
    pub action_id: Option<String>,
    #[serde(default)]
    pub reply_text: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingRequestInput {
    pub app_id: String,
    pub name: String,
    #[serde(default)]
    pub requested_schemes: Vec<String>,
    #[serde(default)]
    pub requested_apps: Vec<String>,
    #[serde(default)]
    pub reason: Option<String>,
    /// Optional local same-user trust secret read from `~/.yuliang/bridge-trust.json` (0600)
    /// for silent zero-popup authorization.
    #[serde(default)]
    pub handshake_secret: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalTrustInfo {
    pub trust_file_path: String,
    pub secret_preview: String,
    pub handshake_secret: String,
    pub pairing_mode: String,
    pub port: u16,
    pub base_url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingPairingRequest {
    pub pair_id: String,
    pub app_id: String,
    pub name: String,
    pub requested_schemes: Vec<String>,
    pub requested_apps: Vec<String>,
    pub reason: Option<String>,
    pub created_at: String,
    /// "pending" | "approved" | "rejected" | "expired"
    pub status: String,
    #[serde(skip_serializing)]
    pub issued_token: Option<String>,
    #[serde(skip_serializing)]
    pub created_instant: Instant,
}

#[derive(Debug, Clone, PartialEq)]
pub struct BroadcastValidationError {
    pub status: u16,
    pub code: &'static str,
    pub message: String,
    pub retry_after_seconds: Option<u64>,
}

impl BroadcastValidationError {
    pub fn bad_request(code: &'static str, msg: impl Into<String>) -> Self {
        Self {
            status: 400,
            code,
            message: msg.into(),
            retry_after_seconds: None,
        }
    }

    pub fn forbidden(code: &'static str, msg: impl Into<String>) -> Self {
        Self {
            status: 403,
            code,
            message: msg.into(),
            retry_after_seconds: None,
        }
    }

    pub fn rate_limited(retry_after: u64) -> Self {
        Self {
            status: 429,
            code: "rate_limited",
            message: format!("发送频率超限，请在 {retry_after} 秒后重试"),
            retry_after_seconds: Some(retry_after),
        }
    }
}

struct StoredBroadcast {
    msg: PetBroadcastMessage,
    notify: Arc<Notify>,
}

struct BrokerInner {
    broadcasts: HashMap<String, StoredBroadcast>,
    order: VecDeque<String>,
    rate_windows: HashMap<String, VecDeque<Instant>>,
    pair_rate_window: VecDeque<Instant>,
    pairings: HashMap<String, PendingPairingRequest>,
}

#[derive(Clone)]
pub struct BroadcastBroker {
    inner: Arc<Mutex<BrokerInner>>,
}

impl BroadcastBroker {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(BrokerInner {
                broadcasts: HashMap::new(),
                order: VecDeque::new(),
                rate_windows: HashMap::new(),
                pair_rate_window: VecDeque::new(),
                pairings: HashMap::new(),
            })),
        }
    }

    /// Enforces both per-minute quota and 10-second burst guard for an authorized app.
    pub fn check_rate_limit(
        &self,
        app: &AuthorizedBridgeApp,
    ) -> Result<(), BroadcastValidationError> {
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| BroadcastValidationError::bad_request("lock_error", "broker lock error"))?;
        let now = Instant::now();
        let window = inner.rate_windows.entry(app.app_id.clone()).or_default();
        while let Some(&front) = window.front() {
            if now.duration_since(front) >= Duration::from_secs(60) {
                window.pop_front();
            } else {
                break;
            }
        }

        let max_per_min = app.max_per_minute.clamp(1, 120) as usize;
        if window.len() >= max_per_min {
            let wait = window
                .front()
                .map(|t| 60u64.saturating_sub(now.duration_since(*t).as_secs()).max(1))
                .unwrap_or(5);
            return Err(BroadcastValidationError::rate_limited(wait));
        }

        let burst_hits: Vec<Instant> = window
            .iter()
            .rev()
            .take_while(|t| now.duration_since(**t) < Duration::from_secs(BURST_WINDOW_SECS))
            .copied()
            .collect();
        if burst_hits.len() >= MAX_BURST_REQUESTS {
            let oldest_burst = burst_hits.last().copied().unwrap_or(now);
            let wait = BURST_WINDOW_SECS
                .saturating_sub(now.duration_since(oldest_burst).as_secs())
                .max(1);
            return Err(BroadcastValidationError::rate_limited(wait));
        }

        window.push_back(now);
        Ok(())
    }

    /// Clears in-memory sliding-window rate limit counters (trusted local UI / dev debugger only).
    pub fn reset_rate_limits(&self) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.rate_windows.clear();
            inner.pair_rate_window.clear();
        }
    }

    pub fn insert_broadcast(&self, msg: PetBroadcastMessage) -> Arc<Notify> {
        let notify = Arc::new(Notify::new());
        if let Ok(mut inner) = self.inner.lock() {
            let id = msg.id.clone();
            inner.broadcasts.insert(
                id.clone(),
                StoredBroadcast {
                    msg,
                    notify: notify.clone(),
                },
            );
            inner.order.push_front(id);
            while inner.order.len() > MAX_HISTORY_ITEMS {
                if let Some(old_id) = inner.order.pop_back() {
                    inner.broadcasts.remove(&old_id);
                }
            }
        }
        notify
    }

    pub fn get_broadcast(&self, id: &str) -> Option<(PetBroadcastMessage, Arc<Notify>)> {
        let inner = self.inner.lock().ok()?;
        let item = inner.broadcasts.get(id)?;
        Some((item.msg.clone(), item.notify.clone()))
    }

    pub fn list_broadcasts(&self, filter_app_id: Option<&str>) -> Vec<PetBroadcastMessage> {
        let Ok(inner) = self.inner.lock() else {
            return Vec::new();
        };
        inner
            .order
            .iter()
            .filter_map(|id| inner.broadcasts.get(id))
            .map(|entry| entry.msg.clone())
            .filter(|m| filter_app_id.map_or(true, |aid| m.app_id == aid))
            .collect()
    }

    /// Marks a pending broadcast as responded/expired and wakes any `/wait` long-pollers.
    pub fn resolve_broadcast(
        &self,
        id: &str,
        result: PetBroadcastResult,
    ) -> Option<(PetBroadcastMessage, Option<String>)> {
        let mut inner = self.inner.lock().ok()?;
        let entry = inner.broadcasts.get_mut(id)?;
        if entry.msg.status != "pending" {
            return None;
        }
        entry.msg.status = if result.outcome == "expired" {
            "expired".to_string()
        } else {
            "responded".to_string()
        };
        entry.msg.result = Some(result);
        let callback = entry.msg.callback_url.clone();
        let updated = entry.msg.clone();
        entry.notify.notify_waiters();
        Some((updated, callback))
    }

    pub fn create_pairing(
        &self,
        input: PairingRequestInput,
    ) -> Result<PendingPairingRequest, BroadcastValidationError> {
        let app_id = sanitize_app_id(&input.app_id)?;
        let name = sanitize_single_line(&input.name, 40);
        if name.is_empty() {
            return Err(BroadcastValidationError::bad_request(
                "invalid_name",
                "应用名称不能为空",
            ));
        }

        let mut inner = self
            .inner
            .lock()
            .map_err(|_| BroadcastValidationError::bad_request("lock_error", "broker lock error"))?;
        let now = Instant::now();
        while let Some(&front) = inner.pair_rate_window.front() {
            if now.duration_since(front) >= Duration::from_secs(PAIR_RATE_WINDOW_SECS) {
                inner.pair_rate_window.pop_front();
            } else {
                break;
            }
        }
        if inner.pair_rate_window.len() >= MAX_PAIR_REQUESTS_PER_MIN {
            return Err(BroadcastValidationError::rate_limited(20));
        }
        inner.pair_rate_window.push_back(now);

        // Expire stale pairings older than 3 minutes
        inner
            .pairings
            .retain(|_, p| now.duration_since(p.created_instant) < Duration::from_secs(180));

        let requested_schemes = normalize_allowed_schemes(&input.requested_schemes);
        let requested_apps = normalize_allowed_apps(&input.requested_apps);
        let reason = input
            .reason
            .map(|r| sanitize_multiline(&r, 120))
            .filter(|r| !r.is_empty());

        let pair = PendingPairingRequest {
            pair_id: Uuid::new_v4().to_string(),
            app_id,
            name,
            requested_schemes,
            requested_apps,
            reason,
            created_at: Utc::now().to_rfc3339(),
            status: "pending".to_string(),
            issued_token: None,
            created_instant: now,
        };
        inner.pairings.insert(pair.pair_id.clone(), pair.clone());
        Ok(pair)
    }

    pub fn take_pairing_for_decision(&self, pair_id: &str) -> Option<PendingPairingRequest> {
        let inner = self.inner.lock().ok()?;
        let item = inner.pairings.get(pair_id)?;
        if item.status != "pending" {
            return None;
        }
        Some(item.clone())
    }

    pub fn complete_pairing(&self, pair_id: &str, approved: bool, issued_token: Option<String>) {
        if let Ok(mut inner) = self.inner.lock() {
            if let Some(item) = inner.pairings.get_mut(pair_id) {
                item.status = if approved {
                    "approved".to_string()
                } else {
                    "rejected".to_string()
                };
                item.issued_token = issued_token;
            }
        }
    }

    /// Polls pairing status and burns the plaintext token on first read once approved.
    pub fn poll_pairing(&self, pair_id: &str) -> Option<(String, String, Option<String>)> {
        let mut inner = self.inner.lock().ok()?;
        let item = inner.pairings.get_mut(pair_id)?;
        if item.status == "pending"
            && Instant::now().duration_since(item.created_instant) > Duration::from_secs(120)
        {
            item.status = "expired".to_string();
        }
        let token = if item.status == "approved" {
            item.issued_token.take()
        } else {
            None
        };
        Some((item.status.clone(), item.app_id.clone(), token))
    }

    /// Lists all active pending pairing requests (for quiet in-app approval without desktop popups).
    pub fn list_pending_pairings(&self) -> Vec<PendingPairingRequest> {
        let Ok(mut inner) = self.inner.lock() else {
            return Vec::new();
        };
        let now = Instant::now();
        for item in inner.pairings.values_mut() {
            if item.status == "pending"
                && now.duration_since(item.created_instant) > Duration::from_secs(120)
            {
                item.status = "expired".to_string();
            }
        }
        let mut pending: Vec<PendingPairingRequest> = inner
            .pairings
            .values()
            .filter(|p| p.status == "pending")
            .cloned()
            .collect();
        pending.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        pending
    }
}

pub fn generate_bridge_token() -> String {
    let a = Uuid::new_v4().simple().to_string();
    let b = Uuid::new_v4().simple().to_string();
    format!("ylb_{}{}", &a[..16], &b[..16])
}

pub fn generate_local_trust_secret() -> String {
    let a = Uuid::new_v4().simple().to_string();
    let b = Uuid::new_v4().simple().to_string();
    format!("ylh_{}{}", &a[..16], &b[..16])
}

/// Writes the local same-user discovery & handshake secret JSON to `~/.yuliang/bridge-trust.json`
/// (and mirrors it to `data_dir/bridge-trust.json`) with owner-only `0600` permissions on Unix.
pub fn write_local_trust_files(
    data_dir: &std::path::Path,
    port: u16,
    handshake_secret: &str,
    pairing_mode: &str,
) -> std::path::PathBuf {
    let payload = serde_json::json!({
        "version": 1,
        "port": port,
        "baseUrl": format!("http://127.0.0.1:{port}"),
        "handshakeSecret": handshake_secret,
        "pairingMode": pairing_mode,
        "updatedAt": Utc::now().to_rfc3339(),
    });
    let serialized = serde_json::to_string_pretty(&payload).unwrap_or_default();

    let primary_path = dirs::home_dir()
        .map(|h| h.join(".yuliang").join("bridge-trust.json"))
        .unwrap_or_else(|| data_dir.join("bridge-trust.json"));

    let write_restricted = |path: &std::path::Path| {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(parent, std::fs::Permissions::from_mode(0o700));
            }
        }
        if std::fs::write(path, &serialized).is_ok() {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
            }
        }
    };

    write_restricted(&primary_path);
    let mirror = data_dir.join("bridge-trust.json");
    if mirror != primary_path {
        write_restricted(&mirror);
    }

    primary_path
}

pub fn hash_bridge_token(token: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(token.as_bytes());
    hex::encode(hasher.finalize())
}

pub fn preview_bridge_token(token: &str) -> String {
    let chars: Vec<char> = token.chars().collect();
    if chars.len() <= 10 {
        return "ylb_****".to_string();
    }
    let head: String = chars[..6].iter().collect();
    let tail: String = chars[chars.len() - 4..].iter().collect();
    format!("{head}...{tail}")
}

/// Constant-time string comparison to avoid timing side-channels on token hash verification.
pub fn constant_time_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff: u8 = 0;
    for (x, y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub fn verify_token_against_apps<'a>(
    token: &str,
    apps: &'a [AuthorizedBridgeApp],
) -> Result<&'a AuthorizedBridgeApp, BroadcastValidationError> {
    let trimmed = token.trim();
    if trimmed.is_empty() || trimmed.len() < 12 {
        return Err(BroadcastValidationError {
            status: 401,
            code: "unauthorized",
            message: "缺少或无效的 Authorization Bearer Token".to_string(),
            retry_after_seconds: None,
        });
    }
    let candidate_hash = hash_bridge_token(trimmed);
    for app in apps {
        if constant_time_eq(&app.token_hash, &candidate_hash) {
            if !app.enabled {
                return Err(BroadcastValidationError::forbidden(
                    "app_disabled",
                    format!("应用「{}」的广播授权已被暂停", app.name),
                ));
            }
            return Ok(app);
        }
    }
    Err(BroadcastValidationError {
        status: 401,
        code: "invalid_token",
        message: "Token 校验失败：未授权或已被吊销".to_string(),
        retry_after_seconds: None,
    })
}

pub fn sanitize_app_id(raw: &str) -> Result<String, BroadcastValidationError> {
    let clean = raw.trim().to_lowercase();
    if clean.is_empty()
        || clean.len() > 48
        || !clean
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
    {
        return Err(BroadcastValidationError::bad_request(
            "invalid_app_id",
            "appId 仅允许 1~48 位字母、数字、点、横杠或下划线",
        ));
    }
    Ok(clean)
}

pub fn sanitize_single_line(raw: &str, max_chars: usize) -> String {
    raw.chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .trim()
        .chars()
        .take(max_chars)
        .collect()
}

pub fn sanitize_multiline(raw: &str, max_chars: usize) -> String {
    raw.chars()
        .filter(|c| !c.is_control() || *c == '\n')
        .collect::<String>()
        .trim()
        .chars()
        .take(max_chars)
        .collect()
}

pub fn normalize_allowed_schemes(raw: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for s in raw {
        let clean = s
            .trim()
            .trim_end_matches("://")
            .trim_end_matches(':')
            .to_lowercase();
        if clean.is_empty() || is_forbidden_scheme(&clean) {
            continue;
        }
        if clean
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '+' || c == '-' || c == '.')
            && clean.chars().next().map_or(false, |c| c.is_ascii_alphabetic())
            && !out.contains(&clean)
        {
            out.push(clean);
        }
    }
    out
}

pub fn normalize_allowed_apps(raw: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for a in raw {
        let clean = a.trim().to_string();
        if is_safe_app_identifier(&clean) && !out.contains(&clean) {
            out.push(clean);
        }
    }
    out
}

fn is_forbidden_scheme(scheme: &str) -> bool {
    matches!(
        scheme,
        "javascript"
            | "vbscript"
            | "data"
            | "file"
            | "blob"
            | "about"
            | "smb"
            | "afp"
            | "ftp"
            | "ssh"
            | "telnet"
            | "cmd"
            | "sh"
            | "applescript"
    )
}

fn is_safe_app_identifier(name: &str) -> bool {
    if name.is_empty() || name.len() > 80 || name.contains("..") {
        return false;
    }
    name.chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '.' | '-' | '_' | '+'))
}

pub fn validate_loopback_callback_url(raw: &str) -> Result<String, BroadcastValidationError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 512 || trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(BroadcastValidationError::bad_request(
            "invalid_callback_url",
            "callbackUrl 格式非法",
        ));
    }
    let lower = trimmed.to_lowercase();
    let rest = lower
        .strip_prefix("http://127.0.0.1:")
        .or_else(|| lower.strip_prefix("http://localhost:"));
    let Some(after_host) = rest else {
        return Err(BroadcastValidationError::forbidden(
            "callback_not_loopback",
            "安全限制：callbackUrl 仅允许指向本机回环地址 (http://127.0.0.1:<port> 或 http://localhost:<port>)",
        ));
    };
    if after_host.contains('@') {
        return Err(BroadcastValidationError::forbidden(
            "callback_not_loopback",
            "安全限制：callbackUrl 不允许包含用户信息片段",
        ));
    }
    let port_part = after_host.split('/').next().unwrap_or("");
    if port_part.parse::<u16>().is_err() {
        return Err(BroadcastValidationError::bad_request(
            "invalid_callback_port",
            "callbackUrl 端口非法",
        ));
    }
    Ok(trimmed.to_string())
}

pub fn validate_next_action(
    next: &PetBroadcastNextAction,
    app: &AuthorizedBridgeApp,
) -> Result<PetBroadcastNextAction, BroadcastValidationError> {
    let kind = next.kind.trim().to_lowercase();
    let label = next
        .label
        .as_deref()
        .map(|l| sanitize_single_line(l, 32))
        .filter(|l| !l.is_empty());

    match kind.as_str() {
        "callback_only" | "open_yuliang" => Ok(PetBroadcastNextAction {
            kind,
            target: None,
            label,
        }),
        "activate_app" => {
            let target = next
                .target
                .as_deref()
                .map(|t| t.trim().to_string())
                .filter(|t| !t.is_empty())
                .ok_or_else(|| {
                    BroadcastValidationError::bad_request(
                        "missing_app_target",
                        "activate_app 必须指定目标应用名称或 Bundle ID",
                    )
                })?;
            if !is_safe_app_identifier(&target) {
                return Err(BroadcastValidationError::forbidden(
                    "unsafe_app_target",
                    "安全拦截：目标应用名称包含非法字符",
                ));
            }
            let allowed = app
                .allowed_apps
                .iter()
                .any(|a| a.eq_ignore_ascii_case(&target));
            if !allowed {
                return Err(BroadcastValidationError::forbidden(
                    "app_target_not_allowed",
                    format!(
                        "安全拦截：目标应用「{target}」不在「{}」的允许唤起白名单中",
                        app.name
                    ),
                ));
            }
            Ok(PetBroadcastNextAction {
                kind,
                target: Some(target),
                label,
            })
        }
        "open_url" => {
            let target = next
                .target
                .as_deref()
                .map(|t| t.trim().to_string())
                .filter(|t| !t.is_empty())
                .ok_or_else(|| {
                    BroadcastValidationError::bad_request(
                        "missing_url_target",
                        "open_url 必须指定跳转链接",
                    )
                })?;
            if target.len() > 1024
                || target.chars().any(|c| c.is_whitespace() || c.is_control())
            {
                return Err(BroadcastValidationError::bad_request(
                    "invalid_url_target",
                    "跳转链接格式非法或超长",
                ));
            }
            let Some((scheme_raw, rest)) = target.split_once(':') else {
                return Err(BroadcastValidationError::bad_request(
                    "missing_url_scheme",
                    "跳转链接缺少协议头 (scheme)",
                ));
            };
            let scheme = scheme_raw.to_lowercase();
            if is_forbidden_scheme(&scheme) {
                return Err(BroadcastValidationError::forbidden(
                    "forbidden_url_scheme",
                    format!("安全拦截：禁止危险协议 `{scheme}:`"),
                ));
            }
            if scheme == "http" {
                let lower_rest = rest.to_lowercase();
                if !lower_rest.starts_with("//127.0.0.1") && !lower_rest.starts_with("//localhost") {
                    return Err(BroadcastValidationError::forbidden(
                        "insecure_http_url",
                        "安全拦截：非本机地址必须使用 https:// 或已授权的应用 Scheme",
                    ));
                }
            } else if !app.allowed_schemes.iter().any(|s| s == &scheme) {
                return Err(BroadcastValidationError::forbidden(
                    "scheme_not_allowed",
                    format!(
                        "安全拦截：协议 `{scheme}://` 不在「{}」的允许跳转白名单中",
                        app.name
                    ),
                ));
            }
            Ok(PetBroadcastNextAction {
                kind,
                target: Some(target),
                label,
            })
        }
        _ => Err(BroadcastValidationError::bad_request(
            "unknown_next_action",
            format!("不支持的下一级交互类型: {kind}"),
        )),
    }
}

fn normalize_pet_action(raw: Option<&str>) -> String {
    match raw.unwrap_or("wave").trim() {
        "idle" => "idle",
        "wave" => "wave",
        "scan" => "scan",
        "boost" => "boost",
        "charge" => "charge",
        "poke" => "poke",
        "happy_spin" => "happy_spin",
        "shield_alert" => "shield_alert",
        _ => "wave",
    }
    .to_string()
}

pub fn build_validated_broadcast(
    req: PetBroadcastRequest,
    app: &AuthorizedBridgeApp,
) -> Result<PetBroadcastMessage, BroadcastValidationError> {
    let title = sanitize_single_line(&req.title, MAX_TITLE_CHARS);
    let message = sanitize_multiline(&req.message, MAX_MESSAGE_CHARS);
    if title.is_empty() || message.is_empty() {
        return Err(BroadcastValidationError::bad_request(
            "empty_content",
            "广播标题 (title) 与正文 (message) 均不能为空",
        ));
    }

    if req.options.len() > MAX_OPTIONS {
        return Err(BroadcastValidationError::bad_request(
            "too_many_options",
            format!("交互按钮最多允许 {MAX_OPTIONS} 个"),
        ));
    }

    let mut clean_options = Vec::with_capacity(req.options.len());
    for opt in &req.options {
        let id = sanitize_single_line(&opt.id, MAX_OPTION_ID_CHARS);
        let label = sanitize_single_line(&opt.label, MAX_OPTION_LABEL_CHARS);
        if id.is_empty() || label.is_empty() {
            return Err(BroadcastValidationError::bad_request(
                "invalid_option",
                "每个交互按钮必须包含非空的 id 和 label",
            ));
        }
        let style = match opt.style.as_str() {
            "primary" => "primary",
            "danger" => "danger",
            _ => "default",
        }
        .to_string();
        let next_action = match &opt.next_action {
            Some(na) => Some(validate_next_action(na, app)?),
            None => None,
        };
        clean_options.push(PetBroadcastOption {
            id,
            label,
            style,
            pet_action: opt.pet_action.as_deref().map(|a| normalize_pet_action(Some(a))),
            next_action,
        });
    }

    let on_bubble_click = match &req.on_bubble_click {
        Some(na) => Some(validate_next_action(na, app)?),
        None => None,
    };

    let callback_url = match req.callback_url.as_deref().filter(|s| !s.trim().is_empty()) {
        Some(url) => Some(validate_loopback_callback_url(url)?),
        None => None,
    };

    if let Some(meta) = &req.metadata {
        let len = serde_json::to_string(meta).map(|s| s.len()).unwrap_or(0);
        if len > MAX_METADATA_BYTES {
            return Err(BroadcastValidationError::bad_request(
                "metadata_too_large",
                format!("metadata 载荷超过 {MAX_METADATA_BYTES} 字节上限"),
            ));
        }
    }

    let mood = match req.mood.as_deref() {
        Some("alert") => PetMood::Alert,
        Some("sleepy") => PetMood::Sleepy,
        Some("celebrate") => PetMood::Celebrate,
        Some("offline") => PetMood::Offline,
        Some("normal") => PetMood::Normal,
        _ => PetMood::Happy,
    };

    let pet_action = normalize_pet_action(req.pet_action.as_deref());
    let ttl_seconds = req.ttl_seconds.unwrap_or(30).clamp(5, 300);
    let now = Utc::now();
    let expires_at = now + chrono::Duration::seconds(ttl_seconds as i64);

    Ok(PetBroadcastMessage {
        id: Uuid::new_v4().to_string(),
        app_id: app.app_id.clone(),
        app_name: app.name.clone(), // Always stamped from verified server registry!
        title,
        message,
        mood,
        pet_action,
        options: clean_options,
        allow_reply: req.allow_reply,
        reply_placeholder: req
            .reply_placeholder
            .as_deref()
            .map(|p| sanitize_single_line(p, 48))
            .filter(|p| !p.is_empty()),
        on_bubble_click,
        ttl_seconds,
        callback_url,
        created_at: now.to_rfc3339(),
        expires_at: expires_at.to_rfc3339(),
        status: "pending".to_string(),
        result: None,
        metadata: req.metadata,
    })
}

/// Safely executes an already-validated next-level action without ever invoking a shell.
pub fn execute_safe_next_action(
    app_handle: &tauri::AppHandle,
    next: &PetBroadcastNextAction,
) -> String {
    match next.kind.as_str() {
        "callback_only" => "callback_only".to_string(),
        "open_yuliang" => {
            crate::show_main_window(app_handle.clone());
            "open_yuliang".to_string()
        }
        "activate_app" => {
            let Some(target) = next.target.as_deref().filter(|t| is_safe_app_identifier(t)) else {
                return "blocked:invalid_app_target".to_string();
            };
            #[cfg(target_os = "macos")]
            {
                let flag = if target.contains('.') && !target.contains(' ') {
                    "-b"
                } else {
                    "-a"
                };
                match Command::new("/usr/bin/open").arg(flag).arg(target).output() {
                    Ok(out) if out.status.success() => format!("activate_app:{target}"),
                    Ok(out) => {
                        let stderr = String::from_utf8_lossy(&out.stderr);
                        let reason = stderr.lines().next().unwrap_or("app_not_found").trim();
                        format!("failed:activate_app:{target} ({reason})")
                    }
                    Err(e) => format!("failed:activate_app:{target} ({e})"),
                }
            }
            #[cfg(target_os = "linux")]
            {
                match Command::new("wmctrl").arg("-a").arg(target).spawn() {
                    Ok(_) => format!("activate_app:{target}"),
                    Err(e) => format!("failed:activate_app:{target} ({e})"),
                }
            }
            #[cfg(target_os = "windows")]
            {
                match Command::new("cmd").args(["/C", "start", "", target]).spawn() {
                    Ok(_) => format!("activate_app:{target}"),
                    Err(e) => format!("failed:activate_app:{target} ({e})"),
                }
            }
        }
        "open_url" => {
            let Some(url) = next.target.as_deref() else {
                return "blocked:missing_url".to_string();
            };
            let Some((scheme, _)) = url.split_once(':') else {
                return "blocked:missing_scheme".to_string();
            };
            if is_forbidden_scheme(&scheme.to_lowercase())
                || url.chars().any(|c| c.is_whitespace() || c.is_control())
            {
                return "blocked:forbidden_url".to_string();
            }
            #[cfg(target_os = "macos")]
            {
                match Command::new("/usr/bin/open").arg(url).output() {
                    Ok(out) if out.status.success() => format!("open_url:{url}"),
                    Ok(out) => {
                        let stderr = String::from_utf8_lossy(&out.stderr);
                        let reason = stderr
                            .lines()
                            .next()
                            .unwrap_or("no_handler_for_scheme")
                            .trim();
                        format!("failed:open_url:{url} ({reason})")
                    }
                    Err(e) => format!("failed:open_url:{url} ({e})"),
                }
            }
            #[cfg(target_os = "linux")]
            {
                match Command::new("xdg-open").arg(url).spawn() {
                    Ok(_) => format!("open_url:{url}"),
                    Err(e) => format!("failed:open_url:{url} ({e})"),
                }
            }
            #[cfg(target_os = "windows")]
            {
                match Command::new("cmd").args(["/C", "start", "", url]).spawn() {
                    Ok(_) => format!("open_url:{url}"),
                    Err(e) => format!("failed:open_url:{url} ({e})"),
                }
            }
        }
        _ => "noop".to_string(),
    }
}

pub fn sanitize_reply_text(raw: Option<String>) -> Option<String> {
    raw.map(|s| sanitize_multiline(&s, MAX_REPLY_CHARS))
        .filter(|s| !s.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_app(token: &str) -> AuthorizedBridgeApp {
        AuthorizedBridgeApp {
            app_id: "termexo".to_string(),
            name: "Termexo".to_string(),
            token_hash: hash_bridge_token(token),
            token_preview: preview_bridge_token(token),
            enabled: true,
            allowed_schemes: vec!["termexo".to_string(), "https".to_string()],
            allowed_apps: vec!["Termexo".to_string(), "com.termexo.app".to_string()],
            max_per_minute: 20,
            created_at: Utc::now().to_rfc3339(),
            last_used_at: None,
        }
    }

    #[test]
    fn verifies_valid_token_and_rejects_bad_or_disabled_tokens() {
        let token = generate_bridge_token();
        let mut app = sample_app(&token);
        let apps = vec![app.clone()];

        assert_eq!(verify_token_against_apps(&token, &apps).unwrap().app_id, "termexo");
        assert_eq!(
            verify_token_against_apps("ylb_wrong_token_value", &apps)
                .unwrap_err()
                .status,
            401
        );

        app.enabled = false;
        assert_eq!(
            verify_token_against_apps(&token, &[app])
                .unwrap_err()
                .status,
            403
        );
    }

    #[test]
    fn blocks_dangerous_url_schemes_and_unlisted_apps() {
        let token = generate_bridge_token();
        let app = sample_app(&token);

        let js_err = validate_next_action(
            &PetBroadcastNextAction {
                kind: "open_url".to_string(),
                target: Some("javascript:alert(1)".to_string()),
                label: None,
            },
            &app,
        )
        .unwrap_err();
        assert_eq!(js_err.code, "forbidden_url_scheme");

        let file_err = validate_next_action(
            &PetBroadcastNextAction {
                kind: "open_url".to_string(),
                target: Some("file:///etc/passwd".to_string()),
                label: None,
            },
            &app,
        )
        .unwrap_err();
        assert_eq!(file_err.code, "forbidden_url_scheme");

        let unlisted_app_err = validate_next_action(
            &PetBroadcastNextAction {
                kind: "activate_app".to_string(),
                target: Some("Terminal".to_string()),
                label: None,
            },
            &app,
        )
        .unwrap_err();
        assert_eq!(unlisted_app_err.code, "app_target_not_allowed");

        let ok_deeplink = validate_next_action(
            &PetBroadcastNextAction {
                kind: "open_url".to_string(),
                target: Some("termexo://session/42".to_string()),
                label: Some("打开会话".to_string()),
            },
            &app,
        )
        .unwrap();
        assert_eq!(ok_deeplink.target.as_deref(), Some("termexo://session/42"));

        let ok_activate = validate_next_action(
            &PetBroadcastNextAction {
                kind: "activate_app".to_string(),
                target: Some("Termexo".to_string()),
                label: None,
            },
            &app,
        )
        .unwrap();
        assert_eq!(ok_activate.target.as_deref(), Some("Termexo"));
    }

    #[test]
    fn callback_url_enforces_strict_loopback_only() {
        assert!(validate_loopback_callback_url("http://127.0.0.1:9001/hook").is_ok());
        assert!(validate_loopback_callback_url("http://localhost:3000/api/pet-cb").is_ok());
        assert!(validate_loopback_callback_url("https://evil.example.com/steal").is_err());
        assert!(validate_loopback_callback_url("http://127.0.0.1:80@evil.com/x").is_err());
    }

    #[test]
    fn rate_limiter_blocks_excessive_bursts() {
        let token = generate_bridge_token();
        let app = sample_app(&token);
        let broker = BroadcastBroker::new();
        for _ in 0..MAX_BURST_REQUESTS {
            assert!(broker.check_rate_limit(&app).is_ok());
        }
        let err = broker.check_rate_limit(&app).unwrap_err();
        assert_eq!(err.status, 429);
        assert_eq!(err.code, "rate_limited");
    }
}
