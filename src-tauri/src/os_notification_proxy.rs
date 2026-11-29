use std::collections::{HashMap, VecDeque};
use std::io::Cursor;
#[cfg(any(target_os = "macos", target_os = "windows"))]
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use chrono::Utc;
use regex::Regex;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use uuid::Uuid;

use crate::bridge::EmbedBridgeHub;
use crate::broadcast::{
    BroadcastBroker, PetBroadcastMessage, PetBroadcastNextAction, PetBroadcastOption,
    PetBroadcastResult,
};
use crate::models::{AppSettings, PetAlertEvent, PetMood};

const MAX_PROXIED_HISTORY: usize = 60;
const MAX_DISCOVERED_APPS: usize = 80;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OsNotificationProxyConfig {
    #[serde(default = "default_proxy_enabled")]
    pub enabled: bool,
    /// "all_except_blocked" | "only_allowed"
    #[serde(default = "default_filter_mode")]
    pub filter_mode: String,
    #[serde(default = "default_blocked_apps")]
    pub blocked_apps: Vec<String>,
    #[serde(default)]
    pub allowed_apps: Vec<String>,
    #[serde(default)]
    pub keyword_exclude: Vec<String>,
    #[serde(default = "default_dedup_seconds")]
    pub dedup_window_seconds: u32,
    #[serde(default = "default_click_activate")]
    pub click_to_activate_source: bool,
    #[serde(default = "default_interactive_bubble")]
    pub interactive_bubble: bool,
    #[serde(default = "default_ttl_seconds")]
    pub ttl_seconds: u32,
}

fn default_proxy_enabled() -> bool {
    true
}

fn default_filter_mode() -> String {
    "all_except_blocked".to_string()
}

fn default_blocked_apps() -> Vec<String> {
    vec![
        "com.yuliang.app".to_string(),
        "YuLiang".to_string(),
        "余粮".to_string(),
    ]
}

fn default_dedup_seconds() -> u32 {
    15
}

fn default_click_activate() -> bool {
    true
}

fn default_interactive_bubble() -> bool {
    true
}

fn default_ttl_seconds() -> u32 {
    24
}

