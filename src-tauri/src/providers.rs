use chrono::{DateTime, Datelike, Duration, TimeZone, Utc};
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, AUTHORIZATION};
use serde_json::Value;

use crate::antigravity::probe_antigravity_local;
use crate::models::{
    AccountRecord, CustomProbeConfig, HealthStatus, LocalUsageSummary, ProviderCategory, QuotaMode,
    QuotaWindow, ResetPolicy, SyncMode,
};
use crate::registry::find_provider;
use crate::scanners::{
    expand_tilde, extract_credentials_from_profile, parse_claude_code_local_usage,
    parse_codex_local_usage,
};

fn build_local_dual_windows(
    summary: &LocalUsageSummary,
    budget_5h: Option<f64>,
) -> Vec<QuotaWindow> {
    let mut windows = Vec::new();

    // 5h rolling window
    if let Some(pct_5h) = summary.five_hour_remaining_pct {
        windows.push(QuotaWindow {
            window_id: "5h".to_string(),
            label: "5h 瞬时池".to_string(),
            kind: "5h".to_string(),
            remaining_pct: Some(pct_5h),
            remaining: Some(pct_5h),
            total: Some(100.0),
            used: Some(round4((100.0 - pct_5h).max(0.0))),
            unit: "%".to_string(),
            reset_at: summary.window_reset_at.clone(),
            detail: None,
        });
    } else {
        let used_5h = round4(summary.estimated_cost_usd);
        let rem_5h = budget_5h.map(|t| round4((t - used_5h).max(0.0)));
        let pct_5h = match (rem_5h, budget_5h) {
            (Some(r), Some(t)) if t > 0.0 => Some(round4((r / t * 100.0).clamp(0.0, 100.0))),
            _ => None,
        };
        windows.push(QuotaWindow {
            window_id: "5h".to_string(),
            label: "5h 瞬时池".to_string(),
            kind: "5h".to_string(),
            remaining_pct: pct_5h,
            remaining: rem_5h,
            total: budget_5h,
            used: Some(used_5h),
            unit: "USD".to_string(),
            reset_at: summary.window_reset_at.clone(),
            detail: None,
        });
    }

    // 1w weekly window
    if let Some(pct_1w) = summary.weekly_remaining_pct {
        windows.push(QuotaWindow {
            window_id: "1w".to_string(),
            label: "1w 周粮仓".to_string(),
            kind: "1w".to_string(),
            remaining_pct: Some(pct_1w),
            remaining: Some(pct_1w),
            total: Some(100.0),
            used: Some(round4((100.0 - pct_1w).max(0.0))),
            unit: "%".to_string(),
            reset_at: summary.weekly_reset_at.clone(),
            detail: None,
        });
    } else if let Some(used_1w) = summary.weekly_estimated_cost_usd {
        windows.push(QuotaWindow {
            window_id: "1w".to_string(),
            label: "1w 周粮仓".to_string(),
            kind: "1w".to_string(),
            remaining_pct: None,
            remaining: None,
            total: None,
            used: Some(round4(used_1w)),
            unit: "USD".to_string(),
            reset_at: summary.weekly_reset_at.clone(),
            detail: None,
        });
    }

    windows
}

