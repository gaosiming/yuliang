use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use base64::Engine;
use chrono::Utc;
use rusqlite::{params, Connection};
use sha2::{Digest, Sha256};

use crate::broadcast::{generate_local_trust_secret, AuthorizedBridgeApp};
use crate::event_capture::{default_event_capture_rules, EventCaptureRule};
use crate::models::{
    AccountRecord, AppSettings, CustomProbeConfig, HealthStatus, Live2DModelInfo, ProviderCategory,
    QuotaMode, ResetPolicy, SnapshotHistoryPoint, SyncMode,
};
use crate::os_notification_proxy::OsNotificationProxyConfig;

const KEYRING_SERVICE: &str = "com.yuliang.app";

pub struct AppStorage {
    conn: Mutex<Connection>,
    data_dir: PathBuf,
}

impl AppStorage {
    pub fn open(data_dir: PathBuf) -> Result<Self, String> {
        fs::create_dir_all(&data_dir).map_err(|e| format!("create data dir failed: {e}"))?;
        let db_path = data_dir.join("yuliang.db");
        let conn = Connection::open(&db_path).map_err(|e| format!("open sqlite failed: {e}"))?;
        let storage = Self {
            conn: Mutex::new(conn),
            data_dir,
        };
        storage.init_schema()?;
        Ok(storage)
    }

    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    fn init_schema(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            CREATE TABLE IF NOT EXISTS accounts (
                id TEXT PRIMARY KEY,
                fingerprint TEXT NOT NULL UNIQUE,
                provider_id TEXT NOT NULL,
                provider_name TEXT NOT NULL,
                category TEXT NOT NULL,
                label TEXT NOT NULL,
                account_group TEXT,
                profile_dir TEXT,
                tags_json TEXT NOT NULL DEFAULT '[]',
                masked_secret TEXT,
                base_url TEXT,
                sources_json TEXT NOT NULL DEFAULT '[]',
                quota_mode TEXT NOT NULL,
                currency TEXT NOT NULL DEFAULT 'USD',
                remaining REAL,
                total REAL,
                used REAL,
                remaining_pct REAL,
                reset_policy TEXT NOT NULL DEFAULT 'none',
                reset_interval_hours INTEGER,
                reset_day_of_month INTEGER,
                next_reset_at TEXT,
                warn_threshold_pct REAL NOT NULL DEFAULT 20.0,
                warn_threshold_amount REAL,
                remind_before_minutes INTEGER NOT NULL DEFAULT 15,
                health TEXT NOT NULL DEFAULT 'unknown',
                sync_mode TEXT NOT NULL DEFAULT 'offline_cached',
                last_synced_at TEXT,
                last_error TEXT,
                rate_limit_remaining_req INTEGER,
                rate_limit_remaining_tok INTEGER,
                rate_limit_reset TEXT,
                enabled INTEGER NOT NULL DEFAULT 1,
                custom_probe_json TEXT,
                notes TEXT,
                quota_windows_json TEXT NOT NULL DEFAULT '[]',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS snapshots (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                account_id TEXT NOT NULL,
                remaining REAL,
                total REAL,
                used REAL,
                remaining_pct REAL,
                health TEXT NOT NULL,
                recorded_at TEXT NOT NULL,
                FOREIGN KEY(account_id) REFERENCES accounts(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_snapshots_account_time ON snapshots(account_id, recorded_at DESC);

            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value_json TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS live2d_models (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                model_json_path TEXT NOT NULL,
                cubism_version TEXT NOT NULL,
                imported_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS alert_cooldowns (
                alert_key TEXT PRIMARY KEY,
                fired_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS bridge_apps (
                app_id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                token_hash TEXT NOT NULL,
                token_preview TEXT NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 1,
                allowed_schemes_json TEXT NOT NULL DEFAULT '[]',
                allowed_apps_json TEXT NOT NULL DEFAULT '[]',
                max_per_minute INTEGER NOT NULL DEFAULT 20,
                created_at TEXT NOT NULL,
                last_used_at TEXT
            );
            ",
        )
        .map_err(|e| format!("init schema failed: {e}"))?;

        // Backward-compatible migrations for existing local SQLite databases
        let _ = conn.execute("ALTER TABLE accounts ADD COLUMN account_group TEXT", []);
        let _ = conn.execute("ALTER TABLE accounts ADD COLUMN profile_dir TEXT", []);
        let _ = conn.execute(
            "ALTER TABLE accounts ADD COLUMN quota_windows_json TEXT NOT NULL DEFAULT '[]'",
            [],
        );
        Ok(())
    }

    pub fn list_accounts(&self) -> Result<Vec<AccountRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, fingerprint, provider_id, provider_name, category, label, tags_json,
                        masked_secret, base_url, sources_json, quota_mode, currency, remaining,
                        total, used, remaining_pct, reset_policy, reset_interval_hours,
                        reset_day_of_month, next_reset_at, warn_threshold_pct,
                        warn_threshold_amount, remind_before_minutes, health, sync_mode,
                        last_synced_at, last_error, rate_limit_remaining_req,
                        rate_limit_remaining_tok, rate_limit_reset, enabled,
                        custom_probe_json, notes, account_group, profile_dir,
                        COALESCE(quota_windows_json, '[]')
                 FROM accounts
                 ORDER BY enabled DESC, updated_at DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map([], row_to_account)
            .map_err(|e| e.to_string())?;

        let mut list = Vec::new();
        for r in rows {
            list.push(r.map_err(|e| e.to_string())?);
        }
        Ok(list)
    }

    pub fn get_account(&self, id: &str) -> Result<Option<AccountRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, fingerprint, provider_id, provider_name, category, label, tags_json,
                        masked_secret, base_url, sources_json, quota_mode, currency, remaining,
                        total, used, remaining_pct, reset_policy, reset_interval_hours,
                        reset_day_of_month, next_reset_at, warn_threshold_pct,
                        warn_threshold_amount, remind_before_minutes, health, sync_mode,
                        last_synced_at, last_error, rate_limit_remaining_req,
                        rate_limit_remaining_tok, rate_limit_reset, enabled,
                        custom_probe_json, notes, account_group, profile_dir,
                        COALESCE(quota_windows_json, '[]')
                 FROM accounts WHERE id = ?1",
            )
            .map_err(|e| e.to_string())?;

        let mut rows = stmt
            .query_map(params![id], row_to_account)
            .map_err(|e| e.to_string())?;
        match rows.next() {
            Some(Ok(acc)) => Ok(Some(acc)),
            Some(Err(e)) => Err(e.to_string()),
            None => Ok(None),
        }
    }

    pub fn upsert_account(&self, account: &AccountRecord) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let category = serde_json::to_string(&account.category).unwrap_or_else(|_| "\"custom\"".into());
        let quota_mode = serde_json::to_string(&account.quota_mode).unwrap_or_else(|_| "\"currency\"".into());
        let reset_policy = serde_json::to_string(&account.reset_policy).unwrap_or_else(|_| "\"none\"".into());
        let health = serde_json::to_string(&account.health).unwrap_or_else(|_| "\"unknown\"".into());
        let sync_mode = serde_json::to_string(&account.sync_mode).unwrap_or_else(|_| "\"offline_cached\"".into());
        let tags_json = serde_json::to_string(&account.tags).unwrap_or_else(|_| "[]".into());
        let sources_json = serde_json::to_string(&account.sources).unwrap_or_else(|_| "[]".into());
        let quota_windows_json =
            serde_json::to_string(&account.quota_windows).unwrap_or_else(|_| "[]".into());
        let custom_probe_json = account
            .custom_probe
            .as_ref()
            .and_then(|c| serde_json::to_string(c).ok());

        conn.execute(
            "INSERT INTO accounts (
                id, fingerprint, provider_id, provider_name, category, label, tags_json,
                masked_secret, base_url, sources_json, quota_mode, currency, remaining,
                total, used, remaining_pct, reset_policy, reset_interval_hours,
                reset_day_of_month, next_reset_at, warn_threshold_pct, warn_threshold_amount,
                remind_before_minutes, health, sync_mode, last_synced_at, last_error,
                rate_limit_remaining_req, rate_limit_remaining_tok, rate_limit_reset,
                enabled, custom_probe_json, notes, created_at, updated_at,
                account_group, profile_dir, quota_windows_json
            ) VALUES (
                ?1, ?2, ?3, ?4, ?5, ?6, ?7,
                ?8, ?9, ?10, ?11, ?12, ?13,
                ?14, ?15, ?16, ?17, ?18,
                ?19, ?20, ?21, ?22,
                ?23, ?24, ?25, ?26, ?27,
                ?28, ?29, ?30,
                ?31, ?32, ?33, ?34, ?35,
                ?36, ?37, ?38
            )
            ON CONFLICT(id) DO UPDATE SET
                provider_id = excluded.provider_id,
                provider_name = excluded.provider_name,
                category = excluded.category,
                label = excluded.label,
                account_group = excluded.account_group,
                profile_dir = excluded.profile_dir,
                tags_json = excluded.tags_json,
                masked_secret = excluded.masked_secret,
                base_url = excluded.base_url,
                sources_json = excluded.sources_json,
                quota_mode = excluded.quota_mode,
                currency = excluded.currency,
                remaining = excluded.remaining,
                total = excluded.total,
                used = excluded.used,
                remaining_pct = excluded.remaining_pct,
                quota_windows_json = excluded.quota_windows_json,
                reset_policy = excluded.reset_policy,
                reset_interval_hours = excluded.reset_interval_hours,
                reset_day_of_month = excluded.reset_day_of_month,
                next_reset_at = excluded.next_reset_at,
                warn_threshold_pct = excluded.warn_threshold_pct,
                warn_threshold_amount = excluded.warn_threshold_amount,
                remind_before_minutes = excluded.remind_before_minutes,
                health = excluded.health,
                sync_mode = excluded.sync_mode,
                last_synced_at = excluded.last_synced_at,
                last_error = excluded.last_error,
                rate_limit_remaining_req = excluded.rate_limit_remaining_req,
                rate_limit_remaining_tok = excluded.rate_limit_remaining_tok,
                rate_limit_reset = excluded.rate_limit_reset,
                enabled = excluded.enabled,
                custom_probe_json = excluded.custom_probe_json,
                notes = excluded.notes,
                updated_at = excluded.updated_at",
            params![
                account.id,
                account.fingerprint,
                account.provider_id,
                account.provider_name,
                category,
                account.label,
                tags_json,
                account.masked_secret,
                account.base_url,
                sources_json,
                quota_mode,
                account.currency,
                account.remaining,
                account.total,
                account.used,
                account.remaining_pct,
                reset_policy,
                account.reset_interval_hours,
                account.reset_day_of_month,
                account.next_reset_at,
                account.warn_threshold_pct,
                account.warn_threshold_amount,
                account.remind_before_minutes,
                health,
                sync_mode,
                account.last_synced_at,
                account.last_error,
                account.rate_limit_remaining_req.map(|v| v as i64),
                account.rate_limit_remaining_tok.map(|v| v as i64),
                account.rate_limit_reset,
                if account.enabled { 1 } else { 0 },
                custom_probe_json,
                account.notes,
                now,
                now,
                account.account_group,
                account.profile_dir,
                quota_windows_json,
            ],
        )
        .map_err(|e| format!("upsert account failed: {e}"))?;
        Ok(())
    }

    pub fn delete_account(&self, id: &str) -> Result<(), String> {
        let _ = self.delete_secret(id);
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM accounts WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn record_snapshot(&self, account: &AccountRecord) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let health = serde_json::to_string(&account.health).unwrap_or_else(|_| "\"unknown\"".into());
        conn.execute(
            "INSERT INTO snapshots (account_id, remaining, total, used, remaining_pct, health, recorded_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                account.id,
                account.remaining,
                account.total,
                account.used,
                account.remaining_pct,
                health,
                Utc::now().to_rfc3339(),
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_snapshots(&self, account_id: &str, limit: usize) -> Result<Vec<SnapshotHistoryPoint>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, account_id, remaining, total, used, remaining_pct, health, recorded_at
                 FROM snapshots WHERE account_id = ?1 ORDER BY recorded_at DESC LIMIT ?2",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![account_id, limit as i64], |row| {
                let health_str: String = row.get(6)?;
                let health: HealthStatus =
                    serde_json::from_str(&health_str).unwrap_or(HealthStatus::Unknown);
                Ok(SnapshotHistoryPoint {
                    id: row.get(0)?,
                    account_id: row.get(1)?,
                    remaining: row.get(2)?,
                    total: row.get(3)?,
                    used: row.get(4)?,
                    remaining_pct: row.get(5)?,
                    health,
                    recorded_at: row.get(7)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut points = Vec::new();
        for r in rows {
            points.push(r.map_err(|e| e.to_string())?);
        }
        points.reverse();
        Ok(points)
    }

    pub fn get_settings(&self) -> Result<AppSettings, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT value_json FROM settings WHERE key = 'app_settings'")
            .map_err(|e| e.to_string())?;
        let mut rows = stmt.query([]).map_err(|e| e.to_string())?;
        if let Some(row) = rows.next().map_err(|e| e.to_string())? {
            let raw: String = row.get(0).map_err(|e| e.to_string())?;
            Ok(serde_json::from_str(&raw).unwrap_or_default())
        } else {
            Ok(AppSettings::default())
        }
    }

    pub fn save_settings(&self, settings: &AppSettings) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let raw = serde_json::to_string(settings).map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value_json) VALUES ('app_settings', ?1)
             ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
            params![raw],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_live2d_models(&self) -> Result<Vec<Live2DModelInfo>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, name, model_json_path, cubism_version, imported_at
                 FROM live2d_models ORDER BY imported_at DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok(Live2DModelInfo {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    model_json_path: row.get(2)?,
                    cubism_version: row.get(3)?,
                    imported_at: row.get(4)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut models = Vec::new();
        for r in rows {
            models.push(r.map_err(|e| e.to_string())?);
        }
        Ok(models)
    }

    pub fn save_live2d_model(&self, model: &Live2DModelInfo) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO live2d_models (id, name, model_json_path, cubism_version, imported_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                model_json_path = excluded.model_json_path,
                cubism_version = excluded.cubism_version",
            params![
                model.id,
                model.name,
                model.model_json_path,
                model.cubism_version,
                model.imported_at,
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_live2d_model(&self, id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM live2d_models WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn should_fire_alert(&self, alert_key: &str, cooldown_minutes: i64) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT fired_at FROM alert_cooldowns WHERE alert_key = ?1")
            .map_err(|e| e.to_string())?;
        let mut rows = stmt.query(params![alert_key]).map_err(|e| e.to_string())?;
        let now = Utc::now();
        if let Some(row) = rows.next().map_err(|e| e.to_string())? {
            let fired_str: String = row.get(0).map_err(|e| e.to_string())?;
            if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(&fired_str) {
                let elapsed = now.signed_duration_since(dt.with_timezone(&Utc)).num_minutes();
                if elapsed < cooldown_minutes {
                    return Ok(false);
                }
            }
        }
        conn.execute(
            "INSERT INTO alert_cooldowns (alert_key, fired_at) VALUES (?1, ?2)
             ON CONFLICT(alert_key) DO UPDATE SET fired_at = excluded.fired_at",
            params![alert_key, now.to_rfc3339()],
        )
        .map_err(|e| e.to_string())?;
        Ok(true)
    }

    // ================= Cross-platform Secret Vault =================
    // Uses OS native keychain (macOS Keychain / Windows Credential Manager / Linux Secret Service)
    // and transparently falls back to a local obfuscated vault file with 0600 permissions if the
    // OS keyring service is unavailable (e.g., minimal Linux desktop environments).

    pub fn set_secret(&self, account_id: &str, secret: &str) -> Result<(), String> {
        if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, account_id) {
            if entry.set_password(secret).is_ok() {
                return Ok(());
            }
        }
        self.set_fallback_secret(account_id, secret)
    }

    pub fn get_secret(&self, account_id: &str) -> Option<String> {
        if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, account_id) {
            if let Ok(pw) = entry.get_password() {
                if !pw.is_empty() {
                    return Some(pw);
                }
            }
        }
        self.get_fallback_secret(account_id)
    }

    pub fn delete_secret(&self, account_id: &str) -> Result<(), String> {
        if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, account_id) {
            let _ = entry.delete_credential();
        }
        self.delete_fallback_secret(account_id)
    }

    fn vault_path(&self) -> PathBuf {
        self.data_dir.join(".vault.bin")
    }

    fn machine_key(&self) -> [u8; 32] {
        let mut hasher = Sha256::new();
        hasher.update(b"yuliang-local-vault-v1:");
        hasher.update(self.data_dir.to_string_lossy().as_bytes());
        if let Ok(user) = std::env::var("USER").or_else(|_| std::env::var("USERNAME")) {
            hasher.update(user.as_bytes());
        }
        let result = hasher.finalize();
        let mut out = [0u8; 32];
        out.copy_from_slice(&result);
        out
    }

    fn xor_bytes(&self, input: &[u8]) -> Vec<u8> {
        let key = self.machine_key();
        input
            .iter()
            .enumerate()
            .map(|(i, b)| b ^ key[i % key.len()])
            .collect()
    }

    fn load_fallback_map(&self) -> HashMap<String, String> {
        let path = self.vault_path();
        let Ok(raw) = fs::read(path) else {
            return HashMap::new();
        };
        let Ok(decoded) = base64::engine::general_purpose::STANDARD.decode(raw) else {
            return HashMap::new();
        };
        let plain = self.xor_bytes(&decoded);
        serde_json::from_slice(&plain).unwrap_or_default()
    }

    fn save_fallback_map(&self, map: &HashMap<String, String>) -> Result<(), String> {
        let json = serde_json::to_vec(map).map_err(|e| e.to_string())?;
        let enc = self.xor_bytes(&json);
        let b64 = base64::engine::general_purpose::STANDARD.encode(enc);
        let path = self.vault_path();
        fs::write(&path, b64).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
        }
        Ok(())
    }

    fn set_fallback_secret(&self, account_id: &str, secret: &str) -> Result<(), String> {
        let mut map = self.load_fallback_map();
        map.insert(account_id.to_string(), secret.to_string());
        self.save_fallback_map(&map)
    }

    fn get_fallback_secret(&self, account_id: &str) -> Option<String> {
        self.load_fallback_map().get(account_id).cloned()
    }

    fn delete_fallback_secret(&self, account_id: &str) -> Result<(), String> {
        let mut map = self.load_fallback_map();
        map.remove(account_id);
        self.save_fallback_map(&map)
    }

    pub fn list_bridge_apps(&self) -> Result<Vec<AuthorizedBridgeApp>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT app_id, name, token_hash, token_preview, enabled, allowed_schemes_json, allowed_apps_json, max_per_minute, created_at, last_used_at
                 FROM bridge_apps ORDER BY created_at DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                let enabled_i: i64 = row.get(4)?;
                let schemes_s: String = row.get(5)?;
                let apps_s: String = row.get(6)?;
                let max_pm: i64 = row.get(7)?;
                Ok(AuthorizedBridgeApp {
                    app_id: row.get(0)?,
                    name: row.get(1)?,
                    token_hash: row.get(2)?,
                    token_preview: row.get(3)?,
                    enabled: enabled_i != 0,
                    allowed_schemes: serde_json::from_str(&schemes_s).unwrap_or_default(),
                    allowed_apps: serde_json::from_str(&apps_s).unwrap_or_default(),
                    max_per_minute: max_pm.clamp(1, 120) as u32,
                    created_at: row.get(8)?,
                    last_used_at: row.get(9)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn upsert_bridge_app(&self, app: &AuthorizedBridgeApp) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let schemes_json = serde_json::to_string(&app.allowed_schemes).unwrap_or_else(|_| "[]".into());
        let apps_json = serde_json::to_string(&app.allowed_apps).unwrap_or_else(|_| "[]".into());
        conn.execute(
            "INSERT INTO bridge_apps (app_id, name, token_hash, token_preview, enabled, allowed_schemes_json, allowed_apps_json, max_per_minute, created_at, last_used_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
             ON CONFLICT(app_id) DO UPDATE SET
               name = excluded.name,
               token_hash = excluded.token_hash,
               token_preview = excluded.token_preview,
               enabled = excluded.enabled,
               allowed_schemes_json = excluded.allowed_schemes_json,
               allowed_apps_json = excluded.allowed_apps_json,
               max_per_minute = excluded.max_per_minute",
            params![
                app.app_id,
                app.name,
                app.token_hash,
                app.token_preview,
                if app.enabled { 1i64 } else { 0i64 },
                schemes_json,
                apps_json,
                app.max_per_minute as i64,
                app.created_at,
                app.last_used_at,
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn set_bridge_app_enabled(&self, app_id: &str, enabled: bool) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE bridge_apps SET enabled = ?2 WHERE app_id = ?1",
            params![app_id, if enabled { 1i64 } else { 0i64 }],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_bridge_app(&self, app_id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM bridge_apps WHERE app_id = ?1", params![app_id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn touch_bridge_app_last_used(&self, app_id: &str) {
        if let Ok(conn) = self.conn.lock() {
            let now = Utc::now().to_rfc3339();
            let _ = conn.execute(
                "UPDATE bridge_apps SET last_used_at = ?2 WHERE app_id = ?1",
                params![app_id, now],
            );
        }
    }

    pub fn get_or_init_local_trust_secret(&self) -> Result<String, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let existing: Result<String, _> = conn.query_row(
            "SELECT value_json FROM settings WHERE key = 'local_trust_secret'",
            [],
            |r| r.get(0),
        );
        if let Ok(raw) = existing {
            if let Ok(secret) = serde_json::from_str::<String>(&raw) {
                if secret.len() >= 16 {
                    return Ok(secret);
                }
            }
        }
        let secret = generate_local_trust_secret();
        let json = serde_json::to_string(&secret).map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value_json) VALUES ('local_trust_secret', ?1)
             ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
            params![json],
        )
        .map_err(|e| e.to_string())?;
        Ok(secret)
    }

    pub fn rotate_local_trust_secret(&self) -> Result<String, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let secret = generate_local_trust_secret();
        let json = serde_json::to_string(&secret).map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value_json) VALUES ('local_trust_secret', ?1)
             ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
            params![json],
        )
        .map_err(|e| e.to_string())?;
        Ok(secret)
    }

    pub fn get_event_capture_rules(&self) -> Result<Vec<EventCaptureRule>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let existing: Result<String, _> = conn.query_row(
            "SELECT value_json FROM settings WHERE key = 'event_capture_rules'",
            [],
            |r| r.get(0),
        );
        match existing {
            Ok(raw) => serde_json::from_str(&raw).or_else(|_| Ok(default_event_capture_rules())),
            Err(_) => {
                let defaults = default_event_capture_rules();
                let json = serde_json::to_string(&defaults).map_err(|e| e.to_string())?;
                let _ = conn.execute(
                    "INSERT INTO settings (key, value_json) VALUES ('event_capture_rules', ?1)
                     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
                    params![json],
                );
                Ok(defaults)
            }
        }
    }

    pub fn save_event_capture_rules(&self, rules: &[EventCaptureRule]) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let json = serde_json::to_string(rules).map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value_json) VALUES ('event_capture_rules', ?1)
             ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
            params![json],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_os_notification_proxy_config(&self) -> Result<OsNotificationProxyConfig, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let existing: Result<String, _> = conn.query_row(
            "SELECT value_json FROM settings WHERE key = 'os_notification_proxy_config'",
            [],
            |r| r.get(0),
        );
        match existing {
            Ok(raw) => serde_json::from_str(&raw).or_else(|_| Ok(OsNotificationProxyConfig::default())),
            Err(_) => Ok(OsNotificationProxyConfig::default()),
        }
    }

    pub fn save_os_notification_proxy_config(
        &self,
        config: &OsNotificationProxyConfig,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let json = serde_json::to_string(config).map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value_json) VALUES ('os_notification_proxy_config', ?1)
             ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
            params![json],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn block_os_notification_app(&self, app_identifier: &str) -> Result<OsNotificationProxyConfig, String> {
        let mut cfg = self.get_os_notification_proxy_config()?;
        let clean = app_identifier.trim().to_string();
        if !clean.is_empty()
            && !cfg
                .blocked_apps
                .iter()
                .any(|b| b.eq_ignore_ascii_case(&clean))
        {
            cfg.blocked_apps.push(clean);
            self.save_os_notification_proxy_config(&cfg)?;
        }
        Ok(cfg)
    }
}