impl Default for OsNotificationProxyConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            filter_mode: default_filter_mode(),
            blocked_apps: default_blocked_apps(),
            allowed_apps: Vec::new(),
            keyword_exclude: Vec::new(),
            dedup_window_seconds: default_dedup_seconds(),
            click_to_activate_source: true,
            interactive_bubble: true,
            ttl_seconds: default_ttl_seconds(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxiedOsNotification {
    pub id: String,
    pub source_app_id: String,
    pub source_app_name: String,
    pub title: String,
    pub body: String,
    pub mood: PetMood,
    pub pet_action: String,
    pub activate_target: Option<String>,
    pub delivered_to_pet: bool,
    pub filtered_reason: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredNotifyApp {
    pub app_id: String,
    pub display_name: String,
    pub seen_count: u64,
    pub last_seen_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OsNotificationProxyStatus {
    pub platform: String,
    pub backend: String,
    /// "active" | "paused" | "needs_permission" | "unavailable"
    pub state: String,
    pub detail: String,
    pub permission_hint: Option<String>,
    pub can_open_permission_settings: bool,
    pub proxied_count: u64,
    pub discovered_apps: Vec<DiscoveredNotifyApp>,
}

#[derive(Debug, Clone)]
pub struct RawOsNotification {
    pub source_app_id: String,
    pub source_app_name: String,
    pub title: String,
    pub body: String,
    pub activate_target: Option<String>,
}

struct ProxyInner {
    state: String,
    detail: String,
    permission_hint: Option<String>,
    proxied_count: u64,
    #[allow(dead_code)]
    last_db_cursor: Option<i64>,
    dedup_cache: HashMap<String, Instant>,
    discovered: HashMap<String, DiscoveredNotifyApp>,
    history: VecDeque<ProxiedOsNotification>,
}

#[derive(Clone)]
pub struct OsNotificationProxyEngine {
    inner: Arc<Mutex<ProxyInner>>,
}

impl OsNotificationProxyEngine {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(ProxyInner {
                state: "active".to_string(),
                detail: "系统通知托管代理初始化中...".to_string(),
                permission_hint: None,
                proxied_count: 0,
                last_db_cursor: None,
                dedup_cache: HashMap::new(),
                discovered: HashMap::new(),
                history: VecDeque::new(),
            })),
        }
    }

    pub fn get_status(&self, config: &OsNotificationProxyConfig) -> OsNotificationProxyStatus {
        let Ok(inner) = self.inner.lock() else {
            return OsNotificationProxyStatus {
                platform: platform_name().to_string(),
                backend: backend_name().to_string(),
                state: "unavailable".to_string(),
                detail: "状态锁读取异常".to_string(),
                permission_hint: None,
                can_open_permission_settings: can_open_settings(),
                proxied_count: 0,
                discovered_apps: Vec::new(),
            };
        };

        let mut apps: Vec<DiscoveredNotifyApp> = inner.discovered.values().cloned().collect();
        apps.sort_by(|a, b| b.last_seen_at.cmp(&a.last_seen_at));

        let effective_state = if !config.enabled {
            "paused".to_string()
        } else {
            inner.state.clone()
        };
        let effective_detail = if !config.enabled {
            "系统通知代理已暂停（开启后自动托管其他应用的系统通知到桌宠）".to_string()
        } else {
            inner.detail.clone()
        };

        OsNotificationProxyStatus {
            platform: platform_name().to_string(),
            backend: backend_name().to_string(),
            state: effective_state,
            detail: effective_detail,
            permission_hint: inner.permission_hint.clone(),
            can_open_permission_settings: can_open_settings(),
            proxied_count: inner.proxied_count,
            discovered_apps: apps,
        }
    }

    pub fn list_history(&self) -> Vec<ProxiedOsNotification> {
        let Ok(inner) = self.inner.lock() else {
            return Vec::new();
        };
        inner.history.iter().cloned().collect()
    }

    pub fn clear_history(&self) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.history.clear();
        }
    }

    pub fn set_runtime_status(
        &self,
        state: &str,
        detail: impl Into<String>,
        permission_hint: Option<String>,
    ) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.state = state.to_string();
            inner.detail = detail.into();
            inner.permission_hint = permission_hint;
        }
    }

    /// Evaluates filter/self-loop/privacy/dedup rules and dispatches a captured OS notification
    /// onto YuLiang's desktop pet bubble (or alert toast).
    pub fn handle_raw_notification(
        &self,
        app: &AppHandle,
        broker: &BroadcastBroker,
        hub: &EmbedBridgeHub,
        settings: &AppSettings,
        config: &OsNotificationProxyConfig,
        raw: RawOsNotification,
        bypass_filter: bool,
    ) -> Option<ProxiedOsNotification> {
        if !bypass_filter && (!config.enabled || !settings.enable_pet_bubbles) {
            return None;
        }

        let app_id = raw.source_app_id.trim().to_string();
        let app_name = if raw.source_app_name.trim().is_empty() {
            humanize_app_identifier(&app_id)
        } else {
            raw.source_app_name.trim().to_string()
        };
        let title = sanitize_text(&raw.title, 80);
        let body = sanitize_text(&raw.body, 280);
        if title.is_empty() && body.is_empty() {
            return None;
        }

        // Strict self-loop guard: never proxy YuLiang's own OS notifications!
        if !bypass_filter && is_yuliang_self_app(&app_id, &app_name) {
            return None;
        }

        // Record discovered app for easy 1-click allow/block management in UI
        self.record_discovered_app(&app_id, &app_name);

        // Apply filter & dedup rules
        let filtered_reason = if bypass_filter {
            None
        } else {
            evaluate_filter_reason(config, &app_id, &app_name, &title, &body)
                .or_else(|| self.check_dedup(&app_id, &title, &body, config.dedup_window_seconds))
        };

        let (mood, pet_action) = infer_mood_and_action(&title, &body);
        let now = Utc::now();
        let activate_target = raw
            .activate_target
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty() && is_safe_activate_target(s))
            .map(|s| s.to_string())
            .or_else(|| {
                if is_safe_activate_target(&app_id) && app_id.contains('.') {
                    Some(app_id.clone())
                } else if is_safe_activate_target(&app_name) {
                    Some(app_name.clone())
                } else {
                    None
                }
            });

        let delivered = filtered_reason.is_none();
        let display_title = if title.is_empty() {
            format!("{app_name} 通知")
        } else {
            title.clone()
        };
        let display_body = if body.is_empty() {
            display_title.clone()
        } else {
            body.clone()
        };

        if delivered {
            if config.interactive_bubble {
                let bubble_click = if config.click_to_activate_source {
                    activate_target.as_ref().map(|t| PetBroadcastNextAction {
                        kind: "activate_app".to_string(),
                        target: Some(t.clone()),
                        label: Some(format!("切换至 {app_name}")),
                    })
                } else {
                    None
                };

                let mut options = Vec::new();
                if let Some(ref na) = bubble_click {
                    options.push(PetBroadcastOption {
                        id: "activate_source".to_string(),
                        label: format!("打开 {app_name}"),
                        style: "primary".to_string(),
                        pet_action: Some("boost".to_string()),
                        next_action: Some(na.clone()),
                    });
                }
                options.push(PetBroadcastOption {
                    id: "ack".to_string(),
                    label: "知道了".to_string(),
                    style: "default".to_string(),
                    pet_action: Some("wink".to_string()),
                    next_action: Some(PetBroadcastNextAction {
                        kind: "callback_only".to_string(),
                        target: None,
                        label: None,
                    }),
                });
                options.push(PetBroadcastOption {
                    id: "mute_source_app".to_string(),
                    label: "屏蔽此应用".to_string(),
                    style: "danger".to_string(),
                    pet_action: Some("shield_alert".to_string()),
                    next_action: Some(PetBroadcastNextAction {
                        kind: "callback_only".to_string(),
                        target: None,
                        label: None,
                    }),
                });

                let ttl = config.ttl_seconds.clamp(8, 120);
                let msg = PetBroadcastMessage {
                    id: Uuid::new_v4().to_string(),
                    app_id: "yuliang_os_proxy".to_string(),
                    app_name: format!("系统通知代理 · {app_name}"),
                    title: display_title.clone(),
                    message: display_body.clone(),
                    mood: mood.clone(),
                    pet_action: pet_action.clone(),
                    options,
                    allow_reply: false,
                    reply_placeholder: None,
                    on_bubble_click: bubble_click,
                    ttl_seconds: ttl,
                    callback_url: None,
                    created_at: now.to_rfc3339(),
                    expires_at: (now + chrono::Duration::seconds(ttl as i64)).to_rfc3339(),
                    status: "pending".to_string(),
                    result: None,
                    metadata: Some(serde_json::json!({
                        "proxy": true,
                        "sourceAppId": app_id,
                        "sourceAppName": app_name,
                    })),
                };

                let _ = broker.insert_broadcast(msg.clone());
                let _ = app.emit("pet://broadcast", &msg);
                hub.publish("broadcast-created", &msg);

                // Auto-expire proxied bubble cleanly
                let broker_exp = broker.clone();
                let app_exp = app.clone();
                let exp_id = msg.id.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(Duration::from_secs(ttl as u64)).await;
                    let expired = PetBroadcastResult {
                        broadcast_id: exp_id.clone(),
                        app_id: "yuliang_os_proxy".to_string(),
                        outcome: "expired".to_string(),
                        action_id: None,
                        action_label: None,
                        reply_text: None,
                        next_action_executed: None,
                        responded_at: Utc::now().to_rfc3339(),
                        metadata: None,
                    };
                    if let Some((updated, _)) = broker_exp.resolve_broadcast(&exp_id, expired) {
                        let _ = app_exp.emit("pet://broadcast-resolved", &updated);
                    }
                });
            } else {
                let alert = PetAlertEvent {
                    id: Uuid::new_v4().to_string(),
                    account_id: app_id.clone(),
                    account_label: app_name.clone(),
                    kind: "os_notification_proxy".to_string(),
                    title: format!("[{app_name}] {display_title}"),
                    message: display_body.clone(),
                    mood: mood.clone(),
                    created_at: now.to_rfc3339(),
                };
                let _ = app.emit("pet://alert", &alert);
                hub.publish("alert", &alert);
            }
        }

        let record = ProxiedOsNotification {
            id: Uuid::new_v4().to_string(),
            source_app_id: app_id,
            source_app_name: app_name,
            title: display_title,
            body: display_body,
            mood,
            pet_action,
            activate_target,
            delivered_to_pet: delivered,
            filtered_reason,
            created_at: now.to_rfc3339(),
        };

        if let Ok(mut inner) = self.inner.lock() {
            if delivered {
                inner.proxied_count += 1;
            }
            inner.history.push_front(record.clone());
            while inner.history.len() > MAX_PROXIED_HISTORY {
                inner.history.pop_back();
            }
        }
        let _ = app.emit("pet://os-notification-proxied", &record);
        Some(record)
    }

    /// Polls OS-native notification store once (used on macOS & Windows; Linux streams via D-Bus).
    pub fn poll_platform_store(&self) -> Vec<RawOsNotification> {
        #[cfg(target_os = "macos")]
        {
            self.poll_macos_notification_center()
        }
        #[cfg(target_os = "windows")]
        {
            self.poll_windows_action_center()
        }
        #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
        {
            Vec::new()
        }
    }

    fn record_discovered_app(&self, app_id: &str, display_name: &str) {
        if let Ok(mut inner) = self.inner.lock() {
            let key = if app_id.is_empty() {
                display_name.to_lowercase()
            } else {
                app_id.to_lowercase()
            };
            let now = Utc::now().to_rfc3339();
            if let Some(existing) = inner.discovered.get_mut(&key) {
                existing.seen_count += 1;
                existing.last_seen_at = now;
            } else if inner.discovered.len() < MAX_DISCOVERED_APPS {
                inner.discovered.insert(
                    key,
                    DiscoveredNotifyApp {
                        app_id: if app_id.is_empty() {
                            display_name.to_string()
                        } else {
                            app_id.to_string()
                        },
                        display_name: display_name.to_string(),
                        seen_count: 1,
                        last_seen_at: now,
                    },
                );
            }
        }
    }

    fn check_dedup(
        &self,
        app_id: &str,
        title: &str,
        body: &str,
        window_seconds: u32,
    ) -> Option<String> {
        let Ok(mut inner) = self.inner.lock() else {
            return None;
        };
        let now = Instant::now();
        let window = Duration::from_secs(window_seconds.max(1) as u64);
        inner
            .dedup_cache
            .retain(|_, ts| now.duration_since(*ts) < window);

        let key = format!("{}|{}|{}", app_id.to_lowercase(), title, body);
        if inner.dedup_cache.contains_key(&key) {
            return Some(format!("{}s 内重复通知已自动去重", window_seconds));
        }
        inner.dedup_cache.insert(key, now);
        None
    }

    #[cfg(target_os = "macos")]
    fn poll_macos_notification_center(&self) -> Vec<RawOsNotification> {
        use rusqlite::{Connection, OpenFlags};

        let Some(db_path) = locate_macos_nc_db() else {
            self.set_runtime_status(
                "unavailable",
                "未定位到 macOS 通知中心数据库 (db2/db)",
                Some(
                    "macOS 15+ 需在「系统设置 → 隐私与安全性 → 完全磁盘访问权限」中允许 YuLiang，才能代理其他应用的系统通知。"
                        .to_string(),
                ),
            );
            return Vec::new();
        };

        let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
        let conn = match Connection::open_with_flags(&db_path, flags) {
            Ok(c) => c,
            Err(e) => {
                let err_s = e.to_string();
                self.set_runtime_status(
                    "needs_permission",
                    format!("等待 macOS 系统授权读取通知中心 ({err_s})"),
                    Some(
                        "请在「系统设置 → 隐私与安全性 → 完全磁盘访问权限」中开启 YuLiang，重启应用后即可自动代理全系统应用通知。"
                            .to_string(),
                    ),
                );
                return Vec::new();
            }
        };
        let _ = conn.busy_timeout(Duration::from_millis(300));

        // Seed cursor on first successful open so historical notifications never replay
        let current_cursor = {
            let Ok(inner) = self.inner.lock() else {
                return Vec::new();
            };
            inner.last_db_cursor
        };

        if current_cursor.is_none() {
            match conn.query_row("SELECT COALESCE(MAX(rec_id), 0) FROM record", [], |r| {
                r.get::<_, i64>(0)
            }) {
                Ok(max_id) => {
                    if let Ok(mut inner) = self.inner.lock() {
                        inner.last_db_cursor = Some(max_id);
                    }
                    self.set_runtime_status(
                        "active",
                        format!(
                            "已连接 macOS 通知中心 ({})，实时代理新系统通知到桌宠",
                            db_path.display()
                        ),
                        None,
                    );
                }
                Err(e) => {
                    self.set_runtime_status(
                        "needs_permission",
                        format!("读取 macOS 通知记录受限 ({e})"),
                        Some(
                            "请在「系统设置 → 隐私与安全性 → 完全磁盘访问权限」中授权 YuLiang 后重试。"
                                .to_string(),
                        ),
                    );
                }
            }
            return Vec::new();
        }

        let last_id = current_cursor.unwrap_or(0);
        let mut stmt = match conn.prepare(
            "SELECT r.rec_id, COALESCE(a.identifier, ''), r.data
             FROM record r
             LEFT JOIN app a ON r.app_id = a.app_id
             WHERE r.rec_id > ?1
             ORDER BY r.rec_id ASC
             LIMIT 30",
        ) {
            Ok(s) => s,
            Err(_) => return Vec::new(),
        };

        let mut out = Vec::new();
        let mut max_seen = last_id;
        if let Ok(rows) = stmt.query_map([last_id], |row| {
            let rec_id: i64 = row.get(0)?;
            let bundle_id: String = row.get(1)?;
            let data: Vec<u8> = row.get(2)?;
            Ok((rec_id, bundle_id, data))
        }) {
            for row in rows.flatten() {
                let (rec_id, bundle_id, data) = row;
                if rec_id > max_seen {
                    max_seen = rec_id;
                }
                if let Some(parsed) = parse_macos_nc_plist(&data, &bundle_id) {
                    out.push(parsed);
                }
            }
        }

        if max_seen > last_id {
            if let Ok(mut inner) = self.inner.lock() {
                inner.last_db_cursor = Some(max_seen);
            }
        }
        self.set_runtime_status(
            "active",
            "已连接 macOS 通知中心，实时代理各应用系统通知到桌宠",
            None,
        );
        out
    }

    #[cfg(target_os = "windows")]
    fn poll_windows_action_center(&self) -> Vec<RawOsNotification> {
        use rusqlite::{Connection, OpenFlags};

        let Some(db_path) = locate_windows_wpn_db() else {
            self.set_runtime_status(
                "unavailable",
                "未找到 Windows 通知存储 (%LOCALAPPDATA%\\Microsoft\\Windows\\Notifications\\wpndatabase.db)",
                Some("请确认 Windows 系统通知服务已开启，且至少产生过一条系统通知。".to_string()),
            );
            return Vec::new();
        };

        let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
        let conn = match Connection::open_with_flags(&db_path, flags) {
            Ok(c) => c,
            Err(e) => {
                self.set_runtime_status(
                    "needs_permission",
                    format!("暂无法读取 Windows 通知中心数据库 ({e})"),
                    Some(
                        "请在「Windows 设置 → 隐私和安全性 → 通知」中开启允许应用访问通知。"
                            .to_string(),
                    ),
                );
                return Vec::new();
            }
        };
        let _ = conn.busy_timeout(Duration::from_millis(300));

        let current_cursor = {
            let Ok(inner) = self.inner.lock() else {
                return Vec::new();
            };
            inner.last_db_cursor
        };

        if current_cursor.is_none() {
            match conn.query_row("SELECT COALESCE(MAX(Id), 0) FROM Notification", [], |r| {
                r.get::<_, i64>(0)
            }) {
                Ok(max_id) => {
                    if let Ok(mut inner) = self.inner.lock() {
                        inner.last_db_cursor = Some(max_id);
                    }
                    self.set_runtime_status(
                        "active",
                        "已连接 Windows 通知中心 (Action Center)，实时代理系统 Toast 通知到桌宠",
                        None,
                    );
                }
                Err(e) => {
                    self.set_runtime_status(
                        "needs_permission",
                        format!("读取 Windows 通知记录受限 ({e})"),
                        Some("请在 Windows 隐私设置中允许应用访问通知。".to_string()),
                    );
                }
            }
            return Vec::new();
        }

        let last_id = current_cursor.unwrap_or(0);
        let mut stmt = match conn.prepare(
            "SELECT n.Id, COALESCE(h.PrimaryId, ''), n.Payload
             FROM Notification n
             LEFT JOIN NotificationHandler h ON n.HandlerId = h.RecordId
             WHERE n.Id > ?1 AND LOWER(COALESCE(n.Type, 'toast')) = 'toast'
             ORDER BY n.Id ASC
             LIMIT 30",
        ) {
            Ok(s) => s,
            Err(_) => return Vec::new(),
        };

        let mut out = Vec::new();
        let mut max_seen = last_id;
        if let Ok(rows) = stmt.query_map([last_id], |row| {
            let id: i64 = row.get(0)?;
            let primary_id: String = row.get(1)?;
            let payload: Vec<u8> = row.get(2)?;
            Ok((id, primary_id, payload))
        }) {
            for row in rows.flatten() {
                let (id, primary_id, payload) = row;
                if id > max_seen {
                    max_seen = id;
                }
                let xml = String::from_utf8_lossy(&payload);
                if let Some((title, body)) = parse_windows_toast_xml(&xml) {
                    let display = humanize_app_identifier(&primary_id);
                    let target = derive_windows_activate_target(&primary_id, &display);
                    out.push(RawOsNotification {
                        source_app_id: primary_id,
                        source_app_name: display,
                        title,
                        body,
                        activate_target: target,
                    });
                }
            }
        }

        if max_seen > last_id {
            if let Ok(mut inner) = self.inner.lock() {
                inner.last_db_cursor = Some(max_seen);
            }
        }
        self.set_runtime_status(
            "active",
            "已连接 Windows 通知中心 (Action Center)，实时代理系统 Toast 通知到桌宠",
            None,
        );
        out
    }
}

