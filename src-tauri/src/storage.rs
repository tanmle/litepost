use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceData {
    #[serde(default)]
    pub active_project_id: String,
    #[serde(default)]
    pub projects: Vec<serde_json::Value>,
    #[serde(default)]
    pub history: Vec<serde_json::Value>,
    #[serde(default)]
    pub saved: Vec<serde_json::Value>,
}

fn workspace_file_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Cannot resolve app data directory: {}", e))?;
    if !dir.exists() {
        fs::create_dir_all(&dir)
            .map_err(|e| format!("Failed to create app data directory: {}", e))?;
    }
    Ok(dir.join("workspace.json"))
}

#[tauri::command]
pub fn load_workspace_data(app: AppHandle) -> Result<WorkspaceData, String> {
    let path = workspace_file_path(&app)?;
    if !path.exists() {
        return Ok(WorkspaceData::default());
    }
    let raw = fs::read_to_string(&path)
        .map_err(|e| format!("Failed to read workspace file: {}", e))?;
    serde_json::from_str(&raw).map_err(|e| format!("Failed to parse workspace file: {}", e))
}

#[tauri::command]
pub fn save_workspace_data(app: AppHandle, data: WorkspaceData) -> Result<(), String> {
    let path = workspace_file_path(&app)?;
    let serialized = serde_json::to_string_pretty(&data)
        .map_err(|e| format!("Failed to serialize workspace data: {}", e))?;
    fs::write(&path, serialized).map_err(|e| format!("Failed to write workspace file: {}", e))
}

#[tauri::command]
pub fn save_response_file(
    app: AppHandle,
    filename: String,
    content: String,
) -> Result<String, String> {
    let safe_name = filename
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect::<String>();
    let dir = app
        .path()
        .download_dir()
        .or_else(|_| app.path().document_dir())
        .or_else(|_| app.path().app_data_dir())
        .map_err(|e| format!("Cannot resolve target directory: {}", e))?;
    if !dir.exists() {
        fs::create_dir_all(&dir)
            .map_err(|e| format!("Failed to create target directory: {}", e))?;
    }
    let path = dir.join(safe_name);
    fs::write(&path, content).map_err(|e| format!("Failed to write file: {}", e))?;
    Ok(path.to_string_lossy().to_string())
}
