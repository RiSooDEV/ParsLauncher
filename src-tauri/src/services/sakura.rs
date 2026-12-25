use std::fs;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex as StdMutex};
use std::time::{Duration, Instant};

use log::info;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use crate::models::error::AppError;
use crate::services::directory_manager::{
    get_instance_directory, get_pars_launcher_directory,
};
use crate::services::game_launcher::{launch_game, DirectConnectTarget};
use crate::GLOBAL_CACHE;

/// Default MethoriaCraft server used for the Sakura auto-reconnect session.
pub const SAKURA_DEFAULT_SERVER: &str = "Play.MethoriaCraft.ir";
pub const SAKURA_DEFAULT_PORT: u16 = 25565;

/* ── Sakura config ──────────────────────────────────────────────────── */

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SakuraConfig {
    pub ding_enabled: bool,
    pub ding_cooldown_secs: f64,
    pub reconnect_enabled: bool,
    pub reconnect_delay_secs: u64,
    pub reconnect_max_tries: u32,
}

impl Default for SakuraConfig {
    fn default() -> Self {
        Self {
            ding_enabled: true,
            ding_cooldown_secs: 2.5,
            reconnect_enabled: true,
            reconnect_delay_secs: 10,
            reconnect_max_tries: 5,
        }
    }
}

pub fn sakura_config_path() -> PathBuf {
    get_pars_launcher_directory().join("sakura.json")
}

pub fn load_sakura_config() -> SakuraConfig {
    let path = sakura_config_path();
    match fs::read(&path) {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_default(),
        Err(_) => SakuraConfig::default(),
    }
}

pub fn save_sakura_config(config: &SakuraConfig) -> Result<(), AppError> {
    let path = sakura_config_path();
    let json = serde_json::to_vec_pretty(config)
        .map_err(|e| AppError::UnknownError(format!("sakura config serialize: {e}")))?;
    fs::write(&path, json)
        .map_err(|e| AppError::UnknownError(format!("sakura config write failed: {e}")))?;
    Ok(())
}

/* ── Session watcher (mention ding + auto reconnect) ────────────────── */

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SakuraSessionInfo {
    pub version_id: String,
    pub username: String,
    pub server: Option<String>,
    pub port: Option<u16>,
    pub state: String,
    pub attempt: u32,
    pub last_line: Option<String>,
}

struct SessionHandle {
    stop: Arc<AtomicBool>,
}

static SESSION: LazyLock<StdMutex<Option<SessionHandle>>> =
    LazyLock::new(|| StdMutex::new(None));
static STATUS: LazyLock<StdMutex<Option<SakuraSessionInfo>>> =
    LazyLock::new(|| StdMutex::new(None));

fn store_status(info: &SakuraSessionInfo) {
    if let Ok(mut guard) = STATUS.lock() {
        *guard = Some(info.clone());
    }
}

fn emit_status(app: &AppHandle, info: &SakuraSessionInfo) {
    let _ = app.emit("sakura-status", info);
}

fn update(app: &AppHandle, info: &SakuraSessionInfo) {
    store_status(info);
    emit_status(app, info);
}

pub fn start_session(
    app: AppHandle,
    version_id: String,
    username: String,
    pid: Option<u32>,
    server: Option<String>,
    port: Option<u16>,
) -> Result<(), AppError> {
    stop_session();
    let stop = Arc::new(AtomicBool::new(false));
    {
        let mut guard = SESSION
            .lock()
            .map_err(|_| AppError::UnknownError("sakura session lock poisoned".to_string()))?;
        *guard = Some(SessionHandle { stop: stop.clone() });
    }
    let info = SakuraSessionInfo {
        version_id,
        username,
        server,
        port,
        state: "watching".to_string(),
        attempt: 0,
        last_line: None,
    };
    info!("sakura session starting for {}", info.version_id);
    std::thread::spawn(move || run_session(app, info, pid, stop));
    Ok(())
}

pub fn stop_session() {
    if let Ok(mut guard) = SESSION.lock() {
        if let Some(handle) = guard.take() {
            handle.stop.store(true, Ordering::SeqCst);
        }
    }
}

pub fn session_status() -> Option<SakuraSessionInfo> {
    STATUS.lock().ok().and_then(|g| g.clone())
}