/// Spawns the platform-native OS notification listener loop.
pub fn spawn_os_notification_proxy_listener(
    app: AppHandle,
    storage: Arc<crate::storage::AppStorage>,
    engine: OsNotificationProxyEngine,
    broker: BroadcastBroker,
    hub: EmbedBridgeHub,
) {
    #[cfg(target_os = "linux")]
    {
        spawn_linux_dbus_listener(app, storage, engine, broker, hub);
        return;
    }

    #[cfg(not(target_os = "linux"))]
    {
        tauri::async_runtime::spawn(async move {
            // Initial cursor seed pass
            let _ = engine.poll_platform_store();
            loop {
                tokio::time::sleep(Duration::from_millis(1800)).await;
                let settings = storage.get_settings().unwrap_or_default();
                let config = storage.get_os_notification_proxy_config().unwrap_or_default();
                if !settings.consent_accepted || !config.enabled {
                    continue;
                }
                let batch = engine.poll_platform_store();
                for raw in batch {
                    engine.handle_raw_notification(
                        &app,
                        &broker,
                        &hub,
                        &settings,
                        &config,
                        raw,
                        false,
                    );
                }
            }
        });
    }
}

#[cfg(target_os = "linux")]
fn spawn_linux_dbus_listener(
    app: AppHandle,
    storage: Arc<crate::storage::AppStorage>,
    engine: OsNotificationProxyEngine,
    broker: BroadcastBroker,
    hub: EmbedBridgeHub,
) {
    use std::io::{BufRead, BufReader};
    use std::process::{Command, Stdio};

    std::thread::spawn(move || {
        let mut child = match Command::new("dbus-monitor")
            .args([
                "--session",
                "type='method_call',interface='org.freedesktop.Notifications',member='Notify'",
            ])
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
        {
            Ok(c) => c,
            Err(e) => {
                engine.set_runtime_status(
                    "unavailable",
                    format!("未检测到 dbus-monitor，无法监听 Linux 桌面通知 ({e})"),
                    Some("请安装 dbus 工具包 (sudo apt install dbus) 后重启余粮。".to_string()),
                );
                return;
            }
        };

        engine.set_runtime_status(
            "active",
            "已连接 Linux Freedesktop D-Bus 通知总线，实时代理桌面系统通知到桌宠",
            None,
        );

        let Some(stdout) = child.stdout.take() else {
            return;
        };
        let reader = BufReader::new(stdout);
        let mut parser = DbusNotifyParser::new();

        for line in reader.lines().flatten() {
            if let Some(raw) = parser.feed_line(&line) {
                let settings = storage.get_settings().unwrap_or_default();
                let config = storage.get_os_notification_proxy_config().unwrap_or_default();
                if settings.consent_accepted && config.enabled {
                    engine.handle_raw_notification(
                        &app,
                        &broker,
                        &hub,
                        &settings,
                        &config,
                        raw,
                        false,
                    );
                }
            }
        }
    });
}

