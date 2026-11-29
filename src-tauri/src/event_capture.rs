use std::collections::{HashMap, HashSet, VecDeque};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use chrono::Utc;
use regex::Regex;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use uuid::Uuid;
use walkdir::WalkDir;

use crate::bridge::EmbedBridgeHub;
use crate::broadcast::{
    BroadcastBroker, PetBroadcastMessage, PetBroadcastNextAction, PetBroadcastOption,
};
use crate::models::{AccountRecord, AppSettings, HealthStatus, PetAlertEvent, PetMood};

const MAX_CAPTURED_HISTORY: usize = 60;
const MAX_TAIL_CHUNK_BYTES: usize = 128 * 1024;
const MAX_WATCH_FILES_PER_ACCOUNT: usize = 6;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EventCaptureRule {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    /// "scanned_accounts" | "log_file" | "webhook"
    pub source_kind: String,
    /// Empty = match all scanned/added accounts; otherwise filter by providerId (e.g. "antigravity", "claude_code", "codex_cli")
    #[serde(default)]
    pub provider_ids: Vec<String>,
    /// Optional specific account IDs (empty = all matching providers)
    #[serde(default)]
    pub account_ids: Vec<String>,
    /// Event kinds: "task.completed" | "approval.required" | "agent.rate_limited" | "agent.error" |
    /// "quota.low" | "quota.reset" | "quota.drop" | "account.auth_error" | "account.recovered" | "custom_regex"
    #[serde(default)]
    pub event_kinds: Vec<String>,
    /// Custom file or directory path when source_kind == "log_file"
    #[serde(default)]
    pub watch_path: Option<String>,
    /// Optional regex/keyword filter (required for log_file custom_regex, optional for scanned_accounts/webhook)
    #[serde(default)]
    pub match_pattern: Option<String>,
    #[serde(default = "default_cooldown_seconds")]
    pub cooldown_seconds: u32,
    #[serde(default = "default_capture_mood")]
    pub mood: PetMood,
    #[serde(default = "default_capture_pet_action")]
    pub pet_action: String,
    pub title_template: String,
    pub message_template: String,
    /// "none" | "activate_app" | "open_yuliang" | "open_url"
    #[serde(default = "default_click_action_kind")]
    pub click_action_kind: String,
    #[serde(default)]
    pub click_action_target: Option<String>,
    #[serde(default = "default_interactive_bubble")]
    pub interactive_bubble: bool,
}

fn default_cooldown_seconds() -> u32 {
    15
}

fn default_capture_mood() -> PetMood {
    PetMood::Happy
}

fn default_capture_pet_action() -> String {
    "wave".to_string()
}

fn default_click_action_kind() -> String {
    "open_yuliang".to_string()
}

