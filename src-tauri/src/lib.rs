mod antigravity;
mod bridge;
mod broadcast;
mod event_capture;
mod i18n;
mod live2d;
mod models;
mod os_notification_proxy;
mod pet_dock;
mod providers;
mod registry;
mod scanners;
mod scheduler;
mod storage;
mod telemetry;

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;

use chrono::Utc;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_notification::NotificationExt;
use tokio::sync::Notify;
use uuid::Uuid;

use crate::bridge::{spawn_embed_bridge, EmbedBridgeHub};
use crate::broadcast::{
    execute_safe_next_action, generate_bridge_token, hash_bridge_token, normalize_allowed_apps,
    normalize_allowed_schemes, preview_bridge_token, sanitize_app_id, sanitize_reply_text,
    sanitize_single_line, write_local_trust_files, AuthorizedBridgeApp, BroadcastBroker,
    CreateBridgeAppInput, IssuedBridgeAppToken, LocalTrustInfo, PendingPairingRequest,
    PetBroadcastMessage, PetBroadcastResult, RespondBroadcastInput,
};
use crate::event_capture::{
    account_signal, build_watched_account_sources, CapturedEventLog, CapturedSignal,
    EventCaptureEngine, EventCaptureRule, WatchedAccountSource,
};
use crate::models::{
    AccountRecord, AppSettings, CreateAccountInput, CustomPetPackManifest, DashboardSummary,
    DiscoveredAccount, GeneratePetPackInput, HealthStatus, Live2DModelInfo, PetStatePayload,
    ProviderCategory, ProviderSpec, QuotaMode, ResetPolicy, ScanOptions, ScanReport,
    SnapshotHistoryPoint, SyncMode,
};
use crate::os_notification_proxy::{
    open_os_notification_permission_settings, spawn_os_notification_proxy_listener,
    OsNotificationProxyConfig, OsNotificationProxyEngine, OsNotificationProxyStatus,
    ProxiedOsNotification, RawOsNotification,
};
use crate::pet_dock::{PetDockController, PetDockState};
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
    pub broadcast_broker: BroadcastBroker,
    pub event_capture: EventCaptureEngine,
    pub os_notification_proxy: OsNotificationProxyEngine,
    pub pet_dock: PetDockController,
    pub pet_bubble_extra_height: Arc<AtomicUsize>,
    pub tray_carousel_index: Arc<AtomicUsize>,
    pub tray_carousel_paused: Arc<AtomicBool>,
    pub tray_carousel_notify: Arc<Notify>,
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
            quota_windows: Vec::new(),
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
        quota_windows: input.quota_windows,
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

fn base_pet_window_size(settings: &AppSettings) -> (f64, f64) {
    match (settings.pet_character_visible, settings.pet_carousel_enabled) {
        (true, true) => (276.0, 264.0),
        (true, false) => (220.0, 196.0),
        (false, true) => (276.0, 92.0),
        (false, false) => (220.0, 196.0),
    }
}

fn apply_pet_window_geometry(app: &AppHandle, settings: &AppSettings) {
    let base = base_pet_window_size(settings);
    if let Some(state) = app.try_state::<AppState>() {
        let extra_h = state.pet_bubble_extra_height.load(Ordering::Relaxed) as f64;
        if !settings.pet_edge_dock_enabled && state.pet_dock.current_state().edge != "none" {
            let _ = state.pet_dock.dock_to_edge(app, base, extra_h, "none");
            return;
        }
        state.pet_dock.sync_geometry(app, base, extra_h, extra_h);
    } else if let Some(pet) = app.get_webview_window("pet") {
        let _ = pet.set_size(tauri::LogicalSize::new(base.0, base.1));
        let _ = pet.set_visible_on_all_workspaces(true);
    }
}

#[tauri::command]
fn set_pet_bubble_expanded(
    app: AppHandle,
    state: State<'_, AppState>,
    expanded: bool,
    extra_height: Option<u32>,
) -> Result<(), String> {
    let settings = state.storage.get_settings().unwrap_or_default();
    let target_extra = if expanded {
        extra_height.unwrap_or(188).clamp(100, 320) as usize
    } else {
        0usize
    };
    let prev_extra = state
        .pet_bubble_extra_height
        .swap(target_extra, Ordering::Relaxed);
    if prev_extra == target_extra {
        return Ok(());
    }

    let base = base_pet_window_size(&settings);
    state
        .pet_dock
        .sync_geometry(&app, base, target_extra as f64, prev_extra as f64);
    Ok(())
}

#[tauri::command]
fn get_pet_dock_state(state: State<'_, AppState>) -> PetDockState {
    state.pet_dock.current_state()
}

#[tauri::command]
fn begin_pet_drag(app: AppHandle, state: State<'_, AppState>) -> PetDockState {
    let settings = state.storage.get_settings().unwrap_or_default();
    let base = base_pet_window_size(&settings);
    let extra_h = state.pet_bubble_extra_height.load(Ordering::Relaxed) as f64;
    state.pet_dock.begin_drag(&app, base, extra_h)
}

#[tauri::command]
fn step_pet_drag(app: AppHandle, state: State<'_, AppState>) -> PetDockState {
    let settings = state.storage.get_settings().unwrap_or_default();
    let base = base_pet_window_size(&settings);
    let extra_h = state.pet_bubble_extra_height.load(Ordering::Relaxed) as f64;
    state.pet_dock.step_drag(&app, &settings, base, extra_h)
}

#[tauri::command]
fn end_pet_drag(app: AppHandle, state: State<'_, AppState>) -> PetDockState {
    let settings = state.storage.get_settings().unwrap_or_default();
    let base = base_pet_window_size(&settings);
    let extra_h = state.pet_bubble_extra_height.load(Ordering::Relaxed) as f64;
    state.pet_dock.end_drag(&app, &settings, base, extra_h)
}

#[tauri::command]
fn set_pet_dock_popout(
    app: AppHandle,
    state: State<'_, AppState>,
    popped_out: bool,
) -> PetDockState {
    let settings = state.storage.get_settings().unwrap_or_default();
    let base = base_pet_window_size(&settings);
    let extra_h = state.pet_bubble_extra_height.load(Ordering::Relaxed) as f64;
    state.pet_dock.set_popout(&app, base, extra_h, popped_out)
}

#[tauri::command]
fn set_pet_dock_hold(state: State<'_, AppState>, held: bool) {
    state.pet_dock.set_hold_open(held);
}

#[tauri::command]
fn dock_pet_to_edge(app: AppHandle, state: State<'_, AppState>, edge: String) -> PetDockState {
    let settings = state.storage.get_settings().unwrap_or_default();
    let base = base_pet_window_size(&settings);
    let extra_h = state.pet_bubble_extra_height.load(Ordering::Relaxed) as f64;
    state.pet_dock.dock_to_edge(&app, base, extra_h, &edge)
}

const ICON_LIANGBAO_DOCK: &[u8] = include_bytes!("../icons/128x128@2x.png");
const ICON_LIANGBAO_TRAY: &[u8] = include_bytes!("../icons/32x32.png");
const ICON_STARFLEET_DOCK: &[u8] = include_bytes!("../icons/starfleet-256.png");
const ICON_STARFLEET_TRAY: &[u8] = include_bytes!("../icons/starfleet-32.png");

/// Resolves `(dock_or_window_png_bytes, tray_png_bytes)` matching the currently active pet mascot.
/// Supports built-in LiangBao, built-in Starfleet Nova-7, and custom PNG pet packs.
fn resolve_pet_icon_bytes(storage: &AppStorage) -> (Vec<u8>, Vec<u8>) {
    let settings = storage.get_settings().unwrap_or_default();
    match settings.active_live2d_model_id.as_deref() {
        Some("builtin:starfleet") => (
            ICON_STARFLEET_DOCK.to_vec(),
            ICON_STARFLEET_TRAY.to_vec(),
        ),
        Some(custom_id) => {
            if let Ok(models) = storage.list_live2d_models() {
                if let Some(model) = models.into_iter().find(|m| m.id == custom_id) {
                    if let Some(pack) = live2d::load_custom_pet_pack(&model, true) {
                        let idle_path = PathBuf::from(&pack.states.idle);
                        let is_png = idle_path
                            .extension()
                            .and_then(|e| e.to_str())
                            .map(|e| e.eq_ignore_ascii_case("png"))
                            .unwrap_or(false);
                        if is_png {
                            if let Ok(bytes) = std::fs::read(&idle_path) {
                                if tauri::image::Image::from_bytes(&bytes).is_ok() {
                                    return (bytes.clone(), bytes);
                                }
                            }
                        }
                    }
                }
            }
            (ICON_LIANGBAO_DOCK.to_vec(), ICON_LIANGBAO_TRAY.to_vec())
        }
        None => (ICON_LIANGBAO_DOCK.to_vec(), ICON_LIANGBAO_TRAY.to_vec()),
    }
}