/// Opens the OS privacy/notification settings pane where the user can grant notification access.
pub fn open_os_notification_permission_settings() -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        let status = std::process::Command::new("/usr/bin/open")
            .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles")
            .status()
            .map_err(|e| format!("无法打开 macOS 系统设置: {e}"))?;
        if status.success() {
            Ok("已打开 macOS「隐私与安全性 → 完全磁盘访问权限」，请勾选 YuLiang 后重启应用".to_string())
        } else {
            Err("打开 macOS 系统设置失败，请手动前往 系统设置 → 隐私与安全性 → 完全磁盘访问权限".to_string())
        }
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .args(["/C", "start", "", "ms-settings:privacy-notifications"])
            .spawn()
            .map_err(|e| format!("无法打开 Windows 通知隐私设置: {e}"))?;
        Ok("已打开 Windows「隐私和安全性 → 通知」设置".to_string())
    }
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    {
        Ok("Linux 桌面通过会话 D-Bus 自动监听通知，无需额外隐私授权".to_string())
    }
}

fn platform_name() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else {
        "linux"
    }
}

fn backend_name() -> &'static str {
    if cfg!(target_os = "macos") {
        "macOS Notification Center (db2)"
    } else if cfg!(target_os = "windows") {
        "Windows Action Center (wpndatabase)"
    } else {
        "Linux Freedesktop D-Bus (org.freedesktop.Notifications)"
    }
}

