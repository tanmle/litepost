use keyring::Entry;

const KEYCHAIN_SERVICE: &str = "com.tanml.litepost";

#[tauri::command]
pub fn save_secret(account: String, secret: String) -> Result<(), String> {
    if account.trim().is_empty() {
        return Err("Secret account key cannot be empty.".to_string());
    }
    let entry = Entry::new(KEYCHAIN_SERVICE, account.trim())
        .map_err(|e| format!("Keychain entry error: {}", e))?;
    entry
        .set_password(&secret)
        .map_err(|e| format!("Failed to save secret to OS Keychain: {}", e))
}

#[tauri::command]
pub fn get_secret(account: String) -> Result<Option<String>, String> {
    if account.trim().is_empty() {
        return Ok(None);
    }
    let entry = Entry::new(KEYCHAIN_SERVICE, account.trim())
        .map_err(|e| format!("Keychain entry error: {}", e))?;
    match entry.get_password() {
        Ok(pw) => Ok(Some(pw)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(format!("Failed to read secret from OS Keychain: {}", e)),
    }
}

#[tauri::command]
pub fn delete_secret(account: String) -> Result<(), String> {
    if account.trim().is_empty() {
        return Ok(());
    }
    let entry = Entry::new(KEYCHAIN_SERVICE, account.trim())
        .map_err(|e| format!("Keychain entry error: {}", e))?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("Failed to delete secret from OS Keychain: {}", e)),
    }
}
