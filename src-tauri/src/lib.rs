pub const APP_SERVICE_NAME: &str = "exile-companion";
pub const APP_DISPLAY_NAME: &str = "Exile Companion";

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_clipboard_manager::init())
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::{APP_DISPLAY_NAME, APP_SERVICE_NAME};

    #[test]
    fn app_identity_constants_match_spec() {
        assert_eq!(APP_SERVICE_NAME, "exile-companion");
        assert_eq!(APP_DISPLAY_NAME, "Exile Companion");
    }
}