fn can_open_settings() -> bool {
    cfg!(any(target_os = "macos", target_os = "windows"))
}

#[cfg(target_os = "macos")]
fn locate_macos_nc_db() -> Option<PathBuf> {
    // 1. macOS 15 Sequoia+ Group Container location
    if let Some(home) = dirs::home_dir() {
        let sequoia = home
            .join("Library")
            .join("Group Containers")
            .join("group.com.apple.usernoted")
            .join("db2")
            .join("db");
        if sequoia.exists() {
            return Some(sequoia);
        }
    }

    // 2. macOS 10.15–14 Sonoma DARWIN_USER_DIR location
    if let Ok(out) = std::process::Command::new("/usr/bin/getconf")
        .arg("DARWIN_USER_DIR")
        .output()
    {
        if out.status.success() {
            let dir = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !dir.is_empty() {
                let sonoma = PathBuf::from(dir)
                    .join("com.apple.notificationcenter")
                    .join("db2")
                    .join("db");
                if sonoma.exists() {
                    return Some(sonoma);
                }
            }
        }
    }

    // 3. Fallback relative to $TMPDIR (../0/com.apple.notificationcenter/db2/db)
    if let Ok(tmp) = std::env::var("TMPDIR") {
        let candidate = PathBuf::from(tmp)
            .parent()
            .map(|p| p.join("0").join("com.apple.notificationcenter").join("db2").join("db"));
        if let Some(c) = candidate {
            if c.exists() {
                return Some(c);
            }
        }
    }

    None
}

