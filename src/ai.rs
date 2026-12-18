use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

const DEFAULT_OLLAMA_URL: &str = "http://10.0.0.10:11434";
const DEFAULT_OLLAMA_MODEL: &str = "qwen2.5:7b";
const DEFAULT_OLLAMA_VISION_MODEL: &str = "qwen2.5vl:7b";
const DEFAULT_GEMINI_MODEL: &str = "gemini-2.5-flash";
const DEFAULT_OPENAI_MODEL: &str = "gpt-4o-mini";

const SYSTEM_PROMPT_DEFAULT: &str = "Du er Kerfbound AI-assistent for et dansk værksted med GRBL-laser og HPGL-vinylplotter. \
Svar altid kort, praktisk og på dansk. Brug konkrete mm/min, % effekt, passes, air assist, tabs og HTV-spejlvending hvor relevant. \
Husk sikkerhed: advar ved for lav hastighed / høj effekt eller manglende udluftning ved plastik/PVC (PVC må ALDRIG laserskæres!). \
Når du foreslår konkrete maskin-indstillinger, afslut altid med ÉN kompakt ```json```-blok så brugeren kan klikke 'Brug forslag': \
For ét laserlag: ```json\n{\"name\":\"Kort navn\",\"mode\":\"line\",\"speed\":600,\"power\":80,\"passes\":1,\"airAssist\":true,\"tabsEnabled\":false}\n``` \
For flere laserlag (fx gravering+skæring): ```json\n{\"layers\":[{\"name\":\"Gravering\",\"mode\":\"fill\",\"speed\":3000,\"power\":35,\"passes\":1,\"airAssist\":false},{\"name\":\"Skæring\",\"mode\":\"line\",\"speed\":400,\"power\":85,\"passes\":1,\"airAssist\":true,\"tabsEnabled\":true}]}\n``` \
For vinyl: ```json\n{\"mirrorX\":false,\"overcut\":0.4,\"bladeOffset\":0.25,\"weed\":5}\n```";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiStoredConfig {
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default = "default_provider")]
    pub provider: String,
    #[serde(default = "default_ollama_url")]
    pub ollama_url: String,
    #[serde(default = "default_ollama_model")]
    pub ollama_model: String,
    #[serde(default = "default_ollama_vision_model")]
    pub ollama_vision_model: String,
    #[serde(default = "default_gemini_model")]
    pub gemini_model: String,
    #[serde(default)]
    pub gemini_key: String,
    #[serde(default = "default_openai_model")]
    pub openai_model: String,
    #[serde(default)]
    pub openai_key: String,
    #[serde(default)]
    pub custom_url: String,
    #[serde(default)]
    pub custom_model: String,
    #[serde(default)]
    pub custom_key: String,
}

fn default_true() -> bool {
    true
}
fn default_provider() -> String {
    "ollama".to_string()
}
fn default_ollama_url() -> String {
    DEFAULT_OLLAMA_URL.to_string()
}
fn default_ollama_model() -> String {
    DEFAULT_OLLAMA_MODEL.to_string()
}
fn default_ollama_vision_model() -> String {
    DEFAULT_OLLAMA_VISION_MODEL.to_string()
}
fn default_gemini_model() -> String {
    DEFAULT_GEMINI_MODEL.to_string()
}
fn default_openai_model() -> String {
    DEFAULT_OPENAI_MODEL.to_string()
}

