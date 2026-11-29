use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use chrono::{DateTime, Duration, Utc};
use regex::Regex;
use walkdir::WalkDir;

use crate::antigravity::{discover_local_endpoints, find_agy_binary, probe_antigravity_local};
use crate::models::{
    DiscoveredAccount, LocalUsageSummary, ProviderCategory, ScanOptions, ScanReport,
};
use crate::registry::{estimate_token_cost_usd, find_provider, infer_provider};
use crate::storage::{make_fingerprint_with_profile, mask_secret};

pub fn expand_tilde(raw: &str) -> PathBuf {
    let trimmed = raw.trim();
    if trimmed == "~" {
        return dirs::home_dir().unwrap_or_else(|| PathBuf::from(trimmed));
    }
    if let Some(rest) = trimmed.strip_prefix("~/").or_else(|| trimmed.strip_prefix("~\\")) {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest);
        }
    }
    PathBuf::from(trimmed)
}

/// Reads an optional `(token, base_url)` pair from a dedicated clone profile directory or file
/// (e.g. `.env.work`, `auth.json`, `hosts.json`, `apps.json`, or a folder containing them).
pub fn extract_credentials_from_profile(
    profile_path: &Path,
    provider_id: &str,
) -> (Option<String>, Option<String>) {
    if !profile_path.exists() {
        return (None, None);
    }

    if profile_path.is_file() {
        let name = profile_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_lowercase();
        let Ok(raw) = fs::read_to_string(profile_path) else {
            return (None, None);
        };
        if name.ends_with(".json") {
            return extract_token_from_json_profile(&raw, provider_id);
        }
        // Treat as .env / shell profile file
        let kv = parse_env_like_lines(&raw);
        return extract_matching_kv_for_provider(&kv, provider_id);
    }

    // Directory: check well-known credential files inside this clone profile dir
    for candidate in ["auth.json", "hosts.json", "apps.json", "config.json"] {
        let p = profile_path.join(candidate);
        if p.exists() {
            if let Ok(raw) = fs::read_to_string(&p) {
                let (tok, url) = extract_token_from_json_profile(&raw, provider_id);
                if tok.is_some() {
                    return (tok, url);
                }
            }
        }
    }
    for env_name in [".env", ".env.local"] {
        let p = profile_path.join(env_name);
        if p.exists() {
            if let Ok(raw) = fs::read_to_string(&p) {
                let kv = parse_env_like_lines(&raw);
                let (tok, url) = extract_matching_kv_for_provider(&kv, provider_id);
                if tok.is_some() {
                    return (tok, url);
                }
            }
        }
    }
    (None, None)
}

fn extract_token_from_json_profile(
    raw: &str,
    provider_id: &str,
) -> (Option<String>, Option<String>) {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(raw) else {
        return (None, None);
    };
    if let Some(tok) = v
        .get("OPENAI_API_KEY")
        .or_else(|| v.get("apiKey"))
        .or_else(|| v.get("api_key"))
        .or_else(|| v.get("oauth_token"))
        .or_else(|| v.get("token"))
        .and_then(|x| x.as_str())
        .filter(|s| !s.trim().is_empty())
    {
        let base = v
            .get("baseUrl")
            .or_else(|| v.get("base_url"))
            .or_else(|| v.get("apiHost"))
            .and_then(|x| x.as_str())
            .map(|s| s.to_string());
        return (Some(tok.to_string()), base);
    }
    if provider_id == "github_copilot" {
        if let Some(obj) = v.as_object() {
            for entry in obj.values() {
                if let Some(tok) = entry.get("oauth_token").and_then(|x| x.as_str()) {
                    return (Some(tok.to_string()), Some("https://api.github.com".to_string()));
                }
            }
        }
    }
    (None, None)
}

fn extract_matching_kv_for_provider(
    kv: &HashMap<String, String>,
    provider_id: &str,
) -> (Option<String>, Option<String>) {
    if let Some(spec) = find_provider(provider_id) {
        for ev in &spec.env_vars {
            if let Some(tok) = kv.get(ev) {
                let prefix = ev.trim_end_matches("_API_KEY").trim_end_matches("_TOKEN");
                let base = kv
                    .get(&format!("{prefix}_BASE_URL"))
                    .or_else(|| kv.get(&format!("{prefix}_API_BASE")))
                    .cloned();
                return (Some(tok.clone()), base);
            }
        }
    }
    // Generic fallback: first matching key in the dedicated .env file
    for (k, v) in kv {
        if (k.ends_with("_API_KEY") || k.ends_with("_TOKEN")) && v.len() >= 8 {
            let prefix = k.trim_end_matches("_API_KEY").trim_end_matches("_TOKEN");
            let base = kv
                .get(&format!("{prefix}_BASE_URL"))
                .or_else(|| kv.get(&format!("{prefix}_API_BASE")))
                .cloned();
            return (Some(v.clone()), base);
        }
    }
    (None, None)
}

pub fn current_platform_name() -> String {
    match std::env::consts::OS {
        "macos" => format!("macOS ({})", std::env::consts::ARCH),
        "windows" => format!("Windows ({})", std::env::consts::ARCH),
        "linux" => format!("Linux ({})", std::env::consts::ARCH),
        other => format!("{other} ({})", std::env::consts::ARCH),
    }
}

/// Cross-platform helper returning OS app config/support roots:
/// - macOS: ~/Library/Application Support
/// - Windows: %APPDATA% and %LOCALAPPDATA%
/// - Linux: $XDG_CONFIG_HOME / ~/.config and ~/.local/share
fn os_app_config_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Some(cfg) = dirs::config_dir() {
        roots.push(cfg);
    }
    if let Some(local) = dirs::data_local_dir() {
        if !roots.contains(&local) {
            roots.push(local);
        }
    }
    if let Some(home) = dirs::home_dir() {
        let dot_config = home.join(".config");
        if dot_config.exists() && !roots.contains(&dot_config) {
            roots.push(dot_config);
        }
    }
    roots
}