#[cfg(target_os = "windows")]
fn locate_windows_wpn_db() -> Option<PathBuf> {
    let local = dirs::data_local_dir()?;
    let db = local
        .join("Microsoft")
        .join("Windows")
        .join("Notifications")
        .join("wpndatabase.db");
    if db.exists() {
        Some(db)
    } else {
        None
    }
}

#[cfg(target_os = "windows")]
fn derive_windows_activate_target(primary_id: &str, display: &str) -> Option<String> {
    if is_safe_activate_target(display) {
        Some(display.to_string())
    } else if is_safe_activate_target(primary_id) {
        Some(primary_id.to_string())
    } else {
        None
    }
}

/// Decodes macOS Notification Center `record.data` binary plist into a structured RawOsNotification.
#[allow(dead_code)]
pub fn parse_macos_nc_plist(data: &[u8], fallback_bundle_id: &str) -> Option<RawOsNotification> {
    let val = plist::Value::from_reader(Cursor::new(data)).ok()?;
    let dict = val.as_dictionary()?;
    let req = dict.get("req").and_then(|v| v.as_dictionary());

    let title = req
        .and_then(|r| r.get("titl"))
        .and_then(|v| v.as_string())
        .unwrap_or("")
        .trim()
        .to_string();
    let subtitle = req
        .and_then(|r| r.get("subt"))
        .and_then(|v| v.as_string())
        .unwrap_or("")
        .trim()
        .to_string();
    let body_raw = req
        .and_then(|r| r.get("body"))
        .and_then(|v| v.as_string())
        .unwrap_or("")
        .trim()
        .to_string();

    if title.is_empty() && subtitle.is_empty() && body_raw.is_empty() {
        return None;
    }

    let body = match (subtitle.is_empty(), body_raw.is_empty()) {
        (false, false) => format!("{subtitle} · {body_raw}"),
        (false, true) => subtitle,
        (true, false) => body_raw,
        (true, true) => String::new(),
    };

    let bundle_id = dict
        .get("app")
        .and_then(|v| v.as_string())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(fallback_bundle_id)
        .trim()
        .to_string();
    let display = humanize_app_identifier(&bundle_id);
    let activate_target = if is_safe_activate_target(&bundle_id) {
        Some(bundle_id.clone())
    } else if is_safe_activate_target(&display) {
        Some(display.clone())
    } else {
        None
    };

    Some(RawOsNotification {
        source_app_id: bundle_id,
        source_app_name: display,
        title,
        body,
        activate_target,
    })
}

/// Parses a Windows Toast XML payload (`<toast><visual><binding><text>...</text></binding></visual></toast>`)
/// into `(title, body)`.
#[allow(dead_code)]
pub fn parse_windows_toast_xml(xml: &str) -> Option<(String, String)> {
    let re = Regex::new(r"(?is)<text\b[^>]*>(.*?)</text>").ok()?;
    let mut texts = Vec::new();
    for cap in re.captures_iter(xml) {
        let raw = cap.get(1).map(|m| m.as_str()).unwrap_or("");
        let clean = unescape_xml_entities(raw).trim().to_string();
        if !clean.is_empty() {
            texts.push(clean);
        }
    }
    if texts.is_empty() {
        return None;
    }
    let title = texts[0].clone();
    let body = if texts.len() > 1 {
        texts[1..].join(" · ")
    } else {
        String::new()
    };
    Some((title, body))
}