/// Dynamically updates the running app's icon across ALL desktop platforms
/// (macOS Dock + menu bar, Windows Taskbar + Alt+Tab + titlebar + tray, Linux panel + tray)
/// to match the active desktop pet character.
fn sync_app_icon_for_pet(app: &AppHandle, storage: &AppStorage) {
    let (dock_bytes, tray_bytes) = resolve_pet_icon_bytes(storage);

    // 1. Update system tray / macOS top menu bar / Windows notification area icon
    if let Some(tray) = app.tray_by_id("main-tray") {
        if let Ok(tray_img) = tauri::image::Image::from_bytes(&tray_bytes) {
            let _ = tray.set_icon(Some(tray_img));
        }
    }

    // 2. Update all open window icons (Linux dock/panel/window + Windows titlebar ICON_SMALL)
    if let Ok(win_img) = tauri::image::Image::from_bytes(&dock_bytes) {
        for win in app.webview_windows().values() {
            let _ = win.set_icon(win_img.clone());
        }
    }

    // 3. Update macOS Dock application icon live on the AppKit main thread
    #[cfg(target_os = "macos")]
    {
        let dock_bytes_mac = dock_bytes.clone();
        let _ = app.run_on_main_thread(move || {
            use objc2::{AllocAnyThread, MainThreadMarker};
            use objc2_app_kit::{NSApplication, NSImage};
            use objc2_foundation::NSData;

            let mtm = unsafe { MainThreadMarker::new_unchecked() };
            let ns_app = NSApplication::sharedApplication(mtm);
            let data = NSData::with_bytes(&dock_bytes_mac);
            if let Some(app_icon) = NSImage::initWithData(NSImage::alloc(), &data) {
                unsafe { ns_app.setApplicationIconImage(Some(&app_icon)) };
            }
        });
    }

    // 4. Update Windows Taskbar, Alt+Tab & Titlebar icons (WM_SETICON ICON_BIG + ICON_SMALL)
    //    because Tauri's `window.set_icon()` only sets ICON_SMALL on Windows.
    #[cfg(target_os = "windows")]
    {
        let app_win = app.clone();
        let big_bytes = dock_bytes.clone();
        let small_bytes = tray_bytes.clone();
        let _ = app.run_on_main_thread(move || {
            use std::sync::Mutex;
            use windows::Win32::Foundation::{LPARAM, WPARAM};
            use windows::Win32::UI::WindowsAndMessaging::{
                CreateIcon, DestroyIcon, SendMessageW, HICON, ICON_BIG, ICON_SMALL, WM_SETICON,
            };

            static ACTIVE_WIN_HICONS: Mutex<(isize, isize)> = Mutex::new((0, 0));

            fn create_hicon_from_png(bytes: &[u8]) -> Option<HICON> {
                let decoded = tauri::image::Image::from_bytes(bytes).ok()?;
                let width = decoded.width() as i32;
                let height = decoded.height() as i32;
                let mut bgra = decoded.rgba().to_vec();
                let pixel_count = bgra.len() / 4;
                let mut and_mask = Vec::with_capacity(pixel_count);
                for chunk in bgra.chunks_exact_mut(4) {
                    chunk.swap(0, 2); // RGBA -> BGRA
                    and_mask.push(chunk[3].wrapping_sub(u8::MAX)); // inverted alpha mask
                }
                unsafe {
                    CreateIcon(
                        None,
                        width,
                        height,
                        1,
                        32,
                        and_mask.as_ptr(),
                        bgra.as_ptr(),
                    )
                }
                .ok()
            }

            if let Some(new_big) = create_hicon_from_png(&big_bytes) {
                let new_small = create_hicon_from_png(&small_bytes);
                let small_handle = new_small.unwrap_or(new_big);

                for win in app_win.webview_windows().values() {
                    if let Ok(hwnd) = win.hwnd() {
                        unsafe {
                            SendMessageW(
                                hwnd,
                                WM_SETICON,
                                Some(WPARAM(ICON_BIG as usize)),
                                Some(LPARAM(new_big.0 as isize)),
                            );
                            SendMessageW(
                                hwnd,
                                WM_SETICON,
                                Some(WPARAM(ICON_SMALL as usize)),
                                Some(LPARAM(small_handle.0 as isize)),
                            );
                        }
                    }
                }

                if let Ok(mut guard) = ACTIVE_WIN_HICONS.lock() {
                    let (prev_big, prev_small) = *guard;
                    *guard = (
                        new_big.0 as isize,
                        new_small.map(|h| h.0 as isize).unwrap_or(0),
                    );
                    if prev_big != 0 {
                        let _ = unsafe { DestroyIcon(HICON(prev_big as _)) };
                    }
                    if prev_small != 0 && prev_small != prev_big {
                        let _ = unsafe { DestroyIcon(HICON(prev_small as _)) };
                    }
                }
            }
        });
    }
}

