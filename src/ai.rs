use crate::{
    App,
    curl::{self, Failure},
    store::Store,
    web::{ApiError, Json, blocking, error, invalid, storage},
};
use axum::{extract::State, http::StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::Path;

pub const FILE: &str = "ai.json";

const DEFAULT_OLLAMA_URL: &str = "http://localhost:11434";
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

#[derive(Debug, Clone, Default, Deserialize)]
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
    /// Ikke-gemte felter fra indstillingerne, så de kan prøves før gemning.
    pub config: Option<AiConfigUpdate>,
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

pub fn load_config(store: &Store) -> AiStoredConfig {
    store.load(FILE, "AI-opsætningen").unwrap_or_default()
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

fn set_text(target: &mut String, value: Option<String>) {
    if let Some(value) = value
        && !value.trim().is_empty()
    {
        *target = value.trim().to_string();
    }
}

fn set_key(target: &mut String, key: Option<String>, clear: Option<bool>) {
    if clear == Some(true) {
        target.clear();
    } else {
        set_text(target, key);
    }
}

fn base_url(raw: &str) -> Result<String, String> {
    let url = raw.trim().trim_end_matches('/');
    curl::check_url(url)?;
    if url.contains(['#', '?']) {
        return Err("Serveradressen må ikke indeholde »?« eller »#«.".into());
    }
    Ok(url.to_string())
}

/// En gemt nøgle følger kun den adresse, den blev gemt til: ændres adressen,
/// skal nøglen skrives igen.
pub fn apply_update(cfg: &mut AiStoredConfig, upd: AiConfigUpdate) -> Result<(), String> {
    if let Some(v) = upd.enabled {
        cfg.enabled = v;
    }
    if let Some(v) = upd.provider {
        if !matches!(v.as_str(), "ollama" | "gemini" | "openai" | "custom") {
            return Err("Ukendt AI-udbyder.".into());
        }
        cfg.provider = v;
    }
    if let Some(v) = upd.ollama_url {
        cfg.ollama_url = base_url(&v)?;
    }
    if let Some(v) = upd.custom_url {
        let url = if v.trim().is_empty() {
            String::new()
        } else {
            base_url(&v)?
        };
        if url != cfg.custom_url {
            cfg.custom_key.clear();
            cfg.custom_url = url;
        }
    }
    if let Some(model) = &upd.gemini_model
        && !model
            .trim()
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "-._".contains(c))
    {
        return Err("Gemini-modellens navn må kun indeholde bogstaver, tal, punktum og bindestreg.".into());
    }
    set_text(&mut cfg.ollama_model, upd.ollama_model);
    set_text(&mut cfg.ollama_vision_model, upd.ollama_vision_model);
    set_text(&mut cfg.gemini_model, upd.gemini_model);
    set_text(&mut cfg.openai_model, upd.openai_model);
    if let Some(v) = upd.custom_model {
        cfg.custom_model = v.trim().to_string();
    }
    set_key(&mut cfg.gemini_key, upd.gemini_key, upd.clear_gemini_key);
    set_key(&mut cfg.openai_key, upd.openai_key, upd.clear_openai_key);
    set_key(&mut cfg.custom_key, upd.custom_key, upd.clear_custom_key);
    Ok(())
}

fn explain(status: u16) -> String {
    let reason = match status {
        401 | 403 => "Nøglen blev afvist. Skriv den igen under Indstillinger → AI.",
        404 => "Modellen eller adressen findes ikke. Kontrollér begge dele.",
        413 => "Billedet eller teksten er for stor.",
        429 => "Der er brugt for mange forespørgsler. Prøv igen om lidt.",
        500..=599 => "AI-serveren har selv en fejl. Prøv igen senere.",
        _ => "AI-serveren afviste forespørgslen.",
    };
    format!("{reason} (fejl {status})")
}

fn call(
    url: &str,
    headers: &[String],
    body: Option<&Value>,
    timeout_secs: u64,
    scratch: &Path,
) -> Result<Value, String> {
    let body = body
        .map(serde_json::to_vec)
        .transpose()
        .map_err(|_| "Spørgsmålet kunne ikke sendes.".to_string())?;
    let request = curl::Request {
        url,
        headers,
        body: body.as_deref(),
        timeout_secs,
    };
    let (status, reply) = curl::send(&request, scratch).map_err(|failure| match failure {
        Failure::Unreachable => {
            "Der er ingen forbindelse til AI-serveren. Kontrollér adressen, og at den kører."
        }
        Failure::TooSlow => "AI-serveren svarede ikke i tide. Prøv igen.",
        Failure::Other => "AI-serveren kunne ikke kontaktes.",
    })?;
    if status >= 300 {
        return Err(explain(status));
    }
    serde_json::from_slice(&reply)
        .map_err(|_| "Adressen svarede ikke som en AI-server. Kontrollér den.".into())
}

pub fn list_models(store: &Store, scratch: &Path) -> AiModelsResponse {
    let cfg = load_config(store);
    let url = format!("{}/api/tags", cfg.ollama_url.trim_end_matches('/'));
    let reply = call(&url, &[], None, 3, scratch).ok();
    let ollama_models = reply
        .as_ref()
        .and_then(|value| value.get("models"))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|item| item.get("name").and_then(Value::as_str))
        .map(str::to_string)
        .collect();
    let names = |list: [&str; 3]| list.map(str::to_string).to_vec();
    AiModelsResponse {
        ollama_reachable: reply.is_some(),
        ollama_models,
        gemini_models: names(["gemini-2.5-flash", "gemini-2.5-pro", "gemini-2.0-flash"]),
        openai_models: names(["gpt-4o-mini", "gpt-4o", "gpt-4.1-mini"]),
    }
}