fn default_interactive_bubble() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CapturedEventLog {
    pub id: String,
    pub rule_id: String,
    pub rule_name: String,
    pub source_kind: String,
    pub provider_id: String,
    pub account_id: Option<String>,
    pub account_label: String,
    pub event_kind: String,
    pub title: String,
    pub message: String,
    pub mood: PetMood,
    pub pet_action: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchedAccountSource {
    pub account_id: String,
    pub label: String,
    pub provider_id: String,
    pub provider_name: String,
    pub enabled: bool,
    pub profile_dir: Option<String>,
    pub log_watch_active: bool,
    pub state_watch_active: bool,
    pub watch_summary: String,
}

#[derive(Debug, Clone)]
pub struct CapturedSignal {
    pub source_kind: String, // "scanned_accounts" | "log_file" | "webhook"
    pub provider_id: String,
    pub account_id: Option<String>,
    pub account_label: String,
    pub event_kind: String,
    pub detail: String,
    pub matched_rule_id: Option<String>,
    pub suggested_app_target: Option<String>,
}

#[derive(Debug, Clone)]
struct AccountDiffSnapshot {
    health: HealthStatus,
    remaining_pct: Option<f64>,
    last_error: Option<String>,
}

struct EngineInner {
    file_offsets: HashMap<PathBuf, u64>,
    seeded_files: bool,
    account_snapshots: HashMap<String, AccountDiffSnapshot>,
    seeded_accounts: bool,
    cooldowns: HashMap<String, Instant>,
    history: VecDeque<CapturedEventLog>,
}

#[derive(Clone)]
pub struct EventCaptureEngine {
    inner: Arc<Mutex<EngineInner>>,
}

impl EventCaptureEngine {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(EngineInner {
                file_offsets: HashMap::new(),
                seeded_files: false,
                account_snapshots: HashMap::new(),
                seeded_accounts: false,
                cooldowns: HashMap::new(),
                history: VecDeque::new(),
            })),
        }
    }

    pub fn list_recent_events(&self) -> Vec<CapturedEventLog> {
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

    /// Evaluates state changes across all scanned & added LLM accounts (AGY / Claude / Codex / APIs)
    /// and emits signals for quota resets, drops, auth errors, rate limits, and recoveries.
    pub fn evaluate_account_transitions(
        &self,
        accounts: &[AccountRecord],
        reset_ids: &[String],
    ) -> Vec<CapturedSignal> {
        let Ok(mut inner) = self.inner.lock() else {
            return Vec::new();
        };

        let mut signals = Vec::new();
        let seeded = inner.seeded_accounts;

        for acc in accounts.iter().filter(|a| a.enabled) {
            let current = AccountDiffSnapshot {
                health: acc.health.clone(),
                remaining_pct: acc.remaining_pct,
                last_error: acc.last_error.clone(),
            };

            if seeded {
                if let Some(prev) = inner.account_snapshots.get(&acc.id) {
                    // 1. Periodic reset or quota jumped back up >= 25%
                    let pct_rebounded = match (prev.remaining_pct, current.remaining_pct) {
                        (Some(p), Some(c)) if c - p >= 25.0 => Some((p, c)),
                        _ => None,
                    };
                    if reset_ids.contains(&acc.id) || pct_rebounded.is_some() {
                        let detail = match pct_rebounded {
                            Some((p, c)) => format!("剩余额度从 {:.0}% 回升至 {:.0}%", p, c),
                            None => "新一轮配额周期已重置恢复".to_string(),
                        };
                        signals.push(account_signal(acc, "quota.reset", detail));
                    }

                    // 2. Sudden quota drop >= 10% in one sync
                    if let (Some(p), Some(c)) = (prev.remaining_pct, current.remaining_pct) {
                        if p - c >= 10.0 {
                            signals.push(account_signal(
                                acc,
                                "quota.drop",
                                format!("短时消耗 {:.0}%（当前剩余 {:.0}%）", p - c, c),
                            ));
                        }
                    }

                    // 3. Health crossed into Warning / Critical
                    if prev.health == HealthStatus::Healthy
                        && matches!(current.health, HealthStatus::Warning | HealthStatus::Critical)
                    {
                        let detail = current
                            .remaining_pct
                            .map(|p| format!("当前剩余 {:.0}%，已进入预警线", p))
                            .unwrap_or_else(|| "已触发低额度预警阈值".to_string());
                        signals.push(account_signal(acc, "quota.low", detail));
                    }

                    // 4. Transitioned into AuthError
                    if prev.health != HealthStatus::AuthError
                        && current.health == HealthStatus::AuthError
                    {
                        let detail = current
                            .last_error
                            .clone()
                            .unwrap_or_else(|| "凭证鉴权失效 (401/403)，请检查登录状态".to_string());
                        signals.push(account_signal(acc, "account.auth_error", detail));
                    }

                    // 5. Rate limit / error newly observed in last_error
                    if current.last_error != prev.last_error {
                        if let Some(err) = current.last_error.as_deref() {
                            let lower = err.to_lowercase();
                            if lower.contains("429")
                                || lower.contains("rate limit")
                                || lower.contains("rate_limit")
                                || lower.contains("resource_exhausted")
                                || lower.contains("too many requests")
                            {
                                signals.push(account_signal(
                                    acc,
                                    "agent.rate_limited",
                                    truncate_chars(err, 120),
                                ));
                            } else if !err.trim().is_empty()
                                && current.health != HealthStatus::AuthError
                            {
                                signals.push(account_signal(
                                    acc,
                                    "agent.error",
                                    truncate_chars(err, 120),
                                ));
                            }
                        }
                    }

                    // 6. Recovered from AuthError/Critical back to Healthy
                    if matches!(prev.health, HealthStatus::AuthError | HealthStatus::Critical)
                        && current.health == HealthStatus::Healthy
                    {
                        signals.push(account_signal(
                            acc,
                            "account.recovered",
                            "账号状态已恢复正常健康运行".to_string(),
                        ));
                    }
                }
            }

            inner.account_snapshots.insert(acc.id.clone(), current);
        }

        inner.seeded_accounts = true;
        signals
    }

    /// Incrementally tails newly appended lines from local coding-agent session logs
    /// (Claude Code, Codex CLI, Antigravity/agy) and custom `log_file` rules.
    /// Never replays historical entries on startup.
    pub fn poll_local_logs(
        &self,
        accounts: &[AccountRecord],
        rules: &[EventCaptureRule],
    ) -> Vec<CapturedSignal> {
        let Ok(mut inner) = self.inner.lock() else {
            return Vec::new();
        };
        let is_initial_seed = !inner.seeded_files;
        let mut signals = Vec::new();
        let mut visited_files: HashSet<PathBuf> = HashSet::new();

        // 1. Auto-watch local logs for scanned/added Claude Code, Codex CLI, and Antigravity accounts
        for acc in accounts.iter().filter(|a| a.enabled) {
            let files = collect_account_log_files(acc);
            for path in files {
                if !visited_files.insert(path.clone()) {
                    continue;
                }
                let lines = read_newly_appended_lines(&mut inner.file_offsets, &path, is_initial_seed);
                if lines.is_empty() {
                    continue;
                }
                for line in lines {
                    if let Some((kind, detail)) = parse_provider_log_line(&acc.provider_id, &line) {
                        signals.push(account_signal(acc, &kind, detail));
                    }
                }
            }
        }

        // 2. Watch custom user-defined log_file rules
        for rule in rules
            .iter()
            .filter(|r| r.enabled && r.source_kind == "log_file")
        {
            let Some(watch_raw) = rule.watch_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) else {
                continue;
            };
            let expanded = expand_tilde_path(watch_raw);
            let files = collect_custom_watch_files(&expanded);
            let pattern = rule
                .match_pattern
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let compiled_re = pattern.and_then(|p| Regex::new(p).ok());

            for path in files {
                let lines = read_newly_appended_lines(&mut inner.file_offsets, &path, is_initial_seed);
                if lines.is_empty() {
                    continue;
                }
                for line in lines {
                    let matched = match (&compiled_re, pattern) {
                        (Some(re), _) => re.is_match(&line),
                        (None, Some(substr)) => {
                            line.to_lowercase().contains(&substr.to_lowercase())
                        }
                        (None, None) => !line.trim().is_empty(),
                    };
                    if matched {
                        signals.push(CapturedSignal {
                            source_kind: "log_file".to_string(),
                            provider_id: "custom_log".to_string(),
                            account_id: None,
                            account_label: path
                                .file_name()
                                .and_then(|s| s.to_str())
                                .unwrap_or("自定义日志")
                                .to_string(),
                            event_kind: "custom_regex".to_string(),
                            detail: truncate_chars(line.trim(), 160),
                            matched_rule_id: Some(rule.id.clone()),
                            suggested_app_target: rule.click_action_target.clone(),
                        });
                    }
                }
            }
        }

        inner.seeded_files = true;
        signals
    }

    /// Matches a signal against enabled rules, enforces cooldowns, and delivers it to the desktop pet
    /// (as an interactive broadcast bubble or lightweight alert toast).
    pub fn dispatch_signals(
        &self,
        app: &AppHandle,
        broker: &BroadcastBroker,
        hub: &EmbedBridgeHub,
        settings: &AppSettings,
        rules: &[EventCaptureRule],
        signals: Vec<CapturedSignal>,
    ) -> Vec<CapturedEventLog> {
        if !settings.event_capture_enabled || !settings.enable_pet_bubbles || signals.is_empty() {
            return Vec::new();
        }

        let mut emitted = Vec::new();

        for signal in signals {
            let matching_rules: Vec<&EventCaptureRule> = rules
                .iter()
                .filter(|r| rule_matches_signal(r, &signal))
                .collect();

            for rule in matching_rules {
                let cooldown_key = format!(
                    "{}:{}:{}",
                    rule.id,
                    signal.account_id.as_deref().unwrap_or(&signal.account_label),
                    signal.event_kind
                );
                if !self.try_acquire_cooldown(&cooldown_key, rule.cooldown_seconds) {
                    continue;
                }

                let log = deliver_captured_event(app, broker, hub, rule, &signal);
                self.push_history(log.clone());
                let _ = app.emit("pet://captured-event", &log);
                emitted.push(log);
            }
        }

        emitted
    }

    /// Immediately dispatches a manual test event for a given rule & optional account (bypasses cooldown).
    pub fn fire_test_event(
        &self,
        app: &AppHandle,
        broker: &BroadcastBroker,
        hub: &EmbedBridgeHub,
        rule: &EventCaptureRule,
        signal: &CapturedSignal,
    ) -> CapturedEventLog {
        let log = deliver_captured_event(app, broker, hub, rule, signal);
        self.push_history(log.clone());
        let _ = app.emit("pet://captured-event", &log);
        log
    }

    fn try_acquire_cooldown(&self, key: &str, cooldown_seconds: u32) -> bool {
        let Ok(mut inner) = self.inner.lock() else {
            return true;
        };
        let now = Instant::now();
        let cooldown = Duration::from_secs(cooldown_seconds.max(1) as u64);
        if let Some(&last) = inner.cooldowns.get(key) {
            if now.duration_since(last) < cooldown {
                return false;
            }
        }
        inner.cooldowns.insert(key.to_string(), now);
        true
    }

    fn push_history(&self, log: CapturedEventLog) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.history.push_front(log);
            while inner.history.len() > MAX_CAPTURED_HISTORY {
                inner.history.pop_back();
            }
        }
    }
}