fn row_to_account(row: &rusqlite::Row<'_>) -> rusqlite::Result<AccountRecord> {
    let category_s: String = row.get(4)?;
    let tags_s: String = row.get(6)?;
    let sources_s: String = row.get(9)?;
    let quota_mode_s: String = row.get(10)?;
    let reset_policy_s: String = row.get(16)?;
    let health_s: String = row.get(23)?;
    let sync_mode_s: String = row.get(24)?;
    let enabled_i: i64 = row.get(30)?;
    let probe_s: Option<String> = row.get(31)?;
    let windows_s: String = row.get(35).unwrap_or_else(|_| "[]".to_string());

    Ok(AccountRecord {
        id: row.get(0)?,
        fingerprint: row.get(1)?,
        provider_id: row.get(2)?,
        provider_name: row.get(3)?,
        category: serde_json::from_str(&category_s).unwrap_or(ProviderCategory::Custom),
        label: row.get(5)?,
        account_group: row.get(33)?,
        profile_dir: row.get(34)?,
        tags: serde_json::from_str(&tags_s).unwrap_or_default(),
        masked_secret: row.get(7)?,
        base_url: row.get(8)?,
        sources: serde_json::from_str(&sources_s).unwrap_or_default(),
        quota_mode: serde_json::from_str(&quota_mode_s).unwrap_or(QuotaMode::Currency),
        currency: row.get(11)?,
        remaining: row.get(12)?,
        total: row.get(13)?,
        used: row.get(14)?,
        remaining_pct: row.get(15)?,
        quota_windows: serde_json::from_str(&windows_s).unwrap_or_default(),
        reset_policy: serde_json::from_str(&reset_policy_s).unwrap_or(ResetPolicy::None),
        reset_interval_hours: row.get(17)?,
        reset_day_of_month: row.get(18)?,
        next_reset_at: row.get(19)?,
        warn_threshold_pct: row.get(20)?,
        warn_threshold_amount: row.get(21)?,
        remind_before_minutes: row.get(22)?,
        health: serde_json::from_str(&health_s).unwrap_or(HealthStatus::Unknown),
        sync_mode: serde_json::from_str(&sync_mode_s).unwrap_or(SyncMode::OfflineCached),
        last_synced_at: row.get(25)?,
        last_error: row.get(26)?,
        rate_limit_remaining_req: row.get::<_, Option<i64>>(27)?.map(|v| v as u64),
        rate_limit_remaining_tok: row.get::<_, Option<i64>>(28)?.map(|v| v as u64),
        rate_limit_reset: row.get(29)?,
        enabled: enabled_i != 0,
        custom_probe: probe_s.and_then(|s| serde_json::from_str::<CustomProbeConfig>(&s).ok()),
        notes: row.get(32)?,
    })
}