fn run_session(
    app: AppHandle,
    mut info: SakuraSessionInfo,
    mut pid: Option<u32>,
    stop: Arc<AtomicBool>,
) {
    update(&app, &info);
    let cfg = load_sakura_config();
    let log_path = match get_instance_directory(&info.version_id) {
        Ok(dir) => dir.join("logs").join("latest.log"),
        Err(_) => {
            info.state = "no-instance".to_string();
            update(&app, &info);
            return;
        }
    };
    info!("sakura session watching {}", log_path.display());

    let mut pos: u64 = fs::metadata(&log_path).map(|m| m.len()).unwrap_or(0);
    let mut last_ding = Instant::now() - Duration::from_secs(60);
    let mut alive_counter: u32 = 0;

    loop {
        if stop.load(Ordering::SeqCst) {
            info.state = "stopped".to_string();
            update(&app, &info);
            break;
        }

        // ── tail the game log ──
        if let Ok(mut file) = fs::File::open(&log_path) {
            let len = file.metadata().map(|m| m.len()).unwrap_or(pos);
            if len < pos {
                pos = 0; // log rotated/truncated by a fresh launch
            }
            if len > pos {
                let _ = file.seek(SeekFrom::Start(pos));
                let mut reader = BufReader::new(file.take(len - pos));
                let mut line = String::new();
                loop {
                    line.clear();
                    match reader.read_line(&mut line) {
                        Ok(0) | Err(_) => break,
                        Ok(_) => {
                            pos += line.len() as u64;
                            let content = line.trim_end().to_string();
                            if content.is_empty() || content.contains("Issued client command")
                            {
                                continue;
                            }
                            info.last_line = Some(content.chars().take(160).collect());
                            if cfg.ding_enabled
                                && mention_hit(&content, &info.username)
                                && last_ding.elapsed()
                                    >= Duration::from_secs_f64(cfg.ding_cooldown_secs.max(1.0))
                            {
                                last_ding = Instant::now();
                                let _ = app.emit("sakura-ding", serde_json::json!({
                                    "line": content.chars().take(120).collect::<String>()
                                }));
                            }
                            if cfg.reconnect_enabled
                                && info.server.is_some()
                                && is_disconnect(&content)
                            {
                                info!("sakura: disconnect seen, reconnecting: {content}");
                                if let Some(p) = pid {
                                    kill_pid(p);
                                }
                                match try_reconnect(&app, &mut info, &cfg, &stop) {
                                    Some(new_pid) => {
                                        // relaunched: watch the new process + fresh log
                                        pid = Some(new_pid);
                                        pos = 0;
                                    }
                                    None => {
                                        info.state = "gave-up".to_string();
                                        update(&app, &info);
                                        return;
                                    }
                                }
                            }
                        }
                    }
                }
                update(&app, &info);
            }
        }

        // ── process liveness probe (every ~3s) ──
        alive_counter = alive_counter.wrapping_add(1);
        if alive_counter % 5 == 0 {
            if let Some(p) = pid {
                if !pid_alive(p) {
                    info!("sakura: game process {} is gone", p);
                    info.state = "closed".to_string();
                    update(&app, &info);
                    break;
                }
            }
        }

        std::thread::sleep(Duration::from_millis(600));
    }
}

fn try_reconnect(
    app: &AppHandle,
    info: &mut SakuraSessionInfo,
    cfg: &SakuraConfig,
    stop: &Arc<AtomicBool>,
) -> Option<u32> {
    let server = info.server.clone().unwrap_or_default();
    let port = info.port.unwrap_or(25565);
    let max = cfg.reconnect_max_tries.max(1);
    let mut attempt = 0;
    while attempt < max && !stop.load(Ordering::SeqCst) {
        attempt += 1;
        info.attempt = attempt;
        info.state = format!("reconnect-wait-{attempt}");
        update(app, info);
        let delay = cfg.reconnect_delay_secs.max(2);
        for _ in 0..delay {
            if stop.load(Ordering::SeqCst) {
                return None;
            }
            std::thread::sleep(Duration::from_secs(1));
        }
        if !server_online(&server, port) {
            continue;
        }
        info.state = format!("relaunch-{attempt}");
        update(app, info);
        let result = tauri::async_runtime::block_on(async {
            let versions = {
                let g = GLOBAL_CACHE.lock().await;
                g.versions.clone()
            };
            launch_game(
                app.clone(),
                info.version_id.clone(),
                &versions,
                Some(DirectConnectTarget {
                    server: server.clone(),
                    port: Some(port),
                }),
            )
            .await
        });
        match result {
            Ok(lr) => {
                info!("sakura: relaunched pid {}", lr.pid);
                info.state = "watching".to_string();
                info.attempt = 0;
                update(app, info);
                return Some(lr.pid);
            }
            Err(e) => {
                info!("sakura: relaunch failed: {e:?}");
                info.state = format!("relaunch-failed-{attempt}");
                update(app, info);
            }
        }
    }
    None
}

/* ── helpers ────────────────────────────────────────────────────────── */

fn mention_hit(line: &str, username: &str) -> bool {
    if line.contains("joined the game") || line.contains("left the game") {
        return false;
    }
    let lower = line.to_lowercase();
    let user = username.to_lowercase();
    if user.is_empty() {
        return false;
    }
    let mut start = 0;
    while let Some(idx) = lower[start..].find(&user) {
        let at = start + idx;
        let end = at + user.len();
        let before_ok = match lower[..at].chars().next_back() {
            None => true,
            Some(c) => !(c.is_alphanumeric() || c == '_'),
        };
        let after_ok = match lower[end..].chars().next() {
            None => true,
            Some(c) => !(c.is_alphanumeric() || c == '_'),
        };
        if before_ok && after_ok {
            return true;
        }
        start = end;
    }
    false
}