pub fn default_event_capture_rules() -> Vec<EventCaptureRule> {
    vec![
        EventCaptureRule {
            id: "builtin-coding-agents-done".to_string(),
            name: "本地编程助手完成与确认提醒 (AGY / Claude / Codex)".to_string(),
            enabled: true,
            source_kind: "scanned_accounts".to_string(),
            provider_ids: vec![
                "antigravity".to_string(),
                "claude_code".to_string(),
                "codex_cli".to_string(),
            ],
            account_ids: Vec::new(),
            event_kinds: vec![
                "task.completed".to_string(),
                "approval.required".to_string(),
            ],
            watch_path: None,
            match_pattern: None,
            cooldown_seconds: 12,
            mood: PetMood::Celebrate,
            pet_action: "happy_spin".to_string(),
            title_template: "{{account}} · {{event}}".to_string(),
            message_template: "{{detail}}".to_string(),
            click_action_kind: "activate_app".to_string(),
            click_action_target: None,
            interactive_bubble: true,
        },
        EventCaptureRule {
            id: "builtin-accounts-errors".to_string(),
            name: "已扫描/添加大模型限流、报错与鉴权拦截".to_string(),
            enabled: true,
            source_kind: "scanned_accounts".to_string(),
            provider_ids: Vec::new(),
            account_ids: Vec::new(),
            event_kinds: vec![
                "agent.rate_limited".to_string(),
                "agent.error".to_string(),
                "account.auth_error".to_string(),
            ],
            watch_path: None,
            match_pattern: None,
            cooldown_seconds: 30,
            mood: PetMood::Alert,
            pet_action: "shield_alert".to_string(),
            title_template: "⚠️ {{account}} {{event}}".to_string(),
            message_template: "{{detail}}".to_string(),
            click_action_kind: "open_yuliang".to_string(),
            click_action_target: None,
            interactive_bubble: true,
        },
        EventCaptureRule {
            id: "builtin-accounts-quota".to_string(),
            name: "已扫描/添加账号额度重置、骤降与恢复提醒".to_string(),
            enabled: true,
            source_kind: "scanned_accounts".to_string(),
            provider_ids: Vec::new(),
            account_ids: Vec::new(),
            event_kinds: vec![
                "quota.reset".to_string(),
                "quota.drop".to_string(),
                "quota.low".to_string(),
                "account.recovered".to_string(),
            ],
            watch_path: None,
            match_pattern: None,
            cooldown_seconds: 45,
            mood: PetMood::Happy,
            pet_action: "wave".to_string(),
            title_template: "{{account}} · {{event}}".to_string(),
            message_template: "{{detail}}".to_string(),
            click_action_kind: "open_yuliang".to_string(),
            click_action_target: None,
            interactive_bubble: true,
        },
    ]
}

