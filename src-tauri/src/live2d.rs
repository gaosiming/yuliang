use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use chrono::Utc;
use uuid::Uuid;
use walkdir::WalkDir;

use crate::models::{
    CustomPetLines, CustomPetPackManifest, CustomPetStates, GeneratePetPackInput, Live2DModelInfo,
};

const ALLOWED_IMAGE_EXTS: &[&str] = &["png", "webp", "gif", "svg", "jpg", "jpeg"];

/// Imports either:
/// 1) A Live2D model (`.model3.json` / `.model.json`) from a `.zip`, folder, or manifest file; OR
/// 2) A Custom Asset Pet Pack (`pet.manifest.json` or a folder/ZIP of mood images like `idle.png`,
///    `happy.png`, `sleepy.png`, `alert.png`, `celebrate.png`, `offline.png`).
/// Includes Zip-Slip path traversal protection.
pub fn import_live2d_model(source_path: &Path, data_dir: &Path) -> Result<Live2DModelInfo, String> {
    if !source_path.exists() {
        return Err(format!("路径不存在: {}", source_path.display()));
    }

    let id = Uuid::new_v4().to_string();
    let models_root = data_dir.join("live2d_models");
    let dest_dir = models_root.join(&id);
    fs::create_dir_all(&dest_dir).map_err(|e| format!("创建模型目录失败: {e}"))?;

    let model_name = source_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Custom Pet")
        .to_string();

    if source_path.is_file()
        && source_path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("zip"))
            .unwrap_or(false)
    {
        extract_zip_safely(source_path, &dest_dir)?;
    } else if source_path.is_dir() {
        copy_dir_recursive(source_path, &dest_dir)?;
    } else if source_path.is_file() {
        if let Some(parent) = source_path.parent() {
            copy_dir_recursive(parent, &dest_dir)?;
        } else {
            return Err("请选择 Live2D/桌宠素材文件夹、.zip 压缩包或模型入口文件".into());
        }
    }

    // 1. Live2D Cubism manifest or existing pet.manifest.json
    if let Some((manifest_path, version)) = find_model_manifest(&dest_dir) {
        return Ok(Live2DModelInfo {
            id,
            name: model_name,
            model_json_path: manifest_path.to_string_lossy().to_string(),
            cubism_version: version,
            imported_at: Utc::now().to_rfc3339(),
        });
    }

    // 2. Auto-generate a Custom Pet Pack if the imported folder/ZIP follows the mood image naming spec
    if let Some(generated_manifest) = auto_generate_manifest_from_dir(&dest_dir, &id, &model_name)? {
        return Ok(Live2DModelInfo {
            id,
            name: model_name,
            model_json_path: generated_manifest.to_string_lossy().to_string(),
            cubism_version: "custom_pack".to_string(),
            imported_at: Utc::now().to_rfc3339(),
        });
    }

    let _ = fs::remove_dir_all(&dest_dir);
    Err(
        "未在导入内容中找到 .model3.json / .model.json / pet.manifest.json，也未找到 idle.png 等规范桌宠素材"
            .into(),
    )
}

