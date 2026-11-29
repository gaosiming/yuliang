use std::collections::HashMap;
use std::sync::Arc;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::broadcast;
use uuid::Uuid;

use crate::broadcast::{
    build_validated_broadcast, constant_time_eq, generate_bridge_token, hash_bridge_token,
    normalize_allowed_apps, normalize_allowed_schemes, preview_bridge_token, sanitize_app_id,
    sanitize_single_line, verify_token_against_apps, AuthorizedBridgeApp, BroadcastBroker,
    BroadcastValidationError, PairingRequestInput, PetBroadcastRequest, PetBroadcastResult,
};
use crate::event_capture::{CapturedSignal, EventCaptureEngine};
use crate::models::{
    AccountRecord, AppSettings, PetAlertEvent, PetMood, QuotaMode, SyncMode,
};
use crate::scheduler::{build_dashboard_summary, compute_pet_state};
use crate::storage::AppStorage;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeSseMessage {
    pub event: String,
    pub data_json: String,
}

/// Decoupled open-protocol quota entry compatible with external workbench hosts
/// such as Termexo (`ProviderQuota` / `QuotaEntry`).
///
/// Note: `percent` represents the **consumed** share (0–100) and `resets_at` is
/// Unix epoch milliseconds (`i64`) so hosts do not need vendor-specific adapters.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ExternalQuotaEntry {
    pub label: String,
    pub unit: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub currency: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub used: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remaining: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub percent: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resets_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ExternalProviderQuota {
    pub profile_id: String,
    pub profile_name: String,
    pub provider: String,
    pub official: bool,
    pub entries: Vec<ExternalQuotaEntry>,
    pub checked_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub diagnostic: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExternalEventInput {
    #[serde(default)]
    source: Option<String>,
    #[serde(default)]
    event_type: Option<String>,
    title: String,
    message: String,
    #[serde(default)]
    mood: Option<String>,
}

#[derive(Clone)]
pub struct EmbedBridgeHub {
    tx: broadcast::Sender<BridgeSseMessage>,
}

impl EmbedBridgeHub {
    pub fn new() -> Self {
        let (tx, _) = broadcast::channel(64);
        Self { tx }
    }

    pub fn publish<T: Serialize>(&self, event: &str, payload: &T) {
        if let Ok(data_json) = serde_json::to_string(payload) {
            let _ = self.tx.send(BridgeSseMessage {
                event: event.to_string(),
                data_json,
            });
        }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<BridgeSseMessage> {
        self.tx.subscribe()
    }
}

fn iso_to_epoch_ms(iso: &str) -> Option<i64> {
    DateTime::parse_from_rfc3339(iso.trim())
        .ok()
        .map(|dt| dt.with_timezone(&Utc).timestamp_millis())
}

/// Converts a YuLiang `AccountRecord` (which tracks remaining %) into the decoupled
/// Open Local Quota Bridge `ExternalProviderQuota` format (consumed % + Unix ms timestamps).
pub fn account_to_external_quota(acc: &AccountRecord, fallback_now_ms: i64) -> ExternalProviderQuota {
    let checked_at = acc
        .last_synced_at
        .as_deref()
        .and_then(iso_to_epoch_ms)
        .unwrap_or(fallback_now_ms);

    let mut entries: Vec<ExternalQuotaEntry> = Vec::new();

    if !acc.quota_windows.is_empty() {
        for w in &acc.quota_windows {
            let unit = match w.unit.as_str() {
                "%" => "percent",
                "USD" | "CNY" | "EUR" => "currency",
                "tokens" => "tokens",
                "requests" => "requests",
                _ => {
                    if w.remaining_pct.is_some() {
                        "percent"
                    } else {
                        "currency"
                    }
                }
            }
            .to_string();

            let currency = if unit == "currency" {
                Some(w.unit.clone())
            } else {
                None
            };

            let consumed_pct = w
                .remaining_pct
                .map(|rem| ((100.0 - rem).clamp(0.0, 100.0) * 10.0).round() / 10.0);

            let label = match w.detail.as_deref().filter(|d| !d.trim().is_empty()) {
                Some(detail) => format!("{} ({})", w.label, detail),
                None => w.label.clone(),
            };

            entries.push(ExternalQuotaEntry {
                label,
                unit,
                currency,
                total: w.total,
                used: w.used,
                remaining: w.remaining.or(w.remaining_pct),
                percent: consumed_pct,
                resets_at: w.reset_at.as_deref().and_then(iso_to_epoch_ms),
            });
        }
    } else if acc.remaining.is_some() || acc.remaining_pct.is_some() || acc.used.is_some() {
        let unit = match acc.quota_mode {
            QuotaMode::Currency => "currency",
            QuotaMode::Percentage => "percent",
            QuotaMode::Tokens => "tokens",
            QuotaMode::Requests | QuotaMode::UnlimitedLocal => "requests",
        }
        .to_string();

        let currency = if unit == "currency" {
            Some(acc.currency.clone())
        } else {
            None
        };

        let consumed_pct = acc
            .remaining_pct
            .map(|rem| ((100.0 - rem).clamp(0.0, 100.0) * 10.0).round() / 10.0);

        let label = match acc.quota_mode {
            QuotaMode::UnlimitedLocal => "本地模型数".to_string(),
            QuotaMode::Currency => "账户余额".to_string(),
            QuotaMode::Percentage => "可用额度".to_string(),
            QuotaMode::Tokens => "Token 额度".to_string(),
            QuotaMode::Requests => "请求额度".to_string(),
        };

        entries.push(ExternalQuotaEntry {
            label,
            unit,
            currency,
            total: acc.total,
            used: acc.used,
            remaining: acc.remaining,
            percent: consumed_pct,
            resets_at: acc.next_reset_at.as_deref().and_then(iso_to_epoch_ms),
        });
    }

    let diagnostic = if entries.is_empty() {
        acc.last_error
            .clone()
            .or_else(|| Some("暂未读取到余量，请在余粮中点击刷新".to_string()))
    } else {
        None
    };

    ExternalProviderQuota {
        profile_id: format!("yuliang:{}", acc.id),
        profile_name: acc.label.clone(),
        provider: acc.provider_name.clone(),
        official: acc.sync_mode == SyncMode::LiveApi,
        entries,
        checked_at,
        diagnostic,
    }
}

pub fn build_external_provider_quotas(accounts: &[AccountRecord]) -> Vec<ExternalProviderQuota> {
    let now_ms = Utc::now().timestamp_millis();
    accounts
        .iter()
        .filter(|a| a.enabled)
        .map(|a| account_to_external_quota(a, now_ms))
        .collect()
}

fn select_bridge_carousel_accounts(
    accounts: &[AccountRecord],
    settings: &AppSettings,
) -> Vec<AccountRecord> {
    let enabled: Vec<AccountRecord> = accounts.iter().filter(|a| a.enabled).cloned().collect();
    if settings.pet_carousel_mode == "custom" {
        let by_id: HashMap<&str, &AccountRecord> =
            enabled.iter().map(|a| (a.id.as_str(), a)).collect();
        return settings
            .pet_carousel_account_ids
            .iter()
            .filter_map(|id| by_id.get(id.as_str()).copied().cloned())
            .collect();
    }
    enabled
}

/// Spawns a strictly loopback-only (`127.0.0.1`) HTTP + SSE Embed Bridge so external
/// open-source desktop/web apps (e.g. gemron/Termexo, Electron, Tauri, Angular, React, Vue)
/// can integrate with YuLiang without tight coupling or secret exposure.
pub fn spawn_embed_bridge(
    app: AppHandle,
    storage: Arc<AppStorage>,
    hub: EmbedBridgeHub,
    broker: BroadcastBroker,
    event_capture: EventCaptureEngine,
    port: u16,
) {
    tauri::async_runtime::spawn(async move {
        let addr = format!("127.0.0.1:{port}");
        let Ok(listener) = TcpListener::bind(&addr).await else {
            return;
        };

        loop {
            let Ok((stream, _)) = listener.accept().await else {
                continue;
            };
            let app_c = app.clone();
            let storage_c = storage.clone();
            let hub_c = hub.clone();
            let broker_c = broker.clone();
            let capture_c = event_capture.clone();
            tokio::spawn(async move {
                let _ = handle_connection(stream, app_c, storage_c, hub_c, broker_c, capture_c).await;
            });
        }
    });
}

async fn read_http_request(stream: &mut TcpStream) -> std::io::Result<Option<String>> {
    const MAX_REQ_BYTES: usize = 32 * 1024;
    let mut raw = Vec::with_capacity(4096);
    let mut chunk = [0u8; 4096];
    let mut header_end: Option<usize> = None;
    let mut expected_total: Option<usize> = None;

    loop {
        let n = tokio::time::timeout(
            std::time::Duration::from_secs(5),
            stream.read(&mut chunk),
        )
        .await
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::TimedOut, "http read timeout"))??;
        if n == 0 {
            break;
        }
        raw.extend_from_slice(&chunk[..n]);
        if header_end.is_none() {
            if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                let end = pos + 4;
                header_end = Some(end);
                let head_str = String::from_utf8_lossy(&raw[..pos]);
                let content_len = head_str
                    .lines()
                    .find_map(|line| {
                        let (k, v) = line.split_once(':')?;
                        if k.eq_ignore_ascii_case("content-length") {
                            v.trim().parse::<usize>().ok()
                        } else {
                            None
                        }
                    })
                    .unwrap_or(0)
                    .min(MAX_REQ_BYTES);
                expected_total = Some(end + content_len);
            }
        }
        if let Some(total) = expected_total {
            if raw.len() >= total {
                break;
            }
        }
        if raw.len() >= MAX_REQ_BYTES {
            break;
        }
    }

    if raw.is_empty() {
        return Ok(None);
    }
    Ok(Some(String::from_utf8_lossy(&raw).into_owned()))
}