pub fn build_watched_account_sources(accounts: &[AccountRecord]) -> Vec<WatchedAccountSource> {
    accounts
        .iter()
        .map(|acc| {
            let log_files = collect_account_log_files(acc);
            let is_local_agent = matches!(
                acc.provider_id.as_str(),
                "claude_code" | "codex_cli" | "antigravity"
            );
            let log_watch_active = acc.enabled && (!log_files.is_empty() || is_local_agent);
            let watch_summary = if !acc.enabled {
                "账号已暂停".to_string()
            } else if !log_files.is_empty() {
                format!("实时监听 {} 个本地会话日志 + 额度状态捕捉", log_files.len())
            } else if is_local_agent {
                "等待本地会话日志写入 + 实时额度状态捕捉".to_string()
            } else {
                "实时额度重置 / 骤降 / 429 限流 / 鉴权状态捕捉".to_string()
            };
            WatchedAccountSource {
                account_id: acc.id.clone(),
                label: acc.label.clone(),
                provider_id: acc.provider_id.clone(),
                provider_name: acc.provider_name.clone(),
                enabled: acc.enabled,
                profile_dir: acc.profile_dir.clone(),
                log_watch_active,
                state_watch_active: acc.enabled,
                watch_summary,
            }
        })
        .collect()
}

pub fn suggested_app_for_provider(provider_id: &str) -> Option<String> {
    match provider_id {
        "antigravity" => Some("Antigravity".to_string()),
        "cursor" => Some("Cursor".to_string()),
        "windsurf" => Some("Windsurf".to_string()),
        "claude_code" | "codex_cli" => {
            #[cfg(target_os = "macos")]
            {
                Some("Terminal".to_string())
            }
            #[cfg(target_os = "windows")]
            {
                Some("WindowsTerminal".to_string())
            }
            #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
            {
                None
            }
        }
        _ => None,
    }
}

pub fn account_signal(acc: &AccountRecord, event_kind: &str, detail: String) -> CapturedSignal {
    CapturedSignal {
        source_kind: "scanned_accounts".to_string(),
        provider_id: acc.provider_id.clone(),
        account_id: Some(acc.id.clone()),
        account_label: acc.label.clone(),
        event_kind: event_kind.to_string(),
        detail,
        matched_rule_id: None,
        suggested_app_target: suggested_app_for_provider(&acc.provider_id),
    }
}

fn event_kind_label(kind: &str) -> &'static str {
    match kind {
        "task.completed" => "任务已完成",
        "approval.required" => "等待你的确认",
        "agent.rate_limited" => "触发限流 (429)",
        "agent.error" => "运行报错",
        "quota.low" => "额度预警",
        "quota.reset" => "额度已重置",
        "quota.drop" => "短时消耗骤增",
        "account.auth_error" => "凭证鉴权失效",
        "account.recovered" => "状态已恢复健康",
        "custom_regex" => "命中自定义日志事件",
        _ => "事件通知",
    }
}

fn render_template(template: &str, signal: &CapturedSignal) -> String {
    let rendered = template
        .replace("{{account}}", &signal.account_label)
        .replace("{{provider}}", &signal.provider_id)
        .replace("{{event}}", event_kind_label(&signal.event_kind))
        .replace("{{detail}}", &signal.detail);
    rendered.trim().to_string()
}

pub fn rule_matches_signal(rule: &EventCaptureRule, signal: &CapturedSignal) -> bool {
    if !rule.enabled {
        return false;
    }
    if let Some(ref pinned_id) = signal.matched_rule_id {
        if pinned_id != &rule.id {
            return false;
        }
    }
    if rule.source_kind != signal.source_kind {
        return false;
    }
    if rule.source_kind == "scanned_accounts" {
        if !rule.account_ids.is_empty() {
            let Some(aid) = signal.account_id.as_deref() else {
                return false;
            };
            if !rule.account_ids.iter().any(|id| id == aid) {
                return false;
            }
        } else if !rule.provider_ids.is_empty()
            && !rule
                .provider_ids
                .iter()
                .any(|p| p == "*" || p.eq_ignore_ascii_case(&signal.provider_id))
        {
            return false;
        }
    }
    if !rule.event_kinds.is_empty()
        && !rule
            .event_kinds
            .iter()
            .any(|k| k == "*" || k == &signal.event_kind)
    {
        return false;
    }
    if let Some(pat) = rule.match_pattern.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let haystack = format!("{} {} {}", signal.account_label, signal.event_kind, signal.detail);
        if let Ok(re) = Regex::new(pat) {
            if !re.is_match(&haystack) {
                return false;
            }
        } else if !haystack.to_lowercase().contains(&pat.to_lowercase()) {
            return false;
        }
    }
    true
}

