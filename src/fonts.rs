//! Skrifttyper: de indbyggede, Pi'ens egne og dem, brugeren har lagt op.

use crate::{
    App,
    store::{Store, unix_millis, write_atomic},
    web::{ApiError, Json, blocking, invalid, storage},
};
use axum::{body::Bytes, extract::State};
use std::{collections::BTreeSet, fs, sync::Arc, sync::PoisonError};
use usvg::fontdb::{Database, Source};

pub const SANS: &str = "Liberation Sans";
pub const SERIF: &str = "Liberation Serif";
pub const MONO: &str = "Liberation Mono";
pub const UPLOADS: &str = "uploads";
pub const MAX_UPLOADS: usize = 75;

macro_rules! embedded {
    ($($name:literal),*) => {
        [$(include_bytes!(concat!("../assets/fonts/", $name, ".ttf")).as_slice()),*]
    };
}

/// Liberation (SIL OFL, se assets/fonts/LICENSE), så tekst altid kan skæres.
const EMBEDDED: [&[u8]; 12] = embedded!(
    "LiberationSans-Regular",
    "LiberationSans-Bold",
    "LiberationSans-Italic",
    "LiberationSans-BoldItalic",
    "LiberationSerif-Regular",
    "LiberationSerif-Bold",
    "LiberationSerif-Italic",
    "LiberationSerif-BoldItalic",
    "LiberationMono-Regular",
    "LiberationMono-Bold",
    "LiberationMono-Italic",
    "LiberationMono-BoldItalic"
);

pub fn built_in() -> Database {
    let mut database = Database::new();
    for font in EMBEDDED {
        database.load_font_source(Source::Binary(Arc::new(font)));
    }
    database.set_sans_serif_family(SANS);
    database.set_serif_family(SERIF);
    database.set_monospace_family(MONO);
    database
}

pub fn load(store: &Store) -> Database {
    let mut database = built_in();
    database.load_system_fonts();
    database.load_fonts_dir(store.path("fonts"));
    for entry in fs::read_dir(store.path(UPLOADS)).into_iter().flatten().flatten() {
        let path = entry.path();
        if path.to_string_lossy().contains(".skadet-") {
            continue;
        }
        let before = database.len();
        let _ = database.load_font_file(&path);
        if database.len() == before {
            store.set_aside(&path);
            store.warn(format!(
                "Skrifttypefilen {} var beskadiget og er taget ud af brug. Læg den op igen.",
                entry.file_name().to_string_lossy()
            ));
        }
    }
    database
}

pub fn families(database: &Database) -> Vec<String> {
    database
        .faces()
        .filter_map(|face| face.families.first().map(|family| family.0.clone()))
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect()
}

pub async fn list(State(app): State<App>) -> Json<Vec<String>> {
    Json(families(&app.fonts()))
}

impl App {
    pub fn fonts(&self) -> Arc<Database> {
        self.0
            .fonts
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    /// Gemmer en skrifttypefil og gør den klar til brug.
    pub fn install_font(&self, bytes: &[u8]) -> Result<Vec<String>, ApiError> {
        if !matches!(
            bytes.get(..4),
            Some(b"OTTO" | b"\x00\x01\x00\x00" | b"ttcf")
        ) {
            return Err(invalid("Vælg en TTF-, OTF- eller TTC-skrifttype.".into()));
        }
        let mut current = self.0.fonts.lock().unwrap_or_else(PoisonError::into_inner);
        let mut updated = current.as_ref().clone();
        let count = updated.len();
        let uploads = self.0.store.path(UPLOADS);
        if fs::read_dir(&uploads).map_err(storage)?.count() >= MAX_UPLOADS {
            return Err(invalid(
                "Der kan gemmes op til 75 ekstra skrifttypefiler.".into(),
            ));
        }
        updated.load_font_data(bytes.to_vec());
        if updated.len() == count {
            return Err(invalid("Skrifttypefilen kunne ikke læses.".into()));
        }
        let name = format!("font-{}.otf", unix_millis());
        write_atomic(&uploads.join(name), bytes).map_err(storage)?;
        let result = families(&updated);
        *current = Arc::new(updated);
        Ok(result)
    }
}

pub async fn add(State(app): State<App>, bytes: Bytes) -> Result<Json<Vec<String>>, ApiError> {
    blocking(move || app.install_font(&bytes).map(Json)).await
}
