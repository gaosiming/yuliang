use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration as StdDuration;

use chrono::{DateTime, TimeZone, Utc};
use regex::Regex;
use serde_json::Value;

use crate::models::QuotaWindow;

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct LocalEndpointCandidate {
    pub host: String,
    pub port: u16,
    pub use_https: bool,
    pub csrf_token: Option<String>,
    pub source_kind: String,
}

#[derive(Debug, Clone)]
pub struct QuotaBucket {
    pub group_name: String,
    pub window_label: String,
    pub is_five_hour: bool,
    pub is_weekly: bool,
    pub remaining_pct: f64,
    pub reset_time: Option<String>,
}

#[derive(Debug, Clone)]
pub struct AntigravityQuotaSnapshot {
    pub remaining_pct: f64,
    pub next_reset_at: Option<String>,
    pub email: Option<String>,
    pub summary_note: String,
    pub source_detail: String,
    pub has_five_hour_window: bool,
    pub quota_windows: Vec<QuotaWindow>,
}

/// Returns candidate paths where the `agy` CLI binary is commonly installed.
pub fn find_agy_binary() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(home) = dirs::home_dir() {
        candidates.push(home.join(".local").join("bin").join("agy"));
        candidates.push(home.join(".gemini").join("antigravity").join("bin").join("agy"));
        candidates.push(home.join(".gemini").join("antigravity-cli").join("bin").join("agy"));
    }
    #[cfg(target_os = "windows")]
    {
        if let Some(local) = dirs::data_local_dir() {
            candidates.push(local.join("agy").join("bin").join("agy.exe"));
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        candidates.push(PathBuf::from("/opt/homebrew/bin/agy"));
        candidates.push(PathBuf::from("/usr/local/bin/agy"));
    }

    for p in candidates {
        if p.exists() && p.is_file() {
            return Some(p);
        }
    }

    // Fallback: search PATH
    if let Ok(path_var) = std::env::var("PATH") {
        let bin_name = if cfg!(target_os = "windows") {
            "agy.exe"
        } else {
            "agy"
        };
        for dir in std::env::split_paths(&path_var) {
            let p = dir.join(bin_name);
            if p.exists() && p.is_file() {
                return Some(p);
            }
        }
    }
    None
}

/// Discovers live local Antigravity / `agy` Connect-RPC endpoints via:
/// 1. `~/.gemini/antigravity/daemon/hub_<port>.json` (preferred for agy 1.5+ / lsVersion 2.3x)
/// 2. Running `agy` / Antigravity `language_server` processes & their loopback listening ports
pub async fn discover_local_endpoints(profile_dir: Option<&Path>) -> Vec<LocalEndpointCandidate> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();

    // 1. Daemon hub discovery files (~/.gemini/antigravity/daemon/hub_*.json)
    for daemon_dir in collect_daemon_dirs(profile_dir) {
        for cand in read_hub_discovery_files(&daemon_dir) {
            let key = (cand.host.clone(), cand.port, cand.use_https, cand.csrf_token.clone());
            if seen.insert(key) {
                out.push(cand);
            }
        }
    }

    // 2. Running agy / Antigravity language_server processes
    for cand in discover_process_endpoints().await {
        let key = (cand.host.clone(), cand.port, cand.use_https, cand.csrf_token.clone());
        if seen.insert(key) {
            out.push(cand);
        }
    }

    out.truncate(16);
    out
}

fn collect_daemon_dirs(profile_dir: Option<&Path>) -> Vec<PathBuf> {
    let mut dirs_to_check = Vec::new();
    if let Some(p) = profile_dir {
        let direct = p.join("daemon");
        if direct.is_dir() {
            dirs_to_check.push(direct);
        }
        if let Some(parent) = p.parent() {
            let sibling = parent.join("antigravity").join("daemon");
            if sibling.is_dir() && !dirs_to_check.contains(&sibling) {
                dirs_to_check.push(sibling);
            }
        }
    }
    if let Some(home) = dirs::home_dir() {
        for rel in [
            ".gemini/antigravity/daemon",
            ".gemini/antigravity-cli/daemon",
            ".gemini/antigravity-ide/daemon",
        ] {
            let p = home.join(rel);
            if p.is_dir() && !dirs_to_check.contains(&p) {
                dirs_to_check.push(p);
            }
        }
    }
    dirs_to_check
}

fn read_hub_discovery_files(daemon_dir: &Path) -> Vec<LocalEndpointCandidate> {
    let Ok(entries) = fs::read_dir(daemon_dir) else {
        return Vec::new();
    };
    let mut files: Vec<(std::time::SystemTime, PathBuf)> = entries
        .flatten()
        .filter_map(|e| {
            let p = e.path();
            let fname = e.file_name().to_string_lossy().to_string();
            if !p.is_file() || !fname.starts_with("hub_") || !fname.ends_with(".json") {
                return None;
            }
            let mtime = e
                .metadata()
                .and_then(|m| m.modified())
                .unwrap_or(std::time::SystemTime::UNIX_EPOCH);
            Some((mtime, p))
        })
        .collect();

    // Newest hub files first
    files.sort_by(|a, b| b.0.cmp(&a.0));

    let mut candidates = Vec::new();
    for (_mtime, path) in files.into_iter().take(12) {
        let Ok(raw) = fs::read_to_string(&path) else {
            continue;
        };
        if let Some(mut cands) = parse_hub_discovery_json(&raw, true) {
            candidates.append(&mut cands);
        }
    }
    candidates
}