/// 4-Tier Universal Quota Refresh Engine.
/// - Offline mode: skips network calls, runs Tier 3 local log parsing + Tier 4 reset window math.
/// - Online mode: runs Tier 4 custom probe (if configured) -> Tier 1 official balance API ->
///   Tier 2 rate-limit & liveness probe -> Tier 3 local log estimator -> Tier 4 manual rule.
/// - Multi-account clones: respects `account.profile_dir` when set (e.g. ~/.claude-work, ~/.codex-2, .env.alt).
pub async fn refresh_account_quota(
    account: &mut AccountRecord,
    secret_token: Option<&str>,
    offline_mode: bool,
) {
    // Always advance periodic reset window locally (works 100% offline)
    let _ = advance_periodic_reset_if_due(account);

    // Tier 3: Coding tools local offline log refresh (respects custom multi-account clone profile_dir)
    if account.provider_id == "claude_code" {
        let target_dir = account
            .profile_dir
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(expand_tilde)
            .or_else(|| dirs::home_dir().map(|h| h.join(".claude")));

        if let Some(dir) = target_dir {
            if let Some(summary) = parse_claude_code_local_usage(&dir) {
                account.used = Some(summary.estimated_cost_usd);
                if let Some(total) = account.total {
                    let rem = (total - summary.estimated_cost_usd).max(0.0);
                    account.remaining = Some(round4(rem));
                }
                if summary.window_reset_at.is_some() {
                    account.next_reset_at = summary.window_reset_at.clone();
                }
                account.quota_windows = build_local_dual_windows(&summary, account.total);
                account.sync_mode = SyncMode::LocalLogEstimate;
                account.last_synced_at = Some(Utc::now().to_rfc3339());
                account.last_error = None;
                recompute_pct_and_health(account);
                return;
            }
        }
    } else if account.provider_id == "codex_cli" {
        let target_dir = account
            .profile_dir
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(expand_tilde)
            .or_else(|| dirs::home_dir().map(|h| h.join(".codex")));

        if let Some(dir) = target_dir {
            if let Some(summary) = parse_codex_local_usage(&dir) {
                if let Some(pct_5h) = summary.five_hour_remaining_pct {
                    let effective_pct = summary
                        .weekly_remaining_pct
                        .map(|w| w.min(pct_5h))
                        .unwrap_or(pct_5h);
                    account.quota_mode = QuotaMode::Percentage;
                    account.currency = "%".to_string();
                    account.remaining = Some(round4(effective_pct));
                    account.total = Some(100.0);
                    account.used = Some(round4((100.0 - effective_pct).max(0.0)));
                    account.remaining_pct = Some(round4(effective_pct));
                } else {
                    account.used = Some(summary.estimated_cost_usd);
                    if let Some(total) = account.total {
                        account.remaining =
                            Some(round4((total - summary.estimated_cost_usd).max(0.0)));
                    }
                }
                if summary.window_reset_at.is_some() {
                    account.next_reset_at = summary.window_reset_at.clone();
                }
                account.quota_windows = build_local_dual_windows(&summary, account.total);
                account.sync_mode = SyncMode::LocalLogEstimate;
                account.last_synced_at = Some(Utc::now().to_rfc3339());
                account.last_error = None;
                recompute_pct_and_health(account);
                return;
            }
        }
    }

    if offline_mode {
        if account.last_synced_at.is_some() && account.sync_mode != SyncMode::ManualRule {
            account.sync_mode = SyncMode::OfflineCached;
        }
        recompute_pct_and_health(account);
        if account.health == HealthStatus::Unknown {
            account.health = HealthStatus::OfflineCached;
        }
        return;
    }

    // If no token was stored in Keyring, check the account's dedicated multi-account clone profile_dir
    let mut dynamic_secret: Option<String> = None;
    if secret_token.map_or(true, |t| t.trim().is_empty()) {
        if let Some(pdir) = account.profile_dir.as_deref().filter(|s| !s.trim().is_empty()) {
            let (tok, base) = extract_credentials_from_profile(&expand_tilde(pdir), &account.provider_id);
            if let Some(b) = base {
                if account.base_url.is_none() {
                    account.base_url = Some(b);
                }
            }
            dynamic_secret = tok;
        }
    }
    let effective_secret = secret_token
        .filter(|t| !t.trim().is_empty())
        .or(dynamic_secret.as_deref());

    let Ok(client) = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(12))
        .user_agent("YuLiang/0.1")
        .build()
    else {
        return;
    };

    // Tier 4 Custom Declarative Probe (takes priority if user configured it)
    if let Some(probe) = account.custom_probe.clone() {
        match run_custom_probe(&client, &probe, effective_secret).await {
            Ok(res) => {
                if let Some(r) = res.remaining {
                    account.remaining = Some(round4(r));
                }
                if let Some(t) = res.total {
                    account.total = Some(round4(t));
                }
                if let Some(u) = res.used {
                    account.used = Some(round4(u));
                }
                if let Some(reset) = res.reset_at {
                    account.next_reset_at = Some(reset);
                }
                account.sync_mode = SyncMode::CustomProbe;
                account.last_synced_at = Some(Utc::now().to_rfc3339());
                account.last_error = None;
                recompute_pct_and_health(account);
                return;
            }
            Err(e) => {
                mark_error_or_offline(account, e);
                return;
            }
        }
    }

    // Local engines (Ollama / LM Studio)
    if account.category == ProviderCategory::LocalEngine {
        refresh_local_engine(&client, account).await;
        return;
    }

    // Antigravity (agy CLI / Antigravity IDE & App): local Connect-RPC quota probe
    if account.provider_id == "antigravity" {
        let pdir = account
            .profile_dir
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(expand_tilde);
        match probe_antigravity_local(pdir.as_deref()).await {
            Ok(snap) => {
                account.quota_mode = QuotaMode::Percentage;
                account.currency = "%".to_string();
                account.remaining = Some(round4(snap.remaining_pct));
                account.total = Some(100.0);
                account.used = Some(round4((100.0 - snap.remaining_pct).max(0.0)));
                account.remaining_pct = Some(round4(snap.remaining_pct));
                account.quota_windows = snap.quota_windows;
                if let Some(reset) = snap.next_reset_at {
                    account.next_reset_at = Some(reset);
                }
                if snap.has_five_hour_window && account.reset_policy == ResetPolicy::None {
                    account.reset_policy = ResetPolicy::RollingHours;
                    account.reset_interval_hours = Some(5);
                }
                if !snap.summary_note.is_empty() {
                    account.notes = Some(snap.summary_note);
                }
                if !account.sources.contains(&snap.source_detail) {
                    account.sources.push(snap.source_detail);
                }
                account.sync_mode = SyncMode::LiveApi;
                account.last_synced_at = Some(Utc::now().to_rfc3339());
                account.last_error = None;
                recompute_pct_and_health(account);
            }
            Err(err) => {
                account.last_error = Some(err);
                account.sync_mode = SyncMode::OfflineCached;
                account.health = HealthStatus::OfflineCached;
            }
        }
        return;
    }

    let Some(token) = effective_secret else {
        // Manual / local-only account without API token
        if account.sync_mode == SyncMode::ManualRule || account.total.is_some() {
            account.sync_mode = SyncMode::ManualRule;
        }
        recompute_pct_and_health(account);
        return;
    };

    // Tier 1: Official Balance / Quota APIs
    let tier1_result = match account.provider_id.as_str() {
        "deepseek" => Some(probe_deepseek(&client, token).await),
        "openrouter" => Some(probe_openrouter(&client, token).await),
        "siliconflow" => Some(probe_siliconflow(&client, token).await),
        "moonshot" => Some(probe_moonshot(&client, token).await),
        "github_copilot" => Some(probe_github_copilot(&client, token).await),
        "oneapi_relay" | "aihubmix" | "ai302" | "litellm" => {
            let base = account
                .base_url
                .as_deref()
                .or_else(|| {
                    find_provider(&account.provider_id)
                        .and_then(|p| p.default_base_url)
                        .as_deref()
                        .map(|_| "")
                });
            let resolved_base = account
                .base_url
                .clone()
                .or_else(|| find_provider(&account.provider_id).and_then(|p| p.default_base_url));
            if let Some(b) = resolved_base {
                let _ = base;
                Some(probe_oneapi_compatible(&client, &b, token).await)
            } else {
                None
            }
        }
        _ => None,
    };

    if let Some(res) = tier1_result {
        match res {
            Ok(update) => {
                apply_probe_update(account, update, SyncMode::LiveApi);
                return;
            }
            Err(ProbeError::Auth(msg)) => {
                account.health = HealthStatus::AuthError;
                account.last_error = Some(msg);
                account.last_synced_at = Some(Utc::now().to_rfc3339());
                return;
            }
            Err(ProbeError::Other(msg)) => {
                // Fall back to Tier 2 rate-limit liveness probe if available
                account.last_error = Some(msg);
            }
        }
    }

    // Tier 2: Universal Rate-Limit Header & Models Endpoint Liveness Probe
    if let Some(models_url) = resolve_models_endpoint(account) {
        match probe_liveness_and_ratelimit(&client, &account.provider_id, &models_url, token).await {
            Ok(rl) => {
                account.rate_limit_remaining_req = rl.remaining_req;
                account.rate_limit_remaining_tok = rl.remaining_tok;
                account.rate_limit_reset = rl.reset_hint;
                account.sync_mode = SyncMode::RateLimitProbe;
                account.last_synced_at = Some(Utc::now().to_rfc3339());
                account.last_error = None;
                recompute_pct_and_health(account);
                if account.health == HealthStatus::Unknown {
                    account.health = HealthStatus::Healthy;
                }
            }
            Err(ProbeError::Auth(msg)) => {
                account.health = HealthStatus::AuthError;
                account.last_error = Some(msg);
                account.last_synced_at = Some(Utc::now().to_rfc3339());
            }
            Err(ProbeError::Other(msg)) => {
                mark_error_or_offline(account, msg);
            }
        }
    } else {
        recompute_pct_and_health(account);
    }
}