pub fn chat(store: &Store, scratch: &Path, req: AiChatRequest) -> Result<AiChatResponse, String> {
    let mut cfg = load_config(store);
    if let Some(unsaved) = req.config.clone() {
        apply_update(&mut cfg, unsaved)?;
    }
    if !cfg.enabled {
        return Err("AI er slået fra i Indstillinger → AI.".to_string());
    }
    let prompt = req.prompt.trim();
    if prompt.is_empty() {
        return Err("Skriv et spørgsmål først.".to_string());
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
            let resp = call(&url, &[], Some(&body), 60, scratch)?;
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
            let resp = call(&url, &headers, Some(&body), 45, scratch)?;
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
                    return Err("Udfyld adresse og model for den egne AI under Indstillinger → AI.".to_string());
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
            let resp = call(&url, &headers, Some(&body), 45, scratch)?;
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
        other => Err(format!("Ukendt AI-udbyder: {other}.")),
    }
}

pub async fn get_config(State(app): State<App>) -> Result<Json<AiPublicConfig>, ApiError> {
    blocking(move || Ok(Json(to_public(&load_config(&app.0.store))))).await
}

pub async fn save_config(
    State(app): State<App>,
    Json(update): Json<AiConfigUpdate>,
) -> Result<Json<AiPublicConfig>, ApiError> {
    blocking(move || {
        let _guard = app.0.store.lock();
        let mut cfg: AiStoredConfig = app
            .0
            .store
            .load_locked(FILE, "AI-opsætningen")
            .unwrap_or_default();
        apply_update(&mut cfg, update).map_err(invalid)?;
        app.0.store.save_locked(FILE, &cfg).map_err(storage)?;
        Ok(Json(to_public(&cfg)))
    })
    .await
}

pub async fn models(State(app): State<App>) -> Result<Json<AiModelsResponse>, ApiError> {
    blocking(move || Ok(Json(list_models(&app.0.store, &app.0.data)))).await
}

pub async fn ask(
    State(app): State<App>,
    Json(request): Json<AiChatRequest>,
) -> Result<Json<AiChatResponse>, ApiError> {
    blocking(move || {
        chat(&app.0.store, &app.0.data, request)
            .map(Json)
            .map_err(|message| error(StatusCode::BAD_GATEWAY, message))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn update(json: &str) -> AiConfigUpdate {
        serde_json::from_str(json).unwrap()
    }

    #[test]
    fn the_key_only_follows_the_address_it_was_saved_for() {
        let mut cfg = AiStoredConfig::default();
        apply_update(
            &mut cfg,
            update(r#"{"custom_url":"https://a.example/v1/","custom_key":"hemmelig"}"#),
        )
        .unwrap();
        apply_update(&mut cfg, update(r#"{"custom_url":"https://a.example/v1"}"#)).unwrap();
        assert_eq!(cfg.custom_key, "hemmelig");
        apply_update(&mut cfg, update(r#"{"custom_url":"http://ond.example/v1"}"#)).unwrap();
        assert_eq!(cfg.custom_key, "");
        for bad in [
            r#"{"custom_url":"file:///etc/passwd#"}"#,
            r#"{"custom_url":"-o/tmp/x"}"#,
            r#"{"ollama_url":""}"#,
            r#"{"gemini_model":"../x?key="}"#,
        ] {
            assert!(apply_update(&mut cfg, update(bad)).is_err(), "{bad}");
        }
    }
}
