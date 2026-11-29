use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::models::AppSettings;

pub const PEEK_SIDE_W: f64 = 74.0;
pub const PEEK_SIDE_H: f64 = 108.0;
pub const PEEK_TOPBOT_W: f64 = 116.0;
pub const PEEK_TOPBOT_H: f64 = 72.0;

const SNAP_THRESHOLD_LOGICAL: f64 = 38.0;
const UNDOCK_THRESHOLD_LOGICAL: f64 = 56.0;
const PROGRAMMATIC_MOVE_GUARD_MS: u64 = 360;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PetDockState {
    /// "none" | "left" | "right" | "top" | "bottom"
    pub edge: String,
    /// true when docked AND collapsed into stealth-peek mode; false when popped out
    pub peeking: bool,
}

impl Default for PetDockState {
    fn default() -> Self {
        Self {
            edge: "none".to_string(),
            peeking: false,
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
    anchor_center_x: i32,
    anchor_center_y: i32,
    programmatic_until: Option<Instant>,
    move_seq: u64,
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
                anchor_center_x: 0,
                anchor_center_y: 0,
                programmatic_until: None,
                move_seq: 0,
            })),
        }
    }

    pub fn current_state(&self) -> PetDockState {
        let Ok(inner) = self.inner.lock() else {
            return PetDockState::default();
        };
        PetDockState {
            edge: inner.edge.clone(),
            peeking: inner.peeking,
        }
    }

    pub fn is_programmatic_move(&self) -> bool {
        let Ok(inner) = self.inner.lock() else {
            return false;
        };
        inner
            .programmatic_until
            .map(|until| Instant::now() < until)
            .unwrap_or(false)
    }

    pub fn bump_move_seq(&self) -> u64 {
        let Ok(mut inner) = self.inner.lock() else {
            return 0;
        };
        inner.move_seq = inner.move_seq.wrapping_add(1);
        inner.move_seq
    }

    pub fn current_move_seq(&self) -> u64 {
        let Ok(inner) = self.inner.lock() else {
            return 0;
        };
        inner.move_seq
    }

    fn mark_programmatic(&self) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.programmatic_until =
                Some(Instant::now() + Duration::from_millis(PROGRAMMATIC_MOVE_GUARD_MS));
        }
    }

    /// Evaluates the pet window's current position relative to its active monitor's work area.
    /// Snaps magnetically to any of the 4 screen edges (`left`, `right`, `top`, `bottom`) if within
    /// threshold, or undocks cleanly if dragged back toward the interior of the screen.
    pub fn evaluate_edge_snap(
        &self,
        app: &AppHandle,
        settings: &AppSettings,
        base_size: (f64, f64),
        bubble_extra_h: f64,
    ) -> PetDockState {
        let Some(pet) = app.get_webview_window("pet") else {
            return self.current_state();
        };

        if !settings.pet_edge_dock_enabled {
            return self.undock_if_needed(app, base_size, bubble_extra_h);
        }

        let Some((wa, scale, pos_x, pos_y, size_w, size_h)) = read_pet_monitor_metrics(&pet) else {
            return self.current_state();
        };

        let prev_edge = self.current_state().edge;
        let detected = detect_nearest_dock_edge(
            pos_x,
            pos_y,
            size_w,
            size_h,
            wa,
            scale,
            if prev_edge == "none" {
                None
            } else {
                Some(prev_edge.as_str())
            },
        );

        let center_x = pos_x + size_w / 2;
        let center_y = pos_y + size_h / 2;

        match detected {
            Some(edge) => {
                // If an interactive bubble is open, stay popped out at the edge; otherwise tuck into stealth-peek
                let should_peek = bubble_extra_h <= 0.0;
                if let Ok(mut inner) = self.inner.lock() {
                    inner.edge = edge.to_string();
                    inner.peeking = should_peek;
                    inner.anchor_center_x = center_x;
                    inner.anchor_center_y = center_y;
                }
                self.apply_geometry_internal(app, base_size, bubble_extra_h);
                let st = self.current_state();
                let _ = app.emit("pet://dock-changed", &st);
                st
            }
            None => self.undock_if_needed(app, base_size, bubble_extra_h),
        }
    }

    /// Pops the docked pet joyfully out (on mouse hover or incoming notification) or tucks it back
    /// into stealth-peek mode (on mouse leave).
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
            if inner.edge == "none" {
                return PetDockState::default();
            }
            let target_peeking = !popped_out && bubble_extra_h <= 0.0;
            if inner.peeking == target_peeking {
                false
            } else {
                inner.peeking = target_peeking;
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
                    inner.peeking = bubble_extra_h <= 0.0;
                    inner.anchor_center_x = cx;
                    inner.anchor_center_y = cy;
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
        let edge = self.current_state().edge;
        if edge != "none" {
            // Auto-popout when an interactive bubble arrives while peeking
            if bubble_extra_h > 0.0 {
                if let Ok(mut inner) = self.inner.lock() {
                    if inner.peeking {
                        inner.peeking = false;
                        let st = PetDockState {
                            edge: inner.edge.clone(),
                            peeking: false,
                        };
                        drop(inner);
                        let _ = app.emit("pet://dock-changed", &st);
                    }
                }
            }
            self.apply_geometry_internal(app, base_size, bubble_extra_h);
            return;
        }

        // Standard undocked behavior: expand upward for bubbles & restore downward
        if let Some(pet) = app.get_webview_window("pet") {
            self.mark_programmatic();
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

    fn undock_if_needed(
        &self,
        app: &AppHandle,
        base_size: (f64, f64),
        bubble_extra_h: f64,
    ) -> PetDockState {
        let was_docked = {
            let Ok(mut inner) = self.inner.lock() else {
                return PetDockState::default();
            };
            let prev = inner.edge != "none" || inner.peeking;
            inner.edge = "none".to_string();
            inner.peeking = false;
            prev
        };
        if was_docked {
            if let Some(pet) = app.get_webview_window("pet") {
                self.mark_programmatic();
                let w = if bubble_extra_h > 0.0 {
                    base_size.0.max(296.0)
                } else {
                    base_size.0
                };
                let _ = pet.set_size(tauri::LogicalSize::new(w, base_size.1 + bubble_extra_h));
                let _ = pet.set_visible_on_all_workspaces(true);
            }
            let st = PetDockState::default();
            let _ = app.emit("pet://dock-changed", &st);
            st
        } else {
            PetDockState::default()
        }
    }

    fn undock_inward(
        &self,
        app: &AppHandle,
        base_size: (f64, f64),
        bubble_extra_h: f64,
    ) -> PetDockState {
        let prev_edge = self.current_state().edge;
        let st = self.undock_if_needed(app, base_size, bubble_extra_h);
        if prev_edge != "none" {
            if let Some(pet) = app.get_webview_window("pet") {
                if let Some((wa, scale, pos_x, pos_y, _, _)) = read_pet_monitor_metrics(&pet) {
                    let nudge = (68.0 * scale).round() as i32;
                    let w_phys = (base_size.0 * scale).round() as i32;
                    let h_phys = ((base_size.1 + bubble_extra_h) * scale).round() as i32;
                    let (nx, ny) = match prev_edge.as_str() {
                        "left" => (wa.x + nudge, pos_y),
                        "right" => (wa.x + wa.w - w_phys - nudge, pos_y),
                        "top" => (pos_x, wa.y + nudge),
                        "bottom" => (pos_x, wa.y + wa.h - h_phys - nudge),
                        _ => (pos_x, pos_y),
                    };
                    let clamped_x = nx.clamp(wa.x, (wa.x + wa.w - w_phys).max(wa.x));
                    let clamped_y = ny.clamp(wa.y, (wa.y + wa.h - h_phys).max(wa.y));
                    self.mark_programmatic();
                    let _ = pet.set_position(tauri::PhysicalPosition::new(clamped_x, clamped_y));
                }
            }
        }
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
        let Some((wa, scale, _, _, _, _)) = read_pet_monitor_metrics(&pet) else {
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

        let full_w = if bubble_extra_h > 0.0 {
            base_size.0.max(296.0)
        } else {
            base_size.0
        };
        let full_h = base_size.1 + bubble_extra_h;

        let (logical_w, logical_h, phys_x, phys_y) =
            compute_docked_rect(&edge, peeking, ax, ay, (full_w, full_h), wa, scale);

        self.mark_programmatic();
        let _ = pet.set_size(tauri::LogicalSize::new(logical_w, logical_h));
        let _ = pet.set_position(tauri::PhysicalPosition::new(phys_x, phys_y));
        let _ = pet.set_visible_on_all_workspaces(true);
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
    let wa = monitor.work_area();
    let scale = pet.scale_factor().unwrap_or_else(|_| monitor.scale_factor());
    let pos = pet.outer_position().ok()?;
    let size = pet.outer_size().ok()?;
    Some((
        WorkAreaRect {
            x: wa.position.x,
            y: wa.position.y,
            w: wa.size.width as i32,
            h: wa.size.height as i32,
        },
        scale.max(0.5),
        pos.x,
        pos.y,
        size.width as i32,
        size.height as i32,
    ))
}

/// Pure 4-edge magnetic snap detection with hysteresis against the active monitor work area.
pub fn detect_nearest_dock_edge(
    win_x: i32,
    win_y: i32,
    win_w: i32,
    win_h: i32,
    wa: WorkAreaRect,
    scale: f64,
    current_edge: Option<&str>,
) -> Option<&'static str> {
    let s = scale.max(0.5);
    let dist_left = ((win_x - wa.x) as f64) / s;
    let dist_right = (((wa.x + wa.w) - (win_x + win_w)) as f64) / s;
    let dist_top = ((win_y - wa.y) as f64) / s;
    let dist_bottom = (((wa.y + wa.h) - (win_y + win_h)) as f64) / s;

    let candidates = [
        ("left", dist_left),
        ("right", dist_right),
        ("top", dist_top),
        ("bottom", dist_bottom),
    ];

    let (nearest_edge, nearest_dist) = candidates
        .iter()
        .copied()
        .min_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal))?;

    if nearest_dist <= SNAP_THRESHOLD_LOGICAL {
        return Some(nearest_edge);
    }

    if let Some(cur) = current_edge {
        if let Some((_, cur_dist)) = candidates.iter().find(|(e, _)| *e == cur) {
            if *cur_dist <= UNDOCK_THRESHOLD_LOGICAL {
                return Some(match cur {
                    "left" => "left",
                    "right" => "right",
                    "top" => "top",
                    "bottom" => "bottom",
                    _ => return None,
                });
            }
        }
    }

    None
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
    fn detects_all_four_edges_and_interior_undock_on_hidpi_monitor() {
        // 1440x900 logical @ 2x Retina => 2880x1800 physical, menu bar inset 50px
        let wa = WorkAreaRect {
            x: 0,
            y: 50,
            w: 2880,
            h: 1750,
        };
        let scale = 2.0;
        let w = 552; // 276 logical
        let h = 528; // 264 logical

        assert_eq!(detect_nearest_dock_edge(20, 600, w, h, wa, scale, None), Some("left"));
        assert_eq!(
            detect_nearest_dock_edge(2880 - w - 30, 600, w, h, wa, scale, None),
            Some("right")
        );
        assert_eq!(detect_nearest_dock_edge(1200, 70, w, h, wa, scale, None), Some("top"));
        assert_eq!(
            detect_nearest_dock_edge(1200, 1800 - h - 24, w, h, wa, scale, None),
            Some("bottom")
        );
        // Center of screen => undocked
        assert_eq!(detect_nearest_dock_edge(1100, 600, w, h, wa, scale, Some("right")), None);
    }

    #[test]
    fn keeps_right_and_bottom_edges_flush_across_peek_and_popout() {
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

        let (fw, fh, fx, fy) = compute_docked_rect("right", false, 1800, 540, (296.0, 450.0), wa, 1.0);
        assert_eq!((fw, fh), (296.0, 450.0));
        assert_eq!(fx + fw as i32, 1920);
        assert!(fy >= wa.y && fy + fh as i32 <= wa.y + wa.h);

        let (bw, bh, _bx, by) = compute_docked_rect("bottom", true, 960, 1020, (276.0, 264.0), wa, 1.0);
        assert_eq!((bw, bh), (PEEK_TOPBOT_W, PEEK_TOPBOT_H));
        assert_eq!(by + bh as i32, wa.y + wa.h);
    }
}
