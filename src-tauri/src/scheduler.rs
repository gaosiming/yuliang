use chrono::{DateTime, Local, Timelike, Utc};
use uuid::Uuid;

use crate::models::{
    AccountRecord, AppSettings, DashboardSummary, HealthStatus, PetAlertEvent, PetMood,
    PetStatePayload, QuotaMode,
};
use crate::scanners::current_platform_name;
use crate::storage::AppStorage;

pub fn build_dashboard_summary(
    accounts: &[AccountRecord],
    settings: &AppSettings,
) -> DashboardSummary {
    let mut healthy_count = 0usize;
    let mut warning_count = 0usize;
    let mut critical_count = 0usize;
    let mut auth_error_count = 0usize;
    let mut total_usd = 0.0f64;

    let mut soonest: Option<(DateTime<Utc>, String, String)> = None;
    let now = Utc::now();

    for acc in accounts.iter().filter(|a| a.enabled) {
        match acc.health {
            HealthStatus::Healthy => healthy_count += 1,
            HealthStatus::Warning => warning_count += 1,
            HealthStatus::Critical => critical_count += 1,
            HealthStatus::AuthError => auth_error_count += 1,
            _ => {}
        }

        if acc.quota_mode == QuotaMode::Currency {
            if let Some(rem) = acc.remaining {
                if acc.currency.eq_ignore_ascii_case("CNY") || acc.currency == "¥" {
                    total_usd += rem / settings.usd_to_cny_rate.max(0.1);
                } else {
                    total_usd += rem;
                }
            }
        }

        if let Some(reset_str) = &acc.next_reset_at {
            if let Ok(dt) = DateTime::parse_from_rfc3339(reset_str) {
                let utc = dt.with_timezone(&Utc);
                if utc > now {
                    if soonest.as_ref().map_or(true, |(cur, _, _)| utc < *cur) {
                        soonest = Some((utc, acc.label.clone(), reset_str.clone()));
                    }
                }
            }
        }
    }

    let total_cny = total_usd * settings.usd_to_cny_rate;
    DashboardSummary {
        total_accounts: accounts.iter().filter(|a| a.enabled).count(),
        healthy_count,
        warning_count,
        critical_count,
        auth_error_count,
        total_usd_equivalent: (total_usd * 100.0).round() / 100.0,
        total_cny_equivalent: (total_cny * 100.0).round() / 100.0,
        soonest_reset_account: soonest.as_ref().map(|x| x.1.clone()),
        soonest_reset_at: soonest.as_ref().map(|x| x.2.clone()),
        platform: current_platform_name(),
    }
}

pub fn compute_pet_state(
    accounts: &[AccountRecord],
    settings: &AppSettings,
) -> PetStatePayload {
    let enabled: Vec<&AccountRecord> = accounts.iter().filter(|a| a.enabled).collect();
    let now = Utc::now();

    let lowest = enabled
        .iter()
        .filter_map(|a| a.remaining_pct.map(|pct| (pct, *a)))
        .min_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));

    let soonest_reset = enabled
        .iter()
        .filter_map(|a| {
            a.next_reset_at.as_deref().and_then(|s| {
                DateTime::parse_from_rfc3339(s).ok().and_then(|dt| {
                    let secs = dt.with_timezone(&Utc).signed_duration_since(now).num_seconds();
                    if secs > 0 {
                        Some((secs, a.label.clone()))
                    } else {
                        None
                    }
                })
            })
        })
        .min_by_key(|x| x.0);

    let has_auth_err = enabled.iter().any(|a| a.health == HealthStatus::AuthError);
    let has_critical = enabled.iter().any(|a| a.health == HealthStatus::Critical);
    let has_warning = enabled.iter().any(|a| a.health == HealthStatus::Warning);

    let (mood, headline, subtext) = if enabled.is_empty() {
        (
            PetMood::Normal,
            "还没有接入大模型账号".to_string(),
            "点击我打开面板，一键扫描本机账号".to_string(),
        )
    } else if settings.offline_mode {
        (
            PetMood::Offline,
            format!("离线守护中 · {} 个账号", enabled.len()),
            soonest_reset
                .as_ref()
                .map(|(s, l)| format!("{l} · {} 后重置", format_duration(*s)))
                .unwrap_or_else(|| "展示本地缓存与倒计时".to_string()),
        )
    } else if has_auth_err {
        let label = enabled
            .iter()
            .find(|a| a.health == HealthStatus::AuthError)
            .map(|a| a.label.clone())
            .unwrap_or_default();
        (
            PetMood::Alert,
            format!("{label} 鉴权失效！"),
            "请检查 API Key 是否过期或被吊销".to_string(),
        )
    } else if has_critical {
        let label = lowest
            .map(|(p, a)| format!("{} 仅剩 {:.0}%", a.label, p))
            .unwrap_or_else(|| "有账号额度告急".to_string());
        (
            PetMood::Alert,
            label,
            "建议切换备用账号或等待额度重置".to_string(),
        )
    } else if has_warning {
        let label = lowest
            .map(|(p, a)| format!("{} 余量偏低 ({:.0}%)", a.label, p))
            .unwrap_or_else(|| "有账号余量偏低".to_string());
        (
            PetMood::Sleepy,
            label,
            soonest_reset
                .as_ref()
                .map(|(s, l)| format!("最近重置: {l} ({})", format_duration(*s)))
                .unwrap_or_else(|| "注意控制调用消耗".to_string()),
        )
    } else {
        let sub = soonest_reset
            .as_ref()
            .map(|(s, l)| format!("{l} 将在 {} 后重置", format_duration(*s)))
            .unwrap_or_else(|| format!("全部 {} 个账号运行健康", enabled.len()));
        (PetMood::Happy, "所有大模型额度充裕 ✨".to_string(), sub)
    };

    PetStatePayload {
        mood,
        headline,
        subtext,
        lowest_account_label: lowest.map(|(_, a)| a.label.clone()),
        lowest_pct: lowest.map(|(p, _)| p),
        next_reset_label: soonest_reset.as_ref().map(|(_, l)| l.clone()),
        next_reset_seconds: soonest_reset.as_ref().map(|(s, _)| *s),
        offline_mode: settings.offline_mode,
        active_model_id: settings.active_live2d_model_id.clone(),
    }
}

