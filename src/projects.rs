//! Projekter gemt på Pi'en, én fil pr. projekt.

use crate::{
    App,
    store::{Store, unix_millis, unix_seconds},
    web::{ApiError, Json, blocking, error, invalid, storage},
};
use axum::{
    extract::{Path, State},
    http::StatusCode,
};
use serde::Serialize;
use serde_json::Value;
use std::{fs, time::UNIX_EPOCH};

pub const FOLDER: &str = "projects";

#[derive(Serialize)]
pub struct Summary {
    id: String,
    name: String,
    mode: String,
    shape_count: usize,
    notes: String,
    updated_at: u64,
}

fn text<'a>(project: &'a Value, key: &str, fallback: &'a str) -> &'a str {
    project.get(key).and_then(Value::as_str).unwrap_or(fallback)
}

fn summary(project: &Value) -> Summary {
    Summary {
        id: text(project, "id", "").into(),
        name: text(project, "name", "Unavngivet").into(),
        mode: text(project, "mode", "laser").into(),
        shape_count: project
            .get("shapes")
            .and_then(Value::as_array)
            .map_or(0, Vec::len),
        notes: text(project, "notes", "").into(),
        updated_at: project
            .get("updated_at")
            .and_then(Value::as_u64)
            .unwrap_or(0),
    }
}

/// Fjerner alt, der kunne pege uden for projektmappen.
fn sanitize(raw: &str) -> String {
    raw.chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(64)
        .collect()
}

fn file(id: &str) -> String {
    format!("{FOLDER}/{id}.json")
}

fn slug(name: &str) -> String {
    let spelled = name
        .to_lowercase()
        .replace('æ', "ae")
        .replace('ø', "oe")
        .replace('å', "aa");
    let slug: String = spelled
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .take(32)
        .collect();
    slug.trim_matches('-').to_string()
}

/// Læser et projekt med `id` og `updated_at` udfyldt, også for ældre filer.
fn read(store: &Store, id: &str) -> Option<Value> {
    let name = file(id);
    let modified = fs::metadata(store.path(&name))
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|age| age.as_secs());
    let mut project: serde_json::Map<String, Value> =
        store.load_locked(&name, &format!("Projektet {id}"))?;
    project.insert("id".into(), id.into());
    project
        .entry("updated_at")
        .or_insert_with(|| modified.unwrap_or(0).into());
    Some(Value::Object(project))
}

pub fn all(store: &Store) -> Vec<Value> {
    let _guard = store.lock();
    fs::read_dir(store.path(FOLDER))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            let id = name.strip_suffix(".json")?;
            read(store, id)
        })
        .collect()
}

/// Gemmer et projekt. Uden `id` oprettes et nyt; med `id` skal `updated_at` være
/// den, klienten hentede, ellers har en anden enhed gemt imens.
fn save_into(store: &Store, mut project: Value) -> Result<Summary, ApiError> {
    let Some(object) = project.as_object_mut() else {
        return Err(invalid("Projektet har et forkert format.".into()));
    };
    let force = object.remove("force") == Some(Value::Bool(true));
    let sent = object.get("updated_at").and_then(Value::as_u64);
    let requested = object
        .get("id")
        .and_then(Value::as_str)
        .map(sanitize)
        .filter(|id| !id.is_empty());

    let _guard = store.lock();
    let mut previous = 0;
    let id = match requested {
        Some(id) => {
            match read(store, &id) {
                Some(stored) => {
                    previous = summary(&stored).updated_at;
                    if !force && sent != Some(previous) {
                        return Err(error(
                            StatusCode::CONFLICT,
                            "Projektet er ændret på en anden enhed.",
                        ));
                    }
                }
                None if sent.is_some() && !force => {
                    return Err(error(
                        StatusCode::CONFLICT,
                        "Projektet er slettet på en anden enhed. Gem det som et nyt.",
                    ));
                }
                None => {}
            }
            id
        }
        None => {
            let name = slug(object.get("name").and_then(Value::as_str).unwrap_or(""));
            let prefix = if name.is_empty() { "projekt" } else { &name };
            let mut stamp = unix_millis();
            while store.path(&file(&format!("{prefix}-{stamp}"))).exists() {
                stamp += 1;
            }
            format!("{prefix}-{stamp}")
        }
    };
    // Skal altid vokse, så to gemninger i samme sekund kan skelnes.
    let updated_at = unix_seconds().max(previous + 1);
    object.insert("id".into(), id.clone().into());
    object.insert("updated_at".into(), updated_at.into());
    store.save_locked(&file(&id), &project).map_err(storage)?;
    Ok(summary(&project))
}

/// Skriver et projekt fra en backup tilbage, som det var.
pub fn restore(store: &Store, project: Value) -> Result<(), ApiError> {
    let id = sanitize(text(&project, "id", ""));
    if id.is_empty() {
        return Err(invalid("Et projekt i backuppen mangler sit id.".into()));
    }
    store.save(&file(&id), &project).map_err(storage)
}

pub async fn list(State(app): State<App>) -> Result<Json<Vec<Summary>>, ApiError> {
    blocking(move || {
        let mut items: Vec<Summary> = all(&app.0.store).iter().map(summary).collect();
        items.sort_by_key(|item| std::cmp::Reverse(item.updated_at));
        Ok(Json(items))
    })
    .await
}

pub async fn save(
    State(app): State<App>,
    Json(project): Json<Value>,
) -> Result<Json<Summary>, ApiError> {
    blocking(move || save_into(&app.0.store, project).map(Json)).await
}

pub async fn get(
    State(app): State<App>,
    Path(raw): Path<String>,
) -> Result<Json<Value>, ApiError> {
    blocking(move || {
        let id = sanitize(&raw);
        let _guard = app.0.store.lock();
        read(&app.0.store, &id)
            .map(Json)
            .ok_or_else(|| error(StatusCode::NOT_FOUND, "Projektet findes ikke længere."))
    })
    .await
}

pub async fn delete(
    State(app): State<App>,
    Path(raw): Path<String>,
) -> Result<StatusCode, ApiError> {
    blocking(move || {
        app.0.store.remove(&file(&sanitize(&raw))).map_err(storage)?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::tests::Folder;
    use serde_json::json;

    #[test]
    fn saving_updates_the_same_project_and_detects_conflicts() {
        let folder = Folder::new("projects");
        let store = Store::new(folder.0.clone());
        let ae = save_into(&store, json!({"name": "Skilt æ"})).ok().unwrap();
        let oe = save_into(&store, json!({"name": "Skilt ø"})).ok().unwrap();
        assert_ne!(ae.id, oe.id);
        let again = json!({"id": ae.id, "name": "Nyt navn", "updated_at": ae.updated_at});
        let second = save_into(&store, again.clone()).ok().unwrap();
        assert_eq!(second.id, ae.id);
        assert!(second.updated_at > ae.updated_at);
        assert_eq!(all(&store).len(), 2);
        // Den anden enhed har stadig det gamle tidsstempel.
        let conflict = save_into(&store, again.clone()).err().unwrap();
        assert_eq!(conflict.0, StatusCode::CONFLICT);
        let mut forced = again;
        forced["force"] = true.into();
        assert!(save_into(&store, forced).is_ok());
        store.remove(&file(&ae.id)).unwrap();
        let gone = json!({"id": ae.id, "updated_at": second.updated_at});
        assert_eq!(save_into(&store, gone).err().unwrap().0, StatusCode::CONFLICT);
    }
}