fn deliver_captured_event(
    app: &AppHandle,
    broker: &BroadcastBroker,
    hub: &EmbedBridgeHub,
    rule: &EventCaptureRule,
    signal: &CapturedSignal,
) -> CapturedEventLog {
    let title = render_template(&rule.title_template, signal);
    let message = render_template(&rule.message_template, signal);
    let effective_mood = match signal.event_kind.as_str() {
        "agent.rate_limited" | "agent.error" | "account.auth_error" => PetMood::Alert,
        "approval.required" | "quota.low" | "quota.drop" => PetMood::Sleepy,
        "task.completed" | "quota.reset" | "account.recovered" => PetMood::Celebrate,
        _ => rule.mood.clone(),
    };
    let effective_action = match signal.event_kind.as_str() {
        "agent.rate_limited" | "agent.error" | "account.auth_error" => "shield_alert".to_string(),
        "approval.required" => "wave".to_string(),
        "task.completed" | "quota.reset" => "happy_spin".to_string(),
        _ => rule.pet_action.clone(),
    };
    let now = Utc::now();

    if rule.interactive_bubble {
        let target_app = rule
            .click_action_target
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .or_else(|| signal.suggested_app_target.clone());

        let (bubble_action, primary_opt) = match rule.click_action_kind.as_str() {
            "activate_app" if target_app.is_some() => {
                let target = target_app.clone().unwrap();
                let na = PetBroadcastNextAction {
                    kind: "activate_app".to_string(),
                    target: Some(target.clone()),
                    label: Some(format!("切换至 {target}")),
                };
                let opt = PetBroadcastOption {
                    id: "open_target".to_string(),
                    label: format!("切换至 {target}"),
                    style: "primary".to_string(),
                    pet_action: Some("boost".to_string()),
                    next_action: Some(na.clone()),
                };
                (Some(na), Some(opt))
            }
            "open_url" if target_app.is_some() => {
                let url = target_app.clone().unwrap();
                let na = PetBroadcastNextAction {
                    kind: "open_url".to_string(),
                    target: Some(url),
                    label: Some("打开链接".to_string()),
                };
                let opt = PetBroadcastOption {
                    id: "open_url".to_string(),
                    label: "打开链接".to_string(),
                    style: "primary".to_string(),
                    pet_action: Some("wave".to_string()),
                    next_action: Some(na.clone()),
                };
                (Some(na), Some(opt))
            }
            "none" => (None, None),
            _ => {
                let na = PetBroadcastNextAction {
                    kind: "open_yuliang".to_string(),
                    target: None,
                    label: Some("查看余粮面板".to_string()),
                };
                let opt = PetBroadcastOption {
                    id: "open_yuliang".to_string(),
                    label: "查看余粮面板".to_string(),
                    style: "primary".to_string(),
                    pet_action: Some("scan".to_string()),
                    next_action: Some(na.clone()),
                };
                (Some(na), Some(opt))
            }
        };

        let mut options = Vec::new();
        if let Some(opt) = primary_opt {
            options.push(opt);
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

        let ttl_seconds = 28u32;
        let msg = PetBroadcastMessage {
            id: Uuid::new_v4().to_string(),
            app_id: "yuliang_capture".to_string(),
            app_name: format!("事件捕捉 · {}", signal.account_label),
            title: title.clone(),
            message: message.clone(),
            mood: effective_mood.clone(),
            pet_action: effective_action.clone(),
            options,
            allow_reply: false,
            reply_placeholder: None,
            on_bubble_click: bubble_action,
            ttl_seconds,
            callback_url: None,
            created_at: now.to_rfc3339(),
            expires_at: (now + chrono::Duration::seconds(ttl_seconds as i64)).to_rfc3339(),
            status: "pending".to_string(),
            result: None,
            metadata: Some(serde_json::json!({
                "ruleId": rule.id,
                "providerId": signal.provider_id,
                "accountId": signal.account_id,
                "eventKind": signal.event_kind,
            })),
        };
        let _ = broker.insert_broadcast(msg.clone());
        let _ = app.emit("pet://broadcast", &msg);
        hub.publish("broadcast-created", &msg);

        // Auto-expire internal capture bubbles cleanly so they don't linger forever
        let broker_exp = broker.clone();
        let app_exp = app.clone();
        let exp_id = msg.id.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(ttl_seconds as u64)).await;
            let expired = crate::broadcast::PetBroadcastResult {
                broadcast_id: exp_id.clone(),
                app_id: "yuliang_capture".to_string(),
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
            account_id: signal
                .account_id
                .clone()
                .unwrap_or_else(|| signal.provider_id.clone()),
            account_label: signal.account_label.clone(),
            kind: signal.event_kind.clone(),
            title: title.clone(),
            message: message.clone(),
            mood: effective_mood.clone(),
            created_at: now.to_rfc3339(),
        };
        let _ = app.emit("pet://alert", &alert);
        hub.publish("alert", &alert);
    }

    CapturedEventLog {
        id: Uuid::new_v4().to_string(),
        rule_id: rule.id.clone(),
        rule_name: rule.name.clone(),
        source_kind: signal.source_kind.clone(),
        provider_id: signal.provider_id.clone(),
        account_id: signal.account_id.clone(),
        account_label: signal.account_label.clone(),
        event_kind: signal.event_kind.clone(),
        title,
        message,
        mood: effective_mood,
        pet_action: effective_action,
        created_at: now.to_rfc3339(),
    }
}

