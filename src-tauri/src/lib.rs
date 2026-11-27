pub mod signaling_server;
pub mod window_manager;

use signaling_server::JoinGuardState;
use std::sync::{Arc, Mutex};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let guard_state = Arc::new(Mutex::new(JoinGuardState::default()));

    tauri::Builder::default()
        .manage(guard_state)
        .invoke_handler(tauri::generate_handler![
            signaling_server::get_local_network_info,
            signaling_server::set_join_screen_active,
            window_manager::show_annotation_overlay,
            window_manager::hide_annotation_overlay,
            window_manager::set_overlay_click_through
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
