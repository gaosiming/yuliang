use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::models::AppSettings;

pub const PEEK_SIDE_W: f64 = 74.0;
pub const PEEK_SIDE_H: f64 = 108.0;
pub const PEEK_TOPBOT_W: f64 = 116.0;
pub const PEEK_TOPBOT_H: f64 = 72.0;

const WINDOW_SNAP_THRESHOLD_LOGICAL: f64 = 44.0;
const CURSOR_SNAP_THRESHOLD_LOGICAL: f64 = 28.0;
const HOVER_RETRACT_DELAY_MS: u64 = 380;
const PEEK_HIT_CUSHION_LOGICAL: f64 = 10.0;
const POPOUT_HIT_CUSHION_LOGICAL: f64 = 22.0;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PetDockState {
    /// "none" | "left" | "right" | "top" | "bottom"
    pub edge: String,
    /// true when docked AND collapsed into stealth-peek mode; false when popped out
    pub peeking: bool,
    /// Live magnetic preview edge while dragging ("none" | "left" | "right" | "top" | "bottom")
    pub preview_edge: String,
    /// true while the user is actively dragging the pet window
    pub dragging: bool,
    /// "hover" | "snap" | "notify" | "manual" | "retract" | "drag"
    pub triggered_by: String,
}

impl Default for PetDockState {
    fn default() -> Self {
        Self {
            edge: "none".to_string(),
            peeking: false,
            preview_edge: "none".to_string(),
            dragging: false,
            triggered_by: "manual".to_string(),
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct WorkAreaRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

struct DockInner {
    edge: String,
    peeking: bool,
    preview_edge: String,
    dragging: bool,
    triggered_by: String,
    anchor_center_x: i32,
    anchor_center_y: i32,
    grab_offset_x: f64,
    grab_offset_y: f64,
    hover_left_since: Option<Instant>,
    hold_open: bool,
    hold_until: Option<Instant>,
}

#[derive(Clone)]
pub struct PetDockController {
    inner: Arc<Mutex<DockInner>>,
}

impl PetDockController {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(DockInner {
                edge: "none".to_string(),
                peeking: false,
                preview_edge: "none".to_string(),
                dragging: false,
                triggered_by: "manual".to_string(),
                anchor_center_x: 0,
                anchor_center_y: 0,
                grab_offset_x: 0.0,
                grab_offset_y: 0.0,
                hover_left_since: None,
                hold_open: false,
                hold_until: None,
            })),
        }
    }

    pub fn current_state(&self) -> PetDockState {
        let Ok(inner) = self.inner.lock() else {
            return PetDockState::default();
        };
        snapshot_state(&inner)
    }