struct ProbeUpdate {
    remaining: Option<f64>,
    total: Option<f64>,
    used: Option<f64>,
    currency: Option<String>,
    reset_at: Option<String>,
}

struct RateLimitProbe {
    remaining_req: Option<u64>,
    remaining_tok: Option<u64>,
    reset_hint: Option<String>,
}

enum ProbeError {
    Auth(String),
    Other(String),
}

fn apply_probe_update(account: &mut AccountRecord, upd: ProbeUpdate, mode: SyncMode) {
    if let Some(r) = upd.remaining {
        account.remaining = Some(round4(r));
    }
    if let Some(t) = upd.total {
        account.total = Some(round4(t));
    }
    if let Some(u) = upd.used {
        account.used = Some(round4(u));
    }
    if let Some(c) = upd.currency {
        account.currency = c;
    }
    if let Some(reset) = upd.reset_at {
        account.next_reset_at = Some(reset);
    }
    account.sync_mode = mode;
    account.last_synced_at = Some(Utc::now().to_rfc3339());
    account.last_error = None;
    recompute_pct_and_health(account);
}

fn mark_error_or_offline(account: &mut AccountRecord, err: String) {
    account.last_error = Some(err);
    if account.last_synced_at.is_some() {
        account.sync_mode = SyncMode::OfflineCached;
        account.health = HealthStatus::OfflineCached;
    }
}

