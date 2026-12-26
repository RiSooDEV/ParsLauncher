//! Persian RTL font pack — "ParsFont".
//!
//! Minecraft's built-in font renders Persian/Arabic script broken
//! (disconnected, isolated letter forms). This service ships a resource
//! pack that overrides the default font with Vazirmatn so everything
//! written in Persian inside the game (chat, MOTD, server messages)
//! renders correctly connected, RTL-shaped.
//!
//! The Vazirmatn TTF is downloaded once (cached in the launcher data
//! directory, `fonts/Vazirmatn-Regular.ttf`) and copied into the
//! instance as an unpacked resource pack folder on every launch, so it
//! also survives instance reinstalls. Vazirmatn is SIL-OFL licensed.

use std::path::{Path, PathBuf};

use log::{info, warn};

use crate::services::directory_manager::get_pars_launcher_directory;
use crate::services::game_launcher::version_to_pack_format;

pub const FONT_URL: &str = "https://methoriacraft.ir/dl/fonts/Vazirmatn-Regular.ttf";
pub const PACK_NAME: &str = "ParsFont";
const MIN_FONT_BYTES: u64 = 50_000;

fn cached_font_path() -> PathBuf {
    get_pars_launcher_directory().join("fonts").join("Vazirmatn-Regular.ttf")
}

fn font_file_ok(path: &Path) -> bool {
    match std::fs::metadata(path) {
        Ok(m) => m.len() >= MIN_FONT_BYTES,
        Err(_) => false,
    }
}

/// Download the Vazirmatn TTF into the launcher cache (skipped when the
/// cached copy is already valid). Returns the cached path on success.
pub async fn ensure_font_cached() -> Result<PathBuf, String> {
    let dest = cached_font_path();
    if font_file_ok(&dest) {
        return Ok(dest);
    }
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("font cache dir: {e}"))?;
    }
    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(10))
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|e| format!("font client: {e}"))?;
    let resp = client
        .get(FONT_URL)
        .header("User-Agent", "ParsLauncher")
        .send()
        .await
        .map_err(|e| format!("font download: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("font download HTTP {}", resp.status()));
    }
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("font body: {e}"))?;
    if bytes.len() < MIN_FONT_BYTES as usize {
        return Err("font download too small".to_string());
    }
    std::fs::write(&dest, &bytes).map_err(|e| format!("font write: {e}"))?;
    info!("Vazirmatn font cached at {}", dest.display());
    Ok(dest)
}

/// Fire-and-forget background cache task, called once at app startup so
/// the font is ready before the first game launch.
pub fn spawn_cache_task() {
    tauri::async_runtime::spawn(async move {
        if let Err(e) = ensure_font_cached().await {
            warn!("Persian font pack: font not cached yet ({e}) — will retry next launch");
        }
    });
}

const DEFAULT_FONT_JSON: &str = r#"{
  "providers": [
    { "type": "bitmap", "file": "minecraft:font/ascii.png", "height": 8, "ascent": 7 },
    { "type": "bitmap", "file": "minecraft:font/nonlatin_european.png", "height": 8, "ascent": 7 },
    { "type": "bitmap", "file": "minecraft:font/accented.png", "height": 8, "ascent": 7 },
    { "type": "ttf", "file": "minecraft:vazirmatn.ttf", "shift": [0, 1], "size_override": 11, "oversample": 4.0 }
  ]
}"#;

/// Build (or refresh) the ParsFont unpacked resource pack inside the
/// instance's resourcepacks folder and make sure options.txt enables it.
///
/// Returns `true` when the pack is present and enabled. Skips silently
/// (returns `false`) when the font has not been cached yet.
///
/// NOTE: this runs on the async launch path, so the one-time font fetch
/// happens on a dedicated OS thread (never `block_on` inside a runtime
/// worker) with a hard timeout.
pub fn build_pack_for_instance(game_dir: &Path, version_id: &str) -> bool {
    let font_src = cached_font_path();
    if !font_file_ok(&font_src) {
        match fetch_font_blocking(std::time::Duration::from_secs(25)) {
            Ok(p) => p,
            Err(e) => {
                warn!("Persian font pack skipped: {e}");
                return false;
            }
        };
    }

    let pack_dir = game_dir.join("resourcepacks").join(PACK_NAME);
    let font_dst = pack_dir.join("assets").join("minecraft").join("font").join("vazirmatn.ttf");
    let mcmeta_path = pack_dir.join("pack.mcmeta");
    let default_json_path = pack_dir.join("assets").join("minecraft").join("font").join("default.json");

    let needs_build = !font_dst.exists()
        || !default_json_path.exists()
        || !mcmeta_path.exists();

    if needs_build {
        if let Err(e) = std::fs::create_dir_all(font_dst.parent().unwrap_or(&pack_dir)) {
            warn!("ParsFont pack dir: {e}");
            return false;
        }
        if let Err(e) = std::fs::copy(&font_src, &font_dst) {
            warn!("ParsFont font copy: {e}");
            return false;
        }
        let pack_format = version_to_pack_format(version_id);
        let mcmeta = serde_json::json!({
            "pack": {
                "pack_format": pack_format,
                "supported_formats": [1, 999],
                "description": "Pars Client — فونت فارسی (Vazirmatn)"
            }
        });
        if let Err(e) = std::fs::write(&mcmeta_path, mcmeta.to_string()) {
            warn!("ParsFont mcmeta: {e}");
            return false;
        }
        if let Err(e) = std::fs::write(&default_json_path, DEFAULT_FONT_JSON) {
            warn!("ParsFont default.json: {e}");
            return false;
        }
        info!("ParsFont resource pack written to {}", pack_dir.display());
    }

    ensure_enabled_in_options(game_dir)
}

/// Run [`ensure_font_cached`] on a plain OS thread with a timeout so the
/// async launch path never gets blocked on the runtime.
fn fetch_font_blocking(timeout: std::time::Duration) -> Result<PathBuf, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let res = tauri::async_runtime::block_on(ensure_font_cached());
        let _ = tx.send(res);
    });
    match rx.recv_timeout(timeout) {
        Ok(res) => res,
        Err(_) => Err("font fetch timed out".to_string()),
    }
}

/// Patch `options.txt` so `file/ParsFont` is part of the resourcePacks
/// list (without touching any other entry the player configured).
fn ensure_enabled_in_options(game_dir: &Path) -> bool {
    let options_path = game_dir.join("options.txt");
    let list_entry = format!("\"file/{PACK_NAME}\"");
    let write_lines = |lines: Vec<String>| -> bool {
        std::fs::write(&options_path, lines.join("\n") + "\n").is_ok()
    };

    if !options_path.exists() {
        return write_lines(vec![format!("resourcePacks:[{list_entry},\"vanilla\"]")]);
    }
    let Ok(content) = std::fs::read_to_string(&options_path) else {
        return false;
    };
    let mut found = false;
    let mut patched = false;
    let mut new_lines: Vec<String> = Vec::new();
    for line in content.lines() {
        if line.starts_with("resourcePacks:") {
            found = true;
            if line.contains(&list_entry) {
                new_lines.push(line.to_string());
            } else if let Some(pos) = line.find('[') {
                let (prefix, rest) = line.split_at(pos + 1);
                new_lines.push(format!("{prefix}{list_entry},{rest}"));
                patched = true;
            } else {
                new_lines.push(line.to_string());
            }
        } else {
            new_lines.push(line.to_string());
        }
    }
    if !found {
        new_lines.push(format!("resourcePacks:[{list_entry},\"vanilla\"]"));
    }
    if !patched && found {
        // already enabled
        return true;
    }
    write_lines(new_lines)
}