fn extract_query_param(raw_path: &str, key: &str) -> Option<String> {
    let query = raw_path.split_once('?')?.1;
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == key {
                return Some(v.to_string());
            }
        }
    }
    None
}

fn extract_bearer_token(headers: &HashMap<String, String>) -> String {
    if let Some(auth) = headers.get("authorization") {
        let trimmed = auth.trim();
        if let Some(tok) = trimmed
            .strip_prefix("Bearer ")
            .or_else(|| trimmed.strip_prefix("bearer "))
        {
            return tok.trim().to_string();
        }
    }
    headers
        .get("x-yuliang-token")
        .map(|s| s.trim().to_string())
        .unwrap_or_default()
}

fn validation_error_json(err: &BroadcastValidationError) -> String {
    let mut obj = serde_json::json!({
        "ok": false,
        "error": err.code,
        "message": err.message,
    });
    if let Some(retry) = err.retry_after_seconds {
        obj["retryAfterSeconds"] = serde_json::json!(retry);
    }
    obj.to_string()
}

async fn handle_connection(
    mut stream: TcpStream,
    app: AppHandle,
    storage: Arc<AppStorage>,
    hub: EmbedBridgeHub,
    broker: BroadcastBroker,
    event_capture: EventCaptureEngine,
) -> std::io::Result<()> {
    let Some(req) = read_http_request(&mut stream).await? else {
        return Ok(());
    };
    let (head, body_raw) = req.split_once("\r\n\r\n").unwrap_or((&req, ""));
    let mut lines = head.lines();
    let request_line = lines.next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("GET");
    let raw_path = parts.next().unwrap_or("/");
    let path = raw_path.split('?').next().unwrap_or("/");

    let mut headers = HashMap::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_lowercase(), v.trim().to_string());
        }
    }
    let origin = headers.get("origin").cloned().unwrap_or_default();
    let cors_origin = allowed_cors_origin(&origin);

    if method == "OPTIONS" {
        let resp = format!(
            "HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: {cors_origin}\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type, Authorization, X-YuLiang-Token, X-YuLiang-Trust\r\nContent-Length: 0\r\n\r\n"
        );
        stream.write_all(resp.as_bytes()).await?;
        return Ok(());
    }

    match (method, path) {
        ("GET", "/api/v1/health") => {
            let body = serde_json::json!({
                "service": "yuliang-embed-bridge",
                "protocolVersion": 2,
                "version": env!("CARGO_PKG_VERSION"),
                "loopbackOnly": true,
                "capabilities": [
                    "provider-quotas",
                    "carousel",
                    "sse",
                    "pet-embed",
                    "external-events",
                    "interactive-broadcast",
                    "broadcast-auth",
                    "broadcast-feedback",
                    "broadcast-pairing",
                    "broadcast-silent-trust",
                    "event-capture"
                ]
            })
            .to_string();
            write_json(&mut stream, 200, &cors_origin, &body).await?;
        }
        ("GET", "/api/v1/pet-state") => {
            let accounts = storage.list_accounts().unwrap_or_default();
            let settings = storage.get_settings().unwrap_or_default();
            let state = compute_pet_state(&accounts, &settings);
            let body = serde_json::to_string(&state).unwrap_or_else(|_| "{}".into());
            write_json(&mut stream, 200, &cors_origin, &body).await?;
        }
        ("GET", "/api/v1/summary") => {
            let accounts = storage.list_accounts().unwrap_or_default();
            let settings = storage.get_settings().unwrap_or_default();
            let summary = build_dashboard_summary(&accounts, &settings);
            let body = serde_json::to_string(&summary).unwrap_or_else(|_| "{}".into());
            write_json(&mut stream, 200, &cors_origin, &body).await?;
        }
        ("GET", "/api/v1/accounts") => {
            // AccountRecord never contains plaintext secrets (only masked_secret).
            let accounts = storage.list_accounts().unwrap_or_default();
            let body = serde_json::to_string(&accounts).unwrap_or_else(|_| "[]".into());
            write_json(&mut stream, 200, &cors_origin, &body).await?;
        }
        ("GET", "/api/v1/provider-quotas") | ("GET", "/api/v1/termexo/quotas") => {
            let accounts = storage.list_accounts().unwrap_or_default();
            let quotas = build_external_provider_quotas(&accounts);
            let body = serde_json::to_string(&quotas).unwrap_or_else(|_| "[]".into());
            write_json(&mut stream, 200, &cors_origin, &body).await?;
        }
        ("GET", "/api/v1/carousel") => {
            let accounts = storage.list_accounts().unwrap_or_default();
            let settings = storage.get_settings().unwrap_or_default();
            let items = select_bridge_carousel_accounts(&accounts, &settings);
            let body = serde_json::json!({
                "enabled": settings.pet_carousel_enabled,
                "trayEnabled": settings.tray_carousel_enabled,
                "mode": settings.pet_carousel_mode,
                "displayMode": settings.quota_display_mode,
                "intervalSeconds": settings.pet_carousel_interval_seconds.max(2),
                "items": items
            })
            .to_string();
            write_json(&mut stream, 200, &cors_origin, &body).await?;
        }
        ("POST", "/api/v1/open-dashboard") => {
            crate::show_main_window(app);
            write_json(&mut stream, 200, &cors_origin, r#"{"ok":true}"#).await?;
        }
        ("POST", "/api/v1/open-carousel") => {
            crate::open_pet_carousel_settings(app);
            write_json(&mut stream, 200, &cors_origin, r#"{"ok":true}"#).await?;
        }
        ("POST", "/api/v1/refresh") => {
            let app_c = app.clone();
            let storage_c = storage.clone();
            tauri::async_runtime::spawn(async move {
                let _ = crate::refresh_all_internal(&app_c, &storage_c).await;
            });
            write_json(
                &mut stream,
                202,
                &cors_origin,
                r#"{"ok":true,"status":"refresh_started"}"#,
            )
            .await?;
        }
        ("POST", "/api/v1/broadcast/pair") => {
            match serde_json::from_str::<PairingRequestInput>(body_raw.trim()) {
                Ok(pair_in) => {
                    let settings = storage.get_settings().unwrap_or_default();
                    let provided_secret = pair_in
                        .handshake_secret
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .or_else(|| {
                            headers
                                .get("x-yuliang-trust")
                                .map(|s| s.trim())
                                .filter(|s| !s.is_empty())
                        });
                    let expected_secret = storage.get_or_init_local_trust_secret().ok();
                    let trust_verified = match (provided_secret, expected_secret.as_deref()) {
                        (Some(p), Some(e)) => constant_time_eq(p, e),
                        _ => false,
                    };

                    if trust_verified && settings.broadcast_pairing_mode == "local_trust_silent" {
                        let app_id = match sanitize_app_id(&pair_in.app_id) {
                            Ok(id) => id,
                            Err(err) => {
                                write_json(&mut stream, err.status, &cors_origin, &validation_error_json(&err)).await?;
                                return Ok(());
                            }
                        };
                        let name = sanitize_single_line(&pair_in.name, 40);
                        if name.is_empty() {
                            let err = BroadcastValidationError::bad_request("invalid_name", "应用名称不能为空");
                            write_json(&mut stream, err.status, &cors_origin, &validation_error_json(&err)).await?;
                            return Ok(());
                        }
                        let existing = storage
                            .list_bridge_apps()
                            .unwrap_or_default()
                            .into_iter()
                            .find(|a| a.app_id == app_id);
                        if let Some(ref ex) = existing {
                            if !ex.enabled {
                                let err = BroadcastValidationError::forbidden(
                                    "app_disabled",
                                    format!("应用「{}」已被用户暂停授权，无法静默签发 Token", ex.name),
                                );
                                write_json(&mut stream, err.status, &cors_origin, &validation_error_json(&err)).await?;
                                return Ok(());
                            }
                        }

                        let mut schemes = normalize_allowed_schemes(&pair_in.requested_schemes);
                        if schemes.is_empty() {
                            schemes.push("https".to_string());
                        }
                        let mut apps_allow = normalize_allowed_apps(&pair_in.requested_apps);
                        if let Some(ref ex) = existing {
                            // Preserve existing allowlists if client did not specify custom ones
                            if pair_in.requested_schemes.is_empty() && !ex.allowed_schemes.is_empty() {
                                schemes = ex.allowed_schemes.clone();
                            }
                            if pair_in.requested_apps.is_empty() && !ex.allowed_apps.is_empty() {
                                apps_allow = ex.allowed_apps.clone();
                            }
                        }

                        let token = generate_bridge_token();
                        let record = AuthorizedBridgeApp {
                            app_id: app_id.clone(),
                            name,
                            token_hash: hash_bridge_token(&token),
                            token_preview: preview_bridge_token(&token),
                            enabled: true,
                            allowed_schemes: schemes,
                            allowed_apps: apps_allow,
                            max_per_minute: existing.as_ref().map(|e| e.max_per_minute).unwrap_or(20),
                            created_at: existing
                                .as_ref()
                                .map(|e| e.created_at.clone())
                                .unwrap_or_else(|| Utc::now().to_rfc3339()),
                            last_used_at: Some(Utc::now().to_rfc3339()),
                        };
                        if let Err(e) = storage.upsert_bridge_app(&record) {
                            let body = serde_json::json!({
                                "ok": false,
                                "error": "storage_error",
                                "message": e,
                            })
                            .to_string();
                            write_json(&mut stream, 500, &cors_origin, &body).await?;
                            return Ok(());
                        }
                        let _ = app.emit(
                            "pet://pairing-resolved",
                            serde_json::json!({ "pairId": "silent-local-trust", "approved": true, "silent": true, "app": &record }),
                        );
                        let body = serde_json::json!({
                            "ok": true,
                            "status": "approved",
                            "silent": true,
                            "appId": app_id,
                            "token": token,
                            "app": record,
                            "message": "已通过本机 0600 信任密钥完成无打扰静默签发，客户端保存此 Token 即可复用"
                        })
                        .to_string();
                        write_json(&mut stream, 200, &cors_origin, &body).await?;
                    } else {
                        match broker.create_pairing(pair_in) {
                            Ok(pair) => {
                                let _ = app.emit("pet://pairing-queued", &pair);
                                let popped = settings.broadcast_pairing_mode == "pet_prompt";
                                if popped {
                                    let _ = app.emit("pet://pairing-request", &pair);
                                }
                                let hint = if popped {
                                    "配对请求已推送到余粮桌宠，请等待用户在桌面确认批准"
                                } else {
                                    "未携带本机 0600 信任密钥，已静默进入余粮主面板待审批队列（不弹出桌面打扰）"
                                };
                                let body = serde_json::json!({
                                    "ok": true,
                                    "pairId": pair.pair_id,
                                    "status": pair.status,
                                    "silent": false,
                                    "pollUrl": format!("/api/v1/broadcast/pair/{}", pair.pair_id),
                                    "message": hint
                                })
                                .to_string();
                                write_json(&mut stream, 202, &cors_origin, &body).await?;
                            }
                            Err(err) => {
                                write_json(&mut stream, err.status, &cors_origin, &validation_error_json(&err))
                                    .await?;
                            }
                        }
                    }
                }
                Err(_) => {
                    write_json(
                        &mut stream,
                        400,
                        &cors_origin,
                        r#"{"ok":false,"error":"invalid_pairing_payload","message":"配对请求 JSON 格式非法"}"#,
                    )
                    .await?;
                }
            }
        }
        ("GET", p) if p.starts_with("/api/v1/broadcast/pair/") => {
            let pair_id = p.trim_start_matches("/api/v1/broadcast/pair/");
            match broker.poll_pairing(pair_id) {
                Some((status, app_id, token)) => {
                    let mut body = serde_json::json!({
                        "ok": true,
                        "pairId": pair_id,
                        "appId": app_id,
                        "status": status,
                    });
                    if let Some(tok) = token {
                        body["token"] = serde_json::json!(tok);
                    }
                    write_json(&mut stream, 200, &cors_origin, &body.to_string()).await?;
                }
                None => {
                    write_json(
                        &mut stream,
                        404,
                        &cors_origin,
                        r#"{"ok":false,"error":"pairing_not_found","message":"配对记录不存在或已过期"}"#,
                    )
                    .await?;
                }
            }
        }
        ("POST", "/api/v1/broadcasts") => {
            let token = extract_bearer_token(&headers);
            let apps = storage.list_bridge_apps().unwrap_or_default();
            let authed = match verify_token_against_apps(&token, &apps) {
                Ok(a) => a.clone(),
                Err(err) => {
                    write_json(&mut stream, err.status, &cors_origin, &validation_error_json(&err))
                        .await?;
                    return Ok(());
                }
            };
            if let Err(err) = broker.check_rate_limit(&authed) {
                write_json(&mut stream, err.status, &cors_origin, &validation_error_json(&err))
                    .await?;
                return Ok(());
            }
            let req_body = match serde_json::from_str::<PetBroadcastRequest>(body_raw.trim()) {
                Ok(r) => r,
                Err(_) => {
                    write_json(
                        &mut stream,
                        400,
                        &cors_origin,
                        r#"{"ok":false,"error":"invalid_broadcast_payload","message":"广播 JSON 格式非法"}"#,
                    )
                    .await?;
                    return Ok(());
                }
            };
            let msg = match build_validated_broadcast(req_body, &authed) {
                Ok(m) => m,
                Err(err) => {
                    write_json(&mut stream, err.status, &cors_origin, &validation_error_json(&err))
                        .await?;
                    return Ok(());
                }
            };

            storage.touch_bridge_app_last_used(&authed.app_id);
            let _notify = broker.insert_broadcast(msg.clone());
            let _ = app.emit("pet://broadcast", &msg);
            hub.publish("broadcast-created", &msg);

            // Auto-expire broadcast after TTL if user did not respond
            let broker_exp = broker.clone();
            let hub_exp = hub.clone();
            let app_exp = app.clone();
            let exp_id = msg.id.clone();
            let exp_app_id = msg.app_id.clone();
            let exp_meta = msg.metadata.clone();
            let ttl = msg.ttl_seconds;
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_secs(ttl as u64)).await;
                let expired_result = PetBroadcastResult {
                    broadcast_id: exp_id.clone(),
                    app_id: exp_app_id,
                    outcome: "expired".to_string(),
                    action_id: None,
                    action_label: None,
                    reply_text: None,
                    next_action_executed: None,
                    responded_at: Utc::now().to_rfc3339(),
                    metadata: exp_meta,
                };
                if let Some((updated, callback_url)) =
                    broker_exp.resolve_broadcast(&exp_id, expired_result.clone())
                {
                    let _ = app_exp.emit("pet://broadcast-resolved", &updated);
                    hub_exp.publish("broadcast-result", &expired_result);
                    if let Some(cb) = callback_url {
                        let _ = reqwest::Client::new()
                            .post(cb)
                            .timeout(std::time::Duration::from_secs(3))
                            .json(&expired_result)
                            .send()
                            .await;
                    }
                }
            });

            let body = serde_json::json!({
                "ok": true,
                "broadcast": msg,
                "waitUrl": format!("/api/v1/broadcasts/{}/wait", msg.id),
            })
            .to_string();
            write_json(&mut stream, 201, &cors_origin, &body).await?;
        }
        ("GET", "/api/v1/broadcasts") => {
            let token = extract_bearer_token(&headers);
            let apps = storage.list_bridge_apps().unwrap_or_default();
            let authed = match verify_token_against_apps(&token, &apps) {
                Ok(a) => a.clone(),
                Err(err) => {
                    write_json(&mut stream, err.status, &cors_origin, &validation_error_json(&err))
                        .await?;
                    return Ok(());
                }
            };
            let list = broker.list_broadcasts(Some(&authed.app_id));
            let body = serde_json::json!({ "ok": true, "items": list }).to_string();
            write_json(&mut stream, 200, &cors_origin, &body).await?;
        }
        ("GET", p) if p.starts_with("/api/v1/broadcasts/") && p.ends_with("/wait") => {
            let token = extract_bearer_token(&headers);
            let apps = storage.list_bridge_apps().unwrap_or_default();
            let authed = match verify_token_against_apps(&token, &apps) {
                Ok(a) => a.clone(),
                Err(err) => {
                    write_json(&mut stream, err.status, &cors_origin, &validation_error_json(&err))
                        .await?;
                    return Ok(());
                }
            };
            let id = p
                .trim_start_matches("/api/v1/broadcasts/")
                .trim_end_matches("/wait");
            let Some((msg, notify)) = broker.get_broadcast(id) else {
                write_json(
                    &mut stream,
                    404,
                    &cors_origin,
                    r#"{"ok":false,"error":"broadcast_not_found","message":"广播记录不存在"}"#,
                )
                .await?;
                return Ok(());
            };
            if msg.app_id != authed.app_id {
                write_json(
                    &mut stream,
                    403,
                    &cors_origin,
                    r#"{"ok":false,"error":"forbidden","message":"无权读取其他应用的广播结果"}"#,
                )
                .await?;
                return Ok(());
            }

            let mut timed_out = false;
            let final_msg = if msg.status == "pending" {
                let timeout_ms = extract_query_param(raw_path, "timeoutMs")
                    .and_then(|v| v.parse::<u64>().ok())
                    .unwrap_or(30_000)
                    .clamp(1_000, 60_000);
                if tokio::time::timeout(
                    std::time::Duration::from_millis(timeout_ms),
                    notify.notified(),
                )
                .await
                .is_err()
                {
                    timed_out = true;
                }
                broker
                    .get_broadcast(id)
                    .map(|(m, _)| m)
                    .unwrap_or(msg)
            } else {
                msg
            };

            let body = serde_json::json!({
                "ok": true,
                "broadcastId": final_msg.id,
                "status": final_msg.status,
                "timedOut": timed_out,
                "result": final_msg.result,
            })
            .to_string();
            write_json(&mut stream, 200, &cors_origin, &body).await?;
        }
        ("GET", p) if p.starts_with("/api/v1/broadcasts/") => {
            let token = extract_bearer_token(&headers);
            let apps = storage.list_bridge_apps().unwrap_or_default();
            let authed = match verify_token_against_apps(&token, &apps) {
                Ok(a) => a.clone(),
                Err(err) => {
                    write_json(&mut stream, err.status, &cors_origin, &validation_error_json(&err))
                        .await?;
                    return Ok(());
                }
            };
            let id = p.trim_start_matches("/api/v1/broadcasts/");
            let Some((msg, _)) = broker.get_broadcast(id) else {
                write_json(
                    &mut stream,
                    404,
                    &cors_origin,
                    r#"{"ok":false,"error":"broadcast_not_found","message":"广播记录不存在"}"#,
                )
                .await?;
                return Ok(());
            };
            if msg.app_id != authed.app_id {
                write_json(
                    &mut stream,
                    403,
                    &cors_origin,
                    r#"{"ok":false,"error":"forbidden","message":"无权读取其他应用的广播结果"}"#,
                )
                .await?;
                return Ok(());
            }
            let body = serde_json::json!({ "ok": true, "broadcast": msg }).to_string();
            write_json(&mut stream, 200, &cors_origin, &body).await?;
        }
        ("POST", "/api/v1/external-event") => {
            match serde_json::from_str::<ExternalEventInput>(body_raw.trim()) {
                Ok(evt_in) => {
                    let source_label = evt_in
                        .source
                        .clone()
                        .unwrap_or_else(|| "外部工作台".to_string());
                    let event_kind = evt_in
                        .event_type
                        .clone()
                        .unwrap_or_else(|| "external_event".to_string());

                    let settings = storage.get_settings().unwrap_or_default();
                    let rules = storage.get_event_capture_rules().unwrap_or_default();
                    let webhook_signal = CapturedSignal {
                        source_kind: "webhook".to_string(),
                        provider_id: source_label.to_lowercase(),
                        account_id: evt_in.source.clone(),
                        account_label: source_label.clone(),
                        event_kind: event_kind.clone(),
                        detail: format!("{} — {}", evt_in.title, evt_in.message),
                        matched_rule_id: None,
                        suggested_app_target: None,
                    };
                    let captured = event_capture.dispatch_signals(
                        &app,
                        &broker,
                        &hub,
                        &settings,
                        &rules,
                        vec![webhook_signal],
                    );

                    if captured.is_empty() {
                        let mood = match evt_in.mood.as_deref() {
                            Some("alert") => PetMood::Alert,
                            Some("sleepy") => PetMood::Sleepy,
                            Some("celebrate") => PetMood::Celebrate,
                            Some("offline") => PetMood::Offline,
                            Some("normal") => PetMood::Normal,
                            _ => match evt_in.event_type.as_deref() {
                                Some("agent.rate_limited") | Some("agent.failed") => PetMood::Alert,
                                Some("task.completed") => PetMood::Celebrate,
                                Some("approval.required") | Some("user.input.required") => {
                                    PetMood::Sleepy
                                }
                                _ => PetMood::Happy,
                            },
                        };
                        let alert = PetAlertEvent {
                            id: Uuid::new_v4().to_string(),
                            account_id: evt_in
                                .source
                                .clone()
                                .unwrap_or_else(|| "external".to_string()),
                            account_label: source_label,
                            kind: event_kind,
                            title: evt_in.title,
                            message: evt_in.message,
                            mood,
                            created_at: Utc::now().to_rfc3339(),
                        };
                        let _ = app.emit("pet://alert", &alert);
                        hub.publish("alert", &alert);
                    }
                    write_json(&mut stream, 200, &cors_origin, r#"{"ok":true}"#).await?;
                }
                Err(_) => {
                    write_json(
                        &mut stream,
                        400,
                        &cors_origin,
                        r#"{"error":"invalid_event_payload"}"#,
                    )
                    .await?;
                }
            }
        }
        ("GET", "/api/v1/events") => {
            let headers = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\nConnection: keep-alive\r\nAccess-Control-Allow-Origin: {cors_origin}\r\n\r\n"
            );
            stream.write_all(headers.as_bytes()).await?;

            // Push initial snapshot immediately upon connect
            let accounts = storage.list_accounts().unwrap_or_default();
            let settings = storage.get_settings().unwrap_or_default();
            let initial = compute_pet_state(&accounts, &settings);
            if let Ok(json) = serde_json::to_string(&initial) {
                let frame = format!("event: mood-update\ndata: {json}\n\n");
                stream.write_all(frame.as_bytes()).await?;
            }
            let initial_quotas = build_external_provider_quotas(&accounts);
            if let Ok(json) = serde_json::to_string(&initial_quotas) {
                let frame = format!("event: quotas-updated\ndata: {json}\n\n");
                stream.write_all(frame.as_bytes()).await?;
            }

            let mut rx = hub.subscribe();
            loop {
                tokio::select! {
                    msg = rx.recv() => {
                        match msg {
                            Ok(m) => {
                                let frame = format!("event: {}\ndata: {}\n\n", m.event, m.data_json);
                                if stream.write_all(frame.as_bytes()).await.is_err() {
                                    break;
                                }
                            }
                            Err(broadcast::error::RecvError::Lagged(_)) => continue,
                            Err(_) => break,
                        }
                    }
                    _ = tokio::time::sleep(std::time::Duration::from_secs(20)) => {
                        if stream.write_all(b": keep-alive\n\n").await.is_err() {
                            break;
                        }
                    }
                }
            }
        }
        ("GET", "/embed/pet") => {
            let html = EMBED_PET_IFRAME_HTML;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nAccess-Control-Allow-Origin: {cors_origin}\r\nContent-Length: {}\r\n\r\n{}",
                html.len(),
                html
            );
            stream.write_all(resp.as_bytes()).await?;
        }
        _ => {
            write_json(&mut stream, 404, &cors_origin, r#"{"error":"not_found"}"#).await?;
        }
    }

    Ok(())
}