    /// Holds the pet open (prevents auto-retract) while alerts, bubbles, or debug previews are visible.
    pub fn set_hold_open(&self, held: bool) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.hold_open = held;
            if held {
                inner.hover_left_since = None;
            }
        }
    }

    /// Temporarily holds the pet open (e.g. while a native right-click context menu is open).
    pub fn hold_popout_for(&self, duration: Duration) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.hold_until = Some(Instant::now() + duration);
            inner.hover_left_since = None;
        }
    }

    /// Starts a smooth OS-cursor-driven drag. Unlocks any edge dock immediately with zero snap-back.
    pub fn begin_drag(
        &self,
        app: &AppHandle,
        base_size: (f64, f64),
        bubble_extra_h: f64,
    ) -> PetDockState {
        let Some(pet) = app.get_webview_window("pet") else {
            return self.current_state();
        };
        let Ok(cursor) = app.cursor_position() else {
            return self.current_state();
        };
        let Ok(pos) = pet.outer_position() else {
            return self.current_state();
        };
        let scale = pet.scale_factor().unwrap_or(1.0).max(0.5);

        let full_w = if bubble_extra_h > 0.0 {
            base_size.0.max(296.0)
        } else {
            base_size.0
        };
        let full_h = base_size.1 + bubble_extra_h;

        let was_peeking = {
            let Ok(inner) = self.inner.lock() else {
                return self.current_state();
            };
            inner.peeking
        };

        let (grab_x, grab_y) = if was_peeking {
            // Smoothly expand from tiny peek window to full pet centered gently under the cursor
            let w_phys = full_w * scale;
            let h_phys = full_h * scale;
            let gx = w_phys * 0.5;
            let gy = h_phys * 0.42;
            let new_x = (cursor.x - gx).round() as i32;
            let new_y = (cursor.y - gy).round() as i32;
            let _ = pet.set_size(tauri::LogicalSize::new(full_w, full_h));
            let _ = pet.set_position(tauri::PhysicalPosition::new(new_x, new_y));
            (gx, gy)
        } else {
            (cursor.x - (pos.x as f64), cursor.y - (pos.y as f64))
        };

        let st = {
            let Ok(mut inner) = self.inner.lock() else {
                return self.current_state();
            };
            inner.dragging = true;
            inner.edge = "none".to_string();
            inner.peeking = false;
            inner.preview_edge = "none".to_string();
            inner.triggered_by = "drag".to_string();
            inner.grab_offset_x = grab_x;
            inner.grab_offset_y = grab_y;
            inner.hover_left_since = None;
            snapshot_state(&inner)
        };
        let _ = app.emit("pet://dock-changed", &st);
        st
    }

    /// Moves the pet smoothly with the OS cursor during drag and computes live magnetic edge preview.
    pub fn step_drag(
        &self,
        app: &AppHandle,
        settings: &AppSettings,
        base_size: (f64, f64),
        bubble_extra_h: f64,
    ) -> PetDockState {
        let Some(pet) = app.get_webview_window("pet") else {
            return self.current_state();
        };
        let (is_dragging, gx, gy, prev_preview) = {
            let Ok(inner) = self.inner.lock() else {
                return self.current_state();
            };
            (
                inner.dragging,
                inner.grab_offset_x,
                inner.grab_offset_y,
                inner.preview_edge.clone(),
            )
        };
        if !is_dragging {
            return self.current_state();
        }
        let Ok(cursor) = app.cursor_position() else {
            return self.current_state();
        };

        let new_x = (cursor.x - gx).round() as i32;
        let new_y = (cursor.y - gy).round() as i32;
        let _ = pet.set_position(tauri::PhysicalPosition::new(new_x, new_y));

        let preview = if settings.pet_edge_dock_enabled {
            let monitor = app
                .monitor_from_point(cursor.x, cursor.y)
                .ok()
                .flatten()
                .or_else(|| pet.current_monitor().ok().flatten())
                .or_else(|| pet.primary_monitor().ok().flatten());
            if let Some(m) = monitor {
                let wa = work_area_from_monitor(&m);
                let scale = pet.scale_factor().unwrap_or_else(|_| m.scale_factor()).max(0.5);
                let full_w = if bubble_extra_h > 0.0 {
                    base_size.0.max(296.0)
                } else {
                    base_size.0
                };
                let full_h = base_size.1 + bubble_extra_h;
                let w_phys = (full_w * scale).round() as i32;
                let h_phys = (full_h * scale).round() as i32;
                detect_magnetic_edge_with_cursor(
                    new_x,
                    new_y,
                    w_phys,
                    h_phys,
                    cursor.x,
                    cursor.y,
                    wa,
                    scale,
                )
                .unwrap_or("none")
                .to_string()
            } else {
                "none".to_string()
            }
        } else {
            "none".to_string()
        };

        let mut changed = false;
        let st = {
            let Ok(mut inner) = self.inner.lock() else {
                return self.current_state();
            };
            if inner.preview_edge != preview {
                inner.preview_edge = preview;
                changed = true;
            }
            snapshot_state(&inner)
        };
        if changed {
            let _ = app.emit("pet://dock-changed", &st);
        }
        let _ = prev_preview;
        st
    }

    /// Finalizes a drag on mouse release. If dropped near an edge, snaps flush to that edge and
    /// stays visible (`peeking = false`) until the user moves the cursor away (zero sudden shrink!).
    pub fn end_drag(
        &self,
        app: &AppHandle,
        settings: &AppSettings,
        base_size: (f64, f64),
        bubble_extra_h: f64,
    ) -> PetDockState {
        let Some(pet) = app.get_webview_window("pet") else {
            return self.current_state();
        };
        let cursor = app.cursor_position().ok();
        let pos = pet.outer_position().ok();
        let size = pet.outer_size().ok();

        let monitor = cursor
            .and_then(|c| app.monitor_from_point(c.x, c.y).ok().flatten())
            .or_else(|| pet.current_monitor().ok().flatten())
            .or_else(|| pet.primary_monitor().ok().flatten());

        let detected_edge = if settings.pet_edge_dock_enabled {
            match (monitor.as_ref(), pos, size) {
                (Some(m), Some(p), Some(sz)) => {
                    let wa = work_area_from_monitor(m);
                    let scale = pet.scale_factor().unwrap_or_else(|_| m.scale_factor()).max(0.5);
                    let (cx, cy) = cursor
                        .map(|c| (c.x, c.y))
                        .unwrap_or((p.x as f64 + sz.width as f64 * 0.5, p.y as f64 + sz.height as f64 * 0.5));
                    detect_magnetic_edge_with_cursor(
                        p.x,
                        p.y,
                        sz.width as i32,
                        sz.height as i32,
                        cx,
                        cy,
                        wa,
                        scale,
                    )
                }
                _ => None,
            }
        } else {
            None
        };

        let (cx, cy) = match (pos, size) {
            (Some(p), Some(sz)) => (p.x + (sz.width as i32) / 2, p.y + (sz.height as i32) / 2),
            _ => (0, 0),
        };

        let st = {
            let Ok(mut inner) = self.inner.lock() else {
                return self.current_state();
            };
            inner.dragging = false;
            inner.preview_edge = "none".to_string();
            inner.hover_left_since = None;
            if let Some(edge) = detected_edge {
                inner.edge = edge.to_string();
                // Stay popped out gently after dropping while cursor is still on the pet;
                // the OS-cursor hover watchdog will smoothly tuck it in once cursor moves away!
                inner.peeking = false;
                inner.triggered_by = "snap".to_string();
                inner.anchor_center_x = cx;
                inner.anchor_center_y = cy;
                // Brief 650ms grace so the user sees the clean snap before any tuck-in
                inner.hold_until = Some(Instant::now() + Duration::from_millis(650));
            } else {
                inner.edge = "none".to_string();
                inner.peeking = false;
                inner.triggered_by = "drag".to_string();
            }
            snapshot_state(&inner)
        };

        if st.edge != "none" {
            self.apply_geometry_internal(app, base_size, bubble_extra_h);
        }
        let _ = app.emit("pet://dock-changed", &st);
        st
    }

    /// Native OS-cursor hover watchdog tick (runs every 100ms).
    /// Reliably drives hover pop-out and smooth mouse-leave auto-retract without DOM flicker.
    pub fn tick_cursor_hover(
        &self,
        app: &AppHandle,
        base_size: (f64, f64),
        bubble_extra_h: f64,
    ) {
        let Some(pet) = app.get_webview_window("pet") else {
            return;
        };
        if !pet.is_visible().unwrap_or(false) {
            return;
        }

        let (edge, peeking, dragging, hold_open, hold_until) = {
            let Ok(inner) = self.inner.lock() else {
                return;
            };
            (
                inner.edge.clone(),
                inner.peeking,
                inner.dragging,
                inner.hold_open,
                inner.hold_until,
            )
        };

        if edge == "none" || dragging {
            return;
        }

        let Ok(cursor) = app.cursor_position() else {
            return;
        };
        let Ok(pos) = pet.outer_position() else {
            return;
        };
        let Ok(size) = pet.outer_size() else {
            return;
        };
        let scale = pet.scale_factor().unwrap_or(1.0).max(0.5);

        let cushion = if peeking {
            PEEK_HIT_CUSHION_LOGICAL * scale
        } else {
            POPOUT_HIT_CUSHION_LOGICAL * scale
        };

        let inside = is_cursor_inside_rect(
            cursor.x,
            cursor.y,
            pos.x,
            pos.y,
            size.width as i32,
            size.height as i32,
            cushion,
        );

        let held_by_timer = hold_until.map(|t| Instant::now() < t).unwrap_or(false);
        let must_stay_open = bubble_extra_h > 0.0 || hold_open || held_by_timer;

        if peeking {
            if inside || must_stay_open {
                let trigger = if inside { "hover" } else { "notify" };
                let st = {
                    let Ok(mut inner) = self.inner.lock() else {
                        return;
                    };
                    inner.peeking = false;
                    inner.triggered_by = trigger.to_string();
                    inner.hover_left_since = None;
                    snapshot_state(&inner)
                };
                self.apply_geometry_internal(app, base_size, bubble_extra_h);
                let _ = app.emit("pet://dock-changed", &st);
            }
            return;
        }

        // Currently popped out while docked:
        if inside || must_stay_open {
            if let Ok(mut inner) = self.inner.lock() {
                inner.hover_left_since = None;
            }
            return;
        }

        // Cursor is outside the popped-out pet and nothing is holding it open
        let should_retract = {
            let Ok(mut inner) = self.inner.lock() else {
                return;
            };
            let now = Instant::now();
            match inner.hover_left_since {
                None => {
                    inner.hover_left_since = Some(now);
                    false
                }
                Some(since) => {
                    if now.duration_since(since) >= Duration::from_millis(HOVER_RETRACT_DELAY_MS) {
                        inner.peeking = true;
                        inner.triggered_by = "retract".to_string();
                        inner.hover_left_since = None;
                        true
                    } else {
                        false
                    }
                }
            }
        };

        if should_retract {
            self.apply_geometry_internal(app, base_size, bubble_extra_h);
            let st = self.current_state();
            let _ = app.emit("pet://dock-changed", &st);
        }
    }

    /// Manually sets popped_out state (e.g. from hover enter or notification arrival).
    pub fn set_popout(
        &self,
        app: &AppHandle,
        base_size: (f64, f64),
        bubble_extra_h: f64,
        popped_out: bool,
    ) -> PetDockState {
        let changed = {
            let Ok(mut inner) = self.inner.lock() else {
                return self.current_state();
            };
            if inner.edge == "none" || inner.dragging {
                return snapshot_state(&inner);
            }
            let target_peeking = !popped_out && bubble_extra_h <= 0.0 && !inner.hold_open;
            if inner.peeking == target_peeking {
                false
            } else {
                inner.peeking = target_peeking;
                inner.triggered_by = if popped_out { "hover" } else { "retract" }.to_string();
                inner.hover_left_since = None;
                true
            }
        };

        if changed {
            self.apply_geometry_internal(app, base_size, bubble_extra_h);
            let st = self.current_state();
            let _ = app.emit("pet://dock-changed", &st);
            st
        } else {
            self.current_state()
        }
    }

    /// Explicitly docks the pet to `"left" | "right" | "top" | "bottom"` (or `"none"` to undock).
    pub fn dock_to_edge(
        &self,
        app: &AppHandle,
        base_size: (f64, f64),
        bubble_extra_h: f64,
        target_edge: &str,
    ) -> PetDockState {
        let clean = match target_edge.trim().to_lowercase().as_str() {
            "left" => "left",
            "right" => "right",
            "top" => "top",
            "bottom" => "bottom",
            _ => "none",
        };

        if clean == "none" {
            return self.undock_inward(app, base_size, bubble_extra_h);
        }

        if let Some(pet) = app.get_webview_window("pet") {
            if let Some((wa, _scale, pos_x, pos_y, size_w, size_h)) = read_pet_monitor_metrics(&pet)
            {
                let cx = if size_w > 0 {
                    pos_x + size_w / 2
                } else {
                    wa.x + wa.w / 2
                };
                let cy = if size_h > 0 {
                    pos_y + size_h / 2
                } else {
                    wa.y + wa.h / 2
                };
                if let Ok(mut inner) = self.inner.lock() {
                    inner.edge = clean.to_string();
                    inner.peeking = bubble_extra_h <= 0.0 && !inner.hold_open;
                    inner.preview_edge = "none".to_string();
                    inner.dragging = false;
                    inner.triggered_by = "manual".to_string();
                    inner.anchor_center_x = cx;
                    inner.anchor_center_y = cy;
                    inner.hover_left_since = None;
                    inner.hold_until = None;
                }
            }
        }

        self.apply_geometry_internal(app, base_size, bubble_extra_h);
        let st = self.current_state();
        let _ = app.emit("pet://dock-changed", &st);
        st
    }

    /// Re-applies exact docked or undocked pet window geometry (called on settings change or bubble expansion).
    pub fn sync_geometry(
        &self,
        app: &AppHandle,
        base_size: (f64, f64),
        bubble_extra_h: f64,
        prev_bubble_extra_h: f64,
    ) {
        let (edge, dragging) = {
            let Ok(inner) = self.inner.lock() else {
                return;
            };
            (inner.edge.clone(), inner.dragging)
        };
        if dragging {
            return;
        }
        if edge != "none" {
            if bubble_extra_h > 0.0 {
                let emitted = {
                    let Ok(mut inner) = self.inner.lock() else {
                        return;
                    };
                    if inner.peeking {
                        inner.peeking = false;
                        inner.triggered_by = "notify".to_string();
                        inner.hover_left_since = None;
                        Some(snapshot_state(&inner))
                    } else {
                        None
                    }
                };
                if let Some(st) = emitted {
                    let _ = app.emit("pet://dock-changed", &st);
                }
            }
            self.apply_geometry_internal(app, base_size, bubble_extra_h);
            return;
        }

        // Standard undocked behavior: expand upward for bubbles & restore downward
        if let Some(pet) = app.get_webview_window("pet") {
            let scale = pet.scale_factor().unwrap_or(1.0);
            let delta_logical = bubble_extra_h - prev_bubble_extra_h;
            if delta_logical.abs() > 0.5 {
                let delta_physical = (delta_logical * scale).round() as i32;
                if let Ok(pos) = pet.outer_position() {
                    let new_y = (pos.y - delta_physical).max(0);
                    let _ = pet.set_position(tauri::PhysicalPosition::new(pos.x, new_y));
                }
            }
            let w = if bubble_extra_h > 0.0 {
                base_size.0.max(296.0)
            } else {
                base_size.0
            };
            let _ = pet.set_size(tauri::LogicalSize::new(w, base_size.1 + bubble_extra_h));
            let _ = pet.set_visible_on_all_workspaces(true);
        }
    }

    fn undock_inward(
        &self,
        app: &AppHandle,
        base_size: (f64, f64),
        bubble_extra_h: f64,
    ) -> PetDockState {
        let prev_edge = self.current_state().edge;
        let st = {
            let Ok(mut inner) = self.inner.lock() else {
                return PetDockState::default();
            };
            inner.edge = "none".to_string();
            inner.peeking = false;
            inner.preview_edge = "none".to_string();
            inner.dragging = false;
            inner.triggered_by = "manual".to_string();
            inner.hover_left_since = None;
            snapshot_state(&inner)
        };

        if let Some(pet) = app.get_webview_window("pet") {
            let w = if bubble_extra_h > 0.0 {
                base_size.0.max(296.0)
            } else {
                base_size.0
            };
            let h = base_size.1 + bubble_extra_h;
            let _ = pet.set_size(tauri::LogicalSize::new(w, h));
            if prev_edge != "none" {
                if let Some((wa, scale, pos_x, pos_y, _, _)) = read_pet_monitor_metrics(&pet) {
                    let nudge = (72.0 * scale).round() as i32;
                    let w_phys = (w * scale).round() as i32;
                    let h_phys = (h * scale).round() as i32;
                    let (nx, ny) = match prev_edge.as_str() {
                        "left" => (wa.x + nudge, pos_y),
                        "right" => (wa.x + wa.w - w_phys - nudge, pos_y),
                        "top" => (pos_x, wa.y + nudge),
                        "bottom" => (pos_x, wa.y + wa.h - h_phys - nudge),
                        _ => (pos_x, pos_y),
                    };
                    let clamped_x = nx.clamp(wa.x, (wa.x + wa.w - w_phys).max(wa.x));
                    let clamped_y = ny.clamp(wa.y, (wa.y + wa.h - h_phys).max(wa.y));
                    let _ = pet.set_position(tauri::PhysicalPosition::new(clamped_x, clamped_y));
                }
            }
            let _ = pet.set_visible_on_all_workspaces(true);
        }
        let _ = app.emit("pet://dock-changed", &st);
        st
    }

    fn apply_geometry_internal(
        &self,
        app: &AppHandle,
        base_size: (f64, f64),
        bubble_extra_h: f64,
    ) {
        let Some(pet) = app.get_webview_window("pet") else {
            return;
        };
        let (edge, peeking, ax, ay) = {
            let Ok(inner) = self.inner.lock() else {
                return;
            };
            (
                inner.edge.clone(),
                inner.peeking,
                inner.anchor_center_x,
                inner.anchor_center_y,
            )
        };
        if edge == "none" {
            return;
        }
        let monitor = app
            .monitor_from_point(ax as f64, ay as f64)
            .ok()
            .flatten()
            .or_else(|| pet.current_monitor().ok().flatten())
            .or_else(|| pet.primary_monitor().ok().flatten());
        let Some(m) = monitor else {
            return;
        };
        let wa = work_area_from_monitor(&m);
        let scale = pet.scale_factor().unwrap_or_else(|_| m.scale_factor()).max(0.5);

        let full_w = if bubble_extra_h > 0.0 {
            base_size.0.max(296.0)
        } else {
            base_size.0
        };
        let full_h = base_size.1 + bubble_extra_h;

        let (logical_w, logical_h, phys_x, phys_y) =
            compute_docked_rect(&edge, peeking, ax, ay, (full_w, full_h), wa, scale);

        let _ = pet.set_size(tauri::LogicalSize::new(logical_w, logical_h));
        let _ = pet.set_position(tauri::PhysicalPosition::new(phys_x, phys_y));
        let _ = pet.set_visible_on_all_workspaces(true);
    }
}