fn collect_account_log_files(acc: &AccountRecord) -> Vec<PathBuf> {
    let mut dirs_to_scan = Vec::new();
    match acc.provider_id.as_str() {
        "claude_code" => {
            if let Some(pd) = acc.profile_dir.as_deref() {
                dirs_to_scan.push(PathBuf::from(pd).join("projects"));
            } else if let Some(home) = dirs::home_dir() {
                dirs_to_scan.push(home.join(".claude").join("projects"));
            }
            collect_recent_files(&dirs_to_scan, &["jsonl"], 4, MAX_WATCH_FILES_PER_ACCOUNT)
        }
        "codex_cli" => {
            if let Some(pd) = acc.profile_dir.as_deref() {
                dirs_to_scan.push(PathBuf::from(pd).join("sessions"));
            } else if let Some(home) = dirs::home_dir() {
                dirs_to_scan.push(home.join(".codex").join("sessions"));
            }
            collect_recent_files(&dirs_to_scan, &["jsonl"], 5, MAX_WATCH_FILES_PER_ACCOUNT)
        }
        "antigravity" => {
            if let Some(pd) = acc.profile_dir.as_deref() {
                let base = PathBuf::from(pd);
                dirs_to_scan.push(base.join("logs"));
                dirs_to_scan.push(base.join("daemon"));
                dirs_to_scan.push(base);
            } else if let Some(home) = dirs::home_dir() {
                dirs_to_scan.push(home.join(".gemini").join("antigravity").join("logs"));
                dirs_to_scan.push(home.join(".gemini").join("antigravity").join("daemon"));
                dirs_to_scan.push(home.join(".gemini").join("antigravity-cli").join("logs"));
            }
            collect_recent_files(&dirs_to_scan, &["jsonl", "log"], 3, MAX_WATCH_FILES_PER_ACCOUNT)
        }
        _ => Vec::new(),
    }
}

fn collect_custom_watch_files(path: &Path) -> Vec<PathBuf> {
    if path.is_file() {
        return vec![path.to_path_buf()];
    }
    if path.is_dir() {
        return collect_recent_files(&[path.to_path_buf()], &["log", "jsonl", "txt"], 3, 4);
    }
    Vec::new()
}

fn collect_recent_files(
    roots: &[PathBuf],
    exts: &[&str],
    max_depth: usize,
    limit: usize,
) -> Vec<PathBuf> {
    let mut candidates: Vec<(std::time::SystemTime, PathBuf)> = Vec::new();
    let cutoff = std::time::SystemTime::now()
        .checked_sub(Duration::from_secs(24 * 3600))
        .unwrap_or(std::time::UNIX_EPOCH);

    for root in roots {
        if !root.is_dir() {
            continue;
        }
        for entry in WalkDir::new(root)
            .max_depth(max_depth)
            .into_iter()
            .filter_map(|e| e.ok())
        {
            let p = entry.path();
            if !p.is_file() {
                continue;
            }
            let ext_ok = p
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| exts.iter().any(|x| x.eq_ignore_ascii_case(e)))
                .unwrap_or(false);
            if !ext_ok {
                continue;
            }
            if let Ok(meta) = p.metadata() {
                if let Ok(modified) = meta.modified() {
                    if modified >= cutoff {
                        candidates.push((modified, p.to_path_buf()));
                    }
                }
            }
        }
    }

    candidates.sort_by(|a, b| b.0.cmp(&a.0));
    candidates.truncate(limit);
    candidates.into_iter().map(|(_, p)| p).collect()
}

fn read_newly_appended_lines(
    offsets: &mut HashMap<PathBuf, u64>,
    path: &Path,
    is_initial_seed: bool,
) -> Vec<String> {
    let Ok(meta) = fs::metadata(path) else {
        return Vec::new();
    };
    let len = meta.len();

    if !offsets.contains_key(path) {
        if is_initial_seed {
            offsets.insert(path.to_path_buf(), len);
            return Vec::new();
        }
        // Newly created file after startup: read from beginning (capped to tail chunk)
        let start = len.saturating_sub(MAX_TAIL_CHUNK_BYTES as u64);
        offsets.insert(path.to_path_buf(), start);
    }

    let prev_offset = *offsets.get(path).unwrap_or(&len);
    if len == prev_offset {
        return Vec::new();
    }
    let read_from = if len < prev_offset {
        // File truncated/rotated
        0
    } else if len - prev_offset > MAX_TAIL_CHUNK_BYTES as u64 {
        len - MAX_TAIL_CHUNK_BYTES as u64
    } else {
        prev_offset
    };

    let Ok(mut file) = File::open(path) else {
        return Vec::new();
    };
    if file.seek(SeekFrom::Start(read_from)).is_err() {
        return Vec::new();
    }
    let mut buf = Vec::new();
    if file.read_to_end(&mut buf).is_err() {
        return Vec::new();
    }
    offsets.insert(path.to_path_buf(), read_from + buf.len() as u64);

    String::from_utf8_lossy(&buf)
        .lines()
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty())
        .collect()
}

/// Parses a single JSONL / log line from Claude Code, Codex CLI, or Antigravity (agy)
/// into `(event_kind, concise_detail)`.
pub fn parse_provider_log_line(provider_id: &str, line: &str) -> Option<(String, String)> {
    match provider_id {
        "claude_code" => parse_claude_code_event_line(line),
        "codex_cli" => parse_codex_event_line(line),
        "antigravity" => parse_antigravity_event_line(line),
        _ => None,
    }
}

