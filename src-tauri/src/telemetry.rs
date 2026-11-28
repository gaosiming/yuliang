use std::collections::BTreeMap;

use chrono::Utc;
use serde::{Deserialize, Serialize};

use crate::models::AppSettings;

pub const CURRENT_CONSENT_VERSION: &str = "1.0";

/// Strictly anonymized operational telemetry event.
/// Policy guarantees:
/// - Never includes API keys, tokens, account labels, balance amounts, file paths, or PII.
/// - Only dispatched when `consent_accepted == true`, `offline_mode == false`, and a concrete
///   endpoint URL is configured (compile-time `LLM_DOCK_TELEMETRY_URL` or settings override).
/// - Defaults to No-Op when no reporting service/endpoint is configured.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TelemetryEvent {
    pub event_name: String,
    pub app_version: String,
    pub os: String,
    pub arch: String,
    pub install_id: String,
    pub timestamp: String,
    pub props: BTreeMap<String, String>,
}

pub fn build_event(
    event_name: &str,
    install_id: &str,
    props: &[(&str, String)],
) -> TelemetryEvent {
    let mut map = BTreeMap::new();
    for (k, v) in props {
        // Guardrail: reject any accidentally passed sensitive key names
        let lower = k.to_lowercase();
        if lower.contains("key")
            || lower.contains("token")
            || lower.contains("secret")
            || lower.contains("path")
            || lower.contains("balance")
            || lower.contains("email")
        {
            continue;
        }
        map.insert((*k).to_string(), v.clone());
    }

    TelemetryEvent {
        event_name: event_name.to_string(),
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        install_id: install_id.to_string(),
        timestamp: Utc::now().to_rfc3339(),
        props: map,
    }
}

pub fn resolve_endpoint(settings: &AppSettings) -> Option<String> {
    if let Some(ep) = settings
        .telemetry_endpoint
        .as_deref()
        .map(str::trim)
        .filter(|s| s.starts_with("https://") || s.starts_with("http://"))
    {
        return Some(ep.to_string());
    }
    option_env!("LLM_DOCK_TELEMETRY_URL")
        .map(str::trim)
        .filter(|s| s.starts_with("https://") || s.starts_with("http://"))
        .map(|s| s.to_string())
}

/// Evaluates consent & offline guardrails and dispatches an anonymous operational event.
/// Currently operates as a zero-network No-Op until a real telemetry endpoint is configured.
pub fn track_operational_event(
    settings: &AppSettings,
    event_name: &str,
    props: &[(&str, String)],
) -> bool {
    if !settings.consent_accepted || settings.offline_mode {
        return false;
    }

    let Some(endpoint) = resolve_endpoint(settings) else {
        // No concrete reporting service/interface configured yet -> safe No-Op
        return false;
    };

    let install_id = settings
        .anonymous_install_id
        .as_deref()
        .unwrap_or("anonymous");
    let event = build_event(event_name, install_id, props);

    tauri::async_runtime::spawn(async move {
        let Ok(client) = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(3))
            .user_agent(format!("LLM-Dock/{}", env!("CARGO_PKG_VERSION")))
            .build()
        else {
            return;
        };
        let _ = client.post(endpoint).json(&event).send().await;
    });
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn telemetry_is_noop_without_consent_or_endpoint() {
        let mut settings = AppSettings::default();
        assert!(!settings.consent_accepted);
        assert!(!track_operational_event(&settings, "app_launch", &[]));

        settings.consent_accepted = true;
        // Still No-Op when no concrete endpoint is configured
        assert!(!track_operational_event(&settings, "app_launch", &[]));
    }

    #[test]
    fn telemetry_builder_strips_sensitive_property_keys() {
        let evt = build_event(
            "os_scan_completed",
            "anon-uuid-123",
            &[
                ("discoveredCount", "3".to_string()),
                ("api_key", "sk-should-never-leak".to_string()),
                ("profile_path", "/home/user/.claude".to_string()),
                ("balance_usd", "99.9".to_string()),
            ],
        );
        assert_eq!(evt.props.get("discoveredCount").map(String::as_str), Some("3"));
        assert!(!evt.props.contains_key("api_key"));
        assert!(!evt.props.contains_key("profile_path"));
        assert!(!evt.props.contains_key("balance_usd"));
    }
}
