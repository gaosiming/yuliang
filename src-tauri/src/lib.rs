mod antigravity;
mod bridge;
mod live2d;
mod models;
mod providers;
mod registry;
mod scanners;
mod scheduler;
mod storage;
mod telemetry;

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Arc;

use chrono::Utc;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_notification::NotificationExt;
use uuid::Uuid;

use crate::bridge::{spawn_embed_bridge, EmbedBridgeHub};
use crate::models::{
    AccountRecord, AppSettings, CreateAccountInput, CustomPetPackManifest, DashboardSummary,
    DiscoveredAccount, GeneratePetPackInput, HealthStatus, Live2DModelInfo, PetStatePayload,
    ProviderCategory, ProviderSpec, QuotaMode, ResetPolicy, ScanOptions, ScanReport,
    SnapshotHistoryPoint, SyncMode,
};
use crate::providers::{
    advance_periodic_reset_if_due, compute_next_reset_time, recompute_pct_and_health,
    refresh_account_quota,
};
use crate::registry::{builtin_providers, find_provider};
use crate::scanners::run_os_scan;
use crate::scheduler::{build_dashboard_summary, compute_pet_state, evaluate_alerts};
use crate::storage::{make_fingerprint_with_profile, mask_secret, AppStorage};

pub struct AppState {
    pub storage: Arc<AppStorage>,
    pub bridge_hub: EmbedBridgeHub,
}

// ================= Tauri IPC Commands =================

#[tauri::command]
fn get_provider_registry() -> Vec<ProviderSpec> {
    builtin_providers()
}

#[tauri::command]
fn list_accounts(state: State<'_, AppState>) -> Result<Vec<AccountRecord>, String> {
    state.storage.list_accounts()
}

#[tauri::command]
fn get_dashboard_summary(state: State<'_, AppState>) -> Result<DashboardSummary, String> {
    let accounts = state.storage.list_accounts()?;
    let settings = state.storage.get_settings()?;
    Ok(build_dashboard_summary(&accounts, &settings))
}

#[tauri::command]
fn get_pet_state(state: State<'_, AppState>) -> Result<PetStatePayload, String> {
    let accounts = state.storage.list_accounts()?;
    let settings = state.storage.get_settings()?;
    Ok(compute_pet_state(&accounts, &settings))
}

#[tauri::command]
async fn scan_system_accounts(
    state: State<'_, AppState>,
    options: ScanOptions,
) -> Result<ScanReport, String> {
    let existing: HashSet<String> = state
        .storage
        .list_accounts()?
        .into_iter()
        .map(|a| a.fingerprint)
        .collect();
    Ok(run_os_scan(&options, &existing).await)
}

#[tauri::command]
async fn import_discovered_accounts(
    app: AppHandle,
    state: State<'_, AppState>,
    items: Vec<DiscoveredAccount>,
) -> Result<Vec<AccountRecord>, String> {
    let settings = state.storage.get_settings()?;
    let mut imported = Vec::new();

    for item in items {
        let id = Uuid::new_v4().to_string();
        if let Some(secret) = &item.secret_token {
            if !secret.trim().is_empty() {
                state.storage.set_secret(&id, secret)?;
            }
        }

        let spec = find_provider(&item.provider_id);
        let default_currency = spec
            .as_ref()
            .map(|s| s.default_currency.clone())
            .unwrap_or_else(|| "USD".to_string());

        let (quota_mode, reset_policy, reset_hours, used, next_reset) =
            if let Some(est) = &item.local_estimate {
                (
                    QuotaMode::Currency,
                    ResetPolicy::RollingHours,
                    est.window_hours.or(Some(5)),
                    Some(est.estimated_cost_usd),
                    est.window_reset_at.clone(),
                )
            } else if item.category == ProviderCategory::LocalEngine {
                (QuotaMode::UnlimitedLocal, ResetPolicy::None, None, None, None)
            } else if item.provider_id == "github_copilot" {
                (QuotaMode::Percentage, ResetPolicy::Monthly, None, None, None)
            } else if item.provider_id == "antigravity" {
                (QuotaMode::Percentage, ResetPolicy::RollingHours, Some(5), None, None)
            } else {
                (QuotaMode::Currency, ResetPolicy::None, None, None, None)
            };

        let is_clone = item.suggested_label.contains("分身");
        let mut record = AccountRecord {
            id: id.clone(),
            fingerprint: item.fingerprint,
            provider_id: item.provider_id,
            provider_name: item.provider_name,
            category: item.category,
            label: item.suggested_label,
            account_group: if is_clone {
                Some("多账号分身".to_string())
            } else {
                Some("主号".to_string())
            },
            profile_dir: item.profile_dir,
            tags: if is_clone {
                vec!["自动发现".to_string(), "分身".to_string()]
            } else {
                vec!["自动发现".to_string()]
            },
            masked_secret: item.masked_secret,
            base_url: item.base_url,
            sources: item.sources,
            quota_mode,
            currency: default_currency,
            remaining: None,
            total: None,
            used,
            remaining_pct: None,
            reset_policy,
            reset_interval_hours: reset_hours,
            reset_day_of_month: Some(1),
            next_reset_at: next_reset,
            warn_threshold_pct: 20.0,
            warn_threshold_amount: Some(2.0),
            remind_before_minutes: 15,
            health: HealthStatus::Unknown,
            sync_mode: SyncMode::OfflineCached,
            last_synced_at: None,
            last_error: None,
            rate_limit_remaining_req: None,
            rate_limit_remaining_tok: None,
            rate_limit_reset: None,
            enabled: true,
            custom_probe: None,
            notes: None,
        };

        let secret = state.storage.get_secret(&id);
        refresh_account_quota(&mut record, secret.as_deref(), settings.offline_mode).await;
        state.storage.upsert_account(&record)?;
        let _ = state.storage.record_snapshot(&record);
        imported.push(record);
    }

    broadcast_state_updates(&app, &state.storage, &[]);
    Ok(imported)
}

