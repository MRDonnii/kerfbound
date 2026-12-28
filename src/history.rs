//! Jobhistorik og besked, når et job slutter. Serveren skriver begge dele, så de
//! ikke afhænger af, at browseren står åben.

use crate::{
    App,
    curl::{self, Failure},
    store::{Store, unix_millis},
    web::{ApiError, Json, blocking, error, invalid, storage},
};
use axum::{extract::State, http::StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    sync::atomic::{AtomicU64, Ordering},
    thread,
};

pub const HISTORY: &str = "job-history.json";
pub const NOTIFY: &str = "notify.json";
pub const MAX_HISTORY: usize = 500;

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Notify {
    pub enabled: bool,
    pub webhook_url: String,
}

fn record(store: &Store, entry: Value) -> std::io::Result<Vec<Value>> {
    let _guard = store.lock();
    let mut list: Vec<Value> = store
        .load_locked(HISTORY, "Jobhistorikken")
        .unwrap_or_default();
    list.insert(0, entry);
    list.truncate(MAX_HISTORY);
    store.save_locked(HISTORY, &list)?;
    Ok(list)
}

/// Kaldes af både vinyl og laser, når et job reelt er slut.
/// `status` er `done`, `stopped` eller `error`.
pub fn finished(app: &App, machine: &str, name: &str, status: &str, duration_s: u64) {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let entry = json!({
        "id": format!("{}-{}", unix_millis(), COUNTER.fetch_add(1, Ordering::Relaxed)),
        "machine": machine,
        "name": name,
        "timestamp": unix_millis(),
        "durationSec": duration_s,
        "status": status,
    });
    if let Err(failure) = record(&app.0.store, entry.clone()) {
        eprintln!("Historikken kunne ikke gemmes: {failure}");
    }
    let notify: Notify = app
        .0
        .store
        .load(NOTIFY, "Besked-opsætningen")
        .unwrap_or_default();
    if !notify.enabled || notify.webhook_url.is_empty() {
        return;
    }
    let data = app.0.data.clone();
    let payload = entry.to_string();
    thread::spawn(move || {
        if let Err(message) = post(&notify.webhook_url, &payload, &data) {
            eprintln!("Færdigbesked: {message}");
        }
    });
}

fn post(url: &str, payload: &str, scratch: &std::path::Path) -> Result<(), String> {
    curl::check_url(url)?;
    let request = curl::Request {
        url,
        headers: &[],
        body: Some(payload.as_bytes()),
        timeout_secs: 6,
    };
    match curl::send(&request, scratch) {
        Ok((200..=299, _)) => Ok(()),
        Ok((status, _)) => Err(format!(
            "Modtageren svarede med fejl {status}. Kontrollér adressen."
        )),
        Err(Failure::Unreachable) => {
            Err("Der er ingen forbindelse til adressen. Kontrollér den, og at modtageren kører.".into())
        }
        Err(Failure::TooSlow) => Err("Modtageren svarede ikke i tide.".into()),
        Err(Failure::Other) => Err("Beskeden kunne ikke sendes.".into()),
    }
}

pub async fn list(State(app): State<App>) -> Result<Json<Vec<Value>>, ApiError> {
    blocking(move || {
        Ok(Json(
            app.0
                .store
                .load(HISTORY, "Jobhistorikken")
                .unwrap_or_default(),
        ))
    })
    .await
}

pub async fn add(
    State(app): State<App>,
    Json(entry): Json<Value>,
) -> Result<Json<Vec<Value>>, ApiError> {
    if !entry.is_object() {
        return Err(invalid("Historikposten har et forkert format.".into()));
    }
    blocking(move || record(&app.0.store, entry).map(Json).map_err(storage)).await
}

pub async fn get_notify(State(app): State<App>) -> Result<Json<Notify>, ApiError> {
    blocking(move || {
        Ok(Json(
            app.0
                .store
                .load(NOTIFY, "Besked-opsætningen")
                .unwrap_or_default(),
        ))
    })
    .await
}

pub async fn save_notify(
    State(app): State<App>,
    Json(mut notify): Json<Notify>,
) -> Result<StatusCode, ApiError> {
    notify.webhook_url = notify.webhook_url.trim().to_string();
    if !notify.webhook_url.is_empty() {
        curl::check_url(&notify.webhook_url).map_err(invalid)?;
    } else if notify.enabled {
        return Err(invalid("Skriv adressen, beskeden skal sendes til.".into()));
    }
    blocking(move || {
        app.0.store.save(NOTIFY, &notify).map_err(storage)?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

pub async fn test_notify(State(app): State<App>) -> Result<StatusCode, ApiError> {
    blocking(move || {
        let notify: Notify = app
            .0
            .store
            .load(NOTIFY, "Besked-opsætningen")
            .unwrap_or_default();
        if notify.webhook_url.is_empty() {
            return Err(invalid("Gem en adresse, før du sender en prøve.".into()));
        }
        let payload = json!({
            "event": "kerfbound_test",
            "message": "Testbesked fra Kerfbound."
        });
        post(&notify.webhook_url, &payload.to_string(), &app.0.data)
            .map_err(|message| error(StatusCode::BAD_GATEWAY, message))?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}
