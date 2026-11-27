use local_ip_address::local_ip;
use serde::Serialize;
use std::sync::{Arc, Mutex};
use tauri::State;

#[derive(Default, Clone, Serialize)]
pub struct JoinGuardState {
    pub on_join_screen: bool,
    pub session_key: String,
    pub port: u16,
}

#[derive(Serialize)]
pub struct NetworkInfo {
    pub primary_ip: String,
    pub port: u16,
    pub on_join_screen: bool,
}

/// Returns the local LAN IPv4 address and current Join Screen listener status.
#[tauri::command]
pub fn get_local_network_info(state: State<'_, Arc<Mutex<JoinGuardState>>>) -> NetworkInfo {
    let ip = local_ip()
        .map(|addr| addr.to_string())
        .unwrap_or_else(|_| "127.0.0.1".to_string());
    let guard = state.lock().unwrap();
    NetworkInfo {
        primary_ip: ip,
        port: if guard.port == 0 { 5173 } else { guard.port },
        on_join_screen: guard.on_join_screen,
    }
}

/// Strict Join Screen Guard: activates or deactivates incoming P2P handshake acceptance.
/// If the user leaves the Join Screen (`active == false`), incoming connections are refused.
#[tauri::command]
pub fn set_join_screen_active(
    state: State<'_, Arc<Mutex<JoinGuardState>>>,
    active: bool,
    session_key: String,
) -> Result<JoinGuardState, String> {
    let mut guard = state.lock().map_err(|e| e.to_string())?;
    guard.on_join_screen = active;
    guard.session_key = session_key;
    Ok(guard.clone())
}