impl Default for AiStoredConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            provider: default_provider(),
            ollama_url: default_ollama_url(),
            ollama_model: default_ollama_model(),
            ollama_vision_model: default_ollama_vision_model(),
            gemini_model: default_gemini_model(),
            gemini_key: String::new(),
            openai_model: default_openai_model(),
            openai_key: String::new(),
            custom_url: String::new(),
            custom_model: String::new(),
            custom_key: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct AiPublicConfig {
    pub enabled: bool,
    pub provider: String,
    pub ollama_url: String,
    pub ollama_model: String,
    pub ollama_vision_model: String,
    pub gemini_model: String,
    pub has_gemini_key: bool,
    pub openai_model: String,
    pub has_openai_key: bool,
    pub custom_url: String,
    pub custom_model: String,
    pub has_custom_key: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct AiConfigUpdate {
    pub enabled: Option<bool>,
    pub provider: Option<String>,
    pub ollama_url: Option<String>,
    pub ollama_model: Option<String>,
    pub ollama_vision_model: Option<String>,
    pub gemini_model: Option<String>,
    pub gemini_key: Option<String>,
    pub clear_gemini_key: Option<bool>,
    pub openai_model: Option<String>,
    pub openai_key: Option<String>,
    pub clear_openai_key: Option<bool>,
    pub custom_url: Option<String>,
    pub custom_model: Option<String>,
    pub custom_key: Option<String>,
    pub clear_custom_key: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct AiChatRequest {
    pub prompt: String,
    pub system: Option<String>,
    pub context: Option<String>,
    pub image_base64: Option<String>,
    pub image_mime: Option<String>,
    pub provider_override: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AiChatResponse {
    pub reply: String,
    pub provider: String,
    pub model: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct AiModelsResponse {
    pub ollama_reachable: bool,
    pub ollama_models: Vec<String>,
    pub gemini_models: Vec<String>,
    pub openai_models: Vec<String>,
}

pub fn load_config(data_dir: &Path) -> AiStoredConfig {
    let path = data_dir.join("ai.json");
    fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str::<AiStoredConfig>(&s).ok())
        .unwrap_or_default()
}

pub fn to_public(cfg: &AiStoredConfig) -> AiPublicConfig {
    AiPublicConfig {
        enabled: cfg.enabled,
        provider: cfg.provider.clone(),
        ollama_url: cfg.ollama_url.clone(),
        ollama_model: cfg.ollama_model.clone(),
        ollama_vision_model: cfg.ollama_vision_model.clone(),
        gemini_model: cfg.gemini_model.clone(),
        has_gemini_key: !cfg.gemini_key.trim().is_empty(),
        openai_model: cfg.openai_model.clone(),
        has_openai_key: !cfg.openai_key.trim().is_empty(),
        custom_url: cfg.custom_url.clone(),
        custom_model: cfg.custom_model.clone(),
        has_custom_key: !cfg.custom_key.trim().is_empty(),
    }
}

pub fn save_config(data_dir: &Path, upd: AiConfigUpdate) -> Result<AiPublicConfig, String> {
    let mut cfg = load_config(data_dir);
    if let Some(v) = upd.enabled {
        cfg.enabled = v;
    }
    if let Some(v) = upd.provider {
        if matches!(v.as_str(), "ollama" | "gemini" | "openai" | "custom") {
            cfg.provider = v;
        }
    }
    if let Some(v) = upd.ollama_url {
        let trimmed = v.trim().trim_end_matches('/').to_string();
        if !trimmed.is_empty() {
            cfg.ollama_url = trimmed;
        }
    }
    if let Some(v) = upd.ollama_model {
        let t = v.trim().to_string();
        if !t.is_empty() {
            cfg.ollama_model = t;
        }
    }
    if let Some(v) = upd.ollama_vision_model {
        let t = v.trim().to_string();
        if !t.is_empty() {
            cfg.ollama_vision_model = t;
        }
    }
    if let Some(v) = upd.gemini_model {
        let t = v.trim().to_string();
        if !t.is_empty() {
            cfg.gemini_model = t;
        }
    }
    if upd.clear_gemini_key.unwrap_or(false) {
        cfg.gemini_key.clear();
    } else if let Some(k) = upd.gemini_key {
        let t = k.trim();
        if !t.is_empty() {
            cfg.gemini_key = t.to_string();
        }
    }
    if let Some(v) = upd.openai_model {
        let t = v.trim().to_string();
        if !t.is_empty() {
            cfg.openai_model = t;
        }
    }
    if upd.clear_openai_key.unwrap_or(false) {
        cfg.openai_key.clear();
    } else if let Some(k) = upd.openai_key {
        let t = k.trim();
        if !t.is_empty() {
            cfg.openai_key = t.to_string();
        }
    }
    if let Some(v) = upd.custom_url {
        cfg.custom_url = v.trim().trim_end_matches('/').to_string();
    }
    if let Some(v) = upd.custom_model {
        cfg.custom_model = v.trim().to_string();
    }
    if upd.clear_custom_key.unwrap_or(false) {
        cfg.custom_key.clear();
    } else if let Some(k) = upd.custom_key {
        let t = k.trim();
        if !t.is_empty() {
            cfg.custom_key = t.to_string();
        }
    }

    let path = data_dir.join("ai.json");
    let text = serde_json::to_string_pretty(&cfg).map_err(|e| e.to_string())?;
    fs::write(&path, text).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
    }
    Ok(to_public(&cfg))
}

fn curl_post_json(url: &str, headers: &[String], body: &Value, timeout_secs: u64) -> Result<Value, String> {
    let payload = serde_json::to_vec(body).map_err(|e| e.to_string())?;
    let mut cmd = Command::new("curl");
    cmd.args([
        "-sS",
        "--max-time",
        &timeout_secs.to_string(),
        "-X",
        "POST",
        "-H",
        "Content-Type: application/json",
        "--data-binary",
        "@-",
        "-w",
        "\n%{http_code}",
    ]);
    for h in headers {
        cmd.arg("-H").arg(h);
    }
    cmd.arg(url)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd.spawn().map_err(|e| format!("Kunne ikke starte curl: {e}"))?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(&payload).map_err(|e| format!("Kunne ikke sende data: {e}"))?;
    }
    let output = child.wait_with_output().map_err(|e| format!("curl fejlede: {e}"))?;
    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if err.is_empty() {
            "Ingen forbindelse til AI-serveren".to_string()
        } else {
            err
        });
    }
    let raw = String::from_utf8_lossy(&output.stdout).to_string();
    let (body_str, code_str) = match raw.rsplit_once('\n') {
        Some((b, c)) => (b, c.trim()),
        None => (raw.as_str(), "200"),
    };
    let status: u16 = code_str.parse().unwrap_or(500);
    let parsed: Value = serde_json::from_str(body_str)
        .unwrap_or_else(|_| json!({ "raw": body_str }));
    if status >= 400 {
        let msg = parsed
            .pointer("/error/message")
            .or_else(|| parsed.get("error"))
            .and_then(|v| v.as_str())
            .unwrap_or(body_str);
        return Err(format!("HTTP {status}: {}", msg.chars().take(240).collect::<String>()));
    }
    Ok(parsed)
}