fn parse_claude_code_event_line(line: &str) -> Option<(String, String)> {
    let v: serde_json::Value = serde_json::from_str(line).ok()?;
    let msg = v.get("message").unwrap_or(&v);

    // 1. API / Rate-limit error
    let is_api_err = v
        .get("isApiErrorMessage")
        .and_then(|b| b.as_bool())
        .unwrap_or(false)
        || v.get("error").is_some();
    if is_api_err {
        let err_text = v
            .get("error")
            .and_then(|e| e.as_str().or_else(|| e.get("message").and_then(|m| m.as_str())))
            .or_else(|| extract_claude_text(msg))
            .unwrap_or("Claude Code 接口调用异常");
        let lower = err_text.to_lowercase();
        let kind = if lower.contains("429") || lower.contains("rate_limit") || lower.contains("rate limit") || lower.contains("overloaded") {
            "agent.rate_limited"
        } else if lower.contains("401") || lower.contains("authentication") || lower.contains("invalid api key") {
            "account.auth_error"
        } else {
            "agent.error"
        };
        return Some((kind.to_string(), truncate_chars(err_text, 140)));
    }

    // 2. Assistant turn completed or waiting on user input
    let entry_type = v.get("type").and_then(|t| t.as_str()).unwrap_or("");
    let role = msg.get("role").and_then(|r| r.as_str()).unwrap_or("");
    if entry_type == "assistant" || role == "assistant" {
        if let Some(arr) = msg.get("content").and_then(|c| c.as_array()) {
            for block in arr {
                if block.get("type").and_then(|t| t.as_str()) == Some("tool_use") {
                    let name = block.get("name").and_then(|n| n.as_str()).unwrap_or("");
                    if name == "AskUserQuestion" || name.to_lowercase().contains("approval") {
                        return Some((
                            "approval.required".to_string(),
                            "Claude Code 正在等待你的交互确认".to_string(),
                        ));
                    }
                }
            }
        }
        let stop_reason = msg.get("stop_reason").and_then(|s| s.as_str());
        if stop_reason == Some("end_turn") {
            let model = msg
                .get("model")
                .and_then(|m| m.as_str())
                .unwrap_or("Claude");
            let snippet = extract_claude_text(msg)
                .map(|s| truncate_chars(s, 100))
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "本轮对话回复已完成".to_string());
            return Some((
                "task.completed".to_string(),
                format!("[{model}] {snippet}"),
            ));
        }
    }

    None
}

fn extract_claude_text(msg: &serde_json::Value) -> Option<&str> {
    if let Some(s) = msg.get("content").and_then(|c| c.as_str()) {
        return Some(s);
    }
    if let Some(arr) = msg.get("content").and_then(|c| c.as_array()) {
        for block in arr {
            if block.get("type").and_then(|t| t.as_str()) == Some("text") {
                if let Some(t) = block.get("text").and_then(|x| x.as_str()) {
                    if !t.trim().is_empty() {
                        return Some(t.trim());
                    }
                }
            }
        }
    }
    None
}

fn parse_codex_event_line(line: &str) -> Option<(String, String)> {
    let v: serde_json::Value = serde_json::from_str(line).ok()?;
    let payload = v.get("payload").unwrap_or(&v);
    let ptype = payload
        .get("type")
        .and_then(|t| t.as_str())
        .or_else(|| v.get("type").and_then(|t| t.as_str()))
        .unwrap_or("");

    match ptype {
        "task_complete" => {
            let msg = payload
                .get("last_agent_message")
                .or_else(|| payload.get("message"))
                .and_then(|m| m.as_str())
                .map(|s| truncate_chars(s.trim(), 110))
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "Codex 已完成当前任务，可返回终端查看结果".to_string());
            Some(("task.completed".to_string(), msg))
        }
        "exec_approval_request" | "apply_patch_approval_request" => {
            let reason = payload
                .get("reason")
                .or_else(|| payload.get("command"))
                .and_then(|m| m.as_str())
                .map(|s| truncate_chars(s.trim(), 100))
                .unwrap_or_else(|| "Codex 请求执行权限确认".to_string());
            Some(("approval.required".to_string(), reason))
        }
        "turn_aborted" | "error" => {
            let err = payload
                .get("message")
                .or_else(|| payload.get("reason"))
                .and_then(|m| m.as_str())
                .unwrap_or("Codex 任务异常中断");
            let lower = err.to_lowercase();
            let kind = if lower.contains("429") || lower.contains("rate limit") || lower.contains("quota") {
                "agent.rate_limited"
            } else {
                "agent.error"
            };
            Some((kind.to_string(), truncate_chars(err, 130)))
        }
        _ => None,
    }
}

fn parse_antigravity_event_line(line: &str) -> Option<(String, String)> {
    // Support both structured JSONL and plain daemon log lines for Antigravity (agy)
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(line) {
        let etype = v
            .get("event")
            .or_else(|| v.get("type"))
            .and_then(|t| t.as_str())
            .unwrap_or("")
            .to_lowercase();
        let detail = v
            .get("message")
            .or_else(|| v.get("summary"))
            .or_else(|| v.get("error"))
            .and_then(|m| m.as_str())
            .unwrap_or("");
        if etype.contains("complete") || etype.contains("finished") || etype == "turn_done" {
            return Some((
                "task.completed".to_string(),
                if detail.is_empty() {
                    "Antigravity (agy) 任务执行完成".to_string()
                } else {
                    truncate_chars(detail, 120)
                },
            ));
        }
        if etype.contains("approval") || etype.contains("confirm") || etype.contains("permission") {
            return Some((
                "approval.required".to_string(),
                if detail.is_empty() {
                    "Antigravity (agy) 等待你的审批确认".to_string()
                } else {
                    truncate_chars(detail, 120)
                },
            ));
        }
        if etype.contains("rate_limit") || detail.contains("429") || detail.contains("RESOURCE_EXHAUSTED") {
            return Some((
                "agent.rate_limited".to_string(),
                if detail.is_empty() {
                    "Antigravity (agy) 触发额度限流".to_string()
                } else {
                    truncate_chars(detail, 120)
                },
            ));
        }
    }

    let lower = line.to_lowercase();
    if lower.contains("resource_exhausted") || lower.contains("http 429") || lower.contains("rate_limit_exceeded") {
        return Some(("agent.rate_limited".to_string(), truncate_chars(line, 130)));
    }
    if lower.contains("waiting for user approval") || lower.contains("approval required") {
        return Some(("approval.required".to_string(), truncate_chars(line, 130)));
    }
    if lower.contains("unauthenticated") || lower.contains("token expired") {
        return Some(("account.auth_error".to_string(), truncate_chars(line, 130)));
    }
    None
}

