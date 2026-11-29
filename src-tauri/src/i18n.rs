use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomLocalePack {
    pub code: String,
    pub name: String,
    pub native_name: String,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub version: Option<String>,
    pub messages: HashMap<String, String>,
}

/// Best-effort OS system locale detection (cross-platform without extra crates).
pub fn detect_system_locale() -> String {
    for var in ["LC_ALL", "LC_MESSAGES", "LANG"] {
        if let Ok(val) = std::env::var(var) {
            let trimmed = val.trim();
            if !trimmed.is_empty() && trimmed != "C" && trimmed != "POSIX" {
                return normalize_locale_code(trimmed);
            }
        }
    }

    #[cfg(target_os = "macos")]
    {
        if let Ok(out) = std::process::Command::new("defaults")
            .args(["read", "-g", "AppleLocale"])
            .output()
        {
            if out.status.success() {
                let raw = String::from_utf8_lossy(&out.stdout);
                let trimmed = raw.trim();
                if !trimmed.is_empty() {
                    return normalize_locale_code(trimmed);
                }
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        if let Ok(out) = std::process::Command::new("powershell")
            .args(["-NoProfile", "-Command", "(Get-UICulture).Name"])
            .output()
        {
            if out.status.success() {
                let raw = String::from_utf8_lossy(&out.stdout);
                let trimmed = raw.trim();
                if !trimmed.is_empty() {
                    return normalize_locale_code(trimmed);
                }
            }
        }
    }

    "zh-CN".to_string()
}

pub fn normalize_locale_code(raw: &str) -> String {
    let cleaned = raw
        .split('.')
        .next()
        .unwrap_or(raw)
        .split('@')
        .next()
        .unwrap_or(raw)
        .trim()
        .replace('_', "-");
    if cleaned.is_empty() {
        return "zh-CN".to_string();
    }
    let lower = cleaned.to_lowercase();
    if lower == "zh" || lower.starts_with("zh-cn") || lower.starts_with("zh-hans") {
        return "zh-CN".to_string();
    }
    if lower == "en" || lower.starts_with("en-") {
        return "en".to_string();
    }
    cleaned
}

/// Resolves user language setting ("auto" | "zh-CN" | "en" | custom code) to an effective locale code.
pub fn resolve_effective_locale(setting: &str) -> String {
    let s = setting.trim();
    if s.is_empty() || s.eq_ignore_ascii_case("auto") {
        detect_system_locale()
    } else {
        normalize_locale_code(s)
    }
}

/// Returns true if native OS menus should render in Simplified Chinese.
pub fn is_chinese_locale(setting: &str) -> bool {
    let eff = resolve_effective_locale(setting).to_lowercase();
    eff.starts_with("zh")
}

fn locales_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("locales")
}

fn sanitize_code(code: &str) -> Result<String, String> {
    let trimmed = code.trim();
    if trimmed.is_empty() || trimmed.len() > 24 {
        return Err("Locale code must be 1-24 characters (e.g. ja, ko, fr, zh-TW).".to_string());
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("Locale code may only contain ASCII letters, digits, '-' or '_'.".to_string());
    }
    Ok(trimmed.replace('_', "-"))
}

pub fn list_custom_locales(data_dir: &Path) -> Result<Vec<CustomLocalePack>, String> {
    let dir = locales_dir(data_dir);
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let mut packs = Vec::new();
    let entries = fs::read_dir(&dir).map_err(|e| e.to_string())?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        if let Ok(content) = fs::read_to_string(&path) {
            if let Ok(pack) = serde_json::from_str::<CustomLocalePack>(&content) {
                if !pack.code.trim().is_empty() && !pack.messages.is_empty() {
                    packs.push(pack);
                }
            }
        }
    }
    packs.sort_by(|a, b| a.code.cmp(&b.code));
    Ok(packs)
}

pub fn import_custom_locale(source_path: &Path, data_dir: &Path) -> Result<CustomLocalePack, String> {
    let raw = fs::read_to_string(source_path)
        .map_err(|e| format!("Failed to read locale file: {e}"))?;
    let mut pack: CustomLocalePack = serde_json::from_str(&raw)
        .map_err(|e| format!("Invalid locale JSON format: {e}"))?;

    let code = sanitize_code(&pack.code)?;
    if code.eq_ignore_ascii_case("auto") {
        return Err("Locale code 'auto' is reserved.".to_string());
    }
    if pack.messages.is_empty() {
        return Err("Locale file contains no translation entries in 'messages'.".to_string());
    }
    pack.code = code.clone();
    if pack.name.trim().is_empty() {
        pack.name = code.clone();
    }
    if pack.native_name.trim().is_empty() {
        pack.native_name = pack.name.clone();
    }

    let dir = locales_dir(data_dir);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let dest = dir.join(format!("{code}.json"));
    let pretty = serde_json::to_string_pretty(&pack).map_err(|e| e.to_string())?;
    fs::write(&dest, pretty).map_err(|e| e.to_string())?;
    Ok(pack)
}

pub fn delete_custom_locale(code: &str, data_dir: &Path) -> Result<(), String> {
    let clean = sanitize_code(code)?;
    let path = locales_dir(data_dir).join(format!("{clean}.json"));
    if path.exists() {
        fs::remove_file(&path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn write_locale_template(target_path: &Path, content: &str) -> Result<(), String> {
    if let Some(parent) = target_path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(target_path, content).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn normalizes_and_resolves_locale_codes() {
        assert_eq!(normalize_locale_code("zh_CN.UTF-8"), "zh-CN");
        assert_eq!(normalize_locale_code("zh-Hans"), "zh-CN");
        assert_eq!(normalize_locale_code("en_US.UTF-8"), "en");
        assert_eq!(normalize_locale_code("ja_JP.UTF-8"), "ja-JP");
        assert!(is_chinese_locale("zh-CN"));
        assert!(!is_chinese_locale("en"));
    }

    #[test]
    fn imports_lists_and_deletes_custom_locale_pack() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let tmp = std::env::temp_dir().join(format!("yuliang-i18n-test-{nanos}"));
        fs::create_dir_all(&tmp).unwrap();

        let src = tmp.join("ja.json");
        let payload = r#"{
            "code": "ja",
            "name": "Japanese",
            "nativeName": "日本語",
            "author": "community",
            "messages": {
                "nav.overview": "クォータ",
                "nav.settings": "設定"
            }
        }"#;
        fs::write(&src, payload).unwrap();

        let imported = import_custom_locale(&src, &tmp).unwrap();
        assert_eq!(imported.code, "ja");
        assert_eq!(imported.native_name, "日本語");

        let list = list_custom_locales(&tmp).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].messages.get("nav.settings").map(String::as_str), Some("設定"));

        delete_custom_locale("ja", &tmp).unwrap();
        assert!(list_custom_locales(&tmp).unwrap().is_empty());

        let _ = fs::remove_dir_all(&tmp);
    }
}