/// Run the opt-in 4-layer OS scanner (strictly read-only).
pub async fn run_os_scan(
    options: &ScanOptions,
    existing_fingerprints: &HashSet<String>,
) -> ScanReport {
    let mut scanned_locations = Vec::new();
    let mut by_fp: HashMap<String, DiscoveredAccount> = HashMap::new();

    // Layer 1A: Process environment variables
    if options.scan_env_vars {
        scanned_locations.push("系统环境变量 (Process Environment)".to_string());
        scan_process_env(&mut by_fp);
    }

    // Layer 1B: Shell profiles & user-supplied .env files
    if options.scan_shell_profiles {
        for path in shell_profile_paths(&options.extra_env_paths) {
            if path.exists() && path.is_file() {
                let display = path.to_string_lossy().to_string();
                scanned_locations.push(display.clone());
                scan_dotenv_or_shell_file(&path, &display, &mut by_fp);
            }
        }
    }

    // Layer 2: AI Coding Tools & CLI agents (including multi-account clones)
    if options.scan_coding_tools {
        scan_claude_code(&mut scanned_locations, &mut by_fp);
        scan_codex_cli(&mut scanned_locations, &mut by_fp);
        scan_antigravity(&mut scanned_locations, &mut by_fp).await;
        scan_gemini_cli(&mut scanned_locations, &mut by_fp);
        scan_github_copilot(&mut scanned_locations, &mut by_fp);
        scan_continue_and_aider(&mut scanned_locations, &mut by_fp);
    }

    // User-configured extra multi-account profile clone directories
    for raw_dir in &options.extra_profile_dirs {
        let p = expand_tilde(raw_dir);
        if p.exists() {
            scan_custom_profile_clone(&p, &mut scanned_locations, &mut by_fp);
        }
    }

    // Layer 3A: IDEs & Desktop Chat Clients (Cursor, Windsurf, Cherry Studio, ChatBox, Jan)
    if options.scan_ide_clients {
        scan_ide_and_chat_clients(&mut scanned_locations, &mut by_fp);
    }

    // Layer 3B: Local LLM Engines (Ollama / LM Studio)
    if options.scan_local_engines {
        scan_local_engines(&mut scanned_locations, &mut by_fp).await;
    }

    // Layer 4: Finalize deduped list & mark already imported
    let mut discovered: Vec<DiscoveredAccount> = by_fp
        .into_values()
        .map(|mut item| {
            item.already_imported = existing_fingerprints.contains(&item.fingerprint);
            item
        })
        .collect();

    discovered.sort_by(|a, b| a.provider_name.cmp(&b.provider_name));

    ScanReport {
        scanned_at: Utc::now().to_rfc3339(),
        platform: current_platform_name(),
        scanned_locations,
        discovered,
    }
}

#[allow(clippy::too_many_arguments)]
fn upsert_discovered(
    map: &mut HashMap<String, DiscoveredAccount>,
    provider_id: &str,
    provider_name: &str,
    category: ProviderCategory,
    suggested_label: String,
    secret_token: Option<String>,
    base_url: Option<String>,
    source: String,
    local_estimate: Option<LocalUsageSummary>,
) {
    upsert_discovered_with_profile(
        map,
        provider_id,
        provider_name,
        category,
        suggested_label,
        secret_token,
        base_url,
        None,
        source,
        local_estimate,
    );
}

#[allow(clippy::too_many_arguments)]
fn upsert_discovered_with_profile(
    map: &mut HashMap<String, DiscoveredAccount>,
    provider_id: &str,
    provider_name: &str,
    category: ProviderCategory,
    suggested_label: String,
    secret_token: Option<String>,
    base_url: Option<String>,
    profile_dir: Option<String>,
    source: String,
    local_estimate: Option<LocalUsageSummary>,
) {
    let fp = make_fingerprint_with_profile(
        provider_id,
        secret_token.as_deref(),
        base_url.as_deref(),
        profile_dir.as_deref(),
    );
    let masked = secret_token.as_deref().map(mask_secret);

    map.entry(fp.clone())
        .and_modify(|existing| {
            if !existing.sources.contains(&source) {
                existing.sources.push(source.clone());
            }
            if existing.secret_token.is_none() && secret_token.is_some() {
                existing.secret_token = secret_token.clone();
                existing.masked_secret = masked.clone();
            }
            if existing.base_url.is_none() && base_url.is_some() {
                existing.base_url = base_url.clone();
            }
            if existing.profile_dir.is_none() && profile_dir.is_some() {
                existing.profile_dir = profile_dir.clone();
            }
            if existing.local_estimate.is_none() && local_estimate.is_some() {
                existing.local_estimate = local_estimate.clone();
            }
        })
        .or_insert_with(|| DiscoveredAccount {
            fingerprint: fp,
            provider_id: provider_id.to_string(),
            provider_name: provider_name.to_string(),
            category,
            suggested_label,
            masked_secret: masked,
            secret_token,
            base_url,
            profile_dir,
            sources: vec![source],
            already_imported: false,
            local_estimate,
        });
}

fn scan_process_env(by_fp: &mut HashMap<String, DiscoveredAccount>) {
    let vars: HashMap<String, String> = std::env::vars().collect();
    extract_from_kv_map(&vars, "环境变量 (OS Env)", by_fp);
}

fn shell_profile_paths(extra: &[String]) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    if let Some(home) = dirs::home_dir() {
        // Unix shells (macOS / Linux)
        for rel in [
            ".zshrc",
            ".bashrc",
            ".bash_profile",
            ".profile",
            ".zprofile",
            ".env",
            ".config/fish/config.fish",
        ] {
            paths.push(home.join(rel));
        }
        // Windows PowerShell profiles
        for rel in [
            "Documents/PowerShell/Microsoft.PowerShell_profile.ps1",
            "Documents/WindowsPowerShell/Microsoft.PowerShell_profile.ps1",
        ] {
            paths.push(home.join(rel));
        }
    }
    for custom in extra {
        let p = PathBuf::from(custom);
        if p.is_dir() {
            let env_file = p.join(".env");
            if env_file.exists() {
                paths.push(env_file);
            }
            let env_local = p.join(".env.local");
            if env_local.exists() {
                paths.push(env_local);
            }
        } else {
            paths.push(p);
        }
    }
    paths
}

fn scan_dotenv_or_shell_file(
    path: &Path,
    source_label: &str,
    by_fp: &mut HashMap<String, DiscoveredAccount>,
) {
    let Ok(content) = fs::read_to_string(path) else {
        return;
    };
    let kv = parse_env_like_lines(&content);
    extract_from_kv_map(&kv, source_label, by_fp);
}