fn snapshot_state(inner: &DockInner) -> PetDockState {
    PetDockState {
        edge: inner.edge.clone(),
        peeking: inner.peeking,
        preview_edge: inner.preview_edge.clone(),
        dragging: inner.dragging,
        triggered_by: inner.triggered_by.clone(),
    }
}

fn work_area_from_monitor(m: &tauri::Monitor) -> WorkAreaRect {
    let wa = m.work_area();
    WorkAreaRect {
        x: wa.position.x,
        y: wa.position.y,
        w: wa.size.width as i32,
        h: wa.size.height as i32,
    }
}

fn read_pet_monitor_metrics(
    pet: &tauri::WebviewWindow,
) -> Option<(WorkAreaRect, f64, i32, i32, i32, i32)> {
    let monitor = pet
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| pet.primary_monitor().ok().flatten())?;
    let wa = work_area_from_monitor(&monitor);
    let scale = pet.scale_factor().unwrap_or_else(|_| monitor.scale_factor()).max(0.5);
    let pos = pet.outer_position().ok()?;
    let size = pet.outer_size().ok()?;
    Some((wa, scale, pos.x, pos.y, size.width as i32, size.height as i32))
}

/// Checks both window bounds AND actual OS cursor proximity against all 4 edges of the monitor work area.
/// Eliminates edge detection inaccuracies caused by transparent mascot padding or multi-monitor borders.
pub fn detect_magnetic_edge_with_cursor(
    win_x: i32,
    win_y: i32,
    win_w: i32,
    win_h: i32,
    cursor_x: f64,
    cursor_y: f64,
    wa: WorkAreaRect,
    scale: f64,
) -> Option<&'static str> {
    let s = scale.max(0.5);

    // 1. Cursor proximity to work_area edges (strongest intent signal: user pushed cursor right to the screen border!)
    let cur_left = (cursor_x - wa.x as f64) / s;
    let cur_right = ((wa.x + wa.w) as f64 - cursor_x) / s;
    let cur_top = (cursor_y - wa.y as f64) / s;
    let cur_bottom = ((wa.y + wa.h) as f64 - cursor_y) / s;

    let cursor_candidates = [
        ("left", cur_left),
        ("right", cur_right),
        ("top", cur_top),
        ("bottom", cur_bottom),
    ];
    if let Some((edge, dist)) = cursor_candidates
        .iter()
        .copied()
        .min_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal))
    {
        if dist <= CURSOR_SNAP_THRESHOLD_LOGICAL {
            return Some(edge);
        }
    }

    // 2. Window edge proximity (accounts for ~24px transparent mascot margin cleanly)
    let win_left = ((win_x - wa.x) as f64) / s;
    let win_right = (((wa.x + wa.w) - (win_x + win_w)) as f64) / s;
    let win_top = ((win_y - wa.y) as f64) / s;
    let win_bottom = (((wa.y + wa.h) - (win_y + win_h)) as f64) / s;

    let win_candidates = [
        ("left", win_left),
        ("right", win_right),
        ("top", win_top),
        ("bottom", win_bottom),
    ];
    let (nearest_edge, nearest_dist) = win_candidates
        .iter()
        .copied()
        .min_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal))?;

    if nearest_dist <= WINDOW_SNAP_THRESHOLD_LOGICAL {
        Some(nearest_edge)
    } else {
        None
    }
}