// ================= Tier 1 Official Provider Adapters =================

async fn probe_deepseek(client: &reqwest::Client, token: &str) -> Result<ProbeUpdate, ProbeError> {
    let resp = client
        .get("https://api.deepseek.com/user/balance")
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| ProbeError::Other(format!("网络请求失败: {e}")))?;

    check_status(&resp)?;
    let v: Value = resp
        .json()
        .await
        .map_err(|e| ProbeError::Other(format!("解析 JSON 失败: {e}")))?;

    let info = v
        .get("balance_infos")
        .and_then(|a| a.as_array())
        .and_then(|arr| arr.first())
        .ok_or_else(|| ProbeError::Other("DeepSeek 返回缺少 balance_infos".into()))?;

    let total_bal = parse_num(info.get("total_balance"));
    let currency = info
        .get("currency")
        .and_then(|c| c.as_str())
        .map(|s| s.to_string());

    Ok(ProbeUpdate {
        remaining: total_bal,
        total: None,
        used: None,
        currency,
        reset_at: None,
    })
}

async fn probe_openrouter(client: &reqwest::Client, token: &str) -> Result<ProbeUpdate, ProbeError> {
    let resp = client
        .get("https://openrouter.ai/api/v1/credits")
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| ProbeError::Other(format!("网络请求失败: {e}")))?;

    check_status(&resp)?;
    let v: Value = resp
        .json()
        .await
        .map_err(|e| ProbeError::Other(format!("解析 JSON 失败: {e}")))?;

    let data = v.get("data").unwrap_or(&v);
    let total = parse_num(data.get("total_credits"));
    let used = parse_num(data.get("total_usage"));
    let remaining = match (total, used) {
        (Some(t), Some(u)) => Some((t - u).max(0.0)),
        _ => None,
    };

    Ok(ProbeUpdate {
        remaining,
        total,
        used,
        currency: Some("USD".into()),
        reset_at: None,
    })
}

async fn probe_siliconflow(client: &reqwest::Client, token: &str) -> Result<ProbeUpdate, ProbeError> {
    let resp = client
        .get("https://api.siliconflow.cn/v1/user/info")
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| ProbeError::Other(format!("网络请求失败: {e}")))?;

    check_status(&resp)?;
    let v: Value = resp
        .json()
        .await
        .map_err(|e| ProbeError::Other(format!("解析 JSON 失败: {e}")))?;

    let data = v.get("data").unwrap_or(&v);
    let total_bal = parse_num(data.get("totalBalance")).or_else(|| parse_num(data.get("balance")));

    Ok(ProbeUpdate {
        remaining: total_bal,
        total: None,
        used: None,
        currency: Some("CNY".into()),
        reset_at: None,
    })
}