fn is_disconnect(line: &str) -> bool {
    let lower = line.to_lowercase();
    [
        "disconnected",
        "connection lost",
        "failed to connect",
        "timed out",
        "kicked",
        "internal exception",
        "end of stream",
    ]
    .iter()
    .any(|p| lower.contains(p))
}

fn server_online(host: &str, port: u16) -> bool {
    use std::net::ToSocketAddrs;
    if host.is_empty() {
        return false;
    }
    match (host, port).to_socket_addrs() {
        Ok(addrs) => {
            for addr in addrs {
                if TcpStream::connect_timeout(&addr, Duration::from_secs(4)).is_ok() {
                    return true;
                }
            }
            false
        }
        Err(_) => false,
    }
}

#[cfg(target_os = "windows")]
fn pid_alive(pid: u32) -> bool {
    let out = Command::new("tasklist")
        .args(["/FI", &format!("PID eq {pid}"), "/NH"])
        .output();
    match out {
        Ok(o) => String::from_utf8_lossy(&o.stdout).contains(&pid.to_string()),
        Err(_) => true,
    }
}

#[cfg(not(target_os = "windows"))]
fn pid_alive(pid: u32) -> bool {
    Path::new(&format!("/proc/{pid}")).exists()
}

#[cfg(target_os = "windows")]
fn kill_pid(pid: u32) {
    let _ = Command::new("taskkill")
        .args(["/PID", &pid.to_string(), "/F"])
        .output();
}

#[cfg(not(target_os = "windows"))]
fn kill_pid(pid: u32) {
    let _ = Command::new("kill")
        .arg("-9")
        .arg(pid.to_string())
        .output();
}

/* ── Chunk Load datapack (forceload) ────────────────────────────────── */

pub fn build_chunk_datapack(
    regions: &[(i32, i32, i32, i32)],
    dest: &Path,
) -> Result<PathBuf, AppError> {
    let mut seen: Vec<(i32, i32)> = Vec::new();
    let mut lines: Vec<String> = Vec::new();
    lines.push("gamerule spawnChunkRadius 10".to_string());
    for (x1, z1, x2, z2) in regions {
        let (ax, bx) = if x1 <= x2 { (*x1, *x2) } else { (*x2, *x1) };
        let (az, bz) = if z1 <= z2 { (*z1, *z2) } else { (*z2, *z1) };
        let cx1 = ax >> 4;
        let cx2 = bx >> 4;
        let cz1 = az >> 4;
        let cz2 = bz >> 4;
        for cx in cx1..=cx2 {
            for cz in cz1..=cz2 {
                if !seen.contains(&(cx, cz)) {
                    seen.push((cx, cz));
                    lines.push(format!("forceload add {} {}", cx * 16, cz * 16));
                }
            }
        }
    }
    if seen.len() > 2000 {
        return Err(AppError::UnknownError(
            "region too big — max ~2000 chunks per datapack".to_string(),
        ));
    }

    let mcmeta = serde_json::json!({
        "pack": {
            "pack_format": 61,
            "supported_formats": [1, 999],
            "description": "MethoriaCraft Chunk Load (Pars Launcher)"
        }
    });
    let load_tag = serde_json::json!({ "values": ["methoria:chunkload"] });

    if let Some(parent) = dest.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let file = fs::File::create(dest)
        .map_err(|e| AppError::UnknownError(format!("datapack create failed: {e}")))?;
    let mut zw = zip::ZipWriter::new(file);
    let opts: zip::write::SimpleFileOptions = zip::write::SimpleFileOptions::default();

    zw.start_file("pack.mcmeta", opts.clone())
        .map_err(|e| AppError::UnknownError(format!("zip pack.mcmeta: {e}")))?;
    zw.write_all(mcmeta.to_string().as_bytes())
        .map_err(|e| AppError::UnknownError(format!("zip write: {e}")))?;

    zw.start_file("data/methoria/function/chunkload.mcfunction", opts.clone())
        .map_err(|e| AppError::UnknownError(format!("zip mcfunction: {e}")))?;
    zw.write_all(lines.join("\n").as_bytes())
        .map_err(|e| AppError::UnknownError(format!("zip write: {e}")))?;

    zw.start_file("data/minecraft/tags/function/load.json", opts)
        .map_err(|e| AppError::UnknownError(format!("zip load.json: {e}")))?;
    zw.write_all(load_tag.to_string().as_bytes())
        .map_err(|e| AppError::UnknownError(format!("zip write: {e}")))?;

    zw.finish()
        .map_err(|e| AppError::UnknownError(format!("zip finish: {e}")))?;
    Ok(dest.to_path_buf())
}