/// Parses .env, bash/zsh `export KEY=VAL`, fish `set -gx KEY VAL`, and PowerShell `$env:KEY = "VAL"`.
pub fn parse_env_like_lines(content: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let re_std = Regex::new(r#"^\s*(?:export\s+)?([A-Z][A-Z0-9_]{2,64})\s*=\s*(.+?)\s*$"#).unwrap();
    let re_ps = Regex::new(r#"^\s*\$env:([A-Za-z][A-Za-z0-9_]{2,64})\s*=\s*(.+?)\s*$"#).unwrap();
    let re_fish = Regex::new(r#"^\s*set\s+(?:-[a-zA-Z]+\s+)*([A-Z][A-Z0-9_]{2,64})\s+(.+?)\s*$"#).unwrap();

    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let caps = re_std
            .captures(trimmed)
            .or_else(|| re_ps.captures(trimmed))
            .or_else(|| re_fish.captures(trimmed));

        if let Some(c) = caps {
            let key = c[1].to_uppercase();
            let raw_val = c[2].trim();
            // Strip trailing inline comments outside quotes and unquote
            let val = strip_quotes_and_comment(raw_val);
            if !val.is_empty() && !val.starts_with('$') && val != "your-api-key" && !val.contains("xxx") {
                map.insert(key, val);
            }
        }
    }
    map
}

fn strip_quotes_and_comment(raw: &str) -> String {
    let s = raw.trim();
    if (s.starts_with('"') && s.ends_with('"') && s.len() >= 2)
        || (s.starts_with('\'') && s.ends_with('\'') && s.len() >= 2)
    {
        return s[1..s.len() - 1].trim().to_string();
    }
    s.split(" #").next().unwrap_or(s).trim().trim_matches('"').trim_matches('\'').to_string()
}

fn extract_from_kv_map(
    kv: &HashMap<String, String>,
    source_label: &str,
    by_fp: &mut HashMap<String, DiscoveredAccount>,
) {
    let openai_base = kv
        .get("OPENAI_BASE_URL")
        .or_else(|| kv.get("OPENAI_API_BASE"))
        .cloned();
    let anthropic_base = kv.get("ANTHROPIC_BASE_URL").cloned();

    for (k, v) in kv {
        if v.len() < 8 {
            continue;
        }
        let paired_base = if k == "OPENAI_API_KEY" {
            openai_base.clone()
        } else if k == "ANTHROPIC_API_KEY" {
            anthropic_base.clone()
        } else {
            let prefix = k.trim_end_matches("_API_KEY").trim_end_matches("_TOKEN");
            kv.get(&format!("{prefix}_BASE_URL"))
                .or_else(|| kv.get(&format!("{prefix}_API_BASE")))
                .cloned()
        };

        if let Some(spec) = infer_provider(Some(k), paired_base.as_deref(), Some(v)) {
            if spec.category == ProviderCategory::LocalEngine && k.ends_with("_HOST") {
                continue;
            }
            let base = paired_base.or(spec.default_base_url.clone());
            let label = format!("{} ({})", spec.name, k);
            upsert_discovered(
                by_fp,
                &spec.id,
                &spec.name,
                spec.category,
                label,
                Some(v.clone()),
                base,
                format!("{source_label} · {k}"),
                None,
            );
        }
    }
}

// ================= Layer 2: AI Coding Tools =================

/// Helper to find default dir + sibling multi-account clone dirs (e.g. ~/.claude, ~/.claude-work, ~/.claude_alt)
fn discover_home_clone_dirs(base_name: &str, env_override: Option<&str>) -> Vec<PathBuf> {
    let mut dirs_found = Vec::new();
    if let Some(ev) = env_override {
        if let Ok(val) = std::env::var(ev) {
            let p = expand_tilde(&val);
            if p.exists() && p.is_dir() {
                dirs_found.push(p);
            }
        }
    }
    if let Some(home) = dirs::home_dir() {
        let primary = home.join(base_name);
        if primary.exists() && primary.is_dir() && !dirs_found.contains(&primary) {
            dirs_found.push(primary);
        }
        let prefix_dash = format!("{base_name}-");
        let prefix_under = format!("{base_name}_");
        if let Ok(entries) = fs::read_dir(&home) {
            for entry in entries.flatten() {
                let p = entry.path();
                if !p.is_dir() {
                    continue;
                }
                let fname = entry.file_name().to_string_lossy().to_string();
                if (fname.starts_with(&prefix_dash) || fname.starts_with(&prefix_under))
                    && !dirs_found.contains(&p)
                {
                    dirs_found.push(p);
                }
            }
        }
    }
    dirs_found
}

fn scan_custom_profile_clone(
    path: &Path,
    scanned_locations: &mut Vec<String>,
    by_fp: &mut HashMap<String, DiscoveredAccount>,
) {
    let loc = path.to_string_lossy().to_string();
    scanned_locations.push(format!("多账号分身目录: {loc}"));

    let folder_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("分身")
        .to_string();
    let lower = folder_name.to_lowercase();

    if path.is_file() {
        scan_dotenv_or_shell_file(path, &format!("分身配置 ({loc})"), by_fp);
        return;
    }

    // Claude Code clone folder
    if path.join("projects").exists() || lower.contains("claude") {
        let usage = parse_claude_code_local_usage(path);
        let label = format!("Claude Code 分身 ({folder_name})");
        upsert_discovered_with_profile(
            by_fp,
            "claude_code",
            "Claude Code",
            ProviderCategory::CodingTool,
            label,
            None,
            None,
            Some(loc.clone()),
            format!("分身目录 {loc}"),
            usage,
        );
        return;
    }

    // Codex CLI clone folder
    if path.join("sessions").exists() || path.join("auth.json").exists() || lower.contains("codex") {
        let (api_key, _) = extract_credentials_from_profile(path, "codex_cli");
        let usage = parse_codex_local_usage(path);
        upsert_discovered_with_profile(
            by_fp,
            "codex_cli",
            "OpenAI Codex CLI",
            ProviderCategory::CodingTool,
            format!("Codex CLI 分身 ({folder_name})"),
            api_key,
            None,
            Some(loc.clone()),
            format!("分身目录 {loc}"),
            usage,
        );
        return;
    }

    // Antigravity (agy) clone folder
    if lower.contains("antigravity")
        || lower == "agy"
        || lower.starts_with("agy-")
        || lower.starts_with("agy_")
        || lower.starts_with(".agy")
        || path.join("antigravity-oauth-token").exists()
        || path.join("installation_id").exists()
    {
        upsert_discovered_with_profile(
            by_fp,
            "antigravity",
            "Antigravity (agy)",
            ProviderCategory::CodingTool,
            format!("Antigravity 分身 ({folder_name})"),
            None,
            None,
            Some(loc.clone()),
            format!("分身目录 {loc}"),
            None,
        );
        return;
    }

    // Gemini CLI clone folder
    if path.join("oauth_creds.json").exists() || lower.contains("gemini") {
        upsert_discovered_with_profile(
            by_fp,
            "gemini_cli",
            "Gemini CLI",
            ProviderCategory::CodingTool,
            format!("Gemini CLI 分身 ({folder_name})"),
            None,
            None,
            Some(loc.clone()),
            format!("分身目录 {loc}"),
            None,
        );
        return;
    }

    // Fallback: scan any .env / .env.local inside custom profile folder
    for env_name in [".env", ".env.local"] {
        let ef = path.join(env_name);
        if ef.exists() {
            scan_dotenv_or_shell_file(&ef, &format!("分身配置 ({})", ef.display()), by_fp);
        }
    }
}

/// Scans ~/.claude/ and any multi-account clone folders (~/.claude-*, $CLAUDE_CONFIG_DIR).
fn scan_claude_code(
    scanned_locations: &mut Vec<String>,
    by_fp: &mut HashMap<String, DiscoveredAccount>,
) {
    let claude_dirs = discover_home_clone_dirs(".claude", Some("CLAUDE_CONFIG_DIR"));
    for claude_dir in claude_dirs {
        let loc = claude_dir.to_string_lossy().to_string();
        scanned_locations.push(loc.clone());

        let folder_name = claude_dir
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or(".claude");
        let usage = parse_claude_code_local_usage(&claude_dir);
        let suffix = if folder_name == ".claude" {
            "主配置".to_string()
        } else {
            format!("分身 {folder_name}")
        };
        let label = if let Some(u) = &usage {
            format!("Claude Code ({suffix} · 近5h ${:.2})", u.estimated_cost_usd)
        } else {
            format!("Claude Code ({suffix})")
        };

        upsert_discovered_with_profile(
            by_fp,
            "claude_code",
            "Claude Code",
            ProviderCategory::CodingTool,
            label,
            None,
            None,
            Some(loc.clone()),
            loc,
            usage,
        );
    }
}

/// Offline parser for Claude Code ~/.claude/projects/**/*.jsonl logs (5-hour rolling window).
pub fn parse_claude_code_local_usage(claude_dir: &Path) -> Option<LocalUsageSummary> {
    let projects_dir = claude_dir.join("projects");
    if !projects_dir.exists() {
        return None;
    }

    let now = Utc::now();
    let window_5h_start = now - Duration::hours(5);
    let window_1w_start = now - Duration::days(7);
    let mut input_tokens = 0u64;
    let mut output_tokens = 0u64;
    let mut cache_read_tokens = 0u64;
    let mut estimated_cost_5h = 0.0f64;
    let mut estimated_cost_1w = 0.0f64;
    let mut sessions = HashSet::new();
    let mut models = HashSet::new();
    let mut earliest_5h: Option<DateTime<Utc>> = None;
    let mut earliest_1w: Option<DateTime<Utc>> = None;

    for entry in WalkDir::new(&projects_dir)
        .max_depth(4)
        .into_iter()
        .filter_map(|e| e.ok())
    {
        let p = entry.path();
        if p.extension().and_then(|s| s.to_str()) != Some("jsonl") {
            continue;
        }
        // Quick skip files older than 8 days
        if let Ok(meta) = p.metadata() {
            if let Ok(modified) = meta.modified() {
                let mod_dt: DateTime<Utc> = modified.into();
                if mod_dt < now - Duration::days(8) {
                    continue;
                }
            }
        }
        let Ok(raw) = fs::read_to_string(p) else { continue };
        for line in raw.lines() {
            let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else {
                continue;
            };
            let ts = v
                .get("timestamp")
                .and_then(|t| t.as_str())
                .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
                .map(|dt| dt.with_timezone(&Utc));

            let in_1w = ts.map_or(true, |dt| dt >= window_1w_start);
            if !in_1w {
                continue;
            }
            let in_5h = ts.map_or(true, |dt| dt >= window_5h_start);

            let msg = v.get("message").unwrap_or(&v);
            if let Some(usage) = msg.get("usage") {
                let inp = usage.get("input_tokens").and_then(|n| n.as_u64()).unwrap_or(0);
                let out = usage.get("output_tokens").and_then(|n| n.as_u64()).unwrap_or(0);
                let cache = usage
                    .get("cache_read_input_tokens")
                    .and_then(|n| n.as_u64())
                    .unwrap_or(0);
                if inp + out + cache > 0 {
                    let model = msg
                        .get("model")
                        .and_then(|m| m.as_str())
                        .unwrap_or("claude-sonnet");
                    let cost = estimate_token_cost_usd(model, inp, out, cache);
                    estimated_cost_1w += cost;
                    if let Some(dt) = ts {
                        if earliest_1w.map_or(true, |e| dt < e) {
                            earliest_1w = Some(dt);
                        }
                    }
                    if in_5h {
                        if let Some(dt) = ts {
                            if earliest_5h.map_or(true, |e| dt < e) {
                                earliest_5h = Some(dt);
                            }
                        }
                        input_tokens += inp;
                        output_tokens += out;
                        cache_read_tokens += cache;
                        estimated_cost_5h += cost;
                        models.insert(model.to_string());
                        if let Some(sid) = v.get("sessionId").and_then(|s| s.as_str()) {
                            sessions.insert(sid.to_string());
                        }
                    }
                }
            }
        }
    }

    let reset_5h = earliest_5h.map(|e| (e + Duration::hours(5)).to_rfc3339());
    let reset_1w = earliest_1w.map(|e| (e + Duration::days(7)).to_rfc3339());
    Some(LocalUsageSummary {
        input_tokens,
        output_tokens,
        cache_read_tokens,
        estimated_cost_usd: (estimated_cost_5h * 10000.0).round() / 10000.0,
        session_count: sessions.len() as u64,
        window_hours: Some(5),
        window_reset_at: reset_5h,
        models_seen: models.into_iter().collect(),
        weekly_estimated_cost_usd: Some((estimated_cost_1w * 10000.0).round() / 10000.0),
        weekly_reset_at: reset_1w,
        five_hour_remaining_pct: None,
        weekly_remaining_pct: None,
    })
}

fn scan_codex_cli(
    scanned_locations: &mut Vec<String>,
    by_fp: &mut HashMap<String, DiscoveredAccount>,
) {
    for codex_dir in discover_home_clone_dirs(".codex", Some("CODEX_HOME")) {
        let loc = codex_dir.to_string_lossy().to_string();
        scanned_locations.push(loc.clone());

        let folder_name = codex_dir
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or(".codex");
        let suffix = if folder_name == ".codex" {
            "主配置".to_string()
        } else {
            format!("分身 {folder_name}")
        };

        let (api_key, _) = extract_credentials_from_profile(&codex_dir, "codex_cli");
        let usage = parse_codex_local_usage(&codex_dir);
        upsert_discovered_with_profile(
            by_fp,
            "codex_cli",
            "OpenAI Codex CLI",
            ProviderCategory::CodingTool,
            format!("OpenAI Codex CLI ({suffix})"),
            api_key,
            None,
            Some(loc.clone()),
            loc,
            usage,
        );
    }
}

fn parse_epoch_or_iso(val: &serde_json::Value) -> Option<String> {
    if let Some(secs) = val.as_i64() {
        let s = if secs > 10_000_000_000 { secs / 1000 } else { secs };
        return chrono::TimeZone::timestamp_opt(&Utc, s, 0)
            .single()
            .map(|dt| dt.to_rfc3339());
    }
    if let Some(raw) = val.as_str() {
        if let Ok(dt) = DateTime::parse_from_rfc3339(raw.trim()) {
            return Some(dt.with_timezone(&Utc).to_rfc3339());
        }
        if let Ok(secs) = raw.trim().parse::<i64>() {
            let s = if secs > 10_000_000_000 { secs / 1000 } else { secs };
            return chrono::TimeZone::timestamp_opt(&Utc, s, 0)
                .single()
                .map(|dt| dt.to_rfc3339());
        }
    }
    None
}

pub fn parse_codex_local_usage(codex_dir: &Path) -> Option<LocalUsageSummary> {
    let sessions_dir = codex_dir.join("sessions");
    if !sessions_dir.exists() {
        return None;
    }
    let now = Utc::now();
    let window_5h_start = now - Duration::hours(5);
    let window_1w_start = now - Duration::days(7);
    let mut input_tokens_5h = 0u64;
    let mut output_tokens_5h = 0u64;
    let mut cache_read_tokens_5h = 0u64;
    let mut input_tokens_1w = 0u64;
    let mut output_tokens_1w = 0u64;
    let mut cache_read_tokens_1w = 0u64;
    let mut session_count = 0u64;
    let mut earliest_5h: Option<DateTime<Utc>> = None;
    let mut earliest_1w: Option<DateTime<Utc>> = None;

    // Exact rate_limits snapshots emitted by Codex CLI in session JSONL logs (latest timestamp wins)
    let mut latest_rl_ts: Option<DateTime<Utc>> = None;
    let mut exact_5h_rem_pct: Option<f64> = None;
    let mut exact_5h_reset: Option<String> = None;
    let mut exact_1w_rem_pct: Option<f64> = None;
    let mut exact_1w_reset: Option<String> = None;

    for entry in WalkDir::new(&sessions_dir)
        .max_depth(5)
        .into_iter()
        .filter_map(|e| e.ok())
    {
        let p = entry.path();
        if p.extension().and_then(|s| s.to_str()) != Some("jsonl") {
            continue;
        }
        let mod_dt: Option<DateTime<Utc>> = p
            .metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .map(Into::into);
        if let Some(dt) = mod_dt {
            if dt < window_1w_start {
                continue;
            }
        }

        let in_5h_file = mod_dt.map_or(true, |dt| dt >= window_5h_start);
        if let Some(dt) = mod_dt {
            if earliest_1w.map_or(true, |e| dt < e) {
                earliest_1w = Some(dt);
            }
            if in_5h_file && earliest_5h.map_or(true, |e| dt < e) {
                earliest_5h = Some(dt);
            }
        }

        session_count += 1;
        let mut sess_inp = 0u64;
        let mut sess_out = 0u64;
        let mut sess_cache = 0u64;

        if let Ok(raw) = fs::read_to_string(p) {
            for line in raw.lines() {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(line) {
                    if let Some(info) = v.pointer("/payload/info/total_token_usage") {
                        sess_inp = sess_inp
                            .max(info.get("input_tokens").and_then(|n| n.as_u64()).unwrap_or(0));
                        sess_out = sess_out
                            .max(info.get("output_tokens").and_then(|n| n.as_u64()).unwrap_or(0));
                        sess_cache = sess_cache.max(
                            info.get("cached_input_tokens")
                                .and_then(|n| n.as_u64())
                                .unwrap_or(0),
                        );
                    }
                    if let Some(rl) = v
                        .pointer("/payload/rate_limits")
                        .or_else(|| v.pointer("/payload/info/rate_limits"))
                        .or_else(|| v.get("rate_limits"))
                    {
                        let ev_ts = v
                            .get("timestamp")
                            .and_then(|t| t.as_str())
                            .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
                            .map(|dt| dt.with_timezone(&Utc))
                            .or(mod_dt);
                        let is_newer = match (ev_ts, latest_rl_ts) {
                            (Some(a), Some(b)) => a >= b,
                            (Some(_), None) => true,
                            _ => exact_5h_rem_pct.is_none() && exact_1w_rem_pct.is_none(),
                        };
                        if is_newer {
                            latest_rl_ts = ev_ts.or(latest_rl_ts);
                            if let Some(primary) = rl.get("primary") {
                                if let Some(used_pct) = primary
                                    .get("used_percent")
                                    .or_else(|| primary.get("usedPercent"))
                                    .and_then(|n| n.as_f64())
                                {
                                    exact_5h_rem_pct = Some(((100.0 - used_pct).clamp(0.0, 100.0) * 10.0).round() / 10.0);
                                }
                                if let Some(rst) = primary
                                    .get("resets_at")
                                    .or_else(|| primary.get("resetsAt"))
                                    .and_then(parse_epoch_or_iso)
                                {
                                    exact_5h_reset = Some(rst);
                                }
                            }
                            if let Some(secondary) = rl.get("secondary") {
                                if let Some(used_pct) = secondary
                                    .get("used_percent")
                                    .or_else(|| secondary.get("usedPercent"))
                                    .and_then(|n| n.as_f64())
                                {
                                    exact_1w_rem_pct = Some(((100.0 - used_pct).clamp(0.0, 100.0) * 10.0).round() / 10.0);
                                }
                                if let Some(rst) = secondary
                                    .get("resets_at")
                                    .or_else(|| secondary.get("resetsAt"))
                                    .and_then(parse_epoch_or_iso)
                                {
                                    exact_1w_reset = Some(rst);
                                }
                            }
                        }
                    }
                }
            }
        }

        input_tokens_1w += sess_inp;
        output_tokens_1w += sess_out;
        cache_read_tokens_1w += sess_cache;
        if in_5h_file {
            input_tokens_5h += sess_inp;
            output_tokens_5h += sess_out;
            cache_read_tokens_5h += sess_cache;
        }
    }

    let cost_5h = estimate_token_cost_usd(
        "gpt-5",
        input_tokens_5h,
        output_tokens_5h,
        cache_read_tokens_5h,
    );
    let cost_1w = estimate_token_cost_usd(
        "gpt-5",
        input_tokens_1w,
        output_tokens_1w,
        cache_read_tokens_1w,
    );
    let fallback_5h_reset = earliest_5h.map(|e| (e + Duration::hours(5)).to_rfc3339());
    let fallback_1w_reset = earliest_1w.map(|e| (e + Duration::days(7)).to_rfc3339());

    Some(LocalUsageSummary {
        input_tokens: input_tokens_5h,
        output_tokens: output_tokens_5h,
        cache_read_tokens: cache_read_tokens_5h,
        estimated_cost_usd: (cost_5h * 10000.0).round() / 10000.0,
        session_count,
        window_hours: Some(5),
        window_reset_at: exact_5h_reset.or(fallback_5h_reset),
        models_seen: vec!["codex".to_string()],
        weekly_estimated_cost_usd: Some((cost_1w * 10000.0).round() / 10000.0),
        weekly_reset_at: exact_1w_reset.or(fallback_1w_reset),
        five_hour_remaining_pct: exact_5h_rem_pct,
        weekly_remaining_pct: exact_1w_rem_pct,
    })
}

fn canonical_antigravity_primary_profile_dir() -> Option<String> {
    for env_key in ["ANTIGRAVITY_CLI_HOME", "AGY_HOME", "ANTIGRAVITY_HOME"] {
        if let Ok(val) = std::env::var(env_key) {
            let p = expand_tilde(&val);
            if p.exists() && p.is_dir() {
                return Some(p.to_string_lossy().to_string());
            }
        }
    }
    if let Some(home) = dirs::home_dir() {
        for rel in [
            ".gemini/antigravity-cli",
            ".gemini/antigravity",
            ".gemini/antigravity-ide",
            ".agy",
        ] {
            let p = home.join(rel);
            if p.exists() && p.is_dir() {
                return Some(p.to_string_lossy().to_string());
            }
        }
    }
    for root in os_app_config_roots() {
        let p = root.join("Antigravity");
        if p.exists() && p.is_dir() {
            return Some(p.to_string_lossy().to_string());
        }
    }
    None
}

async fn scan_antigravity(
    scanned_locations: &mut Vec<String>,
    by_fp: &mut HashMap<String, DiscoveredAccount>,
) {
    let mut primary_sources: Vec<String> = Vec::new();
    let mut clone_dirs: Vec<PathBuf> = Vec::new();

    for env_key in ["ANTIGRAVITY_CLI_HOME", "AGY_HOME", "ANTIGRAVITY_HOME"] {
        if let Ok(val) = std::env::var(env_key) {
            let p = expand_tilde(&val);
            if p.exists() && p.is_dir() {
                let loc = p.to_string_lossy().to_string();
                if !primary_sources.contains(&loc) {
                    primary_sources.push(loc);
                }
            }
        }
    }

    if let Some(home) = dirs::home_dir() {
        for rel in [
            ".gemini/antigravity-cli",
            ".gemini/antigravity",
            ".gemini/antigravity-ide",
            ".agy",
        ] {
            let p = home.join(rel);
            if p.exists() && p.is_dir() {
                let loc = p.to_string_lossy().to_string();
                if !primary_sources.contains(&loc) {
                    primary_sources.push(loc);
                }
            }
        }

        // Discover sibling multi-account clone directories under ~/.gemini/
        let gemini_root = home.join(".gemini");
        if let Ok(entries) = fs::read_dir(&gemini_root) {
            for entry in entries.flatten() {
                let p = entry.path();
                if !p.is_dir() {
                    continue;
                }
                let fname = entry.file_name().to_string_lossy().to_string();
                let is_primary = matches!(
                    fname.as_str(),
                    "antigravity" | "antigravity-cli" | "antigravity-ide"
                );
                if !is_primary
                    && (fname.starts_with("antigravity-")
                        || fname.starts_with("antigravity_")
                        || fname.starts_with("agy-")
                        || fname.starts_with("agy_"))
                    && !clone_dirs.contains(&p)
                {
                    clone_dirs.push(p);
                }
            }
        }

        // Discover sibling ~/.agy-* / ~/.agy_* clone directories
        for extra in discover_home_clone_dirs(".agy", None) {
            let fname = extra
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("");
            if fname != ".agy" && !clone_dirs.contains(&extra) {
                clone_dirs.push(extra);
            }
        }
    }

    // Detect installed `agy` CLI binary (~/.local/bin/agy, Homebrew, Windows LocalAppData, PATH)
    if let Some(bin) = find_agy_binary() {
        let loc = format!("agy CLI ({})", bin.display());
        if !primary_sources.contains(&loc) {
            primary_sources.push(loc);
        }
    }

    // Detect OS Antigravity IDE / Desktop app config dirs
    for root in os_app_config_roots() {
        let app_dir = root.join("Antigravity");
        if app_dir.exists() {
            let loc = app_dir.to_string_lossy().to_string();
            if !primary_sources.contains(&loc) {
                primary_sources.push(loc);
            }
        }
    }

    #[cfg(target_os = "macos")]
    for app_bundle in [
        "/Applications/Antigravity.app",
        "/Applications/Antigravity IDE.app",
    ] {
        if Path::new(app_bundle).exists() {
            let loc = app_bundle.to_string();
            if !primary_sources.contains(&loc) {
                primary_sources.push(loc);
            }
        }
    }

    // Detect running agy / Antigravity local RPC endpoints even on custom install paths
    let canonical_profile = canonical_antigravity_primary_profile_dir();
    let live_endpoints = discover_local_endpoints(
        canonical_profile.as_deref().map(Path::new),
    )
    .await;
    for ep in &live_endpoints {
        let loc = format!("{} ({}:{})", ep.source_kind, ep.host, ep.port);
        if !primary_sources.contains(&loc) {
            primary_sources.push(loc);
        }
    }

    if !primary_sources.is_empty() {
        let live_snap = if !live_endpoints.is_empty() {
            probe_antigravity_local(canonical_profile.as_deref().map(Path::new))
                .await
                .ok()
        } else {
            None
        };

        let label = match &live_snap {
            Some(snap) => match &snap.email {
                Some(em) => format!("Antigravity (agy · {em} · 剩余 {:.0}%)", snap.remaining_pct),
                None => format!("Antigravity (agy 主配置 · 剩余 {:.0}%)", snap.remaining_pct),
            },
            None => "Antigravity (agy 主配置)".to_string(),
        };

        for src in primary_sources {
            scanned_locations.push(src.clone());
            upsert_discovered_with_profile(
                by_fp,
                "antigravity",
                "Antigravity (agy)",
                ProviderCategory::CodingTool,
                label.clone(),
                None,
                None,
                canonical_profile.clone(),
                src,
                None,
            );
        }
    }

    // Register any multi-account clone directories separately
    for cdir in clone_dirs {
        let loc = cdir.to_string_lossy().to_string();
        scanned_locations.push(loc.clone());
        let folder_name = cdir
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("antigravity");
        upsert_discovered_with_profile(
            by_fp,
            "antigravity",
            "Antigravity (agy)",
            ProviderCategory::CodingTool,
            format!("Antigravity 分身 ({folder_name})"),
            None,
            None,
            Some(loc.clone()),
            loc,
            None,
        );
    }
}

fn scan_gemini_cli(
    scanned_locations: &mut Vec<String>,
    by_fp: &mut HashMap<String, DiscoveredAccount>,
) {
    for gemini_dir in discover_home_clone_dirs(".gemini", Some("GEMINI_CONFIG_DIR")) {
        let creds = gemini_dir.join("oauth_creds.json");
        let settings = gemini_dir.join("settings.json");
        if !creds.exists() && !settings.exists() {
            continue;
        }
        let loc = gemini_dir.to_string_lossy().to_string();
        scanned_locations.push(loc.clone());
        let folder_name = gemini_dir
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or(".gemini");
        let suffix = if folder_name == ".gemini" {
            "主配置".to_string()
        } else {
            format!("分身 {folder_name}")
        };

        upsert_discovered_with_profile(
            by_fp,
            "gemini_cli",
            "Gemini CLI",
            ProviderCategory::CodingTool,
            format!("Gemini CLI ({suffix})"),
            None,
            None,
            Some(loc.clone()),
            loc,
            None,
        );
    }
}

fn scan_github_copilot(
    scanned_locations: &mut Vec<String>,
    by_fp: &mut HashMap<String, DiscoveredAccount>,
) {
    let mut candidates = Vec::new();
    for root in os_app_config_roots() {
        candidates.push(root.join("github-copilot").join("hosts.json"));
        candidates.push(root.join("github-copilot").join("apps.json"));
    }

    for path in candidates {
        if !path.exists() {
            continue;
        }
        let loc = path.to_string_lossy().to_string();
        scanned_locations.push(loc.clone());
        let Ok(raw) = fs::read_to_string(&path) else { continue };
        let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) else { continue };
        if let Some(obj) = v.as_object() {
            for (_host, entry) in obj {
                let token = entry
                    .get("oauth_token")
                    .and_then(|t| t.as_str())
                    .map(|s| s.to_string());
                let user = entry
                    .get("user")
                    .and_then(|u| u.as_str())
                    .unwrap_or("GitHub");
                if token.is_some() {
                    upsert_discovered(
                        by_fp,
                        "github_copilot",
                        "GitHub Copilot",
                        ProviderCategory::CodingTool,
                        format!("GitHub Copilot ({user})"),
                        token,
                        Some("https://api.github.com".to_string()),
                        loc.clone(),
                        None,
                    );
                }
            }
        }
    }
}

fn scan_continue_and_aider(
    scanned_locations: &mut Vec<String>,
    by_fp: &mut HashMap<String, DiscoveredAccount>,
) {
    let Some(home) = dirs::home_dir() else { return };

    // Continue (~/.continue/config.json)
    let continue_cfg = home.join(".continue").join("config.json");
    if continue_cfg.exists() {
        let loc = continue_cfg.to_string_lossy().to_string();
        scanned_locations.push(loc.clone());
        if let Ok(raw) = fs::read_to_string(&continue_cfg) {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(models) = v.get("models").and_then(|m| m.as_array()) {
                    for m in models {
                        let api_key = m.get("apiKey").and_then(|k| k.as_str());
                        let api_base = m.get("apiBase").and_then(|b| b.as_str());
                        let provider_hint = m.get("provider").and_then(|p| p.as_str());
                        if let Some(key) = api_key {
                            if key.len() >= 8 {
                                let spec = provider_hint
                                    .and_then(find_provider)
                                    .or_else(|| infer_provider(None, api_base, Some(key)));
                                if let Some(s) = spec {
                                    upsert_discovered(
                                        by_fp,
                                        &s.id,
                                        &s.name,
                                        s.category,
                                        format!("{} (Continue)", s.name),
                                        Some(key.to_string()),
                                        api_base.map(|u| u.to_string()).or(s.default_base_url),
                                        loc.clone(),
                                        None,
                                    );
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // OpenCode (~/.config/opencode/opencode.json)
    let opencode_cfg = home.join(".config").join("opencode").join("opencode.json");
    if opencode_cfg.exists() {
        let loc = opencode_cfg.to_string_lossy().to_string();
        scanned_locations.push(loc.clone());
        upsert_discovered(
            by_fp,
            "opencode",
            "OpenCode",
            ProviderCategory::CodingTool,
            "OpenCode (本机配置)".to_string(),
            None,
            None,
            loc,
            None,
        );
    }
}

// ================= Layer 3: IDEs, Chat Clients & Local Engines =================

fn scan_ide_and_chat_clients(
    scanned_locations: &mut Vec<String>,
    by_fp: &mut HashMap<String, DiscoveredAccount>,
) {
    let canonical_agy_profile = canonical_antigravity_primary_profile_dir();

    for root in os_app_config_roots() {
        // Antigravity IDE / Desktop App
        let agy_dir = root.join("Antigravity");
        if agy_dir.exists() {
            let loc = agy_dir.to_string_lossy().to_string();
            scanned_locations.push(loc.clone());
            upsert_discovered_with_profile(
                by_fp,
                "antigravity",
                "Antigravity (agy)",
                ProviderCategory::CodingTool,
                "Antigravity (agy 主配置)".to_string(),
                None,
                None,
                canonical_agy_profile.clone(),
                loc,
                None,
            );
        }

        // Cursor
        let cursor_dir = root.join("Cursor");
        if cursor_dir.exists() {
            let loc = cursor_dir.to_string_lossy().to_string();
            scanned_locations.push(loc.clone());
            upsert_discovered(
                by_fp,
                "cursor",
                "Cursor",
                ProviderCategory::CodingTool,
                "Cursor IDE (本机客户端)".to_string(),
                None,
                None,
                loc,
                None,
            );
        }

        // Windsurf
        let windsurf_dir = root.join("Windsurf");
        if windsurf_dir.exists() {
            let loc = windsurf_dir.to_string_lossy().to_string();
            scanned_locations.push(loc.clone());
            upsert_discovered(
                by_fp,
                "windsurf",
                "Windsurf (Codeium)",
                ProviderCategory::CodingTool,
                "Windsurf IDE (本机客户端)".to_string(),
                None,
                None,
                loc,
                None,
            );
        }

        // Cherry Studio / ChatBox JSON config extraction (read-only)
        for (app_name, rel_file) in [
            ("Cherry Studio", "CherryStudio/config.json"),
            ("ChatBox", "xyz.chatboxapp.app/config.json"),
        ] {
            let cfg = root.join(rel_file);
            if cfg.exists() {
                let loc = cfg.to_string_lossy().to_string();
                scanned_locations.push(loc.clone());
                if let Ok(raw) = fs::read_to_string(&cfg) {
                    extract_keys_from_json_blob(&raw, &format!("{app_name} ({loc})"), by_fp);
                }
            }
        }
    }
}

fn extract_keys_from_json_blob(
    raw: &str,
    source_label: &str,
    by_fp: &mut HashMap<String, DiscoveredAccount>,
) {
    let Ok(val) = serde_json::from_str::<serde_json::Value>(raw) else {
        return;
    };
    walk_json_for_keys(&val, source_label, by_fp);
}

fn walk_json_for_keys(
    val: &serde_json::Value,
    source_label: &str,
    by_fp: &mut HashMap<String, DiscoveredAccount>,
) {
    match val {
        serde_json::Value::Object(map) => {
            let key_opt = map
                .get("apiKey")
                .or_else(|| map.get("api_key"))
                .and_then(|v| v.as_str())
                .filter(|s| s.len() >= 12);
            let url_opt = map
                .get("apiHost")
                .or_else(|| map.get("baseUrl"))
                .or_else(|| map.get("base_url"))
                .and_then(|v| v.as_str());
            let id_opt = map.get("id").and_then(|v| v.as_str());

            if let Some(key) = key_opt {
                if let Some(spec) = id_opt
                    .and_then(find_provider)
                    .or_else(|| infer_provider(None, url_opt, Some(key)))
                {
                    upsert_discovered(
                        by_fp,
                        &spec.id,
                        &spec.name,
                        spec.category,
                        format!("{} (客户端导入)", spec.name),
                        Some(key.to_string()),
                        url_opt.map(|s| s.to_string()).or(spec.default_base_url),
                        source_label.to_string(),
                        None,
                    );
                }
            }
            for child in map.values() {
                walk_json_for_keys(child, source_label, by_fp);
            }
        }
        serde_json::Value::Array(arr) => {
            for item in arr {
                walk_json_for_keys(item, source_label, by_fp);
            }
        }
        _ => {}
    }
}

async fn scan_local_engines(
    scanned_locations: &mut Vec<String>,
    by_fp: &mut HashMap<String, DiscoveredAccount>,
) {
    let Ok(client) = reqwest::Client::builder()
        .timeout(std::time::Duration::from_millis(650))
        .build()
    else {
        return;
    };

    // Ollama
    let ollama_url = std::env::var("OLLAMA_HOST")
        .unwrap_or_else(|_| "http://127.0.0.1:11434".to_string());
    scanned_locations.push(format!("Ollama ({ollama_url})"));
    if let Ok(resp) = client.get(format!("{}/api/tags", ollama_url.trim_end_matches('/'))).send().await {
        if resp.status().is_success() {
            let count = resp
                .json::<serde_json::Value>()
                .await
                .ok()
                .and_then(|v| v.get("models").and_then(|m| m.as_array()).map(|a| a.len()))
                .unwrap_or(0);
            upsert_discovered(
                by_fp,
                "ollama",
                "Ollama (本地模型)",
                ProviderCategory::LocalEngine,
                format!("Ollama 本地引擎 ({count} 个模型)"),
                None,
                Some(ollama_url.clone()),
                format!("本地服务 {ollama_url}"),
                None,
            );
        }
    }

    // LM Studio
    let lms_url = "http://127.0.0.1:1234/v1";
    scanned_locations.push(format!("LM Studio ({lms_url})"));
    if let Ok(resp) = client.get(format!("{lms_url}/models")).send().await {
        if resp.status().is_success() {
            upsert_discovered(
                by_fp,
                "lmstudio",
                "LM Studio (本地模型)",
                ProviderCategory::LocalEngine,
                "LM Studio 本地引擎".to_string(),
                None,
                Some(lms_url.to_string()),
                format!("本地服务 {lms_url}"),
                None,
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_unix_fish_and_powershell_env_formats() {
        let sample = r#"
            # comment
            export DEEPSEEK_API_KEY="sk-deepseek-1234567890"
            OPENAI_API_KEY='sk-proj-abcdef1234567890'
            set -gx OPENROUTER_API_KEY sk-or-v1-9988776655443322
            $env:MOONSHOT_API_KEY = "sk-kimi-112233445566"
        "#;
        let parsed = parse_env_like_lines(sample);
        assert_eq!(parsed.get("DEEPSEEK_API_KEY").unwrap(), "sk-deepseek-1234567890");
        assert_eq!(parsed.get("OPENAI_API_KEY").unwrap(), "sk-proj-abcdef1234567890");
        assert_eq!(parsed.get("OPENROUTER_API_KEY").unwrap(), "sk-or-v1-9988776655443322");
        assert_eq!(parsed.get("MOONSHOT_API_KEY").unwrap(), "sk-kimi-112233445566");
    }

    #[test]
    fn reads_multi_account_clone_credentials_from_dedicated_profile() {
        let tmp = std::env::temp_dir().join(format!("yuliang_clone_test_{}", std::process::id()));
        let _ = fs::create_dir_all(&tmp);
        let env_file = tmp.join(".env.work");
        fs::write(
            &env_file,
            "DEEPSEEK_API_KEY=sk-deepseek-clone-work-9999\nDEEPSEEK_BASE_URL=https://api.deepseek.com\n",
        )
        .unwrap();

        let (tok, base) = extract_credentials_from_profile(&env_file, "deepseek");
        assert_eq!(tok.as_deref(), Some("sk-deepseek-clone-work-9999"));
        assert_eq!(base.as_deref(), Some("https://api.deepseek.com"));

        let codex_dir = tmp.join("codex-alt");
        let _ = fs::create_dir_all(&codex_dir);
        fs::write(
            codex_dir.join("auth.json"),
            r#"{"OPENAI_API_KEY":"sk-proj-codex-clone-8888"}"#,
        )
        .unwrap();
        let (ctok, _) = extract_credentials_from_profile(&codex_dir, "codex_cli");
        assert_eq!(ctok.as_deref(), Some("sk-proj-codex-clone-8888"));

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn recognizes_antigravity_and_agy_clone_profiles() {
        let tmp = std::env::temp_dir().join(format!("yuliang_agy_test_{}", std::process::id()));
        let agy_work = tmp.join("antigravity-cli-work");
        let _ = fs::create_dir_all(&agy_work);
        fs::write(agy_work.join("settings.json"), r#"{"authMethod":"consumer"}"#).unwrap();

        let mut locs = Vec::new();
        let mut by_fp = HashMap::new();
        scan_custom_profile_clone(&agy_work, &mut locs, &mut by_fp);

        assert_eq!(by_fp.len(), 1);
        let acc = by_fp.values().next().unwrap();
        assert_eq!(acc.provider_id, "antigravity");
        assert!(acc.suggested_label.contains("Antigravity"));

        let _ = fs::remove_dir_all(&tmp);
    }
}