async fn probe_moonshot(client: &reqwest::Client, token: &str) -> Result<ProbeUpdate, ProbeError> {
    let resp = client
        .get("https://api.moonshot.cn/v1/users/me/balance")
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| ProbeError::Other(format!("网络请求失败: {e}")))?;

    check_status(&resp)?;
    let v: Value = resp
        .json()
        .await
        .map_err(|e| ProbeError::Other(format!("解析 JSON 失败: {e}")))?;

    let data = v.get("data").unwrap_or(&v);
    let available = parse_num(data.get("available_balance"));
    Ok(ProbeUpdate {
        remaining: available,
        total: None,
        used: None,
        currency: Some("CNY".into()),
        reset_at: None,
    })
}

async fn probe_github_copilot(
    client: &reqwest::Client,
    token: &str,
) -> Result<ProbeUpdate, ProbeError> {
    let resp = client
        .get("https://api.github.com/copilot_internal/user")
        .header(AUTHORIZATION, format!("token {token}"))
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| ProbeError::Other(format!("网络请求失败: {e}")))?;

    check_status(&resp)?;
    let v: Value = resp
        .json()
        .await
        .map_err(|e| ProbeError::Other(format!("解析 JSON 失败: {e}")))?;

    let reset = v
        .get("quota_reset_date")
        .or_else(|| v.get("limited_user_reset_date"))
        .and_then(|x| x.as_str())
        .map(|s| s.to_string());

    let chat_rem = v
        .pointer("/quota_snapshots/premium_interactions/percent_remaining")
        .and_then(|x| x.as_f64())
        .or_else(|| {
            v.pointer("/limited_user_quotas/chat")
                .and_then(|x| x.as_f64())
        });

    Ok(ProbeUpdate {
        remaining: chat_rem,
        total: chat_rem.map(|_| 100.0),
        used: chat_rem.map(|r| (100.0 - r).max(0.0)),
        currency: Some("%".into()),
        reset_at: reset,
    })
}

/// Standard OneAPI / NewAPI / OpenAI-compatible relay billing endpoints
async fn probe_oneapi_compatible(
    client: &reqwest::Client,
    base_url: &str,
    token: &str,
) -> Result<ProbeUpdate, ProbeError> {
    let trimmed = base_url.trim_end_matches('/');
    let root = trimmed.trim_end_matches("/v1");
    let sub_url = format!("{root}/v1/dashboard/billing/subscription");
    let resp = client
        .get(&sub_url)
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| ProbeError::Other(format!("中转站订阅接口失败: {e}")))?;

    check_status(&resp)?;
    let sub_v: Value = resp
        .json()
        .await
        .map_err(|e| ProbeError::Other(format!("解析订阅 JSON 失败: {e}")))?;

    let total = parse_num(sub_v.get("hard_limit_usd"))
        .or_else(|| parse_num(sub_v.get("system_hard_limit_usd")));

    let today = Utc::now().format("%Y-%m-%d").to_string();
    let start = (Utc::now() - Duration::days(90)).format("%Y-%m-%d").to_string();
    let usage_url =
        format!("{root}/v1/dashboard/billing/usage?start_date={start}&end_date={today}");
    let used = match client.get(&usage_url).bearer_auth(token).send().await {
        Ok(u_resp) if u_resp.status().is_success() => u_resp
            .json::<Value>()
            .await
            .ok()
            .and_then(|uv| parse_num(uv.get("total_usage")).map(|cents| cents / 100.0)),
        _ => None,
    };

    let remaining = match (total, used) {
        (Some(t), Some(u)) => Some((t - u).max(0.0)),
        (Some(t), None) => Some(t),
        _ => None,
    };

    Ok(ProbeUpdate {
        remaining,
        total,
        used,
        currency: Some("USD".into()),
        reset_at: None,
    })
}

// ================= Tier 2: Universal Liveness & Rate-Limit Header Probe =================

fn resolve_models_endpoint(account: &AccountRecord) -> Option<String> {
    if let Some(base) = &account.base_url {
        let b = base.trim_end_matches('/');
        if !b.is_empty() {
            if account.provider_id == "gemini" {
                return Some(format!("{b}/models"));
            }
            return Some(format!("{b}/models"));
        }
    }
    find_provider(&account.provider_id).and_then(|s| s.models_endpoint)
}