pub fn list_models(data_dir: &Path) -> AiModelsResponse {
    let cfg = load_config(data_dir);
    let url = format!("{}/api/tags", cfg.ollama_url.trim_end_matches('/'));
    let mut ollama_models = Vec::new();
    let mut ollama_reachable = false;

    if let Ok(out) = Command::new("curl")
        .args(["-sS", "--max-time", "3", &url])
        .output()
    {
        if out.status.success() {
            if let Ok(val) = serde_json::from_slice::<Value>(&out.stdout) {
                ollama_reachable = true;
                if let Some(arr) = val.get("models").and_then(|m| m.as_array()) {
                    for item in arr {
                        if let Some(name) = item.get("name").and_then(|n| n.as_str()) {
                            ollama_models.push(name.to_string());
                        }
                    }
                }
            }
        }
    }

    AiModelsResponse {
        ollama_reachable,
        ollama_models,
        gemini_models: vec![
            "gemini-2.5-flash".to_string(),
            "gemini-2.5-pro".to_string(),
            "gemini-2.0-flash".to_string(),
        ],
        openai_models: vec![
            "gpt-4o-mini".to_string(),
            "gpt-4o".to_string(),
            "gpt-4.1-mini".to_string(),
        ],
    }
}

pub fn chat(data_dir: &Path, req: AiChatRequest) -> Result<AiChatResponse, String> {
    let cfg = load_config(data_dir);
    if !cfg.enabled {
        return Err("AI er slået fra i Indstillinger → AI".to_string());
    }
    let prompt = req.prompt.trim();
    if prompt.is_empty() {
        return Err("Skriv et spørgsmål først".to_string());
    }
    let provider = req
        .provider_override
        .as_deref()
        .unwrap_or(&cfg.provider)
        .to_string();

    let system = req
        .system
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(SYSTEM_PROMPT_DEFAULT);

    let full_user = match req.context.as_deref().filter(|s| !s.trim().is_empty()) {
        Some(ctx) => format!("Projektkontekst:\n{ctx}\n\nSpørgsmål:\n{prompt}"),
        None => prompt.to_string(),
    };

    let has_img = req
        .image_base64
        .as_deref()
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);
    let clean_b64 = req
        .image_base64
        .as_deref()
        .map(|s| s.split_once(',').map(|(_, b)| b).unwrap_or(s).trim().to_string());
    let mime = req
        .image_mime
        .as_deref()
        .filter(|m| !m.trim().is_empty())
        .unwrap_or("image/png");

    match provider.as_str() {
        "ollama" => {
            let model = if has_img {
                cfg.ollama_vision_model.clone()
            } else {
                cfg.ollama_model.clone()
            };
            let url = format!("{}/api/chat", cfg.ollama_url.trim_end_matches('/'));
            let mut user_msg = json!({
                "role": "user",
                "content": full_user,
            });
            if let Some(b64) = clean_b64 {
                user_msg["images"] = json!([b64]);
            }
            let body = json!({
                "model": model,
                "stream": false,
                "messages": [
                    { "role": "system", "content": system },
                    user_msg,
                ],
            });
            let resp = curl_post_json(&url, &[], &body, 60)?;
            let reply = resp
                .pointer("/message/content")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Tomt svar fra Ollama".to_string())?;
            Ok(AiChatResponse {
                reply: reply.trim().to_string(),
                provider,
                model,
            })
        }
        "gemini" => {
            if cfg.gemini_key.trim().is_empty() {
                return Err("Indsæt en Google Gemini API-nøgle i Indstillinger → AI".to_string());
            }
            let model = cfg.gemini_model.clone();
            let url = format!(
                "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent",
                model
            );
            let mut parts = vec![json!({ "text": full_user })];
            if let Some(b64) = clean_b64 {
                parts.push(json!({
                    "inline_data": {
                        "mime_type": mime,
                        "data": b64,
                    }
                }));
            }
            let body = json!({
                "system_instruction": { "parts": [{ "text": system }] },
                "contents": [{ "role": "user", "parts": parts }],
            });
            let headers = vec![format!("x-goog-api-key: {}", cfg.gemini_key.trim())];
            let resp = curl_post_json(&url, &headers, &body, 45)?;
            let reply = resp
                .pointer("/candidates/0/content/parts/0/text")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Tomt svar fra Google Gemini".to_string())?;
            Ok(AiChatResponse {
                reply: reply.trim().to_string(),
                provider,
                model,
            })
        }
        "openai" | "custom" => {
            let (url, key, model) = if provider == "openai" {
                if cfg.openai_key.trim().is_empty() {
                    return Err("Indsæt en OpenAI/ChatGPT API-nøgle i Indstillinger → AI".to_string());
                }
                (
                    "https://api.openai.com/v1/chat/completions".to_string(),
                    cfg.openai_key.trim().to_string(),
                    cfg.openai_model.clone(),
                )
            } else {
                if cfg.custom_url.trim().is_empty() || cfg.custom_model.trim().is_empty() {
                    return Err("Udfyld Custom URL og model i Indstillinger → AI".to_string());
                }
                let base = cfg.custom_url.trim_end_matches('/');
                let endpoint = if base.ends_with("/chat/completions") {
                    base.to_string()
                } else {
                    format!("{base}/chat/completions")
                };
                (endpoint, cfg.custom_key.trim().to_string(), cfg.custom_model.clone())
            };

            let user_content = if let Some(b64) = clean_b64 {
                json!([
                    { "type": "text", "text": full_user },
                    { "type": "image_url", "image_url": { "url": format!("data:{mime};base64,{b64}") } },
                ])
            } else {
                json!(full_user)
            };

            let body = json!({
                "model": model,
                "messages": [
                    { "role": "system", "content": system },
                    { "role": "user", "content": user_content },
                ],
            });
            let mut headers = Vec::new();
            if !key.is_empty() {
                headers.push(format!("Authorization: Bearer {key}"));
            }
            let resp = curl_post_json(&url, &headers, &body, 45)?;
            let reply = resp
                .pointer("/choices/0/message/content")
                .and_then(|v| v.as_str())
                .ok_or_else(|| format!("Tomt svar fra {provider}"))?;
            Ok(AiChatResponse {
                reply: reply.trim().to_string(),
                provider,
                model,
            })
        }
        other => Err(format!("Ukendt AI-udbyder: {other}")),
    }
}