#[tauri::command]
fn update_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    mut settings: AppSettings,
) -> Result<AppSettings, String> {
    if !settings.pet_character_visible && !settings.pet_carousel_enabled {
        settings.pet_carousel_enabled = true;
    }
    state.storage.save_settings(&settings)?;

    // Apply pet window visibility, tight geometry, all-Spaces following & always-on-top across Win/macOS/Linux
    if let Some(pet) = app.get_webview_window("pet") {
        let _ = pet.set_always_on_top(settings.pet_always_on_top);
        apply_pet_window_geometry(&app, &settings);
        if settings.pet_visible {
            let _ = pet.show();
            let _ = pet.set_visible_on_all_workspaces(true);
        } else {
            let _ = pet.hide();
        }
    }

    sync_app_icon_for_pet(&app, &state.storage);

    if let Ok(secret) = state.storage.get_or_init_local_trust_secret() {
        let _ = write_local_trust_files(
            state.storage.data_dir(),
            settings.embed_bridge_port,
            &secret,
            &settings.broadcast_pairing_mode,
        );
    }

    // Apply OS launch-at-login via tauri-plugin-autostart
    let autostart = app.autolaunch();
    if settings.launch_at_login {
        let _ = autostart.enable();
    } else {
        let _ = autostart.disable();
    }

    refresh_tray_menu(&app, &state.storage);

    let _ = app.emit("settings://updated", &settings);
    state.bridge_hub.publish("settings-updated", &settings);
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
        apply_pet_window_geometry(&app, &settings);
        if let Some(pet) = app.get_webview_window("pet") {
            let _ = pet.show();
            let _ = pet.set_visible_on_all_workspaces(true);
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
            apply_pet_window_geometry(&app, &settings);
            let _ = pet.show();
            let _ = pet.set_visible_on_all_workspaces(true);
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
fn show_pet_context_menu(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let Some(pet) = app.get_webview_window("pet") else {
        return Ok(());
    };
    state
        .pet_dock
        .hold_popout_for(std::time::Duration::from_secs(5));
    let settings = state.storage.get_settings().unwrap_or_default();
    let zh = i18n::is_chinese_locale(&settings.language);

    let open_dashboard = MenuItem::with_id(
        &app,
        "pet_open_dashboard",
        if zh { "打开主窗口" } else { "Open YuLiang" },
        true,
        None::<&str>,
    )
    .map_err(|e| e.to_string())?;
    let interact_item = MenuItem::with_id(
        &app,
        "pet_interact",
        if zh { "与桌宠互动" } else { "Play with Pet" },
        true,
        None::<&str>,
    )
    .map_err(|e| e.to_string())?;
    let refresh_now = MenuItem::with_id(
        &app,
        "pet_refresh_now",
        if zh { "刷新额度" } else { "Refresh Quotas" },
        true,
        None::<&str>,
    )
    .map_err(|e| e.to_string())?;
    let sep1 = PredefinedMenuItem::separator(&app).map_err(|e| e.to_string())?;

    // Submenu: Appearance & Display
    let is_starfleet = settings.active_live2d_model_id.as_deref() == Some("builtin:starfleet");
    let switch_builtin_label = match (zh, is_starfleet) {
        (true, true) => "切换形象：粮宝",
        (true, false) => "切换形象：星巡 Nova-7",
        (false, true) => "Switch Mascot: LiangBao",
        (false, false) => "Switch Mascot: Nova-7",
    };
    let switch_builtin =
        MenuItem::with_id(&app, "pet_switch_builtin", switch_builtin_label, true, None::<&str>)
            .map_err(|e| e.to_string())?;
    let toggle_character = CheckMenuItem::with_id(
        &app,
        "pet_toggle_character",
        if zh { "显示桌宠" } else { "Show Mascot" },
        true,
        settings.pet_character_visible,
        None::<&str>,
    )
    .map_err(|e| e.to_string())?;
    let toggle_carousel = CheckMenuItem::with_id(
        &app,
        "pet_toggle_carousel",
        if zh { "底部额度条" } else { "Quota Bar" },
        true,
        settings.pet_carousel_enabled,
        None::<&str>,
    )
    .map_err(|e| e.to_string())?;
    let toggle_display_mode = CheckMenuItem::with_id(
        &app,
        "pet_toggle_display_mode",
        if zh { "按已用量显示" } else { "Show Used Quota" },
        true,
        settings.quota_display_mode == "used",
        None::<&str>,
    )
    .map_err(|e| e.to_string())?;
    let toggle_always_on_top = CheckMenuItem::with_id(
        &app,
        "pet_toggle_always_on_top",
        if zh { "始终置顶" } else { "Always on Top" },
        true,
        settings.pet_always_on_top,
        None::<&str>,
    )
    .map_err(|e| e.to_string())?;
    let appearance_sep = PredefinedMenuItem::separator(&app).map_err(|e| e.to_string())?;
    let next_carousel = MenuItem::with_id(
        &app,
        "pet_next_carousel",
        if zh { "下一条额度" } else { "Next Quota" },
        settings.pet_carousel_enabled || !settings.pet_character_visible,
        None::<&str>,
    )
    .map_err(|e| e.to_string())?;
    let config_carousel = MenuItem::with_id(
        &app,
        "pet_open_carousel_settings",
        if zh { "轮播设置..." } else { "Carousel Settings..." },
        true,
        None::<&str>,
    )
    .map_err(|e| e.to_string())?;

    let appearance_sub = Submenu::with_items(
        &app,
        if zh { "显示与外观" } else { "Appearance" },
        true,
        &[
            &switch_builtin,
            &toggle_character,
            &toggle_carousel,
            &toggle_display_mode,
            &toggle_always_on_top,
            &appearance_sep,
            &next_carousel,
            &config_carousel,
        ],
    )
    .map_err(|e| e.to_string())?;

    // Submenu: Screen Edge Docking
    let cur_dock = state.pet_dock.current_state();
    let toggle_edge_dock = CheckMenuItem::with_id(
        &app,
        "pet_toggle_edge_dock",
        if zh { "靠近边缘自动吸附" } else { "Auto Edge Dock" },
        true,
        settings.pet_edge_dock_enabled,
        None::<&str>,
    )
    .map_err(|e| e.to_string())?;
    let dock_sep = PredefinedMenuItem::separator(&app).map_err(|e| e.to_string())?;
    let dock_left = CheckMenuItem::with_id(
        &app,
        "pet_dock_left",
        if zh { "左侧" } else { "Left Edge" },
        true,
        cur_dock.edge == "left",
        None::<&str>,
    )
    .map_err(|e| e.to_string())?;
    let dock_right = CheckMenuItem::with_id(
        &app,
        "pet_dock_right",
        if zh { "右侧" } else { "Right Edge" },
        true,
        cur_dock.edge == "right",
        None::<&str>,
    )
    .map_err(|e| e.to_string())?;
    let dock_top = CheckMenuItem::with_id(
        &app,
        "pet_dock_top",
        if zh { "顶部" } else { "Top Edge" },
        true,
        cur_dock.edge == "top",
        None::<&str>,
    )
    .map_err(|e| e.to_string())?;
    let dock_bottom = CheckMenuItem::with_id(
        &app,
        "pet_dock_bottom",
        if zh { "底部" } else { "Bottom Edge" },
        true,
        cur_dock.edge == "bottom",
        None::<&str>,
    )
    .map_err(|e| e.to_string())?;
    let dock_sep2 = PredefinedMenuItem::separator(&app).map_err(|e| e.to_string())?;
    let undock_item = MenuItem::with_id(
        &app,
        "pet_undock",
        if zh { "取消贴边" } else { "Undock" },
        cur_dock.edge != "none",
        None::<&str>,
    )
    .map_err(|e| e.to_string())?;

    let dock_sub = Submenu::with_items(
        &app,
        if zh { "屏幕贴边" } else { "Screen Edge" },
        true,
        &[
            &toggle_edge_dock,
            &dock_sep,
            &dock_left,
            &dock_right,
            &dock_top,
            &dock_bottom,
            &dock_sep2,
            &undock_item,
        ],
    )
    .map_err(|e| e.to_string())?;

    let sep2 = PredefinedMenuItem::separator(&app).map_err(|e| e.to_string())?;
    let hide_pet = MenuItem::with_id(
        &app,
        "pet_hide",
        if zh { "隐藏桌宠" } else { "Hide Pet" },
        true,
        None::<&str>,
    )
    .map_err(|e| e.to_string())?;

    let menu = Menu::with_items(
        &app,
        &[
            &open_dashboard,
            &interact_item,
            &refresh_now,
            &sep1,
            &appearance_sub,
            &dock_sub,
            &sep2,
            &hide_pet,
        ],
    )
    .map_err(|e| e.to_string())?;

    pet.popup_menu(&menu).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn get_system_locale() -> String {
    i18n::detect_system_locale()
}

#[tauri::command]
fn list_custom_locales(state: State<'_, AppState>) -> Result<Vec<i18n::CustomLocalePack>, String> {
    i18n::list_custom_locales(state.storage.data_dir())
}

#[tauri::command]
fn import_custom_locale(
    app: AppHandle,
    state: State<'_, AppState>,
    source_path: String,
) -> Result<i18n::CustomLocalePack, String> {
    let pack = i18n::import_custom_locale(&PathBuf::from(source_path), state.storage.data_dir())?;
    let _ = app.emit("locales://updated", ());
    Ok(pack)
}

#[tauri::command]
fn delete_custom_locale(
    app: AppHandle,
    state: State<'_, AppState>,
    code: String,
) -> Result<(), String> {
    i18n::delete_custom_locale(&code, state.storage.data_dir())?;
    let _ = app.emit("locales://updated", ());
    Ok(())
}

#[tauri::command]
fn export_locale_template(target_path: String, content: String) -> Result<(), String> {
    i18n::write_locale_template(&PathBuf::from(target_path), &content)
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
    sync_app_icon_for_pet(&app, &state.storage);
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
    sync_app_icon_for_pet(&app, &state.storage);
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
fn get_pet_pack_by_id(
    state: State<'_, AppState>,
    model_id: String,
) -> Result<Option<CustomPetPackManifest>, String> {
    let models = state.storage.list_live2d_models()?;
    let Some(model) = models.into_iter().find(|m| m.id == model_id) else {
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
    sync_app_icon_for_pet(&app, &state.storage);
    let _ = app.emit("settings://updated", &settings);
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
        sync_app_icon_for_pet(&app, &state.storage);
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

#[tauri::command]
fn list_bridge_apps(state: State<'_, AppState>) -> Result<Vec<AuthorizedBridgeApp>, String> {
    state.storage.list_bridge_apps()
}

#[tauri::command]
fn create_bridge_app(
    state: State<'_, AppState>,
    input: CreateBridgeAppInput,
) -> Result<IssuedBridgeAppToken, String> {
    let app_id = sanitize_app_id(&input.app_id).map_err(|e| e.message)?;
    let name = sanitize_single_line(&input.name, 40);
    if name.is_empty() {
        return Err("应用名称不能为空".to_string());
    }
    let token = generate_bridge_token();
    let record = AuthorizedBridgeApp {
        app_id,
        name,
        token_hash: hash_bridge_token(&token),
        token_preview: preview_bridge_token(&token),
        enabled: true,
        allowed_schemes: normalize_allowed_schemes(&input.allowed_schemes),
        allowed_apps: normalize_allowed_apps(&input.allowed_apps),
        max_per_minute: input.max_per_minute.clamp(1, 120),
        created_at: Utc::now().to_rfc3339(),
        last_used_at: None,
    };
    state.storage.upsert_bridge_app(&record)?;
    Ok(IssuedBridgeAppToken { app: record, token })
}

#[tauri::command]
fn toggle_bridge_app(
    state: State<'_, AppState>,
    app_id: String,
    enabled: bool,
) -> Result<(), String> {
    state.storage.set_bridge_app_enabled(&app_id, enabled)
}

#[tauri::command]
fn delete_bridge_app(state: State<'_, AppState>, app_id: String) -> Result<(), String> {
    state.storage.delete_bridge_app(&app_id)
}

#[tauri::command]
fn list_recent_broadcasts(state: State<'_, AppState>) -> Vec<PetBroadcastMessage> {
    state.broadcast_broker.list_broadcasts(None)
}

#[tauri::command]
fn reset_broadcast_rate_limits(state: State<'_, AppState>) {
    state.broadcast_broker.reset_rate_limits();
}

#[tauri::command]
async fn respond_pet_broadcast(
    app: AppHandle,
    state: State<'_, AppState>,
    input: RespondBroadcastInput,
) -> Result<Option<PetBroadcastMessage>, String> {
    let Some((msg, _)) = state.broadcast_broker.get_broadcast(&input.broadcast_id) else {
        return Ok(None);
    };

    let outcome = match input.outcome.as_str() {
        "action_clicked" => "action_clicked",
        "bubble_clicked" => "bubble_clicked",
        "replied" => "replied",
        "expired" => "expired",
        _ => "dismissed",
    }
    .to_string();

    let mut action_label: Option<String> = None;
    let mut next_action_executed: Option<String> = None;

    if outcome == "action_clicked" {
        if let Some(aid) = input.action_id.as_deref() {
            if let Some(opt) = msg.options.iter().find(|o| o.id == aid) {
                action_label = Some(opt.label.clone());
                if msg.app_id == "yuliang_os_proxy" && aid == "mute_source_app" {
                    let source_to_mute = msg
                        .metadata
                        .as_ref()
                        .and_then(|m| {
                            m.get("sourceAppId")
                                .and_then(|v| v.as_str())
                                .filter(|s| !s.trim().is_empty())
                                .or_else(|| m.get("sourceAppName").and_then(|v| v.as_str()))
                        })
                        .map(|s| s.to_string());
                    if let Some(src) = source_to_mute {
                        if let Ok(updated_cfg) = state.storage.block_os_notification_app(&src) {
                            let _ = app.emit("os-proxy://config-updated", &updated_cfg);
                            next_action_executed = Some(format!("muted_app:{src}"));
                        }
                    }
                } else if let Some(na) = &opt.next_action {
                    next_action_executed = Some(execute_safe_next_action(&app, na));
                }
            }
        }
    } else if outcome == "bubble_clicked" {
        if let Some(na) = &msg.on_bubble_click {
            next_action_executed = Some(execute_safe_next_action(&app, na));
        }
    }

    let result = PetBroadcastResult {
        broadcast_id: msg.id.clone(),
        app_id: msg.app_id.clone(),
        outcome,
        action_id: input.action_id,
        action_label,
        reply_text: sanitize_reply_text(input.reply_text),
        next_action_executed,
        responded_at: Utc::now().to_rfc3339(),
        metadata: msg.metadata.clone(),
    };

    let Some((updated, callback_url)) = state
        .broadcast_broker
        .resolve_broadcast(&msg.id, result.clone())
    else {
        return Ok(None);
    };

    let _ = app.emit("pet://broadcast-resolved", &updated);
    state.bridge_hub.publish("broadcast-result", &result);

    if let Some(cb) = callback_url {
        let payload = result.clone();
        tauri::async_runtime::spawn(async move {
            let _ = reqwest::Client::new()
                .post(cb)
                .timeout(std::time::Duration::from_secs(3))
                .json(&payload)
                .send()
                .await;
        });
    }

    Ok(Some(updated))
}

#[tauri::command]
fn respond_pairing_request(
    app: AppHandle,
    state: State<'_, AppState>,
    pair_id: String,
    approved: bool,
) -> Result<Option<AuthorizedBridgeApp>, String> {
    let Some(pair) = state.broadcast_broker.take_pairing_for_decision(&pair_id) else {
        return Ok(None);
    };
    if !approved {
        state.broadcast_broker.complete_pairing(&pair_id, false, None);
        let _ = app.emit("pet://pairing-resolved", serde_json::json!({ "pairId": pair_id, "approved": false }));
        return Ok(None);
    }

    let token = generate_bridge_token();
    let record = AuthorizedBridgeApp {
        app_id: pair.app_id,
        name: pair.name,
        token_hash: hash_bridge_token(&token),
        token_preview: preview_bridge_token(&token),
        enabled: true,
        allowed_schemes: pair.requested_schemes,
        allowed_apps: pair.requested_apps,
        max_per_minute: 20,
        created_at: Utc::now().to_rfc3339(),
        last_used_at: None,
    };
    state.storage.upsert_bridge_app(&record)?;
    state
        .broadcast_broker
        .complete_pairing(&pair_id, true, Some(token));
    let _ = app.emit(
        "pet://pairing-resolved",
        serde_json::json!({ "pairId": pair_id, "approved": true, "app": &record }),
    );
    Ok(Some(record))
}

#[tauri::command]
fn get_local_trust_info(state: State<'_, AppState>) -> Result<LocalTrustInfo, String> {
    let settings = state.storage.get_settings().unwrap_or_default();
    let secret = state.storage.get_or_init_local_trust_secret()?;
    let path = write_local_trust_files(
        state.storage.data_dir(),
        settings.embed_bridge_port,
        &secret,
        &settings.broadcast_pairing_mode,
    );
    Ok(LocalTrustInfo {
        trust_file_path: path.to_string_lossy().to_string(),
        secret_preview: preview_bridge_token(&secret),
        handshake_secret: secret,
        pairing_mode: settings.broadcast_pairing_mode,
        port: settings.embed_bridge_port,
        base_url: format!("http://127.0.0.1:{}", settings.embed_bridge_port),
    })
}

#[tauri::command]
fn rotate_local_trust_secret(state: State<'_, AppState>) -> Result<LocalTrustInfo, String> {
    let settings = state.storage.get_settings().unwrap_or_default();
    let secret = state.storage.rotate_local_trust_secret()?;
    let path = write_local_trust_files(
        state.storage.data_dir(),
        settings.embed_bridge_port,
        &secret,
        &settings.broadcast_pairing_mode,
    );
    Ok(LocalTrustInfo {
        trust_file_path: path.to_string_lossy().to_string(),
        secret_preview: preview_bridge_token(&secret),
        handshake_secret: secret,
        pairing_mode: settings.broadcast_pairing_mode,
        port: settings.embed_bridge_port,
        base_url: format!("http://127.0.0.1:{}", settings.embed_bridge_port),
    })
}

#[tauri::command]
fn list_pending_pairings(state: State<'_, AppState>) -> Vec<PendingPairingRequest> {
    state.broadcast_broker.list_pending_pairings()
}

#[tauri::command]
fn list_event_capture_rules(state: State<'_, AppState>) -> Result<Vec<EventCaptureRule>, String> {
    state.storage.get_event_capture_rules()
}

#[tauri::command]
fn save_event_capture_rules(
    app: AppHandle,
    state: State<'_, AppState>,
    rules: Vec<EventCaptureRule>,
) -> Result<Vec<EventCaptureRule>, String> {
    state.storage.save_event_capture_rules(&rules)?;
    let _ = app.emit("event-capture://rules-updated", &rules);
    Ok(rules)
}

#[tauri::command]
fn list_watched_account_sources(
    state: State<'_, AppState>,
) -> Result<Vec<WatchedAccountSource>, String> {
    let accounts = state.storage.list_accounts()?;
    Ok(build_watched_account_sources(&accounts))
}

#[tauri::command]
fn list_captured_events(state: State<'_, AppState>) -> Vec<CapturedEventLog> {
    state.event_capture.list_recent_events()
}

#[tauri::command]
fn clear_captured_events(state: State<'_, AppState>) {
    state.event_capture.clear_history();
}

#[tauri::command]
fn trigger_test_capture_event(
    app: AppHandle,
    state: State<'_, AppState>,
    rule_id: Option<String>,
    account_id: Option<String>,
    event_kind: Option<String>,
    detail: Option<String>,
) -> Result<CapturedEventLog, String> {
    let rules = state.storage.get_event_capture_rules()?;
    let accounts = state.storage.list_accounts()?;
    let target_account = account_id
        .as_deref()
        .and_then(|aid| accounts.iter().find(|a| a.id == aid))
        .or_else(|| accounts.iter().find(|a| a.enabled));

    let kind = event_kind
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("task.completed")
        .to_string();

    let rule = rule_id
        .as_deref()
        .and_then(|rid| rules.iter().find(|r| r.id == rid))
        .or_else(|| rules.first())
        .cloned()
        .ok_or_else(|| "未找到可用的事件捕捉规则".to_string())?;

    let msg_detail = detail
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| match kind.as_str() {
            "approval.required" => "检测到本地 Agent 等待你的操作确认，点击气泡可快速切换处理".to_string(),
            "agent.rate_limited" => "检测到接口返回 429 Rate Limit，建议切换备用账号或等待窗口重置".to_string(),
            "quota.reset" => "5h / 周周期额度已重置回满，可以继续高效调用".to_string(),
            "quota.drop" => "短时消耗较快，当前剩余额度已跌破预警线".to_string(),
            _ => "本轮对话与代码任务已执行完成，点击桌宠气泡即可查看".to_string(),
        });

    let signal = if let Some(acc) = target_account {
        account_signal(acc, &kind, msg_detail)
    } else {
        CapturedSignal {
            source_kind: rule.source_kind.clone(),
            provider_id: "antigravity".to_string(),
            account_id: None,
            account_label: "Antigravity (演示)".to_string(),
            event_kind: kind,
            detail: msg_detail,
            matched_rule_id: Some(rule.id.clone()),
            suggested_app_target: Some("Antigravity".to_string()),
        }
    };

    Ok(state.event_capture.fire_test_event(
        &app,
        &state.broadcast_broker,
        &state.bridge_hub,
        &rule,
        &signal,
    ))
}

#[tauri::command]
fn get_os_notification_proxy_config(
    state: State<'_, AppState>,
) -> Result<OsNotificationProxyConfig, String> {
    state.storage.get_os_notification_proxy_config()
}

#[tauri::command]
fn save_os_notification_proxy_config(
    app: AppHandle,
    state: State<'_, AppState>,
    config: OsNotificationProxyConfig,
) -> Result<OsNotificationProxyConfig, String> {
    state.storage.save_os_notification_proxy_config(&config)?;
    let _ = app.emit("os-proxy://config-updated", &config);
    Ok(config)
}

#[tauri::command]
fn get_os_notification_proxy_status(
    state: State<'_, AppState>,
) -> Result<OsNotificationProxyStatus, String> {
    let config = state.storage.get_os_notification_proxy_config()?;
    Ok(state.os_notification_proxy.get_status(&config))
}

#[tauri::command]
fn list_proxied_os_notifications(state: State<'_, AppState>) -> Vec<ProxiedOsNotification> {
    state.os_notification_proxy.list_history()
}

#[tauri::command]
fn clear_proxied_os_notifications(state: State<'_, AppState>) {
    state.os_notification_proxy.clear_history();
}

#[tauri::command]
fn open_os_notification_permission_settings_cmd() -> Result<String, String> {
    open_os_notification_permission_settings()
}

#[tauri::command]
fn trigger_test_os_notification_proxy(
    app: AppHandle,
    state: State<'_, AppState>,
    source_app_id: Option<String>,
    source_app_name: Option<String>,
    title: Option<String>,
    body: Option<String>,
    bypass_filter: Option<bool>,
) -> Result<Option<ProxiedOsNotification>, String> {
    let settings = state.storage.get_settings().unwrap_or_default();
    let config = state.storage.get_os_notification_proxy_config()?;
    let raw = RawOsNotification {
        source_app_id: source_app_id
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "com.termexo.app".to_string()),
        source_app_name: source_app_name
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "Termexo".to_string()),
        title: title
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "系统通知托管代理测试 · 任务已完成".to_string()),
        body: body
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| {
                "来自其他应用的系统通知已自动代理到余粮桌宠，点击气泡可直接切换回原应用或一键屏蔽该应用。"
                    .to_string()
            }),
        activate_target: None,
    };
    Ok(state.os_notification_proxy.handle_raw_notification(
        &app,
        &state.broadcast_broker,
        &state.bridge_hub,
        &settings,
        &config,
        raw,
        bypass_filter.unwrap_or(false),
    ))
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

fn select_carousel_accounts(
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

fn char_display_width(c: char) -> usize {
    if c.is_ascii() {
        1
    } else {
        2
    }
}

fn truncate_display_width(s: &str, max_width: usize) -> String {
    let trimmed = s.trim();
    let total_width: usize = trimmed.chars().map(char_display_width).sum();
    if total_width <= max_width {
        return trimmed.to_string();
    }
    let budget = max_width.saturating_sub(1);
    let mut width = 0usize;
    let mut out = String::new();
    for c in trimmed.chars() {
        let w = char_display_width(c);
        if width + w > budget {
            break;
        }
        width += w;
        out.push(c);
    }
    out.push('…');
    out
}

/// Produces a compact, notch-safe label for the macOS top Menu Bar (<= 8 visual units)
/// so `NSStatusItem` never overflows past the camera notch and gets hidden by macOS.
fn compact_tray_label(acc: &AccountRecord) -> String {
    let raw = acc.label.trim();
    let lower = raw.to_lowercase();
    let alias = if lower.starts_with("antigravity") {
        Some("AGY")
    } else if lower.starts_with("claude code") {
        Some("Claude")
    } else if lower.starts_with("openai codex") || lower.starts_with("codex") {
        Some("Codex")
    } else if lower.starts_with("github copilot") {
        Some("Copilot")
    } else if lower.starts_with("gemini cli") {
        Some("Gemini")
    } else if lower.starts_with("openrouter") {
        Some("OR")
    } else {
        None
    };

    if let Some(short) = alias {
        // Preserve trailing clone index if present (e.g. "分身 2" -> "AGY#2")
        if let Some(digits) = raw
            .rsplit(|c: char| !c.is_ascii_digit())
            .next()
            .filter(|d| !d.is_empty() && d.len() <= 2)
        {
            if raw.contains("分身") || raw.contains('#') {
                return format!("{short}#{digits}");
            }
        }
        return short.to_string();
    }

    truncate_display_width(raw, 8)
}

fn format_compact_number(val: f64) -> String {
    let abs = val.abs();
    if abs >= 1_000_000.0 {
        format!("{:.1}M", val / 1_000_000.0)
    } else if abs >= 1_000.0 {
        format!("{:.1}K", val / 1_000.0)
    } else if (val - val.round()).abs() < 0.05 {
        format!("{:.0}", val.round())
    } else {
        format!("{:.1}", val)
    }
}

fn format_compact_quota_value(acc: &AccountRecord, display_mode: &str) -> String {
    let used_mode = display_mode == "used";
    match acc.quota_mode {
        QuotaMode::UnlimitedLocal => {
            format!("{}模型", acc.remaining.unwrap_or(0.0).round() as i64)
        }
        QuotaMode::Percentage => {
            if used_mode {
                let pct = acc
                    .remaining_pct
                    .or(acc.remaining)
                    .map(|r| (100.0 - r).clamp(0.0, 100.0))
                    .or(acc.used);
                pct.map(|v| format!("用{:.0}%", v))
                    .unwrap_or_else(|| "--".to_string())
            } else {
                acc.remaining
                    .or(acc.remaining_pct)
                    .map(|v| format!("{:.0}%", v))
                    .unwrap_or_else(|| "--".to_string())
            }
        }
        QuotaMode::Currency => {
            let sym = match acc.currency.as_str() {
                "CNY" => "¥",
                "USD" => "$",
                "EUR" => "€",
                other => other,
            };
            if used_mode {
                let effective_used = acc.used.or_else(|| match (acc.total, acc.remaining) {
                    (Some(t), Some(r)) if t >= r => Some((t - r).max(0.0)),
                    _ => None,
                });
                match effective_used {
                    Some(v) => format!("用{sym}{}", format_compact_number(v)),
                    None => match acc.remaining {
                        Some(r) => format!("剩{sym}{}", format_compact_number(r)),
                        None => "--".to_string(),
                    },
                }
            } else {
                match acc.remaining {
                    Some(v) => format!("{sym}{}", format_compact_number(v)),
                    None => match acc.used {
                        Some(u) => format!("用{sym}{}", format_compact_number(u)),
                        None => "--".to_string(),
                    },
                }
            }
        }
        QuotaMode::Tokens | QuotaMode::Requests => {
            if used_mode {
                let effective_used = acc.used.or_else(|| match (acc.total, acc.remaining) {
                    (Some(t), Some(r)) if t >= r => Some((t - r).max(0.0)),
                    _ => None,
                });
                effective_used
                    .map(|v| format!("用{}", format_compact_number(v)))
                    .or_else(|| acc.remaining.map(|r| format!("剩{}", format_compact_number(r))))
                    .unwrap_or_else(|| "--".to_string())
            } else {
                acc.remaining
                    .map(format_compact_number)
                    .unwrap_or_else(|| "--".to_string())
            }
        }
    }
}

/// Bare compact value for a single window (without repeating "用"/"已用" prefix),
/// keeping the macOS menu bar title ultra-short and readable.
fn format_window_bare_val(w: &crate::models::QuotaWindow, display_mode: &str) -> (String, bool) {
    let used_mode = display_mode == "used";
    let sym = match w.unit.as_str() {
        "CNY" => "¥",
        "USD" => "$",
        "EUR" => "€",
        _ => "",
    };
    let suffix = if w.unit == "%" { "%" } else { "" };

    if used_mode {
        if let Some(pct) = w.remaining_pct {
            let used_pct = (100.0 - pct).clamp(0.0, 100.0);
            return (format!("{:.0}%", used_pct), true);
        }
        let effective_used = w.used.or_else(|| match (w.total, w.remaining) {
            (Some(t), Some(r)) if t >= r => Some((t - r).max(0.0)),
            _ => None,
        });
        if let Some(used) = effective_used {
            return (format!("{sym}{}{suffix}", format_compact_number(used)), true);
        }
        if let Some(rem) = w.remaining {
            return (format!("{sym}{}{suffix}", format_compact_number(rem)), false);
        }
        return ("--".to_string(), true);
    }

    if let Some(pct) = w.remaining_pct {
        return (format!("{:.0}%", pct), false);
    }
    if let Some(rem) = w.remaining {
        return (format!("{sym}{}{suffix}", format_compact_number(rem)), false);
    }
    if let Some(used) = w.used {
        return (format!("{sym}{}{suffix}", format_compact_number(used)), true);
    }
    ("--".to_string(), false)
}

fn format_window_compact_val(w: &crate::models::QuotaWindow, display_mode: &str) -> String {
    let (val, is_used_val) = format_window_bare_val(w, display_mode);
    if val == "--" {
        return val;
    }
    if is_used_val {
        format!("用{val}")
    } else if display_mode == "used" {
        format!("剩{val}")
    } else {
        val
    }
}

fn format_short_reset_countdown(iso: &str) -> Option<String> {
    let dt = chrono::DateTime::parse_from_rfc3339(iso).ok()?.with_timezone(&Utc);
    let secs = (dt - Utc::now()).num_seconds();
    if secs <= 0 {
        return Some("即将刷新".to_string());
    }
    let days = secs / 86_400;
    let hours = (secs % 86_400) / 3_600;
    let mins = (secs % 3_600) / 60;
    if days > 0 {
        Some(format!("{days}d{hours}h"))
    } else if hours > 0 {
        Some(format!("{hours}h{mins}m"))
    } else {
        Some(format!("{mins}m"))
    }
}

fn format_tray_account_title(acc: &AccountRecord, paused: bool, display_mode: &str) -> String {
    let indicator = if paused {
        "⏸"
    } else {
        match acc.health {
            HealthStatus::Healthy => "🟢",
            HealthStatus::Warning => "🟡",
            HealthStatus::Critical | HealthStatus::AuthError => "🔴",
            HealthStatus::OfflineCached | HealthStatus::Unknown => "⚪",
        }
    };
    let short_label = compact_tray_label(acc);

    let w5 = acc.quota_windows.iter().find(|w| w.kind == "5h");
    let w1 = acc.quota_windows.iter().find(|w| w.kind == "1w");
    match (w5, w1) {
        (Some(a), Some(b)) => {
            let (va, ua) = format_window_bare_val(a, display_mode);
            let (vb, ub) = format_window_bare_val(b, display_mode);
            if ua || ub {
                format!("{indicator} {short_label} 用{va}/{vb}")
            } else {
                format!("{indicator} {short_label} {va}/{vb}")
            }
        }
        (Some(a), None) => {
            let val = format_window_compact_val(a, display_mode);
            format!("{indicator} {short_label} {val}")
        }
        (None, Some(b)) => {
            let val = format_window_compact_val(b, display_mode);
            format!("{indicator} {short_label} {val}")
        }
        (None, None) => {
            let val = format_compact_quota_value(acc, display_mode);
            format!("{indicator} {short_label} {val}")
        }
    }
}

fn format_tray_carousel_tooltip(
    acc: &AccountRecord,
    index: usize,
    total: usize,
    pet_state: &PetStatePayload,
    display_mode: &str,
) -> String {
    let w5 = acc.quota_windows.iter().find(|w| w.kind == "5h");
    let w1 = acc.quota_windows.iter().find(|w| w.kind == "1w");
    let mut parts = Vec::new();
    if let Some(w) = w5 {
        let mut s = format!("5h: {}", format_window_compact_val(w, display_mode));
        if let Some(cd) = w.reset_at.as_deref().and_then(format_short_reset_countdown) {
            s.push_str(&format!(" ({cd}后刷新)"));
        }
        parts.push(s);
    }
    if let Some(w) = w1 {
        let mut s = format!("1w: {}", format_window_compact_val(w, display_mode));
        if let Some(cd) = w.reset_at.as_deref().and_then(format_short_reset_countdown) {
            s.push_str(&format!(" ({cd}后刷新)"));
        }
        parts.push(s);
    }
    let summary = if parts.is_empty() {
        format_compact_quota_value(acc, display_mode)
    } else {
        parts.join(" · ")
    };
    let mode_tag = if display_mode == "used" { "用量" } else { "余量" };
    format!(
        "余粮[{mode_tag}] ({}/{}) · {} | {} | {}",
        index + 1,
        total,
        acc.label,
        summary,
        pet_state.headline
    )
}

fn compute_tray_title_and_tooltip(
    storage: &AppStorage,
    index: usize,
    paused: bool,
) -> Option<(String, String)> {
    let accounts = storage.list_accounts().ok()?;
    let settings = storage.get_settings().ok()?;
    let pet_state = compute_pet_state(&accounts, &settings);

    if !settings.tray_carousel_enabled {
        let tip = format!("余粮 — {} | {}", pet_state.headline, pet_state.subtext);
        return Some((String::new(), tip));
    }

    let mut list = select_carousel_accounts(&accounts, &settings);
    // If custom list became stale/empty after re-scanning accounts, gracefully show enabled accounts
    if list.is_empty() {
        list = accounts.iter().filter(|a| a.enabled).cloned().collect();
    }
    if list.is_empty() {
        let fallback_title = if settings.offline_mode {
            "⚪ 余粮离线".to_string()
        } else {
            "余粮".to_string()
        };
        let tip = format!("余粮 — {} | {}", pet_state.headline, pet_state.subtext);
        return Some((fallback_title, tip));
    }

    let cur_idx = index % list.len();
    let acc = &list[cur_idx];
    let mode = settings.quota_display_mode.as_str();
    let title = format_tray_account_title(acc, paused, mode);
    let tip = format_tray_carousel_tooltip(acc, cur_idx, list.len(), &pet_state, mode);
    Some((title, tip))
}

fn render_tray_carousel_now(
    app: &AppHandle,
    storage: &Arc<AppStorage>,
    index: usize,
    paused: bool,
    force_relayout: bool,
) {
    let Some(tray) = app.tray_by_id("main-tray") else {
        return;
    };
    let Some((title, tip)) = compute_tray_title_and_tooltip(storage, index, paused) else {
        return;
    };

    if force_relayout && !title.is_empty() {
        // Clearing first guarantees macOS AppKit recalculates NSVariableStatusItemLength and repaints immediately
        let _ = tray.set_title(Some(""));
    }
    let _ = tray.set_title(Some(title));
    let _ = tray.set_tooltip(Some(tip));
}

fn broadcast_state_updates(app: &AppHandle, storage: &Arc<AppStorage>, reset_ids: &[String]) {
    let Ok(accounts) = storage.list_accounts() else { return };
    let Ok(settings) = storage.get_settings() else { return };

    let pet_state = compute_pet_state(&accounts, &settings);
    let _ = app.emit("accounts://updated", &accounts);
    let _ = app.emit("pet://mood-update", &pet_state);

    // Push real-time updates to external embedded pets (e.g. gemron/Termexo) over SSE
    // and wake the top menu bar carousel so changes reflect immediately
    if let Some(state) = app.try_state::<AppState>() {
        state.bridge_hub.publish("accounts-updated", &accounts);
        state
            .bridge_hub
            .publish("quotas-updated", &crate::bridge::build_external_provider_quotas(&accounts));
        state.bridge_hub.publish("mood-update", &pet_state);
        render_tray_carousel_now(
            app,
            storage,
            state.tray_carousel_index.load(Ordering::Relaxed),
            state.tray_carousel_paused.load(Ordering::Relaxed),
            true,
        );
        state.tray_carousel_notify.notify_one();
    } else if let Some(tray) = app.tray_by_id("main-tray") {
        let tip = format!("余粮 — {} | {}", pet_state.headline, pet_state.subtext);
        let _ = tray.set_tooltip(Some(tip));
    }

    // Evaluate custom event capture rules for scanned & added LLM account transitions
    if let Some(state) = app.try_state::<AppState>() {
        if let Ok(rules) = storage.get_event_capture_rules() {
            let signals = state
                .event_capture
                .evaluate_account_transitions(&accounts, reset_ids);
            state.event_capture.dispatch_signals(
                app,
                &state.broadcast_broker,
                &state.bridge_hub,
                &settings,
                &rules,
                signals,
            );
        }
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

fn build_tray_menu<R: tauri::Runtime, M: tauri::Manager<R>>(
    manager: &M,
    settings: &AppSettings,
) -> tauri::Result<Menu<R>> {
    let zh = i18n::is_chinese_locale(&settings.language);

    let open_item = MenuItem::with_id(
        manager,
        "open_dashboard",
        if zh { "打开主窗口" } else { "Open YuLiang" },
        true,
        None::<&str>,
    )?;
    let pet_item = MenuItem::with_id(
        manager,
        "toggle_pet",
        match (zh, settings.pet_visible) {
            (true, true) => "隐藏桌宠",
            (true, false) => "显示桌宠",
            (false, true) => "Hide Pet",
            (false, false) => "Show Pet",
        },
        true,
        None::<&str>,
    )?;
    let refresh_item = MenuItem::with_id(
        manager,
        "refresh_now",
        if zh { "刷新额度" } else { "Refresh Quotas" },
        true,
        None::<&str>,
    )?;
    let sep1 = PredefinedMenuItem::separator(manager)?;

    // Submenu: Carousel & View
    let next_carousel_item = MenuItem::with_id(
        manager,
        "tray_next_carousel",
        if zh { "下一条" } else { "Next Quota" },
        true,
        None::<&str>,
    )?;
    let pause_carousel_item = MenuItem::with_id(
        manager,
        "toggle_tray_carousel_pause",
        if zh { "暂停 / 恢复轮播" } else { "Pause / Resume" },
        true,
        None::<&str>,
    )?;
    let toggle_tray_carousel_item = CheckMenuItem::with_id(
        manager,
        "toggle_tray_carousel_enabled",
        if zh { "状态栏轮播" } else { "Menu Bar Carousel" },
        true,
        settings.tray_carousel_enabled,
        None::<&str>,
    )?;
    let toggle_display_mode_item = CheckMenuItem::with_id(
        manager,
        "toggle_quota_display_mode",
        if zh { "按已用量显示" } else { "Show Used Quota" },
        true,
        settings.quota_display_mode == "used",
        None::<&str>,
    )?;
    let carousel_sep = PredefinedMenuItem::separator(manager)?;
    let config_carousel_item = MenuItem::with_id(
        manager,
        "open_carousel_settings",
        if zh { "轮播设置..." } else { "Carousel Settings..." },
        true,
        None::<&str>,
    )?;
    let carousel_sub = Submenu::with_items(
        manager,
        if zh { "轮播与视角" } else { "Carousel & View" },
        true,
        &[
            &next_carousel_item,
            &pause_carousel_item,
            &toggle_tray_carousel_item,
            &toggle_display_mode_item,
            &carousel_sep,
            &config_carousel_item,
        ],
    )?;

    let offline_item = CheckMenuItem::with_id(
        manager,
        "toggle_offline",
        if zh { "离线模式" } else { "Offline Mode" },
        true,
        settings.offline_mode,
        None::<&str>,
    )?;
    let sep2 = PredefinedMenuItem::separator(manager)?;
    let quit_item = MenuItem::with_id(
        manager,
        "quit_app",
        if zh { "退出余粮" } else { "Quit YuLiang" },
        true,
        None::<&str>,
    )?;

    Menu::with_items(
        manager,
        &[
            &open_item,
            &pet_item,
            &refresh_item,
            &sep1,
            &carousel_sub,
            &offline_item,
            &sep2,
            &quit_item,
        ],
    )
}

fn refresh_tray_menu(app: &AppHandle, storage: &AppStorage) {
    let settings = storage.get_settings().unwrap_or_default();
    if let Some(tray) = app.tray_by_id("main-tray") {
        if let Ok(menu) = build_tray_menu(app, &settings) {
            let _ = tray.set_menu(Some(menu));
        }
    }
}

fn setup_tray(app: &tauri::App, storage: &AppStorage) -> tauri::Result<()> {
    let settings = storage.get_settings().unwrap_or_default();
    let menu = build_tray_menu(app, &settings)?;

    let (initial_title, initial_tooltip) = compute_tray_title_and_tooltip(storage, 0, false)
        .unwrap_or_else(|| {
            if i18n::is_chinese_locale(&settings.language) {
                ("余粮".to_string(), "余粮 (YuLiang)".to_string())
            } else {
                ("YuLiang".to_string(), "YuLiang".to_string())
            }
        });

    let mut builder = TrayIconBuilder::with_id("main-tray")
        .menu(&menu)
        .title(&initial_title)
        .tooltip(&initial_tooltip)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open_dashboard" => show_main_window(app.clone()),
            "toggle_pet" => {
                if let Some(state) = app.try_state::<AppState>() {
                    let _ = toggle_pet_window(app.clone(), state);
                    if let Some(st) = app.try_state::<AppState>() {
                        refresh_tray_menu(app, &st.storage);
                    }
                }
            }
            "tray_next_carousel" => {
                if let Some(state) = app.try_state::<AppState>() {
                    let next = state
                        .tray_carousel_index
                        .fetch_add(1, Ordering::Relaxed)
                        .wrapping_add(1);
                    let paused = state.tray_carousel_paused.load(Ordering::Relaxed);
                    render_tray_carousel_now(app, &state.storage, next, paused, false);
                    state.tray_carousel_notify.notify_one();
                }
            }
            "toggle_tray_carousel_pause" => {
                if let Some(state) = app.try_state::<AppState>() {
                    let prev = state.tray_carousel_paused.fetch_xor(true, Ordering::Relaxed);
                    let now_paused = !prev;
                    let idx = state.tray_carousel_index.load(Ordering::Relaxed);
                    render_tray_carousel_now(app, &state.storage, idx, now_paused, false);
                    state.tray_carousel_notify.notify_one();
                }
            }
            "toggle_tray_carousel_enabled" => {
                if let Some(state) = app.try_state::<AppState>() {
                    if let Ok(mut s) = state.storage.get_settings() {
                        s.tray_carousel_enabled = !s.tray_carousel_enabled;
                        let _ = state.storage.save_settings(&s);
                        refresh_tray_menu(app, &state.storage);
                        let _ = app.emit("settings://updated", &s);
                        state.bridge_hub.publish("settings-updated", &s);
                        broadcast_state_updates(app, &state.storage, &[]);
                    }
                }
            }
            "toggle_quota_display_mode" => {
                if let Some(state) = app.try_state::<AppState>() {
                    if let Ok(mut s) = state.storage.get_settings() {
                        s.quota_display_mode = if s.quota_display_mode == "used" {
                            "remaining".to_string()
                        } else {
                            "used".to_string()
                        };
                        let _ = state.storage.save_settings(&s);
                        refresh_tray_menu(app, &state.storage);
                        let _ = app.emit("settings://updated", &s);
                        state.bridge_hub.publish("settings-updated", &s);
                        broadcast_state_updates(app, &state.storage, &[]);
                    }
                }
            }
            "open_carousel_settings" => open_pet_carousel_settings(app.clone()),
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
                        refresh_tray_menu(app, &state.storage);
                        let _ = app.emit("settings://updated", &s);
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

    let (_, initial_tray_bytes) = resolve_pet_icon_bytes(storage);
    if let Ok(small_icon) = tauri::image::Image::from_bytes(&initial_tray_bytes) {
        builder = builder.icon(small_icon);
    } else if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder.build(app)?;
    Ok(())
}

/// Determines which windows should be shown on app launch: `(show_main, show_pet)`.
/// - Normal launch (`consent_accepted == true`): never opens main window; shows pet only if enabled,
///   otherwise shows only the system tray / menu bar status.
/// - First launch (`consent_accepted == false`): opens main once for the privacy consent dialog.
fn compute_startup_window_visibility(consent_accepted: bool, pet_visible: bool) -> (bool, bool) {
    if !consent_accepted {
        (true, false)
    } else {
        (false, pet_visible)
    }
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

            let (show_main_on_launch, show_pet_on_launch) =
                compute_startup_window_visibility(settings.consent_accepted, settings.pet_visible);

            // Never auto-open the main window on normal launch; only show pet (if enabled) + menu bar status.
            // On first launch before consent is accepted, show main once for the one-time consent dialog.
            apply_pet_window_geometry(app.handle(), &settings);
            if let Some(pet) = app.get_webview_window("pet") {
                let _ = pet.set_always_on_top(settings.pet_always_on_top);
                let _ = pet.set_visible_on_all_workspaces(true);
                if show_pet_on_launch {
                    let _ = pet.show();
                } else {
                    let _ = pet.hide();
                }
            }

            if settings.consent_accepted {
                telemetry::track_operational_event(&settings, "app_launch", &[]);
            }

            // Close main dashboard -> hide to system tray instead of exiting
            if let Some(main_win) = app.get_webview_window("main") {
                if show_main_on_launch {
                    let _ = main_win.show();
                    let _ = main_win.set_focus();
                } else {
                    let _ = main_win.hide();
                }
                let win_clone = main_win.clone();
                main_win.on_window_event(move |event| {
                    if let WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        let _ = win_clone.hide();
                    }
                });
            }

            setup_tray(app, &storage)?;
            sync_app_icon_for_pet(app.handle(), &storage);

            let bridge_hub = EmbedBridgeHub::new();
            let broadcast_broker = BroadcastBroker::new();
            let event_capture = EventCaptureEngine::new();
            let os_notification_proxy = OsNotificationProxyEngine::new();
            let pet_dock = PetDockController::new();
            let pet_bubble_extra_height = Arc::new(AtomicUsize::new(0));

            if let Ok(secret) = storage.get_or_init_local_trust_secret() {
                let _ = write_local_trust_files(
                    storage.data_dir(),
                    settings.embed_bridge_port,
                    &secret,
                    &settings.broadcast_pairing_mode,
                );
            }

            if settings.embed_bridge_enabled {
                spawn_embed_bridge(
                    app.handle().clone(),
                    storage.clone(),
                    bridge_hub.clone(),
                    broadcast_broker.clone(),
                    event_capture.clone(),
                    settings.embed_bridge_port,
                );
            }

            let tray_carousel_index = Arc::new(AtomicUsize::new(0));
            let tray_carousel_paused = Arc::new(AtomicBool::new(false));
            let tray_carousel_notify = Arc::new(Notify::new());

            app.manage(AppState {
                storage: storage.clone(),
                bridge_hub: bridge_hub.clone(),
                broadcast_broker: broadcast_broker.clone(),
                event_capture: event_capture.clone(),
                os_notification_proxy: os_notification_proxy.clone(),
                pet_dock: pet_dock.clone(),
                pet_bubble_extra_height: pet_bubble_extra_height.clone(),
                tray_carousel_index: tray_carousel_index.clone(),
                tray_carousel_paused: tray_carousel_paused.clone(),
                tray_carousel_notify: tray_carousel_notify.clone(),
            });

            // Native OS-cursor hover watchdog (100ms): drives flicker-free pop-out on hover
            // and gentle auto-retract on mouse leave using real OS cursor coordinates.
            let dock_handle = app.handle().clone();
            let dock_storage = storage.clone();
            let dock_ctrl = pet_dock.clone();
            let dock_extra = pet_bubble_extra_height.clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                    if dock_ctrl.current_state().edge == "none" {
                        continue;
                    }
                    let cur_settings = dock_storage.get_settings().unwrap_or_default();
                    let base = base_pet_window_size(&cur_settings);
                    let extra_h = dock_extra.load(Ordering::Relaxed) as f64;
                    dock_ctrl.tick_cursor_hover(&dock_handle, base, extra_h);
                }
            });

            // Cross-platform OS system notification proxy listener (macOS db2 / Windows wpndatabase / Linux D-Bus)
            spawn_os_notification_proxy_listener(
                app.handle().clone(),
                storage.clone(),
                os_notification_proxy.clone(),
                broadcast_broker.clone(),
                bridge_hub.clone(),
            );

            // Background lightweight local event capture watcher (tails newly appended AGY / Claude Code / Codex / custom logs)
            let cap_handle = app.handle().clone();
            let cap_storage = storage.clone();
            let cap_engine = event_capture.clone();
            let cap_broker = broadcast_broker.clone();
            let cap_hub = bridge_hub.clone();
            tauri::async_runtime::spawn(async move {
                // Initial seed pass so existing historical logs never spam notifications on boot
                if let (Ok(accounts), Ok(rules)) = (
                    cap_storage.list_accounts(),
                    cap_storage.get_event_capture_rules(),
                ) {
                    let _ = cap_engine.evaluate_account_transitions(&accounts, &[]);
                    let _ = cap_engine.poll_local_logs(&accounts, &rules);
                }
                loop {
                    tokio::time::sleep(std::time::Duration::from_secs(3)).await;
                    let cur_settings = cap_storage.get_settings().unwrap_or_default();
                    if !cur_settings.consent_accepted || !cur_settings.event_capture_enabled {
                        continue;
                    }
                    if let (Ok(accounts), Ok(rules)) = (
                        cap_storage.list_accounts(),
                        cap_storage.get_event_capture_rules(),
                    ) {
                        let signals = cap_engine.poll_local_logs(&accounts, &rules);
                        if !signals.is_empty() {
                            cap_engine.dispatch_signals(
                                &cap_handle,
                                &cap_broker,
                                &cap_hub,
                                &cur_settings,
                                &rules,
                                signals,
                            );
                        }
                    }
                }
            });

            // Background top menu bar (macOS status bar / system tray) quota carousel loop
            let tray_handle = app.handle().clone();
            let tray_storage = storage.clone();
            tauri::async_runtime::spawn(async move {
                // Post-launch macOS AppKit runloop sync:
                // NSStatusItem built inside `.setup()` runs before `applicationDidFinishLaunching` finishes,
                // which can leave `NSStatusBarButton` / `TrayTarget` un-laid-out until a user click occurs.
                // Re-attaching once on the live runloop + forcing a title relayout guarantees immediate visibility.
                tokio::time::sleep(std::time::Duration::from_millis(350)).await;
                #[cfg(target_os = "macos")]
                if let Some(tray) = tray_handle.tray_by_id("main-tray") {
                    let _ = tray.set_visible(false);
                    let _ = tray.set_visible(true);
                }
                sync_app_icon_for_pet(&tray_handle, &tray_storage);
                let paused0 = tray_carousel_paused.load(Ordering::Relaxed);
                let idx0 = tray_carousel_index.load(Ordering::Relaxed);
                render_tray_carousel_now(&tray_handle, &tray_storage, idx0, paused0, true);

                tokio::time::sleep(std::time::Duration::from_millis(1200)).await;
                let paused1 = tray_carousel_paused.load(Ordering::Relaxed);
                let idx1 = tray_carousel_index.load(Ordering::Relaxed);
                render_tray_carousel_now(&tray_handle, &tray_storage, idx1, paused1, true);

                loop {
                    let cur_settings = tray_storage.get_settings().unwrap_or_default();
                    let interval_secs = cur_settings.pet_carousel_interval_seconds.max(2) as u64;
                    tokio::select! {
                        _ = tokio::time::sleep(std::time::Duration::from_secs(interval_secs)) => {
                            let paused = tray_carousel_paused.load(Ordering::Relaxed);
                            let idx = if !paused && cur_settings.tray_carousel_enabled {
                                tray_carousel_index
                                    .fetch_add(1, Ordering::Relaxed)
                                    .wrapping_add(1)
                            } else {
                                tray_carousel_index.load(Ordering::Relaxed)
                            };
                            render_tray_carousel_now(&tray_handle, &tray_storage, idx, paused, false);
                        }
                        _ = tray_carousel_notify.notified() => {
                            let paused = tray_carousel_paused.load(Ordering::Relaxed);
                            let idx = tray_carousel_index.load(Ordering::Relaxed);
                            render_tray_carousel_now(&tray_handle, &tray_storage, idx, paused, true);
                        }
                    }
                }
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
        .on_menu_event(|app, event| match event.id.as_ref() {
            "pet_open_dashboard" => show_main_window(app.clone()),
            "pet_interact" => {
                let _ = app.emit("pet://trigger-interact", ());
            }
            "pet_refresh_now" => {
                let handle = app.clone();
                if let Some(state) = app.try_state::<AppState>() {
                    let storage = state.storage.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = refresh_all_internal(&handle, &storage).await;
                    });
                }
            }
            "pet_toggle_character" => {
                if let Some(state) = app.try_state::<AppState>() {
                    if let Ok(mut s) = state.storage.get_settings() {
                        s.pet_character_visible = !s.pet_character_visible;
                        if !s.pet_character_visible {
                            s.pet_carousel_enabled = true;
                        }
                        let _ = state.storage.save_settings(&s);
                        apply_pet_window_geometry(app, &s);
                        let _ = app.emit("settings://updated", &s);
                        state.bridge_hub.publish("settings-updated", &s);
                    }
                }
            }
            "pet_switch_builtin" => {
                if let Some(state) = app.try_state::<AppState>() {
                    if let Ok(mut s) = state.storage.get_settings() {
                        s.active_live2d_model_id =
                            if s.active_live2d_model_id.as_deref() == Some("builtin:starfleet") {
                                None
                            } else {
                                Some("builtin:starfleet".to_string())
                            };
                        s.pet_character_visible = true;
                        let _ = state.storage.save_settings(&s);
                        apply_pet_window_geometry(app, &s);
                        sync_app_icon_for_pet(app, &state.storage);
                        let _ = app.emit("settings://updated", &s);
                        let _ = app.emit("pet://model-selected", s.active_live2d_model_id.clone());
                        state.bridge_hub.publish("settings-updated", &s);
                    }
                }
            }
            "pet_toggle_carousel" => {
                if let Some(state) = app.try_state::<AppState>() {
                    if let Ok(mut s) = state.storage.get_settings() {
                        s.pet_carousel_enabled = !s.pet_carousel_enabled;
                        if !s.pet_carousel_enabled && !s.pet_character_visible {
                            s.pet_character_visible = true;
                        }
                        let _ = state.storage.save_settings(&s);
                        apply_pet_window_geometry(app, &s);
                        let _ = app.emit("settings://updated", &s);
                        state.bridge_hub.publish("settings-updated", &s);
                    }
                }
            }
            "pet_next_carousel" => {
                let _ = app.emit("pet://carousel-step", 1i32);
            }
            "pet_open_carousel_settings" => open_pet_carousel_settings(app.clone()),
            "pet_toggle_display_mode" => {
                if let Some(state) = app.try_state::<AppState>() {
                    if let Ok(mut s) = state.storage.get_settings() {
                        s.quota_display_mode = if s.quota_display_mode == "used" {
                            "remaining".to_string()
                        } else {
                            "used".to_string()
                        };
                        let _ = state.storage.save_settings(&s);
                        let _ = app.emit("settings://updated", &s);
                        state.bridge_hub.publish("settings-updated", &s);
                        broadcast_state_updates(app, &state.storage, &[]);
                    }
                }
            }
            "pet_toggle_always_on_top" => {
                if let Some(state) = app.try_state::<AppState>() {
                    if let Ok(mut s) = state.storage.get_settings() {
                        s.pet_always_on_top = !s.pet_always_on_top;
                        let _ = state.storage.save_settings(&s);
                        if let Some(pet) = app.get_webview_window("pet") {
                            let _ = pet.set_always_on_top(s.pet_always_on_top);
                            let _ = pet.set_visible_on_all_workspaces(true);
                        }
                        let _ = app.emit("settings://updated", &s);
                    }
                }
            }
            "pet_toggle_edge_dock" => {
                if let Some(state) = app.try_state::<AppState>() {
                    if let Ok(mut s) = state.storage.get_settings() {
                        s.pet_edge_dock_enabled = !s.pet_edge_dock_enabled;
                        let _ = state.storage.save_settings(&s);
                        apply_pet_window_geometry(app, &s);
                        let _ = app.emit("settings://updated", &s);
                    }
                }
            }
            "pet_dock_right" | "pet_dock_left" | "pet_dock_top" | "pet_dock_bottom"
            | "pet_undock" => {
                if let Some(state) = app.try_state::<AppState>() {
                    let target_edge = match event.id.as_ref() {
                        "pet_dock_right" => "right",
                        "pet_dock_left" => "left",
                        "pet_dock_top" => "top",
                        "pet_dock_bottom" => "bottom",
                        _ => "none",
                    };
                    if let Ok(mut s) = state.storage.get_settings() {
                        if target_edge != "none" && !s.pet_edge_dock_enabled {
                            s.pet_edge_dock_enabled = true;
                            let _ = state.storage.save_settings(&s);
                            let _ = app.emit("settings://updated", &s);
                        }
                        let base = base_pet_window_size(&s);
                        let extra_h = state.pet_bubble_extra_height.load(Ordering::Relaxed) as f64;
                        let _ = state
                            .pet_dock
                            .dock_to_edge(app, base, extra_h, target_edge);
                    }
                }
            }
            "pet_hide" => {
                if let Some(state) = app.try_state::<AppState>() {
                    let _ = toggle_pet_window(app.clone(), state);
                }
            }
            _ => {}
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
            show_pet_context_menu,
            set_pet_ignore_cursor,
            list_live2d_models,
            import_live2d_model_cmd,
            generate_custom_pet_pack_cmd,
            get_active_pet_pack,
            get_pet_pack_by_id,
            select_live2d_model,
            delete_live2d_model,
            test_pet_alert,
            set_pet_bubble_expanded,
            list_bridge_apps,
            create_bridge_app,
            toggle_bridge_app,
            delete_bridge_app,
            list_recent_broadcasts,
            reset_broadcast_rate_limits,
            respond_pet_broadcast,
            respond_pairing_request,
            get_local_trust_info,
            rotate_local_trust_secret,
            list_pending_pairings,
            list_event_capture_rules,
            save_event_capture_rules,
            list_watched_account_sources,
            list_captured_events,
            clear_captured_events,
            trigger_test_capture_event,
            get_os_notification_proxy_config,
            save_os_notification_proxy_config,
            get_os_notification_proxy_status,
            list_proxied_os_notifications,
            clear_proxied_os_notifications,
            open_os_notification_permission_settings_cmd,
            trigger_test_os_notification_proxy,
            get_pet_dock_state,
            begin_pet_drag,
            step_pet_drag,
            end_pet_drag,
            set_pet_dock_popout,
            set_pet_dock_hold,
            dock_pet_to_edge,
            get_system_locale,
            list_custom_locales,
            import_custom_locale,
            delete_custom_locale,
            export_locale_template,
        ])
        .run(tauri::generate_context!())
        .expect("error while running YuLiang");
}

#[cfg(test)]
mod tray_carousel_tests {
    use super::*;

    fn sample_account(
        id: &str,
        label: &str,
        mode: QuotaMode,
        currency: &str,
        remaining: Option<f64>,
        health: HealthStatus,
        enabled: bool,
    ) -> AccountRecord {
        AccountRecord {
            id: id.to_string(),
            fingerprint: format!("fp-{id}"),
            provider_id: "test".to_string(),
            provider_name: "Test".to_string(),
            category: ProviderCategory::CodingTool,
            label: label.to_string(),
            account_group: None,
            profile_dir: None,
            tags: vec![],
            masked_secret: None,
            base_url: None,
            sources: vec![],
            quota_mode: mode,
            currency: currency.to_string(),
            remaining,
            total: Some(100.0),
            used: None,
            remaining_pct: remaining,
            quota_windows: Vec::new(),
            reset_policy: ResetPolicy::None,
            reset_interval_hours: None,
            reset_day_of_month: None,
            next_reset_at: None,
            warn_threshold_pct: 20.0,
            warn_threshold_amount: None,
            remind_before_minutes: 15,
            health,
            sync_mode: SyncMode::LiveApi,
            last_synced_at: None,
            last_error: None,
            rate_limit_remaining_req: None,
            rate_limit_remaining_tok: None,
            rate_limit_reset: None,
            enabled,
            custom_probe: None,
            notes: None,
        }
    }

    #[test]
    fn tray_carousel_respects_all_and_custom_order() {
        let accounts = vec![
            sample_account("a", "Antigravity", QuotaMode::Percentage, "%", Some(85.0), HealthStatus::Healthy, true),
            sample_account("b", "DeepSeek", QuotaMode::Currency, "CNY", Some(42.8), HealthStatus::Warning, true),
            sample_account("c", "Disabled", QuotaMode::Percentage, "%", Some(10.0), HealthStatus::Critical, false),
        ];

        let mut settings = AppSettings::default();
        let all_list = select_carousel_accounts(&accounts, &settings);
        assert_eq!(all_list.len(), 2);
        assert_eq!(all_list[0].id, "a");
        assert_eq!(all_list[1].id, "b");

        settings.pet_carousel_mode = "custom".to_string();
        settings.pet_carousel_account_ids = vec!["b".to_string(), "c".to_string(), "a".to_string()];
        let custom_list = select_carousel_accounts(&accounts, &settings);
        assert_eq!(custom_list.len(), 2);
        assert_eq!(custom_list[0].id, "b");
        assert_eq!(custom_list[1].id, "a");
    }

    #[test]
    fn tray_title_formats_compact_quota_and_truncates_cjk() {
        let mut agy = sample_account(
            "a",
            "Antigravity (agy) 本地账号",
            QuotaMode::Percentage,
            "%",
            Some(85.4),
            HealthStatus::Healthy,
            true,
        );
        assert_eq!(
            format_tray_account_title(&agy, false, "remaining"),
            "🟢 AGY 85%"
        );
        assert_eq!(
            format_tray_account_title(&agy, true, "remaining"),
            "⏸ AGY 85%"
        );
        assert_eq!(
            format_tray_account_title(&agy, false, "used"),
            "🟢 AGY 用15%"
        );

        // When both 5h and 1w windows exist, menu bar stays ultra-compact (notch-safe)
        agy.quota_windows = vec![
            crate::models::QuotaWindow {
                window_id: "5h".to_string(),
                label: "5h 瞬时池".to_string(),
                kind: "5h".to_string(),
                remaining_pct: Some(85.0),
                remaining: Some(85.0),
                total: Some(100.0),
                used: Some(15.0),
                unit: "%".to_string(),
                reset_at: None,
                detail: None,
            },
            crate::models::QuotaWindow {
                window_id: "1w".to_string(),
                label: "1w 周粮仓".to_string(),
                kind: "1w".to_string(),
                remaining_pct: Some(62.0),
                remaining: Some(62.0),
                total: Some(100.0),
                used: Some(38.0),
                unit: "%".to_string(),
                reset_at: None,
                detail: None,
            },
        ];
        assert_eq!(
            format_tray_account_title(&agy, false, "remaining"),
            "🟢 AGY 85%/62%"
        );
        assert_eq!(
            format_tray_account_title(&agy, false, "used"),
            "🟢 AGY 用15%/38%"
        );

        // Multi-account clone suffix is preserved cleanly
        let mut agy_clone = agy.clone();
        agy_clone.label = "Antigravity 分身 2".to_string();
        assert_eq!(
            format_tray_account_title(&agy_clone, false, "remaining"),
            "🟢 AGY#2 85%/62%"
        );

        let mut ds = sample_account(
            "b",
            "深度求索主号测试超级长的名字",
            QuotaMode::Currency,
            "CNY",
            Some(42.8),
            HealthStatus::Warning,
            true,
        );
        ds.used = Some(17.2);
        assert_eq!(
            format_tray_account_title(&ds, false, "remaining"),
            "🟡 深度求… ¥42.8"
        );
        assert_eq!(
            format_tray_account_title(&ds, false, "used"),
            "🟡 深度求… 用¥17.2"
        );

        let local = sample_account(
            "c",
            "Ollama",
            QuotaMode::UnlimitedLocal,
            "local",
            Some(6.0),
            HealthStatus::Healthy,
            true,
        );
        assert_eq!(
            format_tray_account_title(&local, false, "remaining"),
            "🟢 Ollama 6模型"
        );
        assert_eq!(
            format_tray_account_title(&local, false, "used"),
            "🟢 Ollama 6模型"
        );
    }

    #[test]
    fn startup_window_visibility_never_opens_main_on_normal_launch() {
        // Normal launch with pet enabled: main hidden, pet visible (+ tray status bar)
        assert_eq!(compute_startup_window_visibility(true, true), (false, true));
        // Normal launch with pet hidden/disabled: both hidden (only tray/menu bar status)
        assert_eq!(compute_startup_window_visibility(true, false), (false, false));
        // First-time launch before consent: show main once for consent dialog
        assert_eq!(compute_startup_window_visibility(false, true), (true, false));
        assert_eq!(compute_startup_window_visibility(false, false), (true, false));
    }
}
