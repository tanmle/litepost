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

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct StorageConfig {
    custom_dir: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceLocationInfo {
    pub current_path: String,
    pub custom_dir: Option<String>,
    pub default_dir: String,
}

fn default_app_data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Cannot resolve app data directory: {}", e))?;
    if !dir.exists() {
        fs::create_dir_all(&dir)
            .map_err(|e| format!("Failed to create app data directory: {}", e))?;
    }
    Ok(dir)
}

fn storage_config_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(default_app_data_dir(app)?.join("storage-config.json"))
}

fn read_storage_config(app: &AppHandle) -> StorageConfig {
    let Ok(cfg_path) = storage_config_path(app) else {
        return StorageConfig::default();
    };
    if !cfg_path.exists() {
        return StorageConfig::default();
    }
    fs::read_to_string(&cfg_path)
        .ok()
        .and_then(|raw| serde_json::from_str::<StorageConfig>(&raw).ok())
        .unwrap_or_default()
}

fn workspace_file_path(app: &AppHandle) -> Result<PathBuf, String> {
    let cfg = read_storage_config(app);
    let dir = if let Some(custom) = cfg.custom_dir.filter(|s| !s.trim().is_empty()) {
        let p = PathBuf::from(custom.trim());
        if !p.exists() {
            fs::create_dir_all(&p)
                .map_err(|e| format!("Failed to create custom workspace directory: {}", e))?;
        }
        p
    } else {
        default_app_data_dir(app)?
    };
    Ok(dir.join("workspace.json"))
}

#[tauri::command]
pub fn get_workspace_location(app: AppHandle) -> Result<WorkspaceLocationInfo, String> {
    let default_dir = default_app_data_dir(&app)?.to_string_lossy().to_string();
    let cfg = read_storage_config(&app);
    let current_path = workspace_file_path(&app)?.to_string_lossy().to_string();
    Ok(WorkspaceLocationInfo {
        current_path,
        custom_dir: cfg.custom_dir,
        default_dir,
    })
}

#[tauri::command]
pub fn set_workspace_dir(app: AppHandle, custom_dir: Option<String>) -> Result<WorkspaceLocationInfo, String> {
    let clean = custom_dir.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    if let Some(ref d) = clean {
        let p = PathBuf::from(d);
        if !p.exists() {
            fs::create_dir_all(&p)
                .map_err(|e| format!("Failed to create directory {}: {}", d, e))?;
        }
    }
    let cfg = StorageConfig { custom_dir: clean };
    let cfg_path = storage_config_path(&app)?;
    let serialized = serde_json::to_string_pretty(&cfg)
        .map_err(|e| format!("Failed to serialize storage config: {}", e))?;
    fs::write(&cfg_path, serialized)
        .map_err(|e| format!("Failed to write storage config: {}", e))?;
    get_workspace_location(app)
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
