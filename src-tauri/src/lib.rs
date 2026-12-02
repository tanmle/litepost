mod http;
mod storage;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(http::CookieStore::default())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            http::send_http_request,
            http::clear_project_cookies,
            storage::load_workspace_data,
            storage::save_workspace_data,
            storage::save_response_file
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