async fn probe_liveness_and_ratelimit(
    client: &reqwest::Client,
    provider_id: &str,
    url: &str,
    token: &str,
) -> Result<RateLimitProbe, ProbeError> {
    let req = if provider_id == "anthropic" {
        client
            .get(url)
            .header("x-api-key", token)
            .header("anthropic-version", "2023-06-01")
    } else if provider_id == "gemini" {
        client.get(format!("{url}?key={token}"))
    } else if provider_id == "azure_openai" {
        client.get(url).header("api-key", token)
    } else {
        client.get(url).bearer_auth(token)
    };

    let resp = req
        .send()
        .await
        .map_err(|e| ProbeError::Other(format!("测活连接失败: {e}")))?;

    check_status(&resp)?;
    let headers = resp.headers();

    let remaining_req = read_u64_header(
        headers,
        &[
            "x-ratelimit-remaining-requests",
            "anthropic-ratelimit-requests-remaining",
            "x-ratelimit-remaining",
        ],
    );
    let remaining_tok = read_u64_header(
        headers,
        &[
            "x-ratelimit-remaining-tokens",
            "anthropic-ratelimit-tokens-remaining",
        ],
    );
    let reset_hint = read_str_header(
        headers,
        &[
            "x-ratelimit-reset-requests",
            "anthropic-ratelimit-requests-reset",
            "x-ratelimit-reset-tokens",
        ],
    );

    Ok(RateLimitProbe {
        remaining_req,
        remaining_tok,
        reset_hint,
    })
}

async fn refresh_local_engine(client: &reqwest::Client, account: &mut AccountRecord) {
    let url = if account.provider_id == "ollama" {
        format!(
            "{}/api/tags",
            account
                .base_url
                .as_deref()
                .unwrap_or("http://127.0.0.1:11434")
                .trim_end_matches('/')
        )
    } else {
        format!(
            "{}/models",
            account
                .base_url
                .as_deref()
                .unwrap_or("http://127.0.0.1:1234/v1")
                .trim_end_matches('/')
        )
    };

    match client.get(&url).send().await {
        Ok(resp) if resp.status().is_success() => {
            let count = resp
                .json::<Value>()
                .await
                .ok()
                .and_then(|v| {
                    v.get("models")
                        .or_else(|| v.get("data"))
                        .and_then(|a| a.as_array())
                        .map(|a| a.len() as f64)
                })
                .unwrap_or(0.0);
            account.quota_mode = QuotaMode::UnlimitedLocal;
            account.remaining = Some(count);
            account.remaining_pct = Some(100.0);
            account.health = HealthStatus::Healthy;
            account.sync_mode = SyncMode::LiveApi;
            account.last_synced_at = Some(Utc::now().to_rfc3339());
            account.last_error = None;
        }
        Ok(resp) => {
            account.health = HealthStatus::OfflineCached;
            account.last_error = Some(format!("本地服务状态异常 HTTP {}", resp.status().as_u16()));
        }
        Err(_) => {
            account.health = HealthStatus::OfflineCached;
            account.last_error = Some("本地模型服务未启动".to_string());
        }
    }
}

// ================= Tier 4: Declarative Custom JSONPath Probe =================

struct CustomProbeResult {
    remaining: Option<f64>,
    total: Option<f64>,
    used: Option<f64>,
    reset_at: Option<String>,
}