pub fn mask_secret(secret: &str) -> String {
    let trimmed = secret.trim();
    let len = trimmed.chars().count();
    if len <= 8 {
        return "****".to_string();
    }
    let prefix: String = trimmed.chars().take(6).collect();
    let suffix: String = trimmed.chars().skip(len - 4).collect();
    format!("{prefix}****{suffix}")
}

#[cfg(test)]
pub fn make_fingerprint(provider_id: &str, secret: Option<&str>, base_url: Option<&str>) -> String {
    make_fingerprint_with_profile(provider_id, secret, base_url, None)
}

pub fn make_fingerprint_with_profile(
    provider_id: &str,
    secret: Option<&str>,
    base_url: Option<&str>,
    profile_dir: Option<&str>,
) -> String {
    let mut hasher = Sha256::new();
    hasher.update(provider_id.as_bytes());
    hasher.update(b"|");
    if let Some(s) = secret {
        hasher.update(s.trim().as_bytes());
    }
    hasher.update(b"|");
    if let Some(u) = base_url {
        hasher.update(u.trim().trim_end_matches('/').to_lowercase().as_bytes());
    }
    if let Some(p) = profile_dir {
        let trimmed = p.trim();
        if !trimmed.is_empty() {
            hasher.update(b"|profile:");
            hasher.update(trimmed.as_bytes());
        }
    }
    hex::encode(hasher.finalize())[..20].to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn masks_secrets_safely() {
        assert_eq!(mask_secret("sk-proj-1234567890abcdef"), "sk-pro****cdef");
        assert_eq!(mask_secret("short"), "****");
    }

    #[test]
    fn fingerprint_deduplicates_normalized_urls() {
        let a = make_fingerprint("deepseek", Some("sk-abc123456"), Some("https://api.deepseek.com/"));
        let b = make_fingerprint("deepseek", Some("sk-abc123456"), Some("https://api.deepseek.com"));
        assert_eq!(a, b);
    }

    #[test]
    fn fingerprint_distinguishes_multi_account_profile_clones() {
        let primary = make_fingerprint_with_profile("claude_code", None, None, Some("~/.claude"));
        let clone = make_fingerprint_with_profile("claude_code", None, None, Some("~/.claude-work"));
        assert_ne!(primary, clone);
    }

    #[test]
    fn app_settings_defaults_pet_carousel_fields_on_legacy_json() {
        let legacy_json = r#"{
            "offlineMode": false,
            "refreshIntervalMinutes": 15,
            "enableOsNotifications": true,
            "enablePetBubbles": true,
            "petVisible": true,
            "petAlwaysOnTop": true,
            "activeLive2dModelId": null,
            "usdToCnyRate": 7.25,
            "quietHoursStart": null,
            "quietHoursEnd": null,
            "launchAtLogin": false
        }"#;
        let parsed: crate::models::AppSettings = serde_json::from_str(legacy_json).unwrap();
        assert!(parsed.pet_carousel_enabled);
        assert!(parsed.tray_carousel_enabled);
        assert_eq!(parsed.pet_carousel_mode, "all");
        assert!(parsed.pet_carousel_account_ids.is_empty());
        assert_eq!(parsed.pet_carousel_interval_seconds, 4);
    }
}