#[allow(dead_code)]
fn unescape_xml_entities(raw: &str) -> String {
    raw.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&#39;", "'")
}

/// Streaming parser for `dbus-monitor --session "type='method_call',interface='org.freedesktop.Notifications',member='Notify'"`.
#[allow(dead_code)]
pub struct DbusNotifyParser {
    in_notify: bool,
    strings: Vec<String>,
}

impl DbusNotifyParser {
    pub fn new() -> Self {
        Self {
            in_notify: false,
            strings: Vec::new(),
        }
    }

    pub fn feed_line(&mut self, line: &str) -> Option<RawOsNotification> {
        let trimmed = line.trim();
        if trimmed.starts_with("method call ") && trimmed.contains("member=Notify") {
            self.in_notify = true;
            self.strings.clear();
            return None;
        }
        if !self.in_notify {
            return None;
        }
        if let Some(rest) = trimmed.strip_prefix("string \"") {
            let unquoted = rest.strip_suffix('"').unwrap_or(rest).replace("\\\"", "\"");
            self.strings.push(unquoted);
            // Notify signature: (app_name[0], replaces_id:uint32, app_icon[1], summary[2], body[3], ...)
            if self.strings.len() >= 4 {
                let app_name = self.strings[0].clone();
                let title = self.strings[2].clone();
                let body = self.strings[3].clone();
                self.in_notify = false;
                self.strings.clear();
                let display = humanize_app_identifier(&app_name);
                return Some(RawOsNotification {
                    source_app_id: app_name.clone(),
                    source_app_name: display.clone(),
                    title,
                    body,
                    activate_target: is_safe_activate_target(&display).then_some(display),
                });
            }
        } else if trimmed.starts_with("method ") || trimmed.starts_with("signal ") {
            self.in_notify = false;
            self.strings.clear();
        }
        None
    }
}

pub fn humanize_app_identifier(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "系统通知".to_string();
    }
    let lower = trimmed.to_lowercase();
    match lower.as_str() {
        s if s.contains("termexo") => "Termexo".to_string(),
        s if s.contains("antigravity") => "Antigravity".to_string(),
        s if s.contains("slack") => "Slack".to_string(),
        s if s.contains("xinwechat") || s.contains("wechat") => "微信".to_string(),
        s if s.contains("lark") || s.contains("feishu") => "飞书".to_string(),
        s if s.contains("dingtalk") => "钉钉".to_string(),
        s if s.contains("vscode") => "VS Code".to_string(),
        s if s.contains("230313mzl4w4u92") || s.contains("cursor") => "Cursor".to_string(),
        s if s.contains("terminal") => "Terminal".to_string(),
        s if s.contains("iterm") => "iTerm2".to_string(),
        s if s.contains("apple.mail") => "邮件".to_string(),
        s if s.contains("apple.mobilesms") => "信息".to_string(),
        s if s.contains("apple.ical") => "日历".to_string(),
        s if s.contains("chrome") => "Chrome".to_string(),
        s if s.contains("discord") => "Discord".to_string(),
        s if s.contains("telegram") => "Telegram".to_string(),
        _ => {
            // Strip Windows Store suffix `_8wekyb3d8bbwe!App` or `.exe` path
            let without_bang = trimmed.split('!').next().unwrap_or(trimmed);
            let without_hash = without_bang.split('_').next().unwrap_or(without_bang);
            let file_part = without_hash
                .rsplit(['\\', '/'])
                .next()
                .unwrap_or(without_hash)
                .trim_end_matches(".exe");
            let segment = file_part.rsplit('.').next().unwrap_or(file_part);
            if segment.eq_ignore_ascii_case("app") || segment.is_empty() {
                file_part.to_string()
            } else {
                segment.to_string()
            }
        }
    }
}

pub fn is_yuliang_self_app(app_id: &str, app_name: &str) -> bool {
    let id_l = app_id.to_lowercase();
    let name_l = app_name.to_lowercase();
    id_l.contains("com.yuliang.app")
        || id_l == "yuliang"
        || name_l == "yuliang"
        || name_l.contains("余粮")
}

pub fn evaluate_filter_reason(
    config: &OsNotificationProxyConfig,
    app_id: &str,
    app_name: &str,
    title: &str,
    body: &str,
) -> Option<String> {
    let matches_entry = |entry: &str| {
        let e = entry.trim().to_lowercase();
        if e.is_empty() {
            return false;
        }
        let id_l = app_id.to_lowercase();
        let name_l = app_name.to_lowercase();
        id_l == e || name_l == e || id_l.contains(&e) || name_l.contains(&e)
    };

    if config.filter_mode == "only_allowed" {
        if !config.allowed_apps.iter().any(|a| matches_entry(a)) {
            return Some(format!("应用「{app_name}」不在仅代理白名单中"));
        }
    } else if config.blocked_apps.iter().any(|b| matches_entry(b)) {
        return Some(format!("应用「{app_name}」已在屏蔽名单中"));
    }

    let combined = format!("{title} {body}").to_lowercase();
    for kw in &config.keyword_exclude {
        let k = kw.trim().to_lowercase();
        if !k.is_empty() && combined.contains(&k) {
            return Some(format!("命中隐私排除关键词「{kw}」"));
        }
    }

    None
}