pub fn is_cursor_inside_rect(
    cursor_x: f64,
    cursor_y: f64,
    rect_x: i32,
    rect_y: i32,
    rect_w: i32,
    rect_h: i32,
    cushion_phys: f64,
) -> bool {
    let left = rect_x as f64 - cushion_phys;
    let right = (rect_x + rect_w) as f64 + cushion_phys;
    let top = rect_y as f64 - cushion_phys;
    let bottom = (rect_y + rect_h) as f64 + cushion_phys;
    cursor_x >= left && cursor_x <= right && cursor_y >= top && cursor_y <= bottom
}

/// Computes exact `(logical_w, logical_h, phys_x, phys_y)` anchored flush to the docked edge.
pub fn compute_docked_rect(
    edge: &str,
    peeking: bool,
    anchor_center_x: i32,
    anchor_center_y: i32,
    full_size: (f64, f64),
    wa: WorkAreaRect,
    scale: f64,
) -> (f64, f64, i32, i32) {
    let (logical_w, logical_h) = if peeking {
        match edge {
            "left" | "right" => (PEEK_SIDE_W, PEEK_SIDE_H),
            "top" | "bottom" => (PEEK_TOPBOT_W, PEEK_TOPBOT_H),
            _ => full_size,
        }
    } else {
        full_size
    };

    let w_phys = (logical_w * scale).round() as i32;
    let h_phys = (logical_h * scale).round() as i32;

    let clamp_x = |x: i32| x.clamp(wa.x, (wa.x + wa.w - w_phys).max(wa.x));
    let clamp_y = |y: i32| y.clamp(wa.y, (wa.y + wa.h - h_phys).max(wa.y));

    let (phys_x, phys_y) = match edge {
        "left" => (wa.x, clamp_y(anchor_center_y - h_phys / 2)),
        "right" => (wa.x + wa.w - w_phys, clamp_y(anchor_center_y - h_phys / 2)),
        "top" => (clamp_x(anchor_center_x - w_phys / 2), wa.y),
        "bottom" => (clamp_x(anchor_center_x - w_phys / 2), wa.y + wa.h - h_phys),
        _ => (
            clamp_x(anchor_center_x - w_phys / 2),
            clamp_y(anchor_center_y - h_phys / 2),
        ),
    };

    (logical_w, logical_h, phys_x, phys_y)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_all_four_edges_via_window_and_cursor_on_hidpi_monitor() {
        let wa = WorkAreaRect {
            x: 0,
            y: 50,
            w: 2880,
            h: 1750,
        };
        let scale = 2.0;
        let w = 552;
        let h = 528;

        assert_eq!(
            detect_magnetic_edge_with_cursor(20, 600, w, h, 200.0, 800.0, wa, scale),
            Some("left")
        );
        assert_eq!(
            detect_magnetic_edge_with_cursor(2880 - w - 30, 600, w, h, 2600.0, 800.0, wa, scale),
            Some("right")
        );
        assert_eq!(
            detect_magnetic_edge_with_cursor(1200, 70, w, h, 1400.0, 200.0, wa, scale),
            Some("top")
        );
        assert_eq!(
            detect_magnetic_edge_with_cursor(1200, 1800 - h - 24, w, h, 1400.0, 1600.0, wa, scale),
            Some("bottom")
        );
        // Cursor pushed straight to right border snaps right even if window has transparent padding
        assert_eq!(
            detect_magnetic_edge_with_cursor(2150, 600, w, h, 2860.0, 800.0, wa, scale),
            Some("right")
        );
        // Center of screen => free floating
        assert_eq!(
            detect_magnetic_edge_with_cursor(1100, 600, w, h, 1350.0, 820.0, wa, scale),
            None
        );
    }

    #[test]
    fn hover_hit_test_respects_cushion_and_keeps_edges_flush() {
        assert!(is_cursor_inside_rect(1850.0, 500.0, 1846, 460, 74, 108, 10.0));
        assert!(is_cursor_inside_rect(1838.0, 500.0, 1846, 460, 74, 108, 10.0));
        assert!(!is_cursor_inside_rect(1820.0, 500.0, 1846, 460, 74, 108, 10.0));

        let wa = WorkAreaRect {
            x: 0,
            y: 25,
            w: 1920,
            h: 1055,
        };
        let (pw, ph, px, py) = compute_docked_rect("right", true, 1800, 540, (276.0, 264.0), wa, 1.0);
        assert_eq!((pw, ph), (PEEK_SIDE_W, PEEK_SIDE_H));
        assert_eq!(px + pw as i32, 1920);
        assert_eq!(py + ph as i32 / 2, 540);
    }
}
