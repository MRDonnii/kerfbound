//! Fuld backup i én fil, og gendannelse af den.

use crate::{
    App, access,
    ai::{self, AiStoredConfig},
    curl, fonts,
    history::{self, Notify},
    library, peripherals, projects,
    store::{Store, unix_millis},
    update::VERSION,
    web::{ApiError, Json, blocking, error, invalid, storage},
};
use axum::{
    extract::{Query, State},
    http::{StatusCode, header},
    response::{IntoResponse, Response},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fs;

const FORMAT: &str = "kerfbound-backup";
/// Det format, brugerfladen selv lavede før beta.29.
const OLD_FORMAT: &str = "kerfbound-backup-v1";
const TOOLS: &str = "laser-tools.json";
const PROFILE: &str = "laser-profile.json";

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Backup {
    format: String,
    app_version: String,
    created_at: u64,
    secrets: bool,
    projects: Option<Vec<Value>>,
    materials: Option<Vec<Value>>,
    machines: Option<Vec<Value>>,
    #[serde(alias = "parkedVinylJobs")]
    archive: Option<Vec<Value>>,
    #[serde(alias = "jobHistory")]
    history: Option<Vec<Value>>,
    fonts: Option<Vec<Font>>,
    settings: Option<Setup>,
}

#[derive(Serialize, Deserialize)]
struct Font {
    name: String,
    data: String,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Setup {
    notify: Option<Notify>,
    ai: Option<AiStoredConfig>,
    laser_tools: Option<Value>,
    laser_profile: Option<Value>,
    access: Option<access::Config>,
}

/// Læser alle datafiler ved opstart, så beskadigede bliver gendannet og meldt.
pub fn verify(store: &Store) {
    for (file, what) in [
        (library::MATERIALS, "Materialelisten"),
        (library::MACHINES, "Maskinlisten"),
        (library::ARCHIVE, "Vinylarkivet"),
        (history::HISTORY, "Jobhistorikken"),
    ] {
        store.load::<Vec<Value>>(file, what);
    }
    store.load::<Notify>(history::NOTIFY, "Besked-opsætningen");
    ai::load_config(store);
    projects::all(store);
}

fn list(store: &Store, file: &str, what: &str) -> Vec<Value> {
    store.load(file, what).unwrap_or_default()
}

fn strip_tool_secrets(tools: &mut Value) {
    for relay in ["air", "exhaust"] {
        if let Some(token) = tools.pointer_mut(&format!("/{relay}/token")) {
            *token = "".into();
        }
    }
    if let Some(object) = tools.as_object_mut() {
        object.remove("camera_rtsp");
    }
}

/// Bevarer Pi'ens nøgler og kamera, når backuppen er taget uden hemmeligheder.
fn keep_tool_secrets(restored: &mut Value, current: &Value) {
    for relay in ["air", "exhaust"] {
        let Some(old) = current.get(relay) else {
            continue;
        };
        let Some(new) = restored.get_mut(relay) else {
            continue;
        };
        if new["token"] == "" && new["url"] == old["url"] && new["entity"] == old["entity"] {
            new["token"] = old["token"].clone();
        }
    }
    if restored.get("camera_rtsp").is_none_or(Value::is_null)
        && let Some(camera) = current.get("camera_rtsp")
    {
        restored["camera_rtsp"] = camera.clone();
    }
}

fn export(app: &App, secrets: bool) -> Backup {
    let store = &app.0.store;
    let mut notify: Notify = store
        .load(history::NOTIFY, "Besked-opsætningen")
        .unwrap_or_default();
    let mut ai = ai::load_config(store);
    let mut tools: Option<Value> = store.load(TOOLS, "Udstyrsopsætningen");
    if !secrets {
        // Webhook-adresser indeholder ofte en hemmelig kode.
        notify.webhook_url.clear();
        ai.gemini_key.clear();
        ai.openai_key.clear();
        ai.custom_key.clear();
        tools.iter_mut().for_each(strip_tool_secrets);
    }
    let fonts = fs::read_dir(store.path(fonts::UPLOADS))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            if name.contains(".skadet-") {
                return None;
            }
            let data = STANDARD.encode(fs::read(entry.path()).ok()?);
            Some(Font { name, data })
        })
        .collect();
    let code = app.0.access.config();
    Backup {
        format: FORMAT.into(),
        app_version: VERSION.into(),
        created_at: unix_millis(),
        secrets,
        projects: Some(projects::all(store)),
        materials: Some(list(store, library::MATERIALS, "Materialelisten")),
        machines: Some(list(store, library::MACHINES, "Maskinlisten")),
        archive: Some(list(store, library::ARCHIVE, "Vinylarkivet")),
        history: Some(list(store, history::HISTORY, "Jobhistorikken")),
        fonts: Some(fonts),
        settings: Some(Setup {
            notify: Some(notify),
            ai: Some(ai),
            laser_tools: tools,
            laser_profile: store.load(PROFILE, "Laserens opsætning"),
            access: (secrets && code.enabled).then(|| access::Config {
                sessions: Vec::new(),
                ..code
            }),
        }),
    }
}