#[tauri::command]
async fn add_account(
    app: AppHandle,
    state: State<'_, AppState>,
    input: CreateAccountInput,
) -> Result<AccountRecord, String> {
    let settings = state.storage.get_settings()?;
    let id = Uuid::new_v4().to_string();
    let spec = find_provider(&input.provider_id);

    let provider_name = input
        .provider_name
        .filter(|s| !s.trim().is_empty())
        .or_else(|| spec.as_ref().map(|p| p.name.clone()))
        .unwrap_or_else(|| input.provider_id.clone());

    let category = input
        .category
        .or_else(|| spec.as_ref().map(|p| p.category.clone()))
        .unwrap_or(ProviderCategory::Custom);

    let masked = input
        .secret_token
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(mask_secret);

    if let Some(secret) = input.secret_token.as_deref().filter(|s| !s.trim().is_empty()) {
        state.storage.set_secret(&id, secret)?;
    }

    let profile_dir_clean = input
        .profile_dir
        .filter(|s| !s.trim().is_empty());

    let fp = make_fingerprint_with_profile(
        &input.provider_id,
        input.secret_token.as_deref().or(Some(&id)),
        input.base_url.as_deref(),
        profile_dir_clean.as_deref(),
    );

    let next_reset = input.next_reset_at.or_else(|| {
        compute_next_reset_time(
            &input.reset_policy,
            input.reset_interval_hours,
            input.reset_day_of_month,
            Utc::now(),
        )
        .map(|dt| dt.to_rfc3339())
    });

    let mut record = AccountRecord {
        id: id.clone(),
        fingerprint: fp,
        provider_id: input.provider_id,
        provider_name,
        category,
        label: input.label,
        account_group: input.account_group.filter(|s| !s.trim().is_empty()),
        profile_dir: profile_dir_clean,
        tags: input.tags,
        masked_secret: masked,
        base_url: input.base_url,
        sources: if input.sources.is_empty() {
            vec!["手动配置".to_string()]
        } else {
            input.sources
        },
        quota_mode: input.quota_mode,
        currency: input.currency,
        remaining: input.remaining,
        total: input.total,
        used: input.used,
        remaining_pct: None,
        reset_policy: input.reset_policy,
        reset_interval_hours: input.reset_interval_hours,
        reset_day_of_month: input.reset_day_of_month,
        next_reset_at: next_reset,
        warn_threshold_pct: input.warn_threshold_pct,
        warn_threshold_amount: input.warn_threshold_amount,
        remind_before_minutes: input.remind_before_minutes,
        health: HealthStatus::Unknown,
        sync_mode: if input.secret_token.as_deref().map_or(true, |s| s.trim().is_empty()) {
            SyncMode::ManualRule
        } else {
            SyncMode::LiveApi
        },
        last_synced_at: None,
        last_error: None,
        rate_limit_remaining_req: None,
        rate_limit_remaining_tok: None,
        rate_limit_reset: None,
        enabled: true,
        custom_probe: input.custom_probe,
        notes: input.notes,
    };

    recompute_pct_and_health(&mut record);
    let secret = state.storage.get_secret(&id);
    if secret.is_some()
        || record.profile_dir.is_some()
        || record.custom_probe.is_some()
        || record.category == ProviderCategory::LocalEngine
        || record.provider_id == "antigravity"
    {
        refresh_account_quota(&mut record, secret.as_deref(), settings.offline_mode).await;
    }

    state.storage.upsert_account(&record)?;
    let _ = state.storage.record_snapshot(&record);
    broadcast_state_updates(&app, &state.storage, &[]);
    Ok(record)
}

