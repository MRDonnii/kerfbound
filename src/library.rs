//! Materialer, maskiner og parkerede vinyljob.

use crate::{
    App,
    store::unix_millis,
    web::{ApiError, Json, blocking, error, invalid, storage},
};
use axum::{
    extract::{Path, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde_json::Value;
use sha2::{Digest, Sha256};

pub const MATERIALS: &str = "materials.json";
pub const MACHINES: &str = "machines.json";
pub const ARCHIVE: &str = "vinyl-archive.json";
const MAX_ARCHIVE: usize = 100;

fn etag(list: &[Value]) -> String {
    let digest = Sha256::digest(serde_json::to_vec(list).unwrap_or_default());
    let short: String = digest[..8].iter().map(|b| format!("{b:02x}")).collect();
    format!("\"{short}\"")
}

fn tagged(list: Vec<Value>) -> Response {
    let tag = etag(&list);
    (
        [
            (header::ETAG, tag),
            (header::CACHE_CONTROL, "no-store".into()),
        ],
        Json(list),
    )
        .into_response()
}

async fn read_list(app: App, file: &'static str, what: &'static str) -> Result<Response, ApiError> {
    blocking(move || {
        Ok(tagged(
            app.0.store.load(file, what).unwrap_or_default(),
        ))
    })
    .await
}

/// Med `If-Match` afvises en gemning, hvis en anden enhed har ændret listen.
async fn write_list(
    app: App,
    file: &'static str,
    what: &'static str,
    headers: HeaderMap,
    list: Vec<Value>,
) -> Result<Response, ApiError> {
    if !list.iter().all(Value::is_object) {
        return Err(invalid("Listen har et forkert format.".into()));
    }
    blocking(move || {
        let _guard = app.0.store.lock();
        if let Some(expected) = headers.get(header::IF_MATCH) {
            let current: Vec<Value> = app.0.store.load_locked(file, what).unwrap_or_default();
            if expected.as_bytes() != etag(&current).as_bytes() {
                return Err(error(
                    StatusCode::CONFLICT,
                    "Listen er ændret på en anden enhed. Genindlæs siden, og prøv igen.",
                ));
            }
        }
        app.0.store.save_locked(file, &list).map_err(storage)?;
        Ok((StatusCode::NO_CONTENT, [(header::ETAG, etag(&list))]).into_response())
    })
    .await
}

pub async fn materials(State(app): State<App>) -> Result<Response, ApiError> {
    read_list(app, MATERIALS, "Materialelisten").await
}

pub async fn save_materials(
    State(app): State<App>,
    headers: HeaderMap,
    Json(list): Json<Vec<Value>>,
) -> Result<Response, ApiError> {
    write_list(app, MATERIALS, "Materialelisten", headers, list).await
}

pub async fn machines(State(app): State<App>) -> Result<Response, ApiError> {
    read_list(app, MACHINES, "Maskinlisten").await
}

pub async fn save_machines(
    State(app): State<App>,
    headers: HeaderMap,
    Json(list): Json<Vec<Value>>,
) -> Result<Response, ApiError> {
    write_list(app, MACHINES, "Maskinlisten", headers, list).await
}

pub async fn archive(State(app): State<App>) -> Result<Json<Vec<Value>>, ApiError> {
    blocking(move || {
        Ok(Json(
            app.0
                .store
                .load(ARCHIVE, "Vinylarkivet")
                .unwrap_or_default(),
        ))
    })
    .await
}

fn id_of(item: &Value) -> Option<&str> {
    item.get("id").and_then(Value::as_str)
}

fn change_archive(
    app: App,
    change: impl FnOnce(&mut Vec<Value>) -> Result<(), ApiError>,
) -> Result<Json<Vec<Value>>, ApiError> {
    let _guard = app.0.store.lock();
    let mut list: Vec<Value> = app
        .0
        .store
        .load_locked(ARCHIVE, "Vinylarkivet")
        .unwrap_or_default();
    change(&mut list)?;
    app.0.store.save_locked(ARCHIVE, &list).map_err(storage)?;
    Ok(Json(list))
}

fn park(list: &mut Vec<Value>, mut item: Value) -> Result<(), ApiError> {
    let Some(object) = item.as_object_mut() else {
        return Err(invalid("Det parkerede job har et forkert format.".into()));
    };
    if object.get("id").and_then(Value::as_str).is_none() {
        object.insert("id".into(), unix_millis().to_string().into());
    }
    let before = list.len();
    list.retain(|other| id_of(other) != id_of(&item));
    if list.len() == before && list.len() >= MAX_ARCHIVE {
        return Err(error(
            StatusCode::CONFLICT,
            "Arkivet er fuldt med 100 job. Slet et gammelt job først.",
        ));
    }
    list.insert(0, item);
    Ok(())
}

pub async fn save_archive(
    State(app): State<App>,
    Json(item): Json<Value>,
) -> Result<Json<Vec<Value>>, ApiError> {
    blocking(move || change_archive(app, |list| park(list, item))).await
}

pub async fn delete_archive(
    State(app): State<App>,
    Path(id): Path<String>,
) -> Result<Json<Vec<Value>>, ApiError> {
    blocking(move || {
        change_archive(app, |list| {
            list.retain(|item| id_of(item) != Some(id.as_str()));
            Ok(())
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_full_archive_refuses_instead_of_dropping_the_oldest() {
        let mut list = Vec::new();
        for number in 0..MAX_ARCHIVE {
            assert!(park(&mut list, json!({"id": number.to_string()})).is_ok());
        }
        assert_eq!(
            park(&mut list, json!({"id": "ny"})).unwrap_err().0,
            StatusCode::CONFLICT
        );
        assert_eq!(list.len(), MAX_ARCHIVE);
        assert!(park(&mut list, json!({"id": "0", "name": "rettet"})).is_ok());
        assert_eq!(list[0]["name"], "rettet");
    }
}
