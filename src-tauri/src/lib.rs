mod http;
mod storage;
mod updater;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(http::CookieStore::default())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .invoke_handler(tauri::generate_handler![
            http::send_http_request,
            http::clear_project_cookies,
            storage::load_workspace_data,
            storage::save_workspace_data,
            storage::save_response_file,
            updater::get_app_version,
            updater::check_for_updates,
            updater::download_and_open_update,
            updater::open_external_url
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