/// Generates a portable Custom Pet Pack (`pet.manifest.json` + copied assets) from user-supplied
/// mood images or sprite sheet via the UI Asset Generator.
pub fn generate_custom_pet_pack(
    input: &GeneratePetPackInput,
    data_dir: &Path,
) -> Result<(Live2DModelInfo, CustomPetPackManifest), String> {
    let idle_src = PathBuf::from(input.idle_path.trim());
    validate_image_file(&idle_src, "默认形象 (idle)")?;

    let id = Uuid::new_v4().to_string();
    let dest_dir = data_dir.join("live2d_models").join(&id);
    let assets_dir = dest_dir.join("assets");
    fs::create_dir_all(&assets_dir).map_err(|e| format!("创建桌宠素材目录失败: {e}"))?;

    let copy_slot = |slot: &str, path_opt: Option<&str>| -> Result<Option<String>, String> {
        let Some(raw) = path_opt.map(|s| s.trim()).filter(|s| !s.is_empty()) else {
            return Ok(None);
        };
        let src = PathBuf::from(raw);
        validate_image_file(&src, slot)?;
        let ext = src
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("png")
            .to_lowercase();
        let filename = format!("{slot}.{ext}");
        let dst = assets_dir.join(&filename);
        fs::copy(&src, &dst).map_err(|e| format!("复制素材 {slot} 失败: {e}"))?;
        Ok(Some(format!("assets/{filename}")))
    };

    let idle_rel = copy_slot("idle", Some(&input.idle_path))?
        .ok_or_else(|| "必须提供默认形象 (idle) 素材".to_string())?;
    let happy_rel = copy_slot("happy", input.happy_path.as_deref())?;
    let sleepy_rel = copy_slot("sleepy", input.sleepy_path.as_deref())?;
    let alert_rel = copy_slot("alert", input.alert_path.as_deref())?;
    let celebrate_rel = copy_slot("celebrate", input.celebrate_path.as_deref())?;
    let offline_rel = copy_slot("offline", input.offline_path.as_deref())?;

    let pet_name = if input.name.trim().is_empty() {
        "自定义桌宠".to_string()
    } else {
        input.name.trim().to_string()
    };

    let pack_type = if input.pack_type == "sprite_sheet" {
        "sprite_sheet".to_string()
    } else {
        "state_sprites".to_string()
    };

    let animation = match input.animation.as_str() {
        "bounce" | "sway" | "none" => input.animation.clone(),
        _ => "float".to_string(),
    };

    let manifest = CustomPetPackManifest {
        schema_version: 1,
        id: id.clone(),
        name: pet_name.clone(),
        pack_type,
        animation,
        scale: input.scale.clamp(0.6, 1.8),
        sprite_sheet: input.sprite_sheet.clone(),
        states: CustomPetStates {
            idle: idle_rel,
            happy: happy_rel,
            sleepy: sleepy_rel,
            alert: alert_rel,
            celebrate: celebrate_rel,
            offline: offline_rel,
        },
        lines: input.lines.clone().unwrap_or_default(),
    };

    let manifest_path = dest_dir.join("pet.manifest.json");
    let json = serde_json::to_string_pretty(&manifest).map_err(|e| e.to_string())?;
    fs::write(&manifest_path, json).map_err(|e| format!("写入 pet.manifest.json 失败: {e}"))?;

    let info = Live2DModelInfo {
        id,
        name: pet_name,
        model_json_path: manifest_path.to_string_lossy().to_string(),
        cubism_version: "custom_pack".to_string(),
        imported_at: Utc::now().to_rfc3339(),
    };

    let resolved = resolve_pack_absolute_paths(&manifest, &dest_dir);
    Ok((info, resolved))
}

/// Loads a `CustomPetPackManifest` with asset paths resolved to absolute paths (for Tauri `convertFileSrc`)
/// or relative filenames when `resolve_abs == false` (for HTTP bridge URLs).
pub fn load_custom_pet_pack(
    model: &Live2DModelInfo,
    resolve_abs: bool,
) -> Option<CustomPetPackManifest> {
    if model.cubism_version != "custom_pack" {
        return None;
    }
    let manifest_path = PathBuf::from(&model.model_json_path);
    let raw = fs::read_to_string(&manifest_path).ok()?;
    let manifest: CustomPetPackManifest = serde_json::from_str(&raw).ok()?;
    if !resolve_abs {
        return Some(manifest);
    }
    let base_dir = manifest_path.parent()?;
    Some(resolve_pack_absolute_paths(&manifest, base_dir))
}

fn resolve_pack_absolute_paths(
    manifest: &CustomPetPackManifest,
    base_dir: &Path,
) -> CustomPetPackManifest {
    let resolve_one = |rel: &str| base_dir.join(rel).to_string_lossy().to_string();
    let mut out = manifest.clone();
    out.states = CustomPetStates {
        idle: resolve_one(&manifest.states.idle),
        happy: manifest.states.happy.as_deref().map(resolve_one),
        sleepy: manifest.states.sleepy.as_deref().map(resolve_one),
        alert: manifest.states.alert.as_deref().map(resolve_one),
        celebrate: manifest.states.celebrate.as_deref().map(resolve_one),
        offline: manifest.states.offline.as_deref().map(resolve_one),
    };
    out
}