#[derive(Default, Serialize)]
pub struct Restored {
    projects: usize,
    materials: usize,
    machines: usize,
    archive: usize,
    history: usize,
    fonts: usize,
    settings: usize,
}

fn damaged() -> ApiError {
    invalid("Backupfilen er beskadiget. Intet er ændret.".into())
}

/// Alt kontrolleres, før noget skrives.
fn check(backup: &Backup) -> Result<Vec<Vec<u8>>, ApiError> {
    if backup.format != FORMAT && backup.format != OLD_FORMAT {
        return Err(invalid("Filen er ikke en Kerfbound-backup.".into()));
    }
    for items in [
        &backup.projects,
        &backup.materials,
        &backup.machines,
        &backup.archive,
        &backup.history,
    ] {
        if !items.iter().flatten().all(Value::is_object) {
            return Err(damaged());
        }
    }
    if let Some(setup) = &backup.settings {
        if let Some(tools) = &setup.laser_tools {
            serde_json::from_value::<peripherals::Setup>(tools.clone()).map_err(|_| damaged())?;
        }
        let addresses = setup
            .notify
            .iter()
            .map(|n| &n.webhook_url)
            .chain(setup.ai.iter().flat_map(|a| [&a.ollama_url, &a.custom_url]));
        for url in addresses.filter(|url| !url.is_empty()) {
            curl::check_url(url).map_err(|_| damaged())?;
        }
    }
    backup
        .fonts
        .iter()
        .flatten()
        .map(|font| STANDARD.decode(&font.data).map_err(|_| damaged()))
        .collect()
}

fn restore_list(
    store: &Store,
    file: &str,
    items: Option<Vec<Value>>,
    count: &mut usize,
) -> Result<(), ApiError> {
    if let Some(mut items) = items {
        items.truncate(history::MAX_HISTORY);
        *count = items.len();
        store.save(file, &items).map_err(storage)?;
    }
    Ok(())
}

fn restore_settings(app: &App, setup: Setup, secrets: bool) -> Result<usize, ApiError> {
    let store = &app.0.store;
    let mut count = 0;
    if let Some(mut notify) = setup.notify {
        if notify.webhook_url.is_empty() {
            let current: Notify = store
                .load(history::NOTIFY, "Besked-opsætningen")
                .unwrap_or_default();
            notify.webhook_url = current.webhook_url;
        }
        notify.enabled &= !notify.webhook_url.is_empty();
        store.save(history::NOTIFY, &notify).map_err(storage)?;
        count += 1;
    }
    if let Some(mut ai) = setup.ai {
        let current = ai::load_config(store);
        if ai.gemini_key.is_empty() {
            ai.gemini_key = current.gemini_key;
        }
        if ai.openai_key.is_empty() {
            ai.openai_key = current.openai_key;
        }
        // Nøglen til egen AI følger kun den adresse, den blev gemt til.
        if ai.custom_key.is_empty() && ai.custom_url == current.custom_url {
            ai.custom_key = current.custom_key;
        }
        store.save(ai::FILE, &ai).map_err(storage)?;
        count += 1;
    }
    if let Some(mut tools) = setup.laser_tools {
        if !secrets && let Some(current) = store.load::<Value>(TOOLS, "Udstyrsopsætningen") {
            keep_tool_secrets(&mut tools, &current);
        }
        let parsed: peripherals::Setup =
            serde_json::from_value(tools.clone()).map_err(|_| damaged())?;
        store.save(TOOLS, &tools).map_err(storage)?;
        app.apply_tools(parsed);
        count += 1;
    }
    if let Some(profile) = setup.laser_profile {
        store.save(PROFILE, &profile).map_err(storage)?;
        if let Ok(parsed) = serde_json::from_value::<crate::laser::Profile>(profile) {
            app.apply_laser_profile(parsed);
        }
        count += 1;
    }
    if let Some(code) = setup.access.filter(|code| code.enabled) {
        app.0.access.replace(store, code).map_err(storage)?;
        count += 1;
    }
    Ok(count)
}