pub fn evaluate_alerts(
    storage: &AppStorage,
    accounts: &[AccountRecord],
    settings: &AppSettings,
    reset_triggered_ids: &[String],
) -> Vec<PetAlertEvent> {
    if is_in_quiet_hours(settings) {
        return Vec::new();
    }

    let now = Utc::now();
    let mut alerts = Vec::new();

    for acc in accounts.iter().filter(|a| a.enabled) {
        // 1. Reset completed celebration
        if reset_triggered_ids.contains(&acc.id) {
            let key = format!("reset_done:{}:{}", acc.id, now.format("%Y-%m-%d-%H"));
            if storage.should_fire_alert(&key, 30).unwrap_or(false) {
                alerts.push(PetAlertEvent {
                    id: Uuid::new_v4().to_string(),
                    account_id: acc.id.clone(),
                    account_label: acc.label.clone(),
                    kind: "reset_done".to_string(),
                    title: format!("🎉 {} 额度已重置", acc.label),
                    message: "新一轮配额已满血恢复，可以继续畅快调用！".to_string(),
                    mood: PetMood::Celebrate,
                    created_at: now.to_rfc3339(),
                });
            }
        }

        // 2. Auth error alert
        if acc.health == HealthStatus::AuthError {
            let key = format!("auth_err:{}", acc.id);
            if storage.should_fire_alert(&key, 120).unwrap_or(false) {
                alerts.push(PetAlertEvent {
                    id: Uuid::new_v4().to_string(),
                    account_id: acc.id.clone(),
                    account_label: acc.label.clone(),
                    kind: "auth_error".to_string(),
                    title: format!("⚠️ {} 凭证失效", acc.label),
                    message: acc
                        .last_error
                        .clone()
                        .unwrap_or_else(|| "API Key 鉴权失败，请检查配置".to_string()),
                    mood: PetMood::Alert,
                    created_at: now.to_rfc3339(),
                });
            }
        }

        // 3. Low quota / balance alert
        if matches!(acc.health, HealthStatus::Warning | HealthStatus::Critical) {
            let key = format!("low_quota:{}:{:?}", acc.id, acc.health);
            if storage.should_fire_alert(&key, 90).unwrap_or(false) {
                let detail = if let Some(pct) = acc.remaining_pct {
                    format!("当前剩余比例 {:.1}%", pct)
                } else if let Some(rem) = acc.remaining {
                    format!("当前剩余 {:.2} {}", rem, acc.currency)
                } else {
                    "已触发预警阈值".to_string()
                };
                alerts.push(PetAlertEvent {
                    id: Uuid::new_v4().to_string(),
                    account_id: acc.id.clone(),
                    account_label: acc.label.clone(),
                    kind: "low_quota".to_string(),
                    title: format!("🔋 {} 额度预警", acc.label),
                    message: detail,
                    mood: if acc.health == HealthStatus::Critical {
                        PetMood::Alert
                    } else {
                        PetMood::Sleepy
                    },
                    created_at: now.to_rfc3339(),
                });
            }
        }

        // 4. Approaching reset reminder
        if let Some(reset_str) = &acc.next_reset_at {
            if let Ok(dt) = DateTime::parse_from_rfc3339(reset_str) {
                let mins = dt.with_timezone(&Utc).signed_duration_since(now).num_minutes();
                if mins > 0 && mins <= acc.remind_before_minutes as i64 {
                    let key = format!("reset_soon:{}:{}", acc.id, reset_str);
                    if storage.should_fire_alert(&key, 60).unwrap_or(false) {
                        alerts.push(PetAlertEvent {
                            id: Uuid::new_v4().to_string(),
                            account_id: acc.id.clone(),
                            account_label: acc.label.clone(),
                            kind: "reset_soon".to_string(),
                            title: format!("⏰ {} 即将重置", acc.label),
                            message: format!("还有约 {} 分钟重置额度，未用完的周期额度记得合理利用！", mins),
                            mood: PetMood::Celebrate,
                            created_at: now.to_rfc3339(),
                        });
                    }
                }
            }
        }
    }

    alerts
}

fn is_in_quiet_hours(settings: &AppSettings) -> bool {
    let (Some(start), Some(end)) = (settings.quiet_hours_start, settings.quiet_hours_end) else {
        return false;
    };
    let h = Local::now().hour();
    if start <= end {
        h >= start && h < end
    } else {
        h >= start || h < end
    }
}

pub fn format_duration(total_secs: i64) -> String {
    let secs = total_secs.max(0);
    let days = secs / 86400;
    let hours = (secs % 86400) / 3600;
    let mins = (secs % 3600) / 60;
    if days > 0 {
        format!("{days}天{hours}小时")
    } else if hours > 0 {
        format!("{hours}小时{mins}分")
    } else {
        format!("{mins}分钟")
    }
}
