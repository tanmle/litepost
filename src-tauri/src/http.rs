use reqwest::{
    header::{HeaderMap, HeaderName, HeaderValue, CONTENT_TYPE, COOKIE, SET_COOKIE},
    Client, Method,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::str::FromStr;
use std::sync::Mutex;
use std::time::{Duration, Instant};

#[derive(Default)]
pub struct CookieStore(pub Mutex<HashMap<String, HashMap<String, String>>>);

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KeyValue {
    pub key: String,
    pub value: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AuthConfig {
    None,
    Bearer { token: String },
    Basic { username: String, password: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MultipartField {
    pub key: String,
    pub value: String,
    pub field_type: String,
    pub file_name: Option<String>,
    pub file_bytes: Option<Vec<u8>>,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum BodyConfig {
    None,
    Json { content: String },
    Raw { content: String, content_type: String },
    Urlencoded { fields: Vec<KeyValue> },
    Multipart { fields: Vec<MultipartField> },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HttpRequestPayload {
    pub method: String,
    pub url: String,
    pub params: Vec<KeyValue>,
    pub headers: Vec<KeyValue>,
    pub auth: AuthConfig,
    pub body: BodyConfig,
    pub timeout_ms: Option<u64>,
    pub project_id: Option<String>,
    pub use_cookies: Option<bool>,
    pub ignore_ssl: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HttpResponsePayload {
    pub status: u16,
    pub status_text: String,
    pub duration_ms: u128,
    pub size_bytes: usize,
    pub headers: Vec<KeyValue>,
    pub body: String,
    pub is_json: bool,
}

fn normalize_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("URL cannot be empty".to_string());
    }
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        Ok(trimmed.to_string())
    } else {
        Ok(format!("http://{}", trimmed))
    }
}

fn build_headers(rows: &[KeyValue]) -> Result<HeaderMap, String> {
    let mut map = HeaderMap::new();
    for row in rows.iter().filter(|r| r.enabled && !r.key.trim().is_empty()) {
        let name = HeaderName::from_str(row.key.trim())
            .map_err(|e| format!("Invalid header name '{}': {}", row.key, e))?;
        let val = HeaderValue::from_str(row.value.trim())
            .map_err(|e| format!("Invalid header value for '{}': {}", row.key, e))?;
        map.insert(name, val);
    }
    Ok(map)
}

#[tauri::command]
pub fn clear_project_cookies(
    cookie_store: tauri::State<'_, CookieStore>,
    project_id: String,
) -> Result<(), String> {
    if let Ok(mut store) = cookie_store.0.lock() {
        store.remove(&project_id);
    }
    Ok(())
}

#[tauri::command]
pub async fn send_http_request(
    cookie_store: tauri::State<'_, CookieStore>,
    payload: HttpRequestPayload,
) -> Result<HttpResponsePayload, String> {
    let url = normalize_url(&payload.url)?;
    let method = Method::from_str(&payload.method.trim().to_uppercase())
        .map_err(|_| format!("Unsupported HTTP method: {}", payload.method))?;

    let timeout = Duration::from_millis(payload.timeout_ms.unwrap_or(30_000).max(500));
    let client = Client::builder()
        .timeout(timeout)
        .danger_accept_invalid_certs(payload.ignore_ssl.unwrap_or(false))
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {}", e))?;

    let mut headers = build_headers(&payload.headers)?;
    let use_cookies = payload.use_cookies.unwrap_or(false);
    if use_cookies {
        if let Some(proj_id) = &payload.project_id {
            if !headers.contains_key(COOKIE) {
                if let Ok(store) = cookie_store.0.lock() {
                    if let Some(jar) = store.get(proj_id) {
                        if !jar.is_empty() {
                            let cookie_str: Vec<String> =
                                jar.iter().map(|(k, v)| format!("{}={}", k, v)).collect();
                            if let Ok(val) = HeaderValue::from_str(&cookie_str.join("; ")) {
                                headers.insert(COOKIE, val);
                            }
                        }
                    }
                }
            }
        }
    }
    let query_pairs: Vec<(String, String)> = payload
        .params
        .iter()
        .filter(|p| p.enabled && !p.key.trim().is_empty())
        .map(|p| (p.key.trim().to_string(), p.value.clone()))
        .collect();

    let mut req = client.request(method.clone(), &url);
    if !query_pairs.is_empty() {
        req = req.query(&query_pairs);
    }

    match &payload.auth {
        AuthConfig::None => {}
        AuthConfig::Bearer { token } if !token.trim().is_empty() => {
            req = req.bearer_auth(token.trim());
        }
        AuthConfig::Basic { username, password } if !username.is_empty() => {
            req = req.basic_auth(username, Some(password));
        }
        _ => {}
    }

    if method != Method::GET && method != Method::HEAD {
        match &payload.body {
            BodyConfig::None => {}
            BodyConfig::Json { content } => {
                if !headers.contains_key(CONTENT_TYPE) {
                    headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
                }
                req = req.body(content.clone());
            }
            BodyConfig::Raw {
                content,
                content_type,
            } => {
                if !headers.contains_key(CONTENT_TYPE) && !content_type.trim().is_empty() {
                    if let Ok(val) = HeaderValue::from_str(content_type.trim()) {
                        headers.insert(CONTENT_TYPE, val);
                    }
                }
                req = req.body(content.clone());
            }
            BodyConfig::Urlencoded { fields } => {
                let form_pairs: Vec<(String, String)> = fields
                    .iter()
                    .filter(|f| f.enabled && !f.key.trim().is_empty())
                    .map(|f| (f.key.trim().to_string(), f.value.clone()))
                    .collect();
                req = req.form(&form_pairs);
            }
            BodyConfig::Multipart { fields } => {
                headers.remove(CONTENT_TYPE);
                let mut form = reqwest::multipart::Form::new();
                for f in fields.iter().filter(|f| f.enabled && !f.key.trim().is_empty()) {
                    let key = f.key.trim().to_string();
                    if f.field_type == "file" {
                        if let Some(bytes) = &f.file_bytes {
                            let mut part = reqwest::multipart::Part::bytes(bytes.clone());
                            if let Some(fname) = &f.file_name {
                                part = part.file_name(fname.clone());
                            }
                            form = form.part(key, part);
                        }
                    } else {
                        form = form.text(key, f.value.clone());
                    }
                }
                req = req.multipart(form);
            }
        }
    }

    req = req.headers(headers);

    let start = Instant::now();
    let res = req.send().await.map_err(|e| {
        if e.is_timeout() {
            format!("Request timed out after {} ms", timeout.as_millis())
        } else if e.is_connect() {
            format!("Connection failed: {}", e)
        } else {
            format!("Request error: {}", e)
        }
    })?;

    let status = res.status();
    let status_code = status.as_u16();
    let status_text = status.canonical_reason().unwrap_or("").to_string();

    let mut res_headers = Vec::new();
    let mut content_type_is_json = false;
    for (name, value) in res.headers().iter() {
        let val_str = value.to_str().unwrap_or("<binary>").to_string();
        if name == CONTENT_TYPE && val_str.to_lowercase().contains("json") {
            content_type_is_json = true;
        }
        if use_cookies && name == SET_COOKIE {
            if let Some(proj_id) = &payload.project_id {
                let first_pair = val_str.split(';').next().unwrap_or("").trim();
                if let Some((ck, cv)) = first_pair.split_once('=') {
                    let ck_trim = ck.trim().to_string();
                    if !ck_trim.is_empty() {
                        if let Ok(mut store) = cookie_store.0.lock() {
                            store
                                .entry(proj_id.clone())
                                .or_default()
                                .insert(ck_trim, cv.trim().to_string());
                        }
                    }
                }
            }
        }
        res_headers.push(KeyValue {
            key: name.to_string(),
            value: val_str,
            enabled: true,
        });
    }

    let bytes = res
        .bytes()
        .await
        .map_err(|e| format!("Failed to read response body: {}", e))?;
    let duration_ms = start.elapsed().as_millis();
    let size_bytes = bytes.len();
    let body = String::from_utf8_lossy(&bytes).to_string();

    let is_json = content_type_is_json || serde_json::from_str::<serde_json::Value>(&body).is_ok();

    Ok(HttpResponsePayload {
        status: status_code,
        status_text,
        duration_ms,
        size_bytes,
        headers: res_headers,
        body,
        is_json,
    })
}