/// Parses a `hub_<port>.json` file into loopback endpoint candidates.
/// When `verify_pid` is true, skips stale hub files whose PID is no longer running.
pub fn parse_hub_discovery_json(raw: &str, verify_pid: bool) -> Option<Vec<LocalEndpointCandidate>> {
    let v: Value = serde_json::from_str(raw).ok()?;
    if verify_pid {
        if let Some(pid) = v.get("pid").and_then(|x| x.as_u64()).filter(|&p| p > 0) {
            if !is_pid_alive(pid as u32) {
                return None;
            }
        }
    }

    let csrf_token = v
        .get("csrfToken")
        .or_else(|| v.get("csrf_token"))
        .and_then(|x| x.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let host = v
        .get("host")
        .or_else(|| v.get("address"))
        .and_then(|x| x.as_str())
        .map(|s| normalize_loopback_host(s))
        .unwrap_or_else(|| "127.0.0.1".to_string());

    let https_port = v
        .get("httpsPort")
        .or_else(|| v.get("https_port"))
        .and_then(parse_port_value);
    let http_port = v
        .get("httpPort")
        .or_else(|| v.get("http_port"))
        .and_then(parse_port_value);
    let generic_port = v.get("port").and_then(parse_port_value);

    let mut out = Vec::new();
    if let Some(p) = https_port {
        out.push(LocalEndpointCandidate {
            host: host.clone(),
            port: p,
            use_https: true,
            csrf_token: csrf_token.clone(),
            source_kind: "agy Hub".to_string(),
        });
    }
    if let Some(p) = http_port {
        out.push(LocalEndpointCandidate {
            host: host.clone(),
            port: p,
            use_https: false,
            csrf_token: csrf_token.clone(),
            source_kind: "agy Hub".to_string(),
        });
    }
    if out.is_empty() {
        if let Some(p) = generic_port {
            out.push(LocalEndpointCandidate {
                host: host.clone(),
                port: p,
                use_https: true,
                csrf_token: csrf_token.clone(),
                source_kind: "agy Hub".to_string(),
            });
            out.push(LocalEndpointCandidate {
                host,
                port: p,
                use_https: false,
                csrf_token,
                source_kind: "agy Hub".to_string(),
            });
        }
    }

    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

fn parse_port_value(v: &Value) -> Option<u16> {
    if let Some(n) = v.as_u64() {
        return (1..=65535).contains(&n).then_some(n as u16);
    }
    v.as_str()
        .and_then(|s| s.trim().parse::<u16>().ok())
        .filter(|&p| p > 0)
}

fn normalize_loopback_host(raw: &str) -> String {
    let trimmed = raw.trim().trim_matches(|c| c == '[' || c == ']');
    if trimmed == "::1" {
        "[::1]".to_string()
    } else if trimmed == "localhost" || trimmed == "127.0.0.1" {
        "127.0.0.1".to_string()
    } else {
        // Strictly restrict to loopback hosts only
        "127.0.0.1".to_string()
    }
}

fn is_pid_alive(pid: u32) -> bool {
    #[cfg(target_os = "linux")]
    {
        return Path::new(&format!("/proc/{pid}")).exists();
    }
    #[cfg(all(unix, not(target_os = "linux")))]
    {
        return std::process::Command::new("kill")
            .args(["-0", &pid.to_string()])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
    }
    #[cfg(target_os = "windows")]
    {
        return std::process::Command::new("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/NH"])
            .output()
            .map(|o| String::from_utf8_lossy(&o.stdout).contains(&pid.to_string()))
            .unwrap_or(false);
    }
}

/// Checks whether a process command line belongs to Antigravity IDE/App language_server or `agy` CLI.
pub fn classify_antigravity_process(cmdline: &str) -> Option<(&'static str, Option<String>)> {
    let trimmed = cmdline.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lower = trimmed.to_lowercase();
    let csrf = extract_cli_flag(trimmed, "--csrf_token")
        .or_else(|| extract_cli_flag(trimmed, "--csrf-token"));

    // 1. Antigravity IDE / App language_server
    if lower.contains("language_server")
        && (lower.contains("antigravity") || lower.contains("jetski"))
    {
        return Some(("Antigravity LS", csrf));
    }

    // 2. Running `agy` CLI process (daemon/hub/TUI)
    let first_token = trimmed
        .split_whitespace()
        .next()
        .unwrap_or("")
        .trim_matches('"')
        .trim_matches('\'');
    let basename = Path::new(first_token)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(first_token)
        .to_lowercase();

    if basename == "agy" || basename == "agy.exe" {
        // Ignore short-lived help/version/install subcommands
        if lower.contains(" --version") || lower.contains(" --help") {
            return None;
        }
        return Some(("agy CLI", csrf));
    }

    None
}

pub fn extract_cli_flag(cmdline: &str, flag: &str) -> Option<String> {
    let tokens: Vec<&str> = cmdline.split_whitespace().collect();
    for (i, tok) in tokens.iter().enumerate() {
        if let Some(val) = tok.strip_prefix(&format!("{flag}=")) {
            let cleaned = val.trim_matches('"').trim_matches('\'').trim();
            if !cleaned.is_empty() {
                return Some(cleaned.to_string());
            }
        } else if *tok == flag {
            if let Some(next) = tokens.get(i + 1) {
                let cleaned = next.trim_matches('"').trim_matches('\'').trim();
                if !cleaned.is_empty() && !cleaned.starts_with("--") {
                    return Some(cleaned.to_string());
                }
            }
        }
    }
    None
}

async fn discover_process_endpoints() -> Vec<LocalEndpointCandidate> {
    #[cfg(unix)]
    {
        discover_process_endpoints_unix().await
    }
    #[cfg(windows)]
    {
        discover_process_endpoints_windows().await
    }
}

#[cfg(unix)]
async fn discover_process_endpoints_unix() -> Vec<LocalEndpointCandidate> {
    let Ok(Ok(output)) = tokio::time::timeout(
        StdDuration::from_millis(1200),
        tokio::process::Command::new("ps")
            .args(["-ax", "-o", "pid=,command="])
            .output(),
    )
    .await
    else {
        return Vec::new();
    };
    if !output.status.success() {
        return Vec::new();
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let mut matched_procs: Vec<(u32, &'static str, Option<String>, Vec<(u16, bool)>)> = Vec::new();

    for line in stdout.lines() {
        let trimmed = line.trim();
        let Some((pid_str, cmd)) = trimmed.split_once(char::is_whitespace) else {
            continue;
        };
        let Ok(pid) = pid_str.trim().parse::<u32>() else {
            continue;
        };
        if let Some((kind, csrf)) = classify_antigravity_process(cmd) {
            let mut hinted_ports = Vec::new();
            if let Some(p) = extract_cli_flag(cmd, "--hub-port")
                .and_then(|s| s.parse::<u16>().ok())
                .filter(|&p| p > 0)
            {
                hinted_ports.push((p, false));
            }
            if let Some(p) = extract_cli_flag(cmd, "--https_server_port")
                .and_then(|s| s.parse::<u16>().ok())
                .filter(|&p| p > 0)
            {
                hinted_ports.push((p, true));
            }
            if let Some(p) = extract_cli_flag(cmd, "--extension_server_port")
                .and_then(|s| s.parse::<u16>().ok())
                .filter(|&p| p > 0)
            {
                hinted_ports.push((p, false));
            }
            matched_procs.push((pid, kind, csrf, hinted_ports));
        }
    }

    let mut candidates = Vec::new();
    for (pid, kind, csrf, hinted_ports) in matched_procs.into_iter().take(6) {
        for (port, prefer_https) in hinted_ports {
            candidates.push(LocalEndpointCandidate {
                host: "127.0.0.1".to_string(),
                port,
                use_https: prefer_https,
                csrf_token: csrf.clone(),
                source_kind: kind.to_string(),
            });
        }

        let listening = list_listening_ports_unix(pid).await;
        for (host, port) in listening {
            // Try HTTPS first (most common for Antigravity Connect-RPC), then HTTP fallback
            candidates.push(LocalEndpointCandidate {
                host: host.clone(),
                port,
                use_https: true,
                csrf_token: csrf.clone(),
                source_kind: kind.to_string(),
            });
            candidates.push(LocalEndpointCandidate {
                host,
                port,
                use_https: false,
                csrf_token: csrf.clone(),
                source_kind: kind.to_string(),
            });
        }
    }
    candidates
}

#[cfg(unix)]
async fn list_listening_ports_unix(pid: u32) -> Vec<(String, u16)> {
    // Primary: lsof (works on macOS and Linux)
    if let Ok(Ok(out)) = tokio::time::timeout(
        StdDuration::from_millis(1000),
        tokio::process::Command::new("lsof")
            .args(["-nP", "-iTCP", "-sTCP:LISTEN", "-a", "-p", &pid.to_string()])
            .output(),
    )
    .await
    {
        if out.status.success() {
            let parsed = parse_lsof_listening_ports(&String::from_utf8_lossy(&out.stdout));
            if !parsed.is_empty() {
                return parsed;
            }
        }
    }

    // Fallback on Linux: ss -tlnp
    #[cfg(target_os = "linux")]
    if let Ok(Ok(out)) = tokio::time::timeout(
        StdDuration::from_millis(1000),
        tokio::process::Command::new("ss").args(["-tlnp"]).output(),
    )
    .await
    {
        if out.status.success() {
            let text = String::from_utf8_lossy(&out.stdout);
            let marker = format!("pid={pid},");
            let marker_alt = format!("pid={pid})");
            let re = Regex::new(r"(127\.0\.0\.1|\[::1\]|\*|0\.0\.0\.0):(\d+)").unwrap();
            let mut ports = Vec::new();
            for line in text.lines() {
                if !line.contains(&marker) && !line.contains(&marker_alt) {
                    continue;
                }
                if let Some(c) = re.captures(line) {
                    if let Ok(p) = c[2].parse::<u16>() {
                        let host = if &c[1] == "[::1]" {
                            "[::1]".to_string()
                        } else {
                            "127.0.0.1".to_string()
                        };
                        if !ports.contains(&(host.clone(), p)) {
                            ports.push((host, p));
                        }
                    }
                }
            }
            return ports;
        }
    }

    Vec::new()
}

pub fn parse_lsof_listening_ports(stdout: &str) -> Vec<(String, u16)> {
    let re = Regex::new(r"(127\.0\.0\.1|\[::1\]|localhost|\*):(\d+)\s*\(LISTEN\)").unwrap();
    let mut ports = Vec::new();
    for line in stdout.lines() {
        if let Some(c) = re.captures(line) {
            if let Ok(p) = c[2].parse::<u16>() {
                let host = if &c[1] == "[::1]" {
                    "[::1]".to_string()
                } else {
                    "127.0.0.1".to_string()
                };
                if !ports.contains(&(host.clone(), p)) {
                    ports.push((host, p));
                }
            }
        }
    }
    ports
}

#[cfg(windows)]
async fn discover_process_endpoints_windows() -> Vec<LocalEndpointCandidate> {
    let Ok(Ok(ps_out)) = tokio::time::timeout(
        StdDuration::from_millis(2500),
        tokio::process::Command::new("powershell")
            .args([
                "-NoProfile",
                "-Command",
                "Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'language_server|^agy' } | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress",
            ])
            .output(),
    )
    .await
    else {
        return Vec::new();
    };
    if !ps_out.status.success() {
        return Vec::new();
    }

    let raw = String::from_utf8_lossy(&ps_out.stdout);
    let Ok(val) = serde_json::from_str::<Value>(raw.trim()) else {
        return Vec::new();
    };
    let rows: Vec<&Value> = if let Some(arr) = val.as_array() {
        arr.iter().collect()
    } else if val.is_object() {
        vec![&val]
    } else {
        vec![]
    };

    let mut matched: Vec<(u32, &'static str, Option<String>)> = Vec::new();
    for row in rows {
        let Some(pid) = row.get("ProcessId").and_then(|x| x.as_u64()) else {
            continue;
        };
        let cmd = row.get("CommandLine").and_then(|x| x.as_str()).unwrap_or("");
        if let Some((kind, csrf)) = classify_antigravity_process(cmd) {
            matched.push((pid as u32, kind, csrf));
        }
    }
    if matched.is_empty() {
        return Vec::new();
    }

    let Ok(Ok(ns_out)) = tokio::time::timeout(
        StdDuration::from_millis(1500),
        tokio::process::Command::new("netstat")
            .args(["-ano", "-p", "TCP"])
            .output(),
    )
    .await
    else {
        return Vec::new();
    };
    let ns_text = String::from_utf8_lossy(&ns_out.stdout);
    let mut candidates = Vec::new();

    for (pid, kind, csrf) in matched.into_iter().take(6) {
        let pid_str = pid.to_string();
        for line in ns_text.lines() {
            let parts: Vec<&str> = line.split_whitespace().collect();
            if parts.len() < 5 {
                continue;
            }
            if !parts[3].eq_ignore_ascii_case("LISTENING") || parts[4] != pid_str {
                continue;
            }
            let addr = parts[1];
            if let Some((h, p_str)) = addr.rsplit_once(':') {
                if let Ok(port) = p_str.parse::<u16>() {
                    let host = if h == "[::1]" {
                        "[::1]".to_string()
                    } else {
                        "127.0.0.1".to_string()
                    };
                    candidates.push(LocalEndpointCandidate {
                        host: host.clone(),
                        port,
                        use_https: true,
                        csrf_token: csrf.clone(),
                        source_kind: kind.to_string(),
                    });
                    candidates.push(LocalEndpointCandidate {
                        host,
                        port,
                        use_https: false,
                        csrf_token: csrf.clone(),
                        source_kind: kind.to_string(),
                    });
                }
            }
        }
    }
    candidates
}

/// Probes the locally running Antigravity / `agy` Connect-RPC server (strictly loopback only).
pub async fn probe_antigravity_local(
    profile_dir: Option<&Path>,
) -> Result<AntigravityQuotaSnapshot, String> {
    let candidates = discover_local_endpoints(profile_dir).await;
    if candidates.is_empty() {
        return Err(
            "未检测到运行中的 agy / Antigravity 本地服务，请先打开 Antigravity IDE 或运行 agy 后点击刷新"
                .to_string(),
        );
    }

    // Loopback-only client: bypasses system HTTP proxy (e.g. Clash/Surge) and accepts self-signed localhost TLS
    let client = reqwest::Client::builder()
        .timeout(StdDuration::from_millis(1800))
        .danger_accept_invalid_certs(true)
        .no_proxy()
        .user_agent("YuLiang/0.1")
        .build()
        .map_err(|e| format!("初始化本地 HTTP 客户端失败: {e}"))?;

    let mut last_err = String::new();

    for cand in &candidates {
        let scheme = if cand.use_https { "https" } else { "http" };
        let base = format!("{scheme}://{}:{}", cand.host, cand.port);

        // 1. Preferred endpoint: RetrieveUserQuotaSummary (5h + Weekly dual-window quota pools)
        let summary_url =
            format!("{base}/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary");
        let summary_res = post_connect_rpc(
            &client,
            &summary_url,
            cand.csrf_token.as_deref(),
            serde_json::json!({}),
        )
        .await;

        let mut summary_buckets = match summary_res {
            Ok(val) => parse_quota_summary_json(&val),
            Err(e) => {
                last_err = e;
                Vec::new()
            }
        };

        // Some versions expect metadata in the RetrieveUserQuotaSummary body
        if summary_buckets.is_empty() {
            if let Ok(val) = post_connect_rpc(
                &client,
                &summary_url,
                cand.csrf_token.as_deref(),
                serde_json::json!({
                    "metadata": {
                        "ideName": "antigravity",
                        "extensionName": "antigravity",
                        "locale": "en"
                    }
                }),
            )
            .await
            {
                summary_buckets = parse_quota_summary_json(&val);
            }
        }

        // 2. Call GetUserStatus for identity metadata (email / plan) AND legacy model-level quota fallback
        let status_url =
            format!("{base}/exa.language_server_pb.LanguageServerService/GetUserStatus");
        let status_val = post_connect_rpc(
            &client,
            &status_url,
            cand.csrf_token.as_deref(),
            serde_json::json!({
                "metadata": {
                    "ideName": "antigravity",
                    "extensionName": "antigravity",
                    "locale": "en"
                }
            }),
        )
        .await;

        let (email, plan_name, fallback_buckets) = match status_val {
            Ok(val) => {
                let (em, pl) = parse_user_identity(&val);
                let fb = if summary_buckets.is_empty() {
                    parse_user_status_fallback_buckets(&val)
                } else {
                    Vec::new()
                };
                (em, pl, fb)
            }
            Err(e) => {
                if last_err.is_empty() {
                    last_err = e;
                }
                (None, None, Vec::new())
            }
        };

        let buckets = if !summary_buckets.is_empty() {
            summary_buckets
        } else {
            fallback_buckets
        };

        if !buckets.is_empty() {
            let source_detail = format!("{} ({}:{})", cand.source_kind, cand.host, cand.port);
            return Ok(build_snapshot(buckets, email, plan_name, source_detail));
        }
    }

    if last_err.is_empty() {
        Err("已发现 agy / Antigravity 本地进程，但尚未返回额度数据（请确认已在 agy 中完成 Google 登录）".to_string())
    } else {
        Err(format!(
            "连接本地 agy / Antigravity 服务未获取到额度（{last_err}）"
        ))
    }
}

async fn post_connect_rpc(
    client: &reqwest::Client,
    url: &str,
    csrf_token: Option<&str>,
    body: Value,
) -> Result<Value, String> {
    let mut req = client
        .post(url)
        .header("Content-Type", "application/json")
        .header("Connect-Protocol-Version", "1")
        .json(&body);

    if let Some(tok) = csrf_token.filter(|s| !s.trim().is_empty()) {
        req = req.header("X-Codeium-Csrf-Token", tok);
    }

    let resp = req
        .send()
        .await
        .map_err(|e| format!("本地连接失败: {e}"))?;
    let status = resp.status();
    if !status.is_success() {
        return Err(format!("HTTP {}", status.as_u16()));
    }
    resp.json::<Value>()
        .await
        .map_err(|e| format!("JSON 解析失败: {e}"))
}

/// Parses `RetrieveUserQuotaSummary` response JSON into normalized quota buckets.
pub fn parse_quota_summary_json(root: &Value) -> Vec<QuotaBucket> {
    let groups = root
        .get("groups")
        .or_else(|| root.pointer("/response/groups"))
        .or_else(|| root.pointer("/userQuotaSummary/groups"))
        .and_then(|v| v.as_array());

    let Some(groups) = groups else {
        return Vec::new();
    };

    let mut out = Vec::new();
    for group in groups {
        let group_name = group
            .get("displayName")
            .or_else(|| group.get("display_name"))
            .or_else(|| group.get("name"))
            .or_else(|| group.get("groupName"))
            .and_then(|v| v.as_str())
            .unwrap_or("Antigravity")
            .trim()
            .to_string();

        let buckets = group
            .get("buckets")
            .or_else(|| group.get("windows"))
            .or_else(|| group.get("quotaBuckets"))
            .and_then(|v| v.as_array());
        let Some(buckets) = buckets else {
            continue;
        };

        for bucket in buckets {
            if is_bucket_disabled(bucket) {
                continue;
            }
            let reset_time = extract_reset_time(bucket);
            let frac = extract_fraction(bucket, "remainingFraction", "remaining_fraction")
                .or_else(|| {
                    // Proto3 JSON omits 0.0 values while keeping resetTime when a bucket is exhausted
                    reset_time.as_ref().map(|_| 0.0)
                });
            let Some(frac) = frac else {
                continue;
            };
            let pct = (frac.clamp(0.0, 1.0) * 1000.0).round() / 10.0;

            let hint = [
                bucket.get("bucketId").and_then(|v| v.as_str()),
                bucket.get("bucket_id").and_then(|v| v.as_str()),
                bucket.get("id").and_then(|v| v.as_str()),
                bucket.get("window").and_then(|v| v.as_str()),
                bucket.get("cadence").and_then(|v| v.as_str()),
                bucket.get("label").and_then(|v| v.as_str()),
                bucket.get("description").and_then(|v| v.as_str()),
            ]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join(" ")
            .to_lowercase();

            let (window_label, is_five_hour, is_weekly) = if hint.contains("5h")
                || hint.contains("five")
                || hint.contains("5-hour")
                || hint.contains("5 hour")
                || hint.contains("session")
                || hint.contains("short")
            {
                ("5h".to_string(), true, false)
            } else if hint.contains("week")
                || hint.contains("7d")
                || hint.contains("1w")
                || hint.contains("seven")
            {
                ("1w".to_string(), false, true)
            } else if let Some(ref rt) = reset_time {
                // Infer window cadence from reset horizon when explicit label is absent
                if let Ok(dt) = DateTime::parse_from_rfc3339(rt) {
                    let delta_hrs = (dt.with_timezone(&Utc) - Utc::now()).num_hours();
                    if (0..=6).contains(&delta_hrs) {
                        ("5h".to_string(), true, false)
                    } else if (20..=200).contains(&delta_hrs) {
                        ("1w".to_string(), false, true)
                    } else {
                        ("周期".to_string(), false, false)
                    }
                } else {
                    ("周期".to_string(), false, false)
                }
            } else {
                ("周期".to_string(), false, false)
            };

            out.push(QuotaBucket {
                group_name: group_name.clone(),
                window_label,
                is_five_hour,
                is_weekly,
                remaining_pct: pct,
                reset_time,
            });
        }
    }

    out
}

/// Parses `GetUserStatus` identity metadata (email & subscription plan).
pub fn parse_user_identity(root: &Value) -> (Option<String>, Option<String>) {
    let us = root.get("userStatus").unwrap_or(root);
    let email = us
        .get("email")
        .or_else(|| us.get("userEmail"))
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let plan = us
        .pointer("/planStatus/planInfo/planName")
        .or_else(|| us.pointer("/userTier/name"))
        .or_else(|| us.get("planName"))
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    (email, plan)
}

/// Fallback parser for Antigravity IDE `GetUserStatus` per-model `clientModelConfigs`.
pub fn parse_user_status_fallback_buckets(root: &Value) -> Vec<QuotaBucket> {
    let configs = root
        .pointer("/userStatus/cascadeModelConfigData/clientModelConfigs")
        .or_else(|| root.pointer("/cascadeModelConfigData/clientModelConfigs"))
        .and_then(|v| v.as_array());

    let Some(configs) = configs else {
        return Vec::new();
    };

    // Group by family -> keep most constrained remaining_pct & earliest reset time
    let mut by_family: BTreeMap<String, (f64, Option<String>)> = BTreeMap::new();

    for cfg in configs {
        let Some(qi) = cfg.get("quotaInfo") else {
            continue;
        };
        if is_bucket_disabled(qi) {
            continue;
        }
        let reset_time = extract_reset_time(qi);
        let frac = extract_fraction(qi, "remainingFraction", "remaining_fraction")
            .or_else(|| reset_time.as_ref().map(|_| 0.0));
        let Some(frac) = frac else {
            continue;
        };
        let pct = (frac.clamp(0.0, 1.0) * 1000.0).round() / 10.0;

        let raw_label = cfg
            .get("label")
            .or_else(|| cfg.pointer("/modelOrAlias/model"))
            .and_then(|v| v.as_str())
            .unwrap_or("Antigravity");
        let lower = raw_label.to_lowercase();
        let family = if lower.contains("argon") {
            "Gemini 4 Argon".to_string()
        } else if lower.contains("gemini") {
            "Gemini Models".to_string()
        } else if lower.contains("claude") || lower.contains("gpt") {
            "Claude & GPT".to_string()
        } else {
            raw_label.to_string()
        };

        by_family
            .entry(family)
            .and_modify(|(min_pct, best_reset)| {
                if pct < *min_pct {
                    *min_pct = pct;
                    if reset_time.is_some() {
                        *best_reset = reset_time.clone();
                    }
                } else if best_reset.is_none() && reset_time.is_some() {
                    *best_reset = reset_time.clone();
                }
            })
            .or_insert((pct, reset_time));
    }

    by_family
        .into_iter()
        .map(|(group_name, (remaining_pct, reset_time))| QuotaBucket {
            group_name,
            window_label: "5h".to_string(),
            is_five_hour: true,
            is_weekly: false,
            remaining_pct,
            reset_time,
        })
        .collect()
}

fn is_bucket_disabled(v: &Value) -> bool {
    if v.get("disabled").and_then(|b| b.as_bool()) == Some(true)
        || v.get("isDisabled").and_then(|b| b.as_bool()) == Some(true)
        || v.get("is_disabled").and_then(|b| b.as_bool()) == Some(true)
    {
        return true;
    }
    if let Some(st) = v
        .get("status")
        .or_else(|| v.get("state"))
        .and_then(|s| s.as_str())
    {
        if st.eq_ignore_ascii_case("disabled") || st.eq_ignore_ascii_case("unavailable") {
            return true;
        }
    }
    false
}

fn extract_fraction(v: &Value, camel: &str, snake: &str) -> Option<f64> {
    let field = v.get(camel).or_else(|| v.get(snake))?;
    if let Some(n) = field.as_f64() {
        return Some(n);
    }
    field.as_str().and_then(|s| s.trim().parse::<f64>().ok())
}

fn extract_reset_time(v: &Value) -> Option<String> {
    let raw = v
        .get("resetTime")
        .or_else(|| v.get("reset_time"))
        .or_else(|| v.get("resetsAt"))
        .or_else(|| v.get("resets_at"))?;

    if let Some(s) = raw.as_str() {
        let trimmed = s.trim();
        if trimmed.is_empty() {
            return None;
        }
        if let Ok(dt) = DateTime::parse_from_rfc3339(trimmed) {
            return Some(dt.with_timezone(&Utc).to_rfc3339());
        }
        if let Ok(secs) = trimmed.parse::<i64>() {
            return epoch_to_rfc3339(secs);
        }
        return None;
    }
    if let Some(secs) = raw.as_i64() {
        return epoch_to_rfc3339(secs);
    }
    None
}

fn epoch_to_rfc3339(val: i64) -> Option<String> {
    let secs = if val > 10_000_000_000 { val / 1000 } else { val };
    Utc.timestamp_opt(secs, 0).single().map(|dt| dt.to_rfc3339())
}

fn aggregate_window(
    buckets: &[&QuotaBucket],
    window_id: &str,
    label: &str,
    kind: &str,
) -> Option<QuotaWindow> {
    if buckets.is_empty() {
        return None;
    }
    let mut min_pct = 100.0_f64;
    let mut min_reset: Option<String> = None;
    let mut soonest_active: Option<(DateTime<Utc>, String)> = None;
    let mut soonest_any: Option<(DateTime<Utc>, String)> = None;
    let mut details: Vec<String> = Vec::new();

    for b in buckets {
        let short_name = shorten_group_name(&b.group_name);
        details.push(format!("{short_name} {:.0}%", b.remaining_pct));
        if b.remaining_pct < min_pct {
            min_pct = b.remaining_pct;
            min_reset = b.reset_time.clone();
        }
        if let Some(rt) = &b.reset_time {
            if let Ok(dt) = DateTime::parse_from_rfc3339(rt) {
                let utc = dt.with_timezone(&Utc);
                if soonest_any.as_ref().map_or(true, |(cur, _)| utc < *cur) {
                    soonest_any = Some((utc, rt.clone()));
                }
                if b.remaining_pct < 99.95
                    && soonest_active.as_ref().map_or(true, |(cur, _)| utc < *cur)
                {
                    soonest_active = Some((utc, rt.clone()));
                }
            }
        }
    }

    let pct = (min_pct * 10.0).round() / 10.0;
    let reset_at = min_reset
        .filter(|_| min_pct < 99.95)
        .or_else(|| soonest_active.map(|(_, s)| s))
        .or_else(|| soonest_any.map(|(_, s)| s));

    Some(QuotaWindow {
        window_id: window_id.to_string(),
        label: label.to_string(),
        kind: kind.to_string(),
        remaining_pct: Some(pct),
        remaining: Some(pct),
        total: Some(100.0),
        used: Some(((100.0 - pct).max(0.0) * 10.0).round() / 10.0),
        unit: "%".to_string(),
        reset_at,
        detail: if details.is_empty() {
            None
        } else {
            Some(details.join(" · "))
        },
    })
}

fn build_snapshot(
    buckets: Vec<QuotaBucket>,
    email: Option<String>,
    plan_name: Option<String>,
    source_detail: String,
) -> AntigravityQuotaSnapshot {
    let mut min_pct = 100.0_f64;
    let mut min_bucket_reset: Option<String> = None;
    let mut soonest_active_reset: Option<(DateTime<Utc>, String)> = None;
    let mut has_five_hour = false;

    for b in &buckets {
        if b.is_five_hour {
            has_five_hour = true;
        }
        if b.remaining_pct < min_pct {
            min_pct = b.remaining_pct;
            min_bucket_reset = b.reset_time.clone();
        }
        // Only treat buckets with actual usage (< 99.95%) as active countdowns
        if b.remaining_pct < 99.95 {
            if let Some(rt) = &b.reset_time {
                if let Ok(dt) = DateTime::parse_from_rfc3339(rt) {
                    let utc = dt.with_timezone(&Utc);
                    if soonest_active_reset.as_ref().map_or(true, |(cur, _)| utc < *cur) {
                        soonest_active_reset = Some((utc, rt.clone()));
                    }
                }
            }
        }
    }

    let next_reset_at = min_bucket_reset
        .filter(|_| min_pct < 99.95)
        .or_else(|| soonest_active_reset.map(|(_, s)| s));

    let five_hour_buckets: Vec<&QuotaBucket> = buckets.iter().filter(|b| b.is_five_hour).collect();
    let weekly_buckets: Vec<&QuotaBucket> = buckets.iter().filter(|b| b.is_weekly).collect();

    let mut quota_windows = Vec::new();
    if let Some(w5) = aggregate_window(&five_hour_buckets, "5h", "5h 瞬时池", "5h") {
        quota_windows.push(w5);
    }
    if let Some(w1) = aggregate_window(&weekly_buckets, "1w", "1w 周粮仓", "1w") {
        quota_windows.push(w1);
    }

    // Group buckets by display name for clean readable summary note
    let mut grouped: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for b in &buckets {
        let short_name = shorten_group_name(&b.group_name);
        grouped
            .entry(short_name)
            .or_default()
            .push(format!("{} {:.0}%", b.window_label, b.remaining_pct));
    }
    let pool_parts: Vec<String> = grouped
        .into_iter()
        .map(|(name, items)| format!("{name}: {}", items.join(" / ")))
        .collect();

    let mut header_parts = Vec::new();
    if let Some(p) = &plan_name {
        header_parts.push(p.clone());
    }
    if let Some(e) = &email {
        header_parts.push(e.clone());
    }
    let summary_note = if header_parts.is_empty() {
        pool_parts.join(" · ")
    } else {
        format!("{} | {}", header_parts.join(" · "), pool_parts.join(" · "))
    };

    AntigravityQuotaSnapshot {
        remaining_pct: (min_pct * 10.0).round() / 10.0,
        next_reset_at,
        email,
        summary_note,
        source_detail,
        has_five_hour_window: has_five_hour,
        quota_windows,
    }
}

fn shorten_group_name(name: &str) -> String {
    let lower = name.to_lowercase();
    if lower.contains("argon") {
        "Argon".to_string()
    } else if lower.contains("claude") || lower.contains("gpt") {
        "Claude/GPT".to_string()
    } else if lower.contains("gemini") {
        "Gemini".to_string()
    } else {
        name.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_hub_discovery_json_for_agy_v2_3x() {
        let raw = r#"{
            "pid": 999999,
            "httpPort": 51001,
            "httpsPort": 51002,
            "lsVersion": "2.34.0",
            "csrfToken": "secret-csrf-xyz"
        }"#;
        let cands = parse_hub_discovery_json(raw, false).unwrap();
        assert_eq!(cands.len(), 2);
        assert_eq!(cands[0].port, 51002);
        assert!(cands[0].use_https);
        assert_eq!(cands[0].csrf_token.as_deref(), Some("secret-csrf-xyz"));
        assert_eq!(cands[1].port, 51001);
        assert!(!cands[1].use_https);
    }

    #[test]
    fn classifies_agy_and_language_server_processes() {
        let (kind, csrf) = classify_antigravity_process("/Users/me/.local/bin/agy").unwrap();
        assert_eq!(kind, "agy CLI");
        assert!(csrf.is_none());

        let (kind2, csrf2) = classify_antigravity_process(
            "/Applications/Antigravity.app/Contents/Resources/app/extensions/antigravity/bin/language_server_macos_arm --csrf_token tok123 --https_server_port 0",
        )
        .unwrap();
        assert_eq!(kind2, "Antigravity LS");
        assert_eq!(csrf2.as_deref(), Some("tok123"));

        assert!(classify_antigravity_process("agy --version").is_none());
        assert!(classify_antigravity_process("/usr/bin/python3 app.py").is_none());
    }

    #[test]
    fn parses_quota_summary_with_proto3_zero_omission_and_disabled_skip() {
        let payload: Value = serde_json::from_str(
            r#"{
                "groups": [
                    {
                        "displayName": "Gemini Models",
                        "buckets": [
                            { "bucketId": "gemini-5h", "remainingFraction": 0.78, "resetTime": "2026-11-28T18:00:00Z" },
                            { "bucketId": "gemini-weekly", "remainingFraction": 0.85, "resetTime": "2026-12-03T12:00:00Z" }
                        ]
                    },
                    {
                        "displayName": "Claude and GPT models",
                        "buckets": [
                            { "bucketId": "3p-5h", "disabled": true, "resetTime": "2026-11-28T18:00:00Z" },
                            { "bucketId": "3p-weekly", "remainingFraction": 0.495, "resetTime": "2026-12-01T10:00:00Z" }
                        ]
                    },
                    {
                        "displayName": "Gemini 4 Argon",
                        "buckets": [
                            { "bucketId": "gemini-argon-wtu-weekly", "resetTime": "2026-12-04T09:00:00Z" }
                        ]
                    }
                ]
            }"#,
        )
        .unwrap();

        let buckets = parse_quota_summary_json(&payload);
        assert_eq!(buckets.len(), 4);
        assert_eq!(buckets[0].remaining_pct, 78.0);
        assert_eq!(buckets[2].remaining_pct, 49.5);
        // Proto3 zero omission: missing remainingFraction + present resetTime => 0.0%
        assert_eq!(buckets[3].remaining_pct, 0.0);

        let snap = build_snapshot(
            buckets,
            Some("dev@example.com".to_string()),
            Some("Google AI Pro".to_string()),
            "agy Hub (127.0.0.1:51002)".to_string(),
        );
        assert_eq!(snap.remaining_pct, 0.0);
        assert_eq!(
            snap.next_reset_at.as_deref(),
            Some("2026-12-04T09:00:00+00:00")
        );
        assert!(snap.summary_note.contains("Gemini: 5h 78% / 1w 85%"));
        assert!(
            snap.summary_note.contains("Claude/GPT: 1w 50%")
                || snap.summary_note.contains("Claude/GPT: 1w 49%")
        );
        assert!(snap.summary_note.contains("Argon: 1w 0%"));

        // Structured dual windows: both 5h and 1w populated with exact reset timestamps
        assert_eq!(snap.quota_windows.len(), 2);
        let w5 = snap.quota_windows.iter().find(|w| w.kind == "5h").unwrap();
        assert_eq!(w5.remaining_pct, Some(78.0));
        assert_eq!(w5.reset_at.as_deref(), Some("2026-11-28T18:00:00+00:00"));
        let w1 = snap.quota_windows.iter().find(|w| w.kind == "1w").unwrap();
        assert_eq!(w1.remaining_pct, Some(0.0));
        assert_eq!(w1.reset_at.as_deref(), Some("2026-12-04T09:00:00+00:00"));
    }

    #[test]
    fn parses_get_user_status_fallback_for_older_ide() {
        let payload: Value = serde_json::from_str(
            r#"{
                "userStatus": {
                    "email": "alice@gmail.com",
                    "userTier": { "name": "Pro" },
                    "cascadeModelConfigData": {
                        "clientModelConfigs": [
                            { "label": "Gemini 3.1 Pro (High)", "quotaInfo": { "remainingFraction": 0.62, "resetTime": "2026-11-28T20:00:00Z" } },
                            { "label": "Claude Sonnet 4.6", "quotaInfo": { "remainingFraction": 0.90, "resetTime": "2026-11-28T21:00:00Z" } }
                        ]
                    }
                }
            }"#,
        )
        .unwrap();

        let (email, plan) = parse_user_identity(&payload);
        assert_eq!(email.as_deref(), Some("alice@gmail.com"));
        assert_eq!(plan.as_deref(), Some("Pro"));

        let buckets = parse_user_status_fallback_buckets(&payload);
        assert_eq!(buckets.len(), 2);
        let snap = build_snapshot(buckets, email, plan, "Antigravity LS".to_string());
        assert_eq!(snap.remaining_pct, 62.0);
    }

    #[test]
    fn parses_lsof_listening_output() {
        let sample = "agy 12345 user 12u IPv4 0x1 0t0 TCP 127.0.0.1:54321 (LISTEN)\nagy 12345 user 13u IPv6 0x2 0t0 TCP [::1]:54322 (LISTEN)\n";
        let ports = parse_lsof_listening_ports(sample);
        assert_eq!(
            ports,
            vec![
                ("127.0.0.1".to_string(), 54321),
                ("[::1]".to_string(), 54322)
            ]
        );
    }
}
