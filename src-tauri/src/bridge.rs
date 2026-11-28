use std::sync::Arc;

use serde::Serialize;
use tauri::AppHandle;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::broadcast;

use crate::scheduler::{build_dashboard_summary, compute_pet_state};
use crate::storage::AppStorage;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeSseMessage {
    pub event: String,
    pub data_json: String,
}

#[derive(Clone)]
pub struct EmbedBridgeHub {
    tx: broadcast::Sender<BridgeSseMessage>,
}

impl EmbedBridgeHub {
    pub fn new() -> Self {
        let (tx, _) = broadcast::channel(64);
        Self { tx }
    }

    pub fn publish<T: Serialize>(&self, event: &str, payload: &T) {
        if let Ok(data_json) = serde_json::to_string(payload) {
            let _ = self.tx.send(BridgeSseMessage {
                event: event.to_string(),
                data_json,
            });
        }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<BridgeSseMessage> {
        self.tx.subscribe()
    }
}

/// Spawns a strictly loopback-only (`127.0.0.1`) HTTP + SSE Embed Bridge so external
/// open-source desktop/web apps (e.g. gemron/Termexo, Electron, Tauri, Angular, React, Vue)
/// can embed YuLiang's desktop pet and receive live masked quota & reset reminders.
pub fn spawn_embed_bridge(
    app: AppHandle,
    storage: Arc<AppStorage>,
    hub: EmbedBridgeHub,
    port: u16,
) {
    tauri::async_runtime::spawn(async move {
        let addr = format!("127.0.0.1:{port}");
        let Ok(listener) = TcpListener::bind(&addr).await else {
            return;
        };

        loop {
            let Ok((stream, _)) = listener.accept().await else {
                continue;
            };
            let app_c = app.clone();
            let storage_c = storage.clone();
            let hub_c = hub.clone();
            tokio::spawn(async move {
                let _ = handle_connection(stream, app_c, storage_c, hub_c).await;
            });
        }
    });
}

async fn handle_connection(
    mut stream: TcpStream,
    app: AppHandle,
    storage: Arc<AppStorage>,
    hub: EmbedBridgeHub,
) -> std::io::Result<()> {
    let mut buf = [0u8; 4096];
    let n = stream.read(&mut buf).await?;
    if n == 0 {
        return Ok(());
    }
    let req = String::from_utf8_lossy(&buf[..n]);
    let mut lines = req.lines();
    let request_line = lines.next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("GET");
    let raw_path = parts.next().unwrap_or("/");
    let path = raw_path.split('?').next().unwrap_or("/");

    let origin = lines
        .find_map(|line| {
            let (k, v) = line.split_once(':')?;
            if k.eq_ignore_ascii_case("origin") {
                Some(v.trim().to_string())
            } else {
                None
            }
        })
        .unwrap_or_default();

    let cors_origin = allowed_cors_origin(&origin);

    if method == "OPTIONS" {
        let resp = format!(
            "HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: {cors_origin}\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type\r\nContent-Length: 0\r\n\r\n"
        );
        stream.write_all(resp.as_bytes()).await?;
        return Ok(());
    }

    match (method, path) {
        ("GET", "/api/v1/health") => {
            let body = serde_json::json!({
                "service": "yuliang-embed-bridge",
                "version": env!("CARGO_PKG_VERSION"),
                "loopbackOnly": true
            })
            .to_string();
            write_json(&mut stream, 200, &cors_origin, &body).await?;
        }
        ("GET", "/api/v1/pet-state") => {
            let accounts = storage.list_accounts().unwrap_or_default();
            let settings = storage.get_settings().unwrap_or_default();
            let state = compute_pet_state(&accounts, &settings);
            let body = serde_json::to_string(&state).unwrap_or_else(|_| "{}".into());
            write_json(&mut stream, 200, &cors_origin, &body).await?;
        }
        ("GET", "/api/v1/summary") => {
            let accounts = storage.list_accounts().unwrap_or_default();
            let settings = storage.get_settings().unwrap_or_default();
            let summary = build_dashboard_summary(&accounts, &settings);
            let body = serde_json::to_string(&summary).unwrap_or_else(|_| "{}".into());
            write_json(&mut stream, 200, &cors_origin, &body).await?;
        }
        ("GET", "/api/v1/accounts") => {
            // AccountRecord never contains plaintext secrets (only masked_secret).
            let accounts = storage.list_accounts().unwrap_or_default();
            let body = serde_json::to_string(&accounts).unwrap_or_else(|_| "[]".into());
            write_json(&mut stream, 200, &cors_origin, &body).await?;
        }
        ("POST", "/api/v1/open-dashboard") => {
            crate::show_main_window(app);
            write_json(&mut stream, 200, &cors_origin, r#"{"ok":true}"#).await?;
        }
        ("POST", "/api/v1/refresh") => {
            let app_c = app.clone();
            let storage_c = storage.clone();
            tauri::async_runtime::spawn(async move {
                let _ = crate::refresh_all_internal(&app_c, &storage_c).await;
            });
            write_json(&mut stream, 202, &cors_origin, r#"{"ok":true,"status":"refresh_started"}"#).await?;
        }
        ("GET", "/api/v1/events") => {
            let headers = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\nConnection: keep-alive\r\nAccess-Control-Allow-Origin: {cors_origin}\r\n\r\n"
            );
            stream.write_all(headers.as_bytes()).await?;

            // Push initial snapshot immediately upon connect
            let accounts = storage.list_accounts().unwrap_or_default();
            let settings = storage.get_settings().unwrap_or_default();
            let initial = compute_pet_state(&accounts, &settings);
            if let Ok(json) = serde_json::to_string(&initial) {
                let frame = format!("event: mood-update\ndata: {json}\n\n");
                stream.write_all(frame.as_bytes()).await?;
            }

            let mut rx = hub.subscribe();
            loop {
                tokio::select! {
                    msg = rx.recv() => {
                        match msg {
                            Ok(m) => {
                                let frame = format!("event: {}\ndata: {}\n\n", m.event, m.data_json);
                                if stream.write_all(frame.as_bytes()).await.is_err() {
                                    break;
                                }
                            }
                            Err(broadcast::error::RecvError::Lagged(_)) => continue,
                            Err(_) => break,
                        }
                    }
                    _ = tokio::time::sleep(std::time::Duration::from_secs(20)) => {
                        if stream.write_all(b": keep-alive\n\n").await.is_err() {
                            break;
                        }
                    }
                }
            }
        }
        ("GET", "/embed/pet") => {
            let html = EMBED_PET_IFRAME_HTML;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nAccess-Control-Allow-Origin: {cors_origin}\r\nContent-Length: {}\r\n\r\n{}",
                html.len(),
                html
            );
            stream.write_all(resp.as_bytes()).await?;
        }
        _ => {
            write_json(&mut stream, 404, &cors_origin, r#"{"error":"not_found"}"#).await?;
        }
    }

    Ok(())
}

/// Only allow local development / desktop webview origins (localhost, 127.0.0.1, tauri://, app://).
pub fn allowed_cors_origin(origin: &str) -> String {
    let lower = origin.to_lowercase();
    if lower.starts_with("http://localhost")
        || lower.starts_with("http://127.0.0.1")
        || lower.starts_with("https://localhost")
        || lower.starts_with("https://127.0.0.1")
        || lower.starts_with("tauri://")
        || lower.starts_with("http://tauri.localhost")
        || lower.starts_with("https://tauri.localhost")
        || lower.starts_with("app://")
    {
        origin.to_string()
    } else {
        "http://127.0.0.1".to_string()
    }
}

async fn write_json(
    stream: &mut TcpStream,
    status: u16,
    cors_origin: &str,
    body: &str,
) -> std::io::Result<()> {
    let reason = match status {
        200 => "OK",
        202 => "Accepted",
        404 => "Not Found",
        _ => "Error",
    };
    let resp = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json; charset=utf-8\r\nAccess-Control-Allow-Origin: {cors_origin}\r\nCache-Control: no-store\r\nContent-Length: {}\r\n\r\n{}",
        body.len(),
        body
    );
    stream.write_all(resp.as_bytes()).await
}

/// Self-contained transparent iframe widget served directly by YuLiang's local bridge
/// at `http://127.0.0.1:47821/embed/pet`, enabling 1-line iframe embedding in any desktop/web app.
const EMBED_PET_IFRAME_HTML: &str = r##"<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>余粮桌宠 (YuLiang Embedded Pet)</title>
<style>
  html,body{margin:0;padding:0;background:transparent;overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif;user-select:none}
  .wrap{width:100vw;height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;padding:6px;box-sizing:border-box}
  .bubble{background:rgba(15,23,42,.92);color:#f1f5f9;border:1px solid rgba(100,116,139,.45);border-radius:14px;padding:8px 11px;font-size:11px;max-width:240px;margin-bottom:6px;box-shadow:0 8px 24px rgba(0,0,0,.35);display:none}
  .bubble.show{display:block}
  .bubble .title{font-weight:600;color:#fcd34d;margin-bottom:2px}
  .pet{cursor:pointer;position:relative;display:flex;flex-direction:column;align-items:center;animation:fl 3.2s ease-in-out infinite}
  @keyframes fl{0%,100%{transform:translateY(0)}50%{transform:translateY(-5px)}}
  .pill{margin-top:-6px;background:rgba(15,23,42,.9);color:#e2e8f0;border:1px solid rgba(100,116,139,.4);border-radius:999px;padding:2px 9px;font-size:10px;display:flex;align-items:center;gap:5px}
  .dot{width:7px;height:7px;border-radius:50%;background:#34d399}
</style>
</head>
<body>
<div class="wrap">
  <div id="bubble" class="bubble"><div id="bTitle" class="title"></div><div id="bMsg"></div></div>
  <div id="pet" class="pet" title="点击通知宿主 / 双击打开余粮">
    <svg width="124" height="124" viewBox="0 0 200 200">
      <defs>
        <linearGradient id="fur" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#FCD38D"/><stop offset="60%" stop-color="#F3AE5B"/><stop offset="100%" stop-color="#E18D3C"/></linearGradient>
        <linearGradient id="crm" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#FFFBF0"/><stop offset="100%" stop-color="#FDECC8"/></linearGradient>
        <linearGradient id="gld" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#FEF08A"/><stop offset="100%" stop-color="#F59E0B"/></linearGradient>
        <linearGradient id="lns" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#67E8F9"/><stop offset="100%" stop-color="#6366F1"/></linearGradient>
      </defs>
      <path d="M100 44 Q98 28 107 20" fill="none" stroke="#6B3F22" stroke-width="3.2" stroke-linecap="round"/>
      <ellipse cx="97" cy="31" rx="5.5" ry="2.6" transform="rotate(-32 97 31)" fill="url(#gld)" stroke="#6B3F22" stroke-width="1.8"/>
      <ellipse cx="106" cy="30" rx="5.5" ry="2.6" transform="rotate(28 106 30)" fill="url(#gld)" stroke="#6B3F22" stroke-width="1.8"/>
      <path id="spark" d="M108 9 L110.8 15.2 L117 18 L110.8 20.8 L108 27 L105.2 20.8 L99 18 L105.2 15.2 Z" fill="#FDE047" stroke="#6B3F22" stroke-width="1.8"/>
      <circle cx="56" cy="58" r="17" fill="url(#fur)" stroke="#6B3F22" stroke-width="3.2"/>
      <circle cx="57" cy="59" r="9.5" fill="#FDA4AF"/>
      <circle cx="144" cy="58" r="17" fill="url(#fur)" stroke="#6B3F22" stroke-width="3.2"/>
      <circle cx="143" cy="59" r="9.5" fill="#FDA4AF"/>
      <path d="M44 114 C40 76,62 44,100 44 C138 44,160 76,156 114 C161 142,146 172,100 172 C54 172,39 142,44 114 Z" fill="url(#fur)" stroke="#6B3F22" stroke-width="3.4"/>
      <path d="M54 112 C54 90,74 82,100 82 C126 82,146 90,146 112 C152 135,138 166,100 166 C62 166,48 135,54 112 Z" fill="url(#crm)"/>
      <path d="M57 64 Q100 53 143 64" fill="none" stroke="#4338CA" stroke-width="5" stroke-linecap="round"/>
      <ellipse cx="81" cy="61" rx="14" ry="10" fill="url(#lns)" stroke="#4338CA" stroke-width="3"/>
      <ellipse cx="119" cy="61" rx="14" ry="10" fill="url(#lns)" stroke="#4338CA" stroke-width="3"/>
      <ellipse cx="62" cy="112" rx="9" ry="5.5" fill="#FDA4AF" opacity="0.72"/>
      <ellipse cx="138" cy="112" rx="9" ry="5.5" fill="#FDA4AF" opacity="0.72"/>
      <circle id="eyeL" cx="78" cy="96" r="8" fill="#3B2314"/>
      <circle id="eyeR" cx="122" cy="96" r="8" fill="#3B2314"/>
      <circle cx="80.5" cy="93.2" r="2.8" fill="#FFF"/>
      <circle cx="124.5" cy="93.2" r="2.8" fill="#FFF"/>
      <ellipse cx="100" cy="103" rx="3.4" ry="2.4" fill="#FB7185"/>
      <path id="mouth" d="M91 108 Q95.5 113 100 108 Q104.5 113 109 108" fill="none" stroke="#6B3F22" stroke-width="2.6" stroke-linecap="round"/>
      <path id="grain" d="M70 138 Q84 120 100 122 Q116 120 130 138 Z" fill="url(#gld)" stroke="#6B3F22" stroke-width="2.4"/>
      <path d="M66 138 C68 166,132 166,134 138 Z" fill="#F8FAFC" stroke="#6B3F22" stroke-width="3"/>
      <path d="M66 138 Q100 144 134 138" fill="none" stroke="#F59E0B" stroke-width="3.5" stroke-linecap="round"/>
      <circle cx="100" cy="151" r="8.5" fill="#FEF3C7" stroke="#F59E0B" stroke-width="1.5"/>
      <text x="100" y="155" text-anchor="middle" fill="#B45309" font-size="10.5" font-weight="800">粮</text>
      <ellipse cx="65" cy="144" rx="11" ry="8.5" transform="rotate(18 65 144)" fill="url(#fur)" stroke="#6B3F22" stroke-width="2.8"/>
      <ellipse cx="135" cy="144" rx="11" ry="8.5" transform="rotate(-18 135 144)" fill="url(#fur)" stroke="#6B3F22" stroke-width="2.8"/>
    </svg>
    <div class="pill"><span id="dot" class="dot"></span><span id="label">余粮</span></div>
  </div>
</div>
<script>
  const bubble = document.getElementById('bubble');
  const bTitle = document.getElementById('bTitle');
  const bMsg = document.getElementById('bMsg');
  const dot = document.getElementById('dot');
  const label = document.getElementById('label');
  const spark = document.getElementById('spark');
  const grain = document.getElementById('grain');

  function applyState(s) {
    label.textContent = s.lowestPct != null ? ('最低 ' + Math.round(s.lowestPct) + '%') : (s.headline || '余粮');
    const c = s.mood === 'alert' ? '#fb7185' : s.mood === 'sleepy' ? '#fbbf24' : s.mood === 'offline' ? '#94a3b8' : '#34d399';
    dot.style.background = c;
    if (spark) spark.setAttribute('fill', s.mood === 'alert' ? '#fb7185' : s.mood === 'offline' ? '#94a3b8' : '#FDE047');
    if (grain) grain.style.opacity = s.mood === 'alert' ? '0.15' : s.mood === 'sleepy' ? '0.55' : '1';
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: 'yuliang:state-change', payload: s }, '*');
    }
  }

  function showBubble(title, msg, ms) {
    bTitle.textContent = title || '';
    bMsg.textContent = msg || '';
    bubble.classList.add('show');
    if (ms) setTimeout(() => bubble.classList.remove('show'), ms);
  }

  const es = new EventSource('/api/v1/events');
  es.addEventListener('mood-update', (e) => applyState(JSON.parse(e.data)));
  es.addEventListener('alert', (e) => {
    const a = JSON.parse(e.data);
    showBubble(a.title, a.message, 8000);
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: 'yuliang:alert', payload: a }, '*');
    }
  });

  document.getElementById('pet').addEventListener('dblclick', () => {
    fetch('/api/v1/open-dashboard', { method: 'POST' }).catch(() => {});
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: 'yuliang:open-dashboard' }, '*');
    }
  });
</script>
</body>
</html>
"##;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cors_allows_only_local_and_tauri_origins() {
        assert_eq!(allowed_cors_origin("http://127.0.0.1:4200"), "http://127.0.0.1:4200");
        assert_eq!(allowed_cors_origin("http://localhost:4200"), "http://localhost:4200");
        assert_eq!(allowed_cors_origin("tauri://localhost"), "tauri://localhost");
        assert_eq!(allowed_cors_origin("http://tauri.localhost"), "http://tauri.localhost");
        assert_eq!(allowed_cors_origin("https://evil.example.com"), "http://127.0.0.1");
    }
}