fn restore(app: &App, backup: Backup) -> Result<Restored, ApiError> {
    let fonts = check(&backup)?;
    if backup
        .settings
        .as_ref()
        .is_some_and(|s| s.laser_tools.is_some() || s.laser_profile.is_some())
        && app.0.laser.busy()
    {
        return Err(error(
            StatusCode::CONFLICT,
            "Vent med at gendanne laseropsætningen, til laseren er færdig.",
        ));
    }
    let store = &app.0.store;
    let mut done = Restored::default();
    for project in backup.projects.into_iter().flatten() {
        projects::restore(store, project)?;
        done.projects += 1;
    }
    restore_list(store, library::MATERIALS, backup.materials, &mut done.materials)?;
    restore_list(store, library::MACHINES, backup.machines, &mut done.machines)?;
    restore_list(store, library::ARCHIVE, backup.archive, &mut done.archive)?;
    restore_list(store, history::HISTORY, backup.history, &mut done.history)?;
    let existing: Vec<Vec<u8>> = fs::read_dir(store.path(fonts::UPLOADS))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| fs::read(entry.path()).ok())
        .collect();
    for font in fonts {
        if existing.contains(&font) || app.install_font(&font).is_ok() {
            done.fonts += 1;
        }
    }
    if let Some(setup) = backup.settings {
        done.settings = restore_settings(app, setup, backup.secrets)?;
    }
    Ok(done)
}

#[derive(Deserialize)]
pub struct Options {
    #[serde(default)]
    secrets: u8,
}

pub async fn download(
    State(app): State<App>,
    Query(options): Query<Options>,
) -> Result<Response, ApiError> {
    let secrets = options.secrets == 1;
    if secrets && !app.0.access.config().enabled {
        return Err(error(
            StatusCode::FORBIDDEN,
            "Slå en kode til under Indstillinger, før nøgler og adgangskoder kan tages med i backuppen.",
        ));
    }
    blocking(move || {
        Ok((
            [
                (header::CACHE_CONTROL, "no-store"),
                (
                    header::CONTENT_DISPOSITION,
                    "attachment; filename=\"kerfbound-backup.json\"",
                ),
            ],
            Json(export(&app, secrets)),
        )
            .into_response())
    })
    .await
}

pub async fn upload(
    State(app): State<App>,
    Json(backup): Json<Backup>,
) -> Result<Json<Value>, ApiError> {
    blocking(move || restore(&app, backup).map(|done| Json(json!({ "restored": done })))).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_backup_without_secrets_keeps_the_keys_already_on_the_pi() {
        let current = json!({
            "air": {"via": "home_assistant", "url": "http://ha", "entity": "switch.a", "token": "T"},
            "exhaust": null,
            "camera_rtsp": "rtsp://u:p@cam"
        });
        let mut saved = current.clone();
        strip_tool_secrets(&mut saved);
        assert!(!saved.to_string().contains("\"T\""));
        assert!(!saved.to_string().contains("u:p"));
        keep_tool_secrets(&mut saved, &current);
        assert_eq!(saved, current);
    }

    #[test]
    fn the_old_browser_backup_still_restores_history_and_archive() {
        let backup: Backup = serde_json::from_value(json!({
            "format": "kerfbound-backup-v1",
            "jobHistory": [{"id": "1"}],
            "parkedVinylJobs": [{"id": "2"}],
        }))
        .unwrap();
        assert!(check(&backup).is_ok());
        assert_eq!(backup.history.unwrap().len(), 1);
        assert_eq!(backup.archive.unwrap().len(), 1);
    }
}