async fn run_custom_probe(
    client: &reqwest::Client,
    cfg: &CustomProbeConfig,
    secret: Option<&str>,
) -> Result<CustomProbeResult, String> {
    let key = secret.unwrap_or("");
    let url = cfg.url.replace("{{api_key}}", key);
    let mut headers = HeaderMap::new();
    if let Ok(map) = serde_json::from_str::<serde_json::Map<String, Value>>(&cfg.headers_json) {
        for (k, v) in map {
            if let Some(vs) = v.as_str() {
                let rendered = vs.replace("{{api_key}}", key);
                if let (Ok(hn), Ok(hv)) = (
                    HeaderName::from_bytes(k.as_bytes()),
                    HeaderValue::from_str(&rendered),
                ) {
                    headers.insert(hn, hv);
                }
            }
        }
    }

    let mut req = if cfg.method.eq_ignore_ascii_case("POST") {
        client.post(&url)
    } else {
        client.get(&url)
    };
    req = req.headers(headers);
    if let Some(body) = &cfg.body_template {
        if !body.trim().is_empty() {
            req = req.body(body.replace("{{api_key}}", key));
        }
    }

    let resp = req
        .send()
        .await
        .map_err(|e| format!("自定义探针请求失败: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("自定义探针返回 HTTP {}", resp.status().as_u16()));
    }
    let val: Value = resp
        .json()
        .await
        .map_err(|e| format!("自定义探针 JSON 解析失败: {e}"))?;

    let remaining = cfg
        .remaining_path
        .as_deref()
        .and_then(|p| extract_json_path(&val, p))
        .and_then(|v| parse_num(Some(v)));
    let total = cfg
        .total_path
        .as_deref()
        .and_then(|p| extract_json_path(&val, p))
        .and_then(|v| parse_num(Some(v)));
    let used = cfg
        .used_path
        .as_deref()
        .and_then(|p| extract_json_path(&val, p))
        .and_then(|v| parse_num(Some(v)));
    let reset_at = cfg
        .reset_at_path
        .as_deref()
        .and_then(|p| extract_json_path(&val, p))
        .and_then(|v| v.as_str().map(|s| s.to_string()));

    Ok(CustomProbeResult {
        remaining,
        total,
        used,
        reset_at,
    })
}

/// Lightweight dot/index JSONPath extractor: supports `$.data.balance`, `balance_infos[0].total_balance`
pub fn extract_json_path<'a>(root: &'a Value, path: &str) -> Option<&'a Value> {
    let cleaned = path.trim().trim_start_matches('$').trim_start_matches('.');
    if cleaned.is_empty() {
        return Some(root);
    }
    let mut cur = root;
    for seg in cleaned.split('.') {
        if seg.is_empty() {
            continue;
        }
        if let Some((key, rest)) = seg.split_once('[') {
            if !key.is_empty() {
                cur = cur.get(key)?;
            }
            let idx_str = rest.trim_end_matches(']');
            let idx: usize = idx_str.parse().ok()?;
            cur = cur.get(idx)?;
        } else {
            cur = cur.get(seg)?;
        }
    }
    Some(cur)
}

// ================= Periodic Reset & Health Calculation =================

/// Advances `next_reset_at` if a periodic reset deadline has passed; returns true if a reset occurred.
pub fn advance_periodic_reset_if_due(account: &mut AccountRecord) -> bool {
    if account.reset_policy == ResetPolicy::None {
        return false;
    }
    let now = Utc::now();
    let parsed_due = account
        .next_reset_at
        .as_deref()
        .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
        .map(|d| d.with_timezone(&Utc));

    match parsed_due {
        None => {
            account.next_reset_at = compute_next_reset_time(
                &account.reset_policy,
                account.reset_interval_hours,
                account.reset_day_of_month,
                now,
            )
            .map(|dt| dt.to_rfc3339());
            false
        }
        Some(due) if now >= due => {
            // Reset happened! For manual accounts, restore remaining = total and used = 0
            if account.sync_mode == SyncMode::ManualRule {
                if let Some(t) = account.total {
                    account.remaining = Some(t);
                    account.used = Some(0.0);
                }
            }
            account.next_reset_at = compute_next_reset_time(
                &account.reset_policy,
                account.reset_interval_hours,
                account.reset_day_of_month,
                now,
            )
            .map(|dt| dt.to_rfc3339());
            recompute_pct_and_health(account);
            true
        }
        Some(_) => false,
    }
}

pub fn compute_next_reset_time(
    policy: &ResetPolicy,
    interval_hours: Option<u32>,
    day_of_month: Option<u32>,
    from: DateTime<Utc>,
) -> Option<DateTime<Utc>> {
    match policy {
        ResetPolicy::None => None,
        ResetPolicy::RollingHours => {
            let hrs = interval_hours.unwrap_or(5).max(1) as i64;
            Some(from + Duration::hours(hrs))
        }
        ResetPolicy::Daily => {
            let next_day = (from + Duration::days(1)).date_naive();
            next_day.and_hms_opt(0, 0, 0).map(|ndt| Utc.from_utc_datetime(&ndt))
        }
        ResetPolicy::Weekly => Some(from + Duration::days(7)),
        ResetPolicy::Monthly => {
            let day = day_of_month.unwrap_or(1).clamp(1, 28);
            let (year, month) = if from.month() == 12 {
                (from.year() + 1, 1)
            } else {
                (from.year(), from.month() + 1)
            };
            chrono::NaiveDate::from_ymd_opt(year, month, day)
                .and_then(|d| d.and_hms_opt(0, 0, 0))
                .map(|ndt| Utc.from_utc_datetime(&ndt))
        }
    }
}

