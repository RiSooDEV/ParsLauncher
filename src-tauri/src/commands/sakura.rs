use tauri::{command, AppHandle, Emitter};

use crate::models::error::AppError;
use crate::services::sakura::{
    build_chunk_datapack, load_sakura_config, save_sakura_config, session_status, start_session,
    stop_session, SakuraConfig, SakuraSessionInfo,
};
use crate::services::directory_manager::get_pars_launcher_directory;

#[command]
pub fn sakura_get_config() -> SakuraConfig {
    load_sakura_config()
}

#[command]
pub fn sakura_set_config(config: SakuraConfig) -> Result<(), AppError> {
    save_sakura_config(&config)
}

#[command]
pub fn sakura_test_ding(app: AppHandle) {
    let _ = app.emit("sakura-ding", serde_json::json!({ "line": "test ding" }));
}

#[command]
pub fn sakura_start_session(
    app: AppHandle,
    version_id: String,
    username: String,
    pid: Option<u32>,
    server: Option<String>,
    port: Option<u16>,
) -> Result<(), AppError> {
    start_session(app, version_id, username, pid, server, port)
}

#[command]
pub fn sakura_stop_session() {
    stop_session();
}

#[command]
pub fn sakura_session_status() -> Option<SakuraSessionInfo> {
    session_status()
}

#[command]
pub fn sakura_build_chunk_datapack(x1: i32, z1: i32, x2: i32, z2: i32) -> Result<String, AppError> {
    let dest = get_pars_launcher_directory().join("methoria-chunkload.zip");
    let path = build_chunk_datapack(&[(x1, z1, x2, z2)], &dest)?;
    Ok(path.display().to_string())
}