fn expand_tilde_path(raw: &str) -> PathBuf {
    if let Some(rest) = raw.strip_prefix("~/") {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest);
        }
    }
    PathBuf::from(raw)
}

fn truncate_chars(s: &str, max: usize) -> String {
    let clean: String = s.chars().filter(|c| !c.is_control() || *c == ' ').collect();
    let trimmed = clean.trim();
    if trimmed.chars().count() <= max {
        trimmed.to_string()
    } else {
        format!("{}…", trimmed.chars().take(max).collect::<String>())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{ProviderCategory, QuotaMode, ResetPolicy, SyncMode};

    fn dummy_account(id: &str, provider_id: &str, pct: Option<f64>, health: HealthStatus) -> AccountRecord {
        AccountRecord {
            id: id.to_string(),
            fingerprint: format!("fp-{id}"),
            provider_id: provider_id.to_string(),
            provider_name: provider_id.to_string(),
            category: ProviderCategory::CodingTool,
            label: format!("Test-{provider_id}"),
            account_group: None,
            profile_dir: None,
            tags: vec![],
            masked_secret: None,
            base_url: None,
            sources: vec![],
            quota_mode: QuotaMode::Percentage,
            currency: "%".to_string(),
            remaining: pct,
            total: Some(100.0),
            used: pct.map(|p| 100.0 - p),
            remaining_pct: pct,
            quota_windows: vec![],
            reset_policy: ResetPolicy::RollingHours,
            reset_interval_hours: Some(5),
            reset_day_of_month: None,
            next_reset_at: None,
            warn_threshold_pct: 20.0,
            warn_threshold_amount: None,
            remind_before_minutes: 15,
            health,
            sync_mode: SyncMode::LocalLogEstimate,
            last_synced_at: None,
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
    fn parses_claude_codex_and_antigravity_log_events() {
        let claude_done = r#"{"type":"assistant","message":{"role":"assistant","model":"claude-sonnet-4","stop_reason":"end_turn","content":[{"type":"text","text":"已完成所有单元测试修复"}]}}"#;
        let parsed = parse_provider_log_line("claude_code", claude_done).unwrap();
        assert_eq!(parsed.0, "task.completed");
        assert!(parsed.1.contains("claude-sonnet-4"));

        let claude_ask = r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","name":"AskUserQuestion"}]}}"#;
        let parsed_ask = parse_provider_log_line("claude_code", claude_ask).unwrap();
        assert_eq!(parsed_ask.0, "approval.required");

        let codex_done = r#"{"type":"event_msg","payload":{"type":"task_complete","last_agent_message":"Patched CI build"}}"#;
        let parsed_codex = parse_provider_log_line("codex_cli", codex_done).unwrap();
        assert_eq!(parsed_codex.0, "task.completed");
        assert!(parsed_codex.1.contains("Patched CI build"));

        let agy_rl = "WARN language_server: gRPC error RESOURCE_EXHAUSTED on gemini-pro";
        let parsed_agy = parse_provider_log_line("antigravity", agy_rl).unwrap();
        assert_eq!(parsed_agy.0, "agent.rate_limited");
    }

    #[test]
    fn detects_account_quota_drop_reset_and_recovery_without_initial_spam() {
        let engine = EventCaptureEngine::new();
        let initial = vec![dummy_account("a1", "antigravity", Some(85.0), HealthStatus::Healthy)];
        // Initial seed must produce 0 false signals
        assert!(engine.evaluate_account_transitions(&initial, &[]).is_empty());

        // Sudden drop from 85% -> 18% Warning
        let dropped = vec![dummy_account("a1", "antigravity", Some(18.0), HealthStatus::Warning)];
        let sigs = engine.evaluate_account_transitions(&dropped, &[]);
        assert!(sigs.iter().any(|s| s.event_kind == "quota.drop"));
        assert!(sigs.iter().any(|s| s.event_kind == "quota.low"));

        // Reset rebound 18% -> 100% Healthy
        let reset = vec![dummy_account("a1", "antigravity", Some(100.0), HealthStatus::Healthy)];
        let sigs2 = engine.evaluate_account_transitions(&reset, &[]);
        assert!(sigs2.iter().any(|s| s.event_kind == "quota.reset"));
    }

    #[test]
    fn matches_rules_and_renders_templates() {
        let rules = default_event_capture_rules();
        let acc = dummy_account("c1", "claude_code", Some(70.0), HealthStatus::Healthy);
        let sig = account_signal(&acc, "task.completed", "重构完成".to_string());
        assert!(rule_matches_signal(&rules[0], &sig));
        assert!(!rule_matches_signal(&rules[1], &sig));
        assert_eq!(
            render_template(&rules[0].title_template, &sig),
            "Test-claude_code · 任务已完成"
        );
    }
}