pub fn recompute_pct_and_health(account: &mut AccountRecord) {
    if account.quota_mode == QuotaMode::UnlimitedLocal {
        account.remaining_pct = Some(100.0);
        if account.health == HealthStatus::Unknown {
            account.health = HealthStatus::Healthy;
        }
        return;
    }

    // Calculate percentage if total > 0
    if let (Some(rem), Some(tot)) = (account.remaining, account.total) {
        if tot > 0.0 {
            let pct = ((rem / tot) * 100.0).clamp(0.0, 100.0);
            account.remaining_pct = Some((pct * 10.0).round() / 10.0);
        }
    } else if account.quota_mode == QuotaMode::Percentage {
        account.remaining_pct = account.remaining.map(|r| r.clamp(0.0, 100.0));
    }

    if account.health == HealthStatus::AuthError {
        return;
    }

    let warn_pct = account.warn_threshold_pct;
    let crit_pct = (warn_pct * 0.4).min(8.0);

    if let Some(pct) = account.remaining_pct {
        account.health = if pct <= crit_pct {
            HealthStatus::Critical
        } else if pct <= warn_pct {
            HealthStatus::Warning
        } else {
            HealthStatus::Healthy
        };
        return;
    }

    if let Some(rem) = account.remaining {
        if let Some(thresh) = account.warn_threshold_amount {
            account.health = if rem <= thresh * 0.25 {
                HealthStatus::Critical
            } else if rem <= thresh {
                HealthStatus::Warning
            } else {
                HealthStatus::Healthy
            };
            return;
        }
        account.health = if rem <= 0.01 {
            HealthStatus::Critical
        } else if rem <= 2.0 {
            HealthStatus::Warning
        } else {
            HealthStatus::Healthy
        };
    }
}

fn check_status(resp: &reqwest::Response) -> Result<(), ProbeError> {
    let code = resp.status().as_u16();
    if code == 401 || code == 403 {
        return Err(ProbeError::Auth(format!("鉴权失败 (HTTP {code})，请检查 Key 是否过期或被吊销")));
    }
    if !resp.status().is_success() {
        return Err(ProbeError::Other(format!("接口返回 HTTP {code}")));
    }
    Ok(())
}

fn parse_num(v: Option<&Value>) -> Option<f64> {
    let val = v?;
    if let Some(n) = val.as_f64() {
        return Some(n);
    }
    if let Some(s) = val.as_str() {
        return s.trim().parse::<f64>().ok();
    }
    None
}

fn read_u64_header(headers: &HeaderMap, names: &[&str]) -> Option<u64> {
    for n in names {
        if let Some(v) = headers.get(*n).and_then(|h| h.to_str().ok()) {
            if let Ok(num) = v.trim().parse::<u64>() {
                return Some(num);
            }
        }
    }
    None
}

fn read_str_header(headers: &HeaderMap, names: &[&str]) -> Option<String> {
    for n in names {
        if let Some(v) = headers.get(*n).and_then(|h| h.to_str().ok()) {
            if !v.trim().is_empty() {
                return Some(v.trim().to_string());
            }
        }
    }
    None
}

fn round4(v: f64) -> f64 {
    (v * 10000.0).round() / 10000.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn json_path_extracts_nested_and_indexed_fields() {
        let json: Value = serde_json::json!({
            "data": {
                "balance_infos": [
                    { "currency": "CNY", "total_balance": "42.50" }
                ]
            }
        });
        let v = extract_json_path(&json, "$.data.balance_infos[0].total_balance");
        assert_eq!(parse_num(v), Some(42.5));
    }

    #[test]
    fn computes_periodic_reset_times() {
        let now = Utc::now();
        let next_5h = compute_next_reset_time(&ResetPolicy::RollingHours, Some(5), None, now).unwrap();
        assert_eq!((next_5h - now).num_hours(), 5);

        let next_monthly = compute_next_reset_time(&ResetPolicy::Monthly, None, Some(1), now).unwrap();
        assert!(next_monthly > now);
        assert_eq!(next_monthly.day(), 1);
    }
}