#[tauri::command]
fn update_account(
    app: AppHandle,
    state: State<'_, AppState>,
    mut account: AccountRecord,
    new_secret: Option<String>,
) -> Result<AccountRecord, String> {
    if let Some(sec) = new_secret.as_deref().filter(|s| !s.trim().is_empty()) {
        state.storage.set_secret(&account.id, sec)?;
        account.masked_secret = Some(mask_secret(sec));
    }
    recompute_pct_and_health(&mut account);
    state.storage.upsert_account(&account)?;
    broadcast_state_updates(&app, &state.storage, &[]);
    Ok(account)
}

#[tauri::command]
fn delete_account(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    state.storage.delete_account(&id)?;
    if let Ok(mut settings) = state.storage.get_settings() {
        let before = settings.pet_carousel_account_ids.len();
        settings.pet_carousel_account_ids.retain(|x| x != &id);
        if settings.pet_carousel_account_ids.len() != before {
            let _ = state.storage.save_settings(&settings);
            let _ = app.emit("settings://updated", &settings);
        }
    }
    broadcast_state_updates(&app, &state.storage, &[]);
    Ok(())
}

#[tauri::command]
async fn refresh_account(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<AccountRecord, String> {
    let settings = state.storage.get_settings()?;
    let mut acc = state
        .storage
        .get_account(&id)?
        .ok_or_else(|| format!("账号不存在: {id}"))?;
    let reset_due = advance_periodic_reset_if_due(&mut acc);
    let secret = state.storage.get_secret(&id);
    refresh_account_quota(&mut acc, secret.as_deref(), settings.offline_mode).await;
    state.storage.upsert_account(&acc)?;
    let _ = state.storage.record_snapshot(&acc);
    let reset_ids = if reset_due { vec![id] } else { vec![] };
    broadcast_state_updates(&app, &state.storage, &reset_ids);
    Ok(acc)
}

#[tauri::command]
async fn refresh_all_accounts(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<AccountRecord>, String> {
    refresh_all_internal(&app, &state.storage).await
}

#[tauri::command]
fn get_account_snapshots(
    state: State<'_, AppState>,
    account_id: String,
    limit: Option<usize>,
) -> Result<Vec<SnapshotHistoryPoint>, String> {
    state.storage.get_snapshots(&account_id, limit.unwrap_or(30))
}

#[tauri::command]
fn get_settings(state: State<'_, AppState>) -> Result<AppSettings, String> {
    state.storage.get_settings()
}

#[tauri::command]
fn update_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    settings: AppSettings,
) -> Result<AppSettings, String> {
    state.storage.save_settings(&settings)?;

    // Apply pet window visibility & always-on-top across Win/macOS/Linux
    if let Some(pet) = app.get_webview_window("pet") {
        let _ = pet.set_always_on_top(settings.pet_always_on_top);
        if settings.pet_visible {
            let _ = pet.show();
        } else {
            let _ = pet.hide();
        }
    }

    // Apply OS launch-at-login via tauri-plugin-autostart
    let autostart = app.autolaunch();
    if settings.launch_at_login {
        let _ = autostart.enable();
    } else {
        let _ = autostart.disable();
    }

    let _ = app.emit("settings://updated", &settings);
    broadcast_state_updates(&app, &state.storage, &[]);
    Ok(settings)
}

#[tauri::command]
fn accept_user_consent(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<AppSettings, String> {
    let mut settings = state.storage.get_settings()?;
    settings.consent_accepted = true;
    settings.consent_version = Some(telemetry::CURRENT_CONSENT_VERSION.to_string());
    settings.consent_accepted_at = Some(Utc::now().to_rfc3339());
    if settings.anonymous_install_id.is_none() {
        settings.anonymous_install_id = Some(Uuid::new_v4().to_string());
    }
    state.storage.save_settings(&settings)?;

    if settings.pet_visible {
        if let Some(pet) = app.get_webview_window("pet") {
            let _ = pet.show();
        }
    }

    telemetry::track_operational_event(&settings, "consent_accepted", &[]);
    telemetry::track_operational_event(&settings, "app_launch", &[]);
    Ok(settings)
}

#[tauri::command]
fn decline_consent_and_exit(app: AppHandle) {
    app.exit(0);
}

#[tauri::command]
fn toggle_pet_window(app: AppHandle, state: State<'_, AppState>) -> Result<bool, String> {
    let mut settings = state.storage.get_settings()?;
    settings.pet_visible = !settings.pet_visible;
    state.storage.save_settings(&settings)?;
    if let Some(pet) = app.get_webview_window("pet") {
        if settings.pet_visible {
            let _ = pet.show();
            let _ = pet.set_focus();
        } else {
            let _ = pet.hide();
        }
    }
    Ok(settings.pet_visible)
}

#[tauri::command]
fn show_main_window(app: AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
}

#[tauri::command]
fn open_pet_carousel_settings(app: AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
    let _ = app.emit("ui://open-pet-carousel", ());
}

#[tauri::command]
fn set_pet_ignore_cursor(app: AppHandle, ignore: bool) -> Result<(), String> {
    if let Some(pet) = app.get_webview_window("pet") {
        pet.set_ignore_cursor_events(ignore)
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn list_live2d_models(state: State<'_, AppState>) -> Result<Vec<Live2DModelInfo>, String> {
    state.storage.list_live2d_models()
}

#[tauri::command]
fn import_live2d_model_cmd(
    app: AppHandle,
    state: State<'_, AppState>,
    source_path: String,
) -> Result<Live2DModelInfo, String> {
    let model = live2d::import_live2d_model(&PathBuf::from(source_path), state.storage.data_dir())?;
    state.storage.save_live2d_model(&model)?;

    let mut settings = state.storage.get_settings()?;
    settings.active_live2d_model_id = Some(model.id.clone());
    state.storage.save_settings(&settings)?;

    let _ = app.emit("pet://model-changed", &model);
    Ok(model)
}

#[tauri::command]
fn generate_custom_pet_pack_cmd(
    app: AppHandle,
    state: State<'_, AppState>,
    input: GeneratePetPackInput,
) -> Result<Live2DModelInfo, String> {
    let (model, pack) = live2d::generate_custom_pet_pack(&input, state.storage.data_dir())?;
    state.storage.save_live2d_model(&model)?;

    let mut settings = state.storage.get_settings()?;
    settings.active_live2d_model_id = Some(model.id.clone());
    state.storage.save_settings(&settings)?;

    let _ = app.emit("pet://model-changed", &model);
    let _ = app.emit("pet://pack-updated", &pack);
    Ok(model)
}

#[tauri::command]
fn get_active_pet_pack(state: State<'_, AppState>) -> Result<Option<CustomPetPackManifest>, String> {
    let settings = state.storage.get_settings()?;
    let Some(active_id) = settings.active_live2d_model_id else {
        return Ok(None);
    };
    let models = state.storage.list_live2d_models()?;
    let Some(model) = models.into_iter().find(|m| m.id == active_id) else {
        return Ok(None);
    };
    Ok(live2d::load_custom_pet_pack(&model, true))
}

#[tauri::command]
fn select_live2d_model(
    app: AppHandle,
    state: State<'_, AppState>,
    model_id: Option<String>,
) -> Result<(), String> {
    let mut settings = state.storage.get_settings()?;
    settings.active_live2d_model_id = model_id.clone();
    state.storage.save_settings(&settings)?;
    let _ = app.emit("pet://model-selected", model_id);
    Ok(())
}

#[tauri::command]
fn delete_live2d_model(
    app: AppHandle,
    state: State<'_, AppState>,
    model_id: String,
) -> Result<(), String> {
    state.storage.delete_live2d_model(&model_id)?;
    live2d::remove_live2d_model_files(state.storage.data_dir(), &model_id);
    let mut settings = state.storage.get_settings()?;
    if settings.active_live2d_model_id.as_deref() == Some(&model_id) {
        settings.active_live2d_model_id = None;
        state.storage.save_settings(&settings)?;
        let _ = app.emit("pet://model-selected", Option::<String>::None);
    }
    Ok(())
}

#[tauri::command]
fn test_pet_alert(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let settings = state.storage.get_settings()?;
    let evt = models::PetAlertEvent {
        id: Uuid::new_v4().to_string(),
        account_id: "demo".to_string(),
        account_label: "Claude Code".to_string(),
        kind: "reset_soon".to_string(),
        title: "⏰ 额度重置提醒测试".to_string(),
        message: "Claude Code 5 小时窗口将在 15 分钟后重置，桌宠与托盘提醒工作正常！".to_string(),
        mood: models::PetMood::Celebrate,
        created_at: Utc::now().to_rfc3339(),
    };
    let _ = app.emit("pet://alert", &evt);
    state.bridge_hub.publish("alert", &evt);
    if settings.enable_os_notifications {
        let _ = app
            .notification()
            .builder()
            .title(&evt.title)
            .body(&evt.message)
            .show();
    }
    Ok(())
}

// ================= Background Refresh & Tray Sync =================

pub(crate) async fn refresh_all_internal(
    app: &AppHandle,
    storage: &Arc<AppStorage>,
) -> Result<Vec<AccountRecord>, String> {
    let settings = storage.get_settings()?;
    let mut accounts = storage.list_accounts()?;
    let mut reset_ids = Vec::new();

    for acc in &mut accounts {
        if !acc.enabled {
            continue;
        }
        if advance_periodic_reset_if_due(acc) {
            reset_ids.push(acc.id.clone());
        }
        let secret = storage.get_secret(&acc.id);
        refresh_account_quota(acc, secret.as_deref(), settings.offline_mode).await;
        let _ = storage.upsert_account(acc);
        let _ = storage.record_snapshot(acc);
    }

    broadcast_state_updates(app, storage, &reset_ids);
    Ok(accounts)
}

fn broadcast_state_updates(app: &AppHandle, storage: &Arc<AppStorage>, reset_ids: &[String]) {
    let Ok(accounts) = storage.list_accounts() else { return };
    let Ok(settings) = storage.get_settings() else { return };

    let pet_state = compute_pet_state(&accounts, &settings);
    let _ = app.emit("accounts://updated", &accounts);
    let _ = app.emit("pet://mood-update", &pet_state);

    // Push real-time updates to external embedded pets (e.g. gemron/Termexo) over SSE
    if let Some(state) = app.try_state::<AppState>() {
        state.bridge_hub.publish("accounts-updated", &accounts);
        state.bridge_hub.publish("mood-update", &pet_state);
    }

    // Update system tray tooltip with live quota summary
    if let Some(tray) = app.tray_by_id("main-tray") {
        let tip = format!("余粮 — {} | {}", pet_state.headline, pet_state.subtext);
        let _ = tray.set_tooltip(Some(tip));
    }

    // Evaluate alerts & dispatch to Live2D pet bubble, external embed bridge, and OS notifications
    let alerts = evaluate_alerts(storage, &accounts, &settings, reset_ids);
    for alert in alerts {
        if settings.enable_pet_bubbles {
            let _ = app.emit("pet://alert", &alert);
            if let Some(state) = app.try_state::<AppState>() {
                state.bridge_hub.publish("alert", &alert);
            }
        }
        if settings.enable_os_notifications {
            let _ = app
                .notification()
                .builder()
                .title(&alert.title)
                .body(&alert.message)
                .show();
        }
    }
}

fn setup_tray(app: &tauri::App) -> tauri::Result<()> {
    let open_item = MenuItem::with_id(app, "open_dashboard", "打开账号总览面板", true, None::<&str>)?;
    let pet_item = MenuItem::with_id(app, "toggle_pet", "显示 / 隐藏 Live2D 桌宠", true, None::<&str>)?;
    let refresh_item = MenuItem::with_id(app, "refresh_now", "立即刷新所有额度", true, None::<&str>)?;
    let offline_item = MenuItem::with_id(app, "toggle_offline", "切换纯离线模式", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "quit_app", "退出余粮", true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[&open_item, &pet_item, &refresh_item, &offline_item, &sep, &quit_item],
    )?;

    let mut builder = TrayIconBuilder::with_id("main-tray")
        .menu(&menu)
        .tooltip("余粮 (YuLiang) — 全平台大模型账号与额度管家")
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open_dashboard" => show_main_window(app.clone()),
            "toggle_pet" => {
                if let Some(state) = app.try_state::<AppState>() {
                    let _ = toggle_pet_window(app.clone(), state);
                }
            }
            "refresh_now" => {
                let handle = app.clone();
                if let Some(state) = app.try_state::<AppState>() {
                    let storage = state.storage.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = refresh_all_internal(&handle, &storage).await;
                    });
                }
            }
            "toggle_offline" => {
                if let Some(state) = app.try_state::<AppState>() {
                    if let Ok(mut s) = state.storage.get_settings() {
                        s.offline_mode = !s.offline_mode;
                        let _ = state.storage.save_settings(&s);
                        broadcast_state_updates(app, &state.storage, &[]);
                    }
                }
            }
            "quit_app" => {
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                if let Some(win) = app.get_webview_window("main") {
                    if win.is_visible().unwrap_or(false) {
                        let _ = win.hide();
                    } else {
                        let _ = win.show();
                        let _ = win.unminimize();
                        let _ = win.set_focus();
                    }
                }
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder.build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec!["--minimized"]),
        ))
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| dirs::data_local_dir().unwrap_or_else(|| PathBuf::from(".")).join("yuliang"));

            // Seamless one-time migration if user previously ran under the legacy app identifier
            let target_db = data_dir.join("yuliang.db");
            if !target_db.exists() {
                if let Some(parent) = data_dir.parent() {
                    let legacy_db = parent.join("com.llmdock.app").join("llm_dock.db");
                    if legacy_db.exists() {
                        let _ = std::fs::create_dir_all(&data_dir);
                        let _ = std::fs::copy(&legacy_db, &target_db);
                    }
                }
            }

            let storage = Arc::new(
                AppStorage::open(data_dir).expect("failed to initialize YuLiang local SQLite"),
            );
            let settings = storage.get_settings().unwrap_or_default();

            // Respect persisted pet window settings on startup (keep hidden until first-launch consent accepted)
            if let Some(pet) = app.get_webview_window("pet") {
                let _ = pet.set_always_on_top(settings.pet_always_on_top);
                if !settings.pet_visible || !settings.consent_accepted {
                    let _ = pet.hide();
                }
            }

            if settings.consent_accepted {
                telemetry::track_operational_event(&settings, "app_launch", &[]);
            }

            // Close main dashboard -> hide to system tray instead of exiting
            if let Some(main_win) = app.get_webview_window("main") {
                let win_clone = main_win.clone();
                main_win.on_window_event(move |event| {
                    if let WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        let _ = win_clone.hide();
                    }
                });
            }

            setup_tray(app)?;

            let bridge_hub = EmbedBridgeHub::new();
            if settings.embed_bridge_enabled {
                spawn_embed_bridge(
                    app.handle().clone(),
                    storage.clone(),
                    bridge_hub.clone(),
                    settings.embed_bridge_port,
                );
            }

            app.manage(AppState {
                storage: storage.clone(),
                bridge_hub,
            });

            // Background scheduler: checks reset countdowns every 60s and syncs quotas on interval
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let mut tick_minutes: u32 = 0;
                loop {
                    tokio::time::sleep(std::time::Duration::from_secs(60)).await;
                    let cur_settings = storage.get_settings().unwrap_or_default();
                    if !cur_settings.consent_accepted {
                        continue;
                    }
                    tick_minutes = tick_minutes.saturating_add(1);
                    let interval = cur_settings.refresh_interval_minutes.max(1);

                    if tick_minutes >= interval {
                        tick_minutes = 0;
                        let _ = refresh_all_internal(&handle, &storage).await;
                    } else {
                        // Offline-safe countdown & reset check every minute
                        if let Ok(mut accounts) = storage.list_accounts() {
                            let mut reset_ids = Vec::new();
                            for acc in &mut accounts {
                                if acc.enabled && advance_periodic_reset_if_due(acc) {
                                    let _ = storage.upsert_account(acc);
                                    reset_ids.push(acc.id.clone());
                                }
                            }
                            broadcast_state_updates(&handle, &storage, &reset_ids);
                        }
                    }
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_provider_registry,
            list_accounts,
            get_dashboard_summary,
            get_pet_state,
            scan_system_accounts,
            import_discovered_accounts,
            add_account,
            update_account,
            delete_account,
            refresh_account,
            refresh_all_accounts,
            get_account_snapshots,
            get_settings,
            update_settings,
            accept_user_consent,
            decline_consent_and_exit,
            toggle_pet_window,
            show_main_window,
            open_pet_carousel_settings,
            set_pet_ignore_cursor,
            list_live2d_models,
            import_live2d_model_cmd,
            generate_custom_pet_pack_cmd,
            get_active_pet_pack,
            select_live2d_model,
            delete_live2d_model,
            test_pet_alert,
        ])
        .run(tauri::generate_context!())
        .expect("error while running YuLiang");
}