/// Only allow local development / desktop webview origins (localhost, 127.0.0.1, tauri://, app://).
pub fn allowed_cors_origin(origin: &str) -> String {
    let lower = origin.to_lowercase();
    if lower.starts_with("http://localhost")
        || lower.starts_with("http://127.0.0.1")
        || lower.starts_with("https://localhost")
        || lower.starts_with("https://127.0.0.1")
        || lower.starts_with("tauri://")
        || lower.starts_with("http://tauri.localhost")
        || lower.starts_with("https://tauri.localhost")
        || lower.starts_with("app://")
    {
        origin.to_string()
    } else {
        "http://127.0.0.1".to_string()
    }
}

async fn write_json(
    stream: &mut TcpStream,
    status: u16,
    cors_origin: &str,
    body: &str,
) -> std::io::Result<()> {
    let reason = match status {
        200 => "OK",
        201 => "Created",
        202 => "Accepted",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        429 => "Too Many Requests",
        _ => "Error",
    };
    let resp = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json; charset=utf-8\r\nAccess-Control-Allow-Origin: {cors_origin}\r\nCache-Control: no-store\r\nContent-Length: {}\r\n\r\n{}",
        body.len(),
        body
    );
    stream.write_all(resp.as_bytes()).await
}

/// Self-contained transparent iframe widget served directly by YuLiang's local bridge
/// at `http://127.0.0.1:47821/embed/pet`, enabling zero-dependency 1-line iframe embedding
/// with LiangBao mascot + live 5h/1w rotating quota carousel.
const EMBED_PET_IFRAME_HTML: &str = r##"<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>余粮桌宠 (YuLiang Embedded Pet)</title>
<style>
  html,body{margin:0;padding:0;background:transparent;overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif;user-select:none}
  .wrap{width:100vw;height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;padding:6px;box-sizing:border-box}
  .bubble{background:rgba(15,23,42,.92);color:#f1f5f9;border:1px solid rgba(100,116,139,.45);border-radius:14px;padding:8px 11px;font-size:11px;max-width:236px;margin-bottom:6px;box-shadow:0 8px 24px rgba(0,0,0,.35);display:none}
  .bubble.show{display:block}
  .bubble .title{font-weight:600;color:#fcd34d;margin-bottom:2px}
  .pet{cursor:pointer;position:relative;display:flex;flex-direction:column;align-items:center;animation:fl 3.2s ease-in-out infinite}
  @keyframes fl{0%,100%{transform:translateY(0)}50%{transform:translateY(-4px)}}
  .ticker{margin-top:-6px;width:214px;background:rgba(15,23,42,.92);color:#e2e8f0;border:1px solid rgba(100,116,139,.45);border-radius:14px;padding:5px 8px;font-size:10px;box-shadow:0 8px 22px rgba(2,6,23,.45);backdrop-filter:blur(10px)}
  .row{display:flex;align-items:center;justify-content:space-between;gap:6px}
  .name{display:flex;align-items:center;gap:5px;min-width:0;font-weight:600;color:#f8fafc}
  .name span.txt{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .dot{width:7px;height:7px;border-radius:50%;background:#34d399;flex-shrink:0}
  .val{font-family:ui-monospace,monospace;font-weight:700;color:#6ee7b7;flex-shrink:0}
  .windows{display:flex;gap:4px;margin-top:4px}
  .wchip{flex:1;position:relative;overflow:hidden;display:flex;align-items:center;justify-content:space-between;padding:2px 5px;border-radius:6px;font-size:9px;font-family:ui-monospace,monospace;border:1px solid rgba(56,189,248,.3);background:rgba(14,165,233,.12);color:#bae6fd}
  .wchip.w1{border-color:rgba(129,140,248,.32);background:rgba(99,102,241,.14);color:#c7d2fe}
  .wchip.warn{border-color:rgba(251,191,36,.4);background:rgba(245,158,11,.15);color:#fde68a}
  .wchip.crit{border-color:rgba(251,113,133,.45);background:rgba(244,63,94,.16);color:#fecdd3}
  .wchip.none{border-style:dashed;border-color:rgba(100,116,139,.4);background:rgba(15,23,42,.5);color:#64748b}
  .wbar{position:absolute;left:0;bottom:0;height:2px;background:#38bdf8}
  .wchip.w1 .wbar{background:#818cf8}
  .wchip.warn .wbar{background:#fbbf24}
  .wchip.crit .wbar{background:#fb7185}
</style>
</head>
<body>
<div class="wrap">
  <div id="bubble" class="bubble"><div id="bTitle" class="title"></div><div id="bMsg"></div></div>
  <div id="pet" class="pet" title="单击切换下一条 · 双击打开余粮">
    <svg width="116" height="116" viewBox="0 0 200 200">
      <defs>
        <linearGradient id="fur" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#FCD38D"/><stop offset="60%" stop-color="#F3AE5B"/><stop offset="100%" stop-color="#E18D3C"/></linearGradient>
        <linearGradient id="crm" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#FFFBF0"/><stop offset="100%" stop-color="#FDECC8"/></linearGradient>
        <linearGradient id="gld" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#FEF08A"/><stop offset="100%" stop-color="#F59E0B"/></linearGradient>
        <linearGradient id="lns" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#67E8F9"/><stop offset="100%" stop-color="#6366F1"/></linearGradient>
      </defs>
      <path d="M100 44 Q98 28 107 20" fill="none" stroke="#6B3F22" stroke-width="3.2" stroke-linecap="round"/>
      <ellipse cx="97" cy="31" rx="5.5" ry="2.6" transform="rotate(-32 97 31)" fill="url(#gld)" stroke="#6B3F22" stroke-width="1.8"/>
      <ellipse cx="106" cy="30" rx="5.5" ry="2.6" transform="rotate(28 106 30)" fill="url(#gld)" stroke="#6B3F22" stroke-width="1.8"/>
      <path id="spark" d="M108 9 L110.8 15.2 L117 18 L110.8 20.8 L108 27 L105.2 20.8 L99 18 L105.2 15.2 Z" fill="#FDE047" stroke="#6B3F22" stroke-width="1.8"/>
      <circle cx="56" cy="58" r="17" fill="url(#fur)" stroke="#6B3F22" stroke-width="3.2"/>
      <circle cx="57" cy="59" r="9.5" fill="#FDA4AF"/>
      <circle cx="144" cy="58" r="17" fill="url(#fur)" stroke="#6B3F22" stroke-width="3.2"/>
      <circle cx="143" cy="59" r="9.5" fill="#FDA4AF"/>
      <path d="M44 114 C40 76,62 44,100 44 C138 44,160 76,156 114 C161 142,146 172,100 172 C54 172,39 142,44 114 Z" fill="url(#fur)" stroke="#6B3F22" stroke-width="3.4"/>
      <path d="M54 112 C54 90,74 82,100 82 C126 82,146 90,146 112 C152 135,138 166,100 166 C62 166,48 135,54 112 Z" fill="url(#crm)"/>
      <path d="M57 64 Q100 53 143 64" fill="none" stroke="#4338CA" stroke-width="5" stroke-linecap="round"/>
      <ellipse cx="81" cy="61" rx="14" ry="10" fill="url(#lns)" stroke="#4338CA" stroke-width="3"/>
      <ellipse cx="119" cy="61" rx="14" ry="10" fill="url(#lns)" stroke="#4338CA" stroke-width="3"/>
      <ellipse cx="62" cy="112" rx="9" ry="5.5" fill="#FDA4AF" opacity="0.72"/>
      <ellipse cx="138" cy="112" rx="9" ry="5.5" fill="#FDA4AF" opacity="0.72"/>
      <circle id="eyeL" cx="78" cy="96" r="8" fill="#3B2314"/>
      <circle id="eyeR" cx="122" cy="96" r="8" fill="#3B2314"/>
      <circle cx="80.5" cy="93.2" r="2.8" fill="#FFF"/>
      <circle cx="124.5" cy="93.2" r="2.8" fill="#FFF"/>
      <ellipse cx="100" cy="103" rx="3.4" ry="2.4" fill="#FB7185"/>
      <path id="mouth" d="M91 108 Q95.5 113 100 108 Q104.5 113 109 108" fill="none" stroke="#6B3F22" stroke-width="2.6" stroke-linecap="round"/>
      <path id="grain" d="M70 138 Q84 120 100 122 Q116 120 130 138 Z" fill="url(#gld)" stroke="#6B3F22" stroke-width="2.4"/>
      <path d="M66 138 C68 166,132 166,134 138 Z" fill="#F8FAFC" stroke="#6B3F22" stroke-width="3"/>
      <path d="M66 138 Q100 144 134 138" fill="none" stroke="#F59E0B" stroke-width="3.5" stroke-linecap="round"/>
      <circle cx="100" cy="151" r="8.5" fill="#FEF3C7" stroke="#F59E0B" stroke-width="1.5"/>
      <text x="100" y="155" text-anchor="middle" fill="#B45309" font-size="10.5" font-weight="800">粮</text>
      <ellipse cx="65" cy="144" rx="11" ry="8.5" transform="rotate(18 65 144)" fill="url(#fur)" stroke="#6B3F22" stroke-width="2.8"/>
      <ellipse cx="135" cy="144" rx="11" ry="8.5" transform="rotate(-18 135 144)" fill="url(#fur)" stroke="#6B3F22" stroke-width="2.8"/>
    </svg>
    <div id="ticker" class="ticker">
      <div class="row">
        <div class="name"><span id="dot" class="dot"></span><span id="label" class="txt">余粮</span></div>
        <span id="val" class="val"></span>
      </div>
      <div id="windows" class="windows" style="display:none"></div>
    </div>
  </div>
</div>
<script>
  const bubble = document.getElementById('bubble');
  const bTitle = document.getElementById('bTitle');
  const bMsg = document.getElementById('bMsg');
  const dot = document.getElementById('dot');
  const label = document.getElementById('label');
  const valEl = document.getElementById('val');
  const windowsEl = document.getElementById('windows');
  const spark = document.getElementById('spark');
  const grain = document.getElementById('grain');

  let carouselItems = [];
  let carouselIdx = 0;
  let carouselTimer = null;
  let displayMode = 'remaining';
  let hovered = false;

  function shortCd(iso) {
    if (!iso) return '';
    const diff = Math.floor((new Date(iso).getTime() - Date.now()) / 1000);
    if (isNaN(diff)) return '';
    if (diff <= 0) return '↻0m';
    const d = Math.floor(diff / 86400), h = Math.floor((diff % 86400) / 3600), m = Math.floor((diff % 3600) / 60);
    if (d > 0) return '↻' + d + 'd' + h + 'h';
    if (h > 0) return '↻' + h + 'h' + m + 'm';
    return '↻' + Math.max(1, m) + 'm';
  }

  function fmtVal(a) {
    const usedMode = displayMode === 'used';
    if (a.quotaMode === 'unlimited_local') return (a.remaining || 0) + '模型';
    if (a.quotaMode === 'percentage') {
      const rem = a.remaining != null ? a.remaining : a.remainingPct;
      if (usedMode) {
        const u = rem != null ? Math.max(0, Math.min(100, 100 - rem)) : a.used;
        return u != null ? '用' + Math.round(u) + '%' : '--';
      }
      return rem != null ? Math.round(rem) + '%' : '--';
    }
    if (a.quotaMode === 'currency') {
      const s = a.currency === 'CNY' ? '¥' : a.currency === 'USD' ? '$' : '';
      if (usedMode) {
        const u = a.used != null ? a.used : (a.total != null && a.remaining != null ? Math.max(0, a.total - a.remaining) : null);
        if (u != null) return '用' + s + Number(u).toFixed(1);
        return a.remaining != null ? '剩' + s + Number(a.remaining).toFixed(1) : '--';
      }
      return a.remaining != null ? s + Number(a.remaining).toFixed(1) : (a.used != null ? '用' + s + Number(a.used).toFixed(1) : '--');
    }
    if (usedMode) {
      return a.remainingPct != null ? '用' + Math.round(Math.max(0, Math.min(100, 100 - a.remainingPct))) + '%' : '--';
    }
    return a.remainingPct != null ? Math.round(a.remainingPct) + '%' : '--';
  }

  function renderChip(kind, w) {
    const cls = ['wchip', kind === '1w' ? 'w1' : ''];
    if (!w) {
      return '<div class="wchip none"><span>' + kind + '</span><span>无限</span></div>';
    }
    const usedMode = displayMode === 'used';
    const remPct = w.remainingPct;
    const usedPct = remPct != null ? Math.max(0, Math.min(100, 100 - remPct)) : null;
    if (remPct != null && remPct <= 10) cls.push('crit');
    else if (remPct != null && remPct <= 20) cls.push('warn');
    let v = '--';
    if (usedMode) {
      if (usedPct != null) v = '用' + Math.round(usedPct) + '%';
      else if (w.used != null) v = '用$' + Number(w.used).toFixed(1);
    } else {
      if (remPct != null) v = Math.round(remPct) + '%';
      else if (w.used != null) v = '$' + Number(w.used).toFixed(1);
    }
    const barPct = usedMode ? usedPct : remPct;
    const cd = shortCd(w.resetAt);
    const bar = barPct != null ? '<span class="wbar" style="width:' + Math.max(4, Math.min(100, barPct)) + '%"></span>' : '';
    return '<div class="' + cls.join(' ') + '"><span>' + kind + ' ' + v + '</span><span>' + cd + '</span>' + bar + '</div>';
  }

  function renderCarousel() {
    if (!carouselItems.length) return;
    const acc = carouselItems[carouselIdx % carouselItems.length];
    label.textContent = acc.label || '余粮';
    valEl.textContent = fmtVal(acc);
    dot.style.background = (acc.health === 'critical' || acc.health === 'auth_error') ? '#fb7185' : acc.health === 'warning' ? '#fbbf24' : '#34d399';
    const ws = acc.quotaWindows || [];
    const w5 = ws.find((x) => x.kind === '5h');
    const w1 = ws.find((x) => x.kind === '1w');
    if (w5 || w1) {
      windowsEl.style.display = 'flex';
      windowsEl.innerHTML = renderChip('5h', w5) + renderChip('1w', w1);
    } else {
      windowsEl.style.display = 'none';
    }
  }

  function loadCarousel() {
    fetch('/api/v1/carousel')
      .then((r) => r.json())
      .then((cfg) => {
        displayMode = cfg.displayMode === 'used' ? 'used' : 'remaining';
        carouselItems = cfg.items || [];
        renderCarousel();
        if (carouselTimer) clearInterval(carouselTimer);
        const ms = Math.max(2, cfg.intervalSeconds || 4) * 1000;
        if (cfg.enabled !== false && carouselItems.length > 1) {
          carouselTimer = setInterval(() => {
            if (!hovered) {
              carouselIdx = (carouselIdx + 1) % carouselItems.length;
              renderCarousel();
            }
          }, ms);
        }
      })
      .catch(() => {});
  }

  function applyState(s) {
    if (!carouselItems.length) {
      if (s.lowestPct != null) {
        label.textContent = displayMode === 'used'
          ? ('最高用 ' + Math.round(Math.max(0, Math.min(100, 100 - s.lowestPct))) + '%')
          : ('最低 ' + Math.round(s.lowestPct) + '%');
      } else {
        label.textContent = s.headline || '余粮';
      }
      const c = s.mood === 'alert' ? '#fb7185' : s.mood === 'sleepy' ? '#fbbf24' : s.mood === 'offline' ? '#94a3b8' : '#34d399';
      dot.style.background = c;
    }
    if (spark) spark.setAttribute('fill', s.mood === 'alert' ? '#fb7185' : s.mood === 'offline' ? '#94a3b8' : '#FDE047');
    if (grain) grain.style.opacity = s.mood === 'alert' ? '0.15' : s.mood === 'sleepy' ? '0.55' : '1';
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: 'yuliang:state-change', payload: s }, '*');
    }
  }

  function showBubble(title, msg, ms) {
    bTitle.textContent = title || '';
    bMsg.textContent = msg || '';
    bubble.classList.add('show');
    if (ms) setTimeout(() => bubble.classList.remove('show'), ms);
  }

  loadCarousel();
  const es = new EventSource('/api/v1/events');
  es.addEventListener('mood-update', (e) => applyState(JSON.parse(e.data)));
  es.addEventListener('accounts-updated', () => loadCarousel());
  es.addEventListener('settings-updated', () => loadCarousel());
  es.addEventListener('alert', (e) => {
    const a = JSON.parse(e.data);
    showBubble(a.title, a.message, 8000);
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: 'yuliang:alert', payload: a }, '*');
    }
  });

  const petEl = document.getElementById('pet');
  petEl.addEventListener('mouseenter', () => { hovered = true; });
  petEl.addEventListener('mouseleave', () => { hovered = false; });
  petEl.addEventListener('click', () => {
    if (carouselItems.length > 1) {
      carouselIdx = (carouselIdx + 1) % carouselItems.length;
      renderCarousel();
    }
  });
  petEl.addEventListener('dblclick', () => {
    fetch('/api/v1/open-dashboard', { method: 'POST' }).catch(() => {});
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: 'yuliang:open-dashboard' }, '*');
    }
  });
</script>
</body>
</html>
"##;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{HealthStatus, ProviderCategory, QuotaWindow, ResetPolicy};

    fn sample_account_with_dual_windows() -> AccountRecord {
        AccountRecord {
            id: "acc-1".to_string(),
            fingerprint: "fp-1".to_string(),
            provider_id: "antigravity".to_string(),
            provider_name: "Antigravity (agy)".to_string(),
            category: ProviderCategory::CodingTool,
            label: "Antigravity 主号".to_string(),
            account_group: Some("主号".to_string()),
            profile_dir: None,
            tags: vec![],
            masked_secret: Some("sk-ant****1234".to_string()),
            base_url: None,
            sources: vec![],
            quota_mode: QuotaMode::Percentage,
            currency: "%".to_string(),
            remaining: Some(72.0),
            total: Some(100.0),
            used: Some(28.0),
            remaining_pct: Some(72.0),
            quota_windows: vec![
                QuotaWindow {
                    window_id: "5h".to_string(),
                    label: "5h 瞬时池".to_string(),
                    kind: "5h".to_string(),
                    remaining_pct: Some(85.0),
                    remaining: Some(85.0),
                    total: Some(100.0),
                    used: Some(15.0),
                    unit: "%".to_string(),
                    reset_at: Some("2026-11-28T20:00:00Z".to_string()),
                    detail: Some("Gemini 85%".to_string()),
                },
                QuotaWindow {
                    window_id: "1w".to_string(),
                    label: "1w 周粮仓".to_string(),
                    kind: "1w".to_string(),
                    remaining_pct: Some(72.0),
                    remaining: Some(72.0),
                    total: Some(100.0),
                    used: Some(28.0),
                    unit: "%".to_string(),
                    reset_at: Some("2026-12-03T12:00:00Z".to_string()),
                    detail: None,
                },
            ],
            reset_policy: ResetPolicy::RollingHours,
            reset_interval_hours: Some(5),
            reset_day_of_month: None,
            next_reset_at: Some("2026-11-28T20:00:00Z".to_string()),
            warn_threshold_pct: 20.0,
            warn_threshold_amount: None,
            remind_before_minutes: 15,
            health: HealthStatus::Healthy,
            sync_mode: SyncMode::LiveApi,
            last_synced_at: Some("2026-11-28T16:00:00Z".to_string()),
            last_error: None,
            rate_limit_remaining_req: None,
            rate_limit_remaining_tok: None,
            rate_limit_reset: None,
            enabled: true,
            custom_probe: None,
            notes: None,
        }
    }

    #[test]
    fn cors_allows_only_local_and_tauri_origins() {
        assert_eq!(allowed_cors_origin("http://127.0.0.1:4200"), "http://127.0.0.1:4200");
        assert_eq!(allowed_cors_origin("http://localhost:4200"), "http://localhost:4200");
        assert_eq!(allowed_cors_origin("tauri://localhost"), "tauri://localhost");
        assert_eq!(allowed_cors_origin("http://tauri.localhost"), "http://tauri.localhost");
        assert_eq!(allowed_cors_origin("https://evil.example.com"), "http://127.0.0.1");
    }

    #[test]
    fn converts_dual_window_account_to_external_provider_quota_with_consumed_percent() {
        let acc = sample_account_with_dual_windows();
        let q = account_to_external_quota(&acc, 1_700_000_000_000);

        assert_eq!(q.profile_id, "yuliang:acc-1");
        assert_eq!(q.profile_name, "Antigravity 主号");
        assert_eq!(q.provider, "Antigravity (agy)");
        assert!(q.official);
        assert!(q.diagnostic.is_none());
        assert_eq!(q.entries.len(), 2);

        // 85% remaining -> 15% consumed (Termexo QuotaEntry.percent semantics)
        assert_eq!(q.entries[0].label, "5h 瞬时池 (Gemini 85%)");
        assert_eq!(q.entries[0].unit, "percent");
        assert_eq!(q.entries[0].percent, Some(15.0));
        assert_eq!(q.entries[0].remaining, Some(85.0));
        assert!(q.entries[0].resets_at.unwrap() > 1_700_000_000_000);

        // 72% remaining -> 28% consumed
        assert_eq!(q.entries[1].label, "1w 周粮仓");
        assert_eq!(q.entries[1].percent, Some(28.0));
        assert_eq!(q.entries[1].remaining, Some(72.0));
    }

    #[test]
    fn converts_currency_account_without_windows_to_single_external_entry() {
        let mut acc = sample_account_with_dual_windows();
        acc.id = "ds-1".to_string();
        acc.provider_name = "DeepSeek".to_string();
        acc.label = "DeepSeek 主号".to_string();
        acc.quota_mode = QuotaMode::Currency;
        acc.currency = "CNY".to_string();
        acc.remaining = Some(42.5);
        acc.total = Some(100.0);
        acc.used = Some(57.5);
        acc.remaining_pct = Some(42.5);
        acc.quota_windows.clear();

        let q = account_to_external_quota(&acc, 1_700_000_000_000);
        assert_eq!(q.entries.len(), 1);
        assert_eq!(q.entries[0].unit, "currency");
        assert_eq!(q.entries[0].currency.as_deref(), Some("CNY"));
        assert_eq!(q.entries[0].remaining, Some(42.5));
        assert_eq!(q.entries[0].percent, Some(57.5));
    }
}