fn validate_image_file(path: &Path, slot_label: &str) -> Result<(), String> {
    if !path.exists() || !path.is_file() {
        return Err(format!("素材「{slot_label}」文件不存在: {}", path.display()));
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    if !ALLOWED_IMAGE_EXTS.contains(&ext.as_str()) {
        return Err(format!(
            "素材「{slot_label}」格式不支持 (.{ext})，请提供 PNG / WebP / GIF / SVG / JPG"
        ));
    }
    Ok(())
}

fn auto_generate_manifest_from_dir(
    root: &Path,
    id: &str,
    name: &str,
) -> Result<Option<PathBuf>, String> {
    let mut found_idle: Option<String> = None;
    let mut found_happy: Option<String> = None;
    let mut found_sleepy: Option<String> = None;
    let mut found_alert: Option<String> = None;
    let mut found_celebrate: Option<String> = None;
    let mut found_offline: Option<String> = None;
    let mut first_image: Option<String> = None;

    for entry in WalkDir::new(root).max_depth(3).into_iter().filter_map(|e| e.ok()) {
        let p = entry.path();
        if !p.is_file() {
            continue;
        }
        let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
        if !ALLOWED_IMAGE_EXTS.contains(&ext.as_str()) {
            continue;
        }
        let Ok(rel) = p.strip_prefix(root) else { continue };
        let rel_str = rel.to_string_lossy().replace('\\', "/");
        if first_image.is_none() {
            first_image = Some(rel_str.clone());
        }
        let stem = p
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_lowercase();
        if stem.contains("idle") || stem.contains("default") || stem.contains("normal") {
            found_idle = Some(rel_str);
        } else if stem.contains("happy") {
            found_happy = Some(rel_str);
        } else if stem.contains("sleep") || stem.contains("low") || stem.contains("warn") {
            found_sleepy = Some(rel_str);
        } else if stem.contains("alert") || stem.contains("error") || stem.contains("crit") {
            found_alert = Some(rel_str);
        } else if stem.contains("celebrat") || stem.contains("reset") || stem.contains("cheer") {
            found_celebrate = Some(rel_str);
        } else if stem.contains("offline") {
            found_offline = Some(rel_str);
        }
    }

    let Some(idle) = found_idle.or(found_happy.clone()).or(first_image) else {
        return Ok(None);
    };

    let manifest = CustomPetPackManifest {
        schema_version: 1,
        id: id.to_string(),
        name: name.to_string(),
        pack_type: "state_sprites".to_string(),
        animation: "float".to_string(),
        scale: 1.0,
        sprite_sheet: None,
        states: CustomPetStates {
            idle,
            happy: found_happy,
            sleepy: found_sleepy,
            alert: found_alert,
            celebrate: found_celebrate,
            offline: found_offline,
        },
        lines: CustomPetLines::default(),
    };

    let manifest_path = root.join("pet.manifest.json");
    let json = serde_json::to_string_pretty(&manifest).map_err(|e| e.to_string())?;
    fs::write(&manifest_path, json).map_err(|e| e.to_string())?;
    Ok(Some(manifest_path))
}

fn find_model_manifest(root: &Path) -> Option<(PathBuf, String)> {
    for entry in WalkDir::new(root).max_depth(4).into_iter().filter_map(|e| e.ok()) {
        let p = entry.path();
        if !p.is_file() {
            continue;
        }
        let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("").to_lowercase();
        if name == "pet.manifest.json" {
            return Some((p.to_path_buf(), "custom_pack".to_string()));
        }
        if name.ends_with(".model3.json") {
            return Some((p.to_path_buf(), "cubism3_4".to_string()));
        }
        if name.ends_with(".model.json") || name == "model.json" {
            return Some((p.to_path_buf(), "cubism2".to_string()));
        }
    }
    None
}

fn extract_zip_safely(zip_path: &Path, dest_dir: &Path) -> Result<(), String> {
    let file = fs::File::open(zip_path).map_err(|e| format!("打开 ZIP 失败: {e}"))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("解析 ZIP 失败: {e}"))?;

    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| format!("读取 ZIP 条目失败: {e}"))?;
        let Some(rel_path) = entry.enclosed_name().map(|p| p.to_path_buf()) else {
            continue; // Reject path traversal entries (../)
        };
        let out_path = dest_dir.join(rel_path);
        if entry.is_dir() {
            fs::create_dir_all(&out_path).map_err(|e| format!("创建目录失败: {e}"))?;
        } else {
            if let Some(parent) = out_path.parent() {
                fs::create_dir_all(parent).map_err(|e| format!("创建父目录失败: {e}"))?;
            }
            let mut out_file = fs::File::create(&out_path).map_err(|e| format!("写入文件失败: {e}"))?;
            io::copy(&mut entry, &mut out_file).map_err(|e| format!("解压文件失败: {e}"))?;
        }
    }
    Ok(())
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    for entry in WalkDir::new(src).into_iter().filter_map(|e| e.ok()) {
        let rel = entry
            .path()
            .strip_prefix(src)
            .map_err(|e| e.to_string())?;
        let target = dst.join(rel);
        if entry.path().is_dir() {
            fs::create_dir_all(&target).map_err(|e| e.to_string())?;
        } else {
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            fs::copy(entry.path(), &target).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

pub fn remove_live2d_model_files(data_dir: &Path, model_id: &str) {
    let dir = data_dir.join("live2d_models").join(model_id);
    if dir.exists() {
        let _ = fs::remove_dir_all(dir);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_custom_pet_pack_from_user_assets() {
        let tmp = std::env::temp_dir().join(format!("llm_dock_pet_gen_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let src_dir = tmp.join("src_assets");
        let data_dir = tmp.join("app_data");
        fs::create_dir_all(&src_dir).unwrap();

        let idle_png = src_dir.join("cat_idle.png");
        let alert_png = src_dir.join("cat_alert.png");
        fs::write(&idle_png, b"\x89PNG\r\n\x1a\n").unwrap();
        fs::write(&alert_png, b"\x89PNG\r\n\x1a\n").unwrap();

        let input = GeneratePetPackInput {
            name: "橘猫管家".to_string(),
            pack_type: "state_sprites".to_string(),
            animation: "bounce".to_string(),
            scale: 1.15,
            sprite_sheet: None,
            idle_path: idle_png.to_string_lossy().to_string(),
            happy_path: None,
            sleepy_path: None,
            alert_path: Some(alert_png.to_string_lossy().to_string()),
            celebrate_path: None,
            offline_path: None,
            lines: None,
        };

        let (info, resolved) = generate_custom_pet_pack(&input, &data_dir).unwrap();
        assert_eq!(info.cubism_version, "custom_pack");
        assert_eq!(info.name, "橘猫管家");
        assert!(PathBuf::from(&info.model_json_path).exists());
        assert!(PathBuf::from(&resolved.states.idle).exists());
        assert!(PathBuf::from(resolved.states.alert.unwrap()).exists());

        let reloaded = load_custom_pet_pack(&info, true).unwrap();
        assert_eq!(reloaded.animation, "bounce");
        assert_eq!(reloaded.scale, 1.15);

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn imports_folder_of_mood_images_as_custom_pet_pack() {
        let tmp = std::env::temp_dir().join(format!("llm_dock_pet_imp_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let pack_src = tmp.join("my_shiba_pet");
        let data_dir = tmp.join("app_data");
        fs::create_dir_all(&pack_src).unwrap();
        fs::write(pack_src.join("idle.png"), b"\x89PNG\r\n\x1a\n").unwrap();
        fs::write(pack_src.join("sleepy.png"), b"\x89PNG\r\n\x1a\n").unwrap();
        fs::write(pack_src.join("celebrate.gif"), b"GIF89a").unwrap();

        let info = import_live2d_model(&pack_src, &data_dir).unwrap();
        assert_eq!(info.cubism_version, "custom_pack");
        let loaded = load_custom_pet_pack(&info, false).unwrap();
        assert_eq!(loaded.states.idle, "idle.png");
        assert_eq!(loaded.states.sleepy.as_deref(), Some("sleepy.png"));
        assert_eq!(loaded.states.celebrate.as_deref(), Some("celebrate.gif"));

        let _ = fs::remove_dir_all(&tmp);
    }
}