fn infer_mood_and_action(title: &str, body: &str) -> (PetMood, String) {
    let combined = format!("{title} {body}").to_lowercase();
    if combined.contains("error")
        || combined.contains("failed")
        || combined.contains("429")
        || combined.contains("失败")
        || combined.contains("异常")
        || combined.contains("报错")
        || combined.contains("警报")
    {
        (PetMood::Alert, "shield_alert".to_string())
    } else if combined.contains("completed")
        || combined.contains("finished")
        || combined.contains("success")
        || combined.contains("完成")
        || combined.contains("成功")
        || combined.contains("已重置")
    {
        (PetMood::Celebrate, "happy_spin".to_string())
    } else if combined.contains("approval")
        || combined.contains("confirm")
        || combined.contains("waiting")
        || combined.contains("确认")
        || combined.contains("审批")
        || combined.contains("提醒")
    {
        (PetMood::Sleepy, "wave".to_string())
    } else {
        (PetMood::Happy, "wave".to_string())
    }
}

fn is_safe_activate_target(name: &str) -> bool {
    if name.is_empty() || name.len() > 80 || name.contains("..") {
        return false;
    }
    name.chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '.' | '-' | '_' | '+'))
}

fn sanitize_text(raw: &str, max_chars: usize) -> String {
    let clean: String = raw
        .chars()
        .filter(|c| !c.is_control() || *c == ' ')
        .collect();
    let trimmed = clean.trim();
    if trimmed.chars().count() <= max_chars {
        trimmed.to_string()
    } else {
        format!("{}…", trimmed.chars().take(max_chars).collect::<String>())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_macos_binary_plist_notification() {
        let mut req = plist::Dictionary::new();
        req.insert("titl".to_string(), plist::Value::String("构建完成".to_string()));
        req.insert("subt".to_string(), plist::Value::String("yuliang".to_string()));
        req.insert(
            "body".to_string(),
            plist::Value::String("4 平台安装包已上传".to_string()),
        );
        let mut root = plist::Dictionary::new();
        root.insert("app".to_string(), plist::Value::String("com.termexo.app".to_string()));
        root.insert("req".to_string(), plist::Value::Dictionary(req));

        let mut buf = Vec::new();
        plist::Value::Dictionary(root)
            .to_writer_binary(&mut buf)
            .unwrap();

        let parsed = parse_macos_nc_plist(&buf, "").unwrap();
        assert_eq!(parsed.source_app_id, "com.termexo.app");
        assert_eq!(parsed.source_app_name, "Termexo");
        assert_eq!(parsed.title, "构建完成");
        assert_eq!(parsed.body, "yuliang · 4 平台安装包已上传");
    }

    #[test]
    fn parses_windows_toast_xml_with_entities() {
        let xml = r#"<toast><visual><binding template="ToastGeneric"><text>Slack &amp; CI</text><text>Build &lt;main&gt; succeeded &quot;ok&quot;</text></binding></visual></toast>"#;
        let (title, body) = parse_windows_toast_xml(xml).unwrap();
        assert_eq!(title, "Slack & CI");
        assert_eq!(body, r#"Build <main> succeeded "ok""#);
    }

    #[test]
    fn parses_linux_dbus_notify_stream() {
        let mut parser = DbusNotifyParser::new();
        let sample = [
            "method call time=1710000.123 sender=:1.42 -> destination=org.freedesktop.Notifications serial=9 path=/org/freedesktop/Notifications; interface=org.freedesktop.Notifications; member=Notify",
            "   string \"Cursor\"",
            "   uint32 0",
            "   string \"cursor\"",
            "   string \"Agent Task Done\"",
            "   string \"All tests passed\"",
        ];
        let mut got = None;
        for line in sample {
            if let Some(n) = parser.feed_line(line) {
                got = Some(n);
            }
        }
        let n = got.unwrap();
        assert_eq!(n.source_app_name, "Cursor");
        assert_eq!(n.title, "Agent Task Done");
        assert_eq!(n.body, "All tests passed");
    }

    #[test]
    fn filters_self_loop_blocked_apps_and_privacy_keywords() {
        assert!(is_yuliang_self_app("com.yuliang.app", "YuLiang"));
        assert!(!is_yuliang_self_app("com.termexo.app", "Termexo"));

        let mut cfg = OsNotificationProxyConfig::default();
        cfg.blocked_apps.push("Calendar".to_string());
        cfg.keyword_exclude.push("验证码".to_string());

        assert!(evaluate_filter_reason(&cfg, "com.apple.iCal", "Calendar", "会议", "10分钟后").is_some());
        assert!(evaluate_filter_reason(&cfg, "com.apple.MobileSMS", "信息", "短信", "您的验证码是 123456").is_some());
        assert!(evaluate_filter_reason(&cfg, "com.termexo.app", "Termexo", "任务完成", "补丁已应用").is_none());

        cfg.filter_mode = "only_allowed".to_string();
        cfg.allowed_apps = vec!["Termexo".to_string()];
        assert!(evaluate_filter_reason(&cfg, "com.termexo.app", "Termexo", "完成", "ok").is_none());
        assert!(evaluate_filter_reason(&cfg, "com.slack.Slack", "Slack", "hi", "msg").is_some());
    }
}
