use tauri::{AppHandle, Manager};

/// Spawns / shows the fullscreen transparent desktop overlay window over the shared display.
/// Defaults to click-through (`set_ignore_cursor_events(true)`) so the presenter can continue
/// interacting with their desktop apps while seeing the remote user's pen drawings.
#[tauri::command]
pub fn show_annotation_overlay(app: AppHandle, click_through: bool) -> Result<(), String> {
    if let Some(overlay) = app.get_webview_window("annotation-overlay") {
        let _ = overlay.set_always_on_top(true);
        let _ = overlay.set_ignore_cursor_events(click_through);
        overlay.show().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Hides the transparent desktop annotation overlay when screen sharing stops.
#[tauri::command]
pub fn hide_annotation_overlay(app: AppHandle) -> Result<(), String> {
    if let Some(overlay) = app.get_webview_window("annotation-overlay") {
        overlay.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Toggles whether mouse/pen events pass through the transparent overlay window to the desktop below
/// (`ignore_cursor = true`) or are captured by the overlay canvas for local drawing (`ignore_cursor = false`).
#[tauri::command]
pub fn set_overlay_click_through(app: AppHandle, ignore_cursor: bool) -> Result<(), String> {
    if let Some(overlay) = app.get_webview_window("annotation-overlay") {
        overlay
            .set_ignore_cursor_events(ignore_cursor)
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}
