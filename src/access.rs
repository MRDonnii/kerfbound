//! Valgfri kode til maskinen. Slået fra som standard.

use crate::{
    App,
    store::{Store, unix_seconds},
    web::{ApiError, Json, blocking, error, invalid, storage},
};
use axum::{
    extract::{ConnectInfo, State},
    http::{HeaderMap, Method, StatusCode, header},
    response::{AppendHeaders, IntoResponse, Response},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fmt::Write,
    io::Read,
    net::{IpAddr, SocketAddr},
    sync::{Mutex, PoisonError},
};

const FILE: &str = "access.json";
const COOKIE: &str = "kerfbound_kode";
const ROUNDS: u32 = 20_000;
const MAX_SESSIONS: usize = 20;
const MAX_WRONG: u32 = 5;
const LOCK_SECONDS: u64 = 60;

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Config {
    pub enabled: bool,
    pub salt: String,
    pub hash: String,
    #[serde(default)]
    pub sessions: Vec<String>,
}

#[derive(Default)]
pub struct Gate {
    config: Mutex<Config>,
    wrong: Mutex<HashMap<IpAddr, (u32, u64)>>,
}

/// Stop af laser og vinyl kræver aldrig koden.
pub fn needs_code(method: &Method, path: &str) -> bool {
    let stop = path == "/api/laser/stop"
        || (path.starts_with("/api/jobs/") && path.ends_with("/stop"));
    if matches!(*method, Method::GET | Method::HEAD | Method::OPTIONS) {
        path == "/api/backup" || path == "/api/notify" || path.starts_with("/api/laser/camera")
    } else {
        path.starts_with("/api/") && path != "/api/access" && !stop
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().fold(String::new(), |mut text, byte| {
        let _ = write!(text, "{byte:02x}");
        text
    })
}

fn random() -> std::io::Result<String> {
    let mut bytes = [0; 32];
    std::fs::File::open("/dev/urandom")?.read_exact(&mut bytes)?;
    Ok(hex(&bytes))
}

fn hash_pin(salt: &str, pin: &str) -> String {
    let mut digest = Sha256::digest(format!("{salt}:{pin}"));
    for _ in 0..ROUNDS {
        digest = Sha256::digest(digest);
    }
    hex(&digest)
}

fn session_hash(cookies: &str) -> Option<String> {
    cookies
        .split(';')
        .filter_map(|pair| pair.trim().split_once('='))
        .find(|(name, _)| *name == COOKIE)
        .map(|(_, value)| hex(&Sha256::digest(value)))
}

impl Gate {
    pub fn load(store: &Store) -> Self {
        let present = store.path(FILE).exists();
        let config: Option<Config> = store.load(FILE, "Koden til maskinen");
        if present && config.is_none() {
            store.warn(
                "Koden til maskinen er slået fra, fordi den ikke kunne læses. Vælg en ny under Indstillinger."
                    .into(),
            );
        }
        Self {
            config: Mutex::new(config.unwrap_or_default()),
            wrong: Mutex::default(),
        }
    }

    pub fn config(&self) -> Config {
        self.config
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    pub fn replace(&self, store: &Store, next: Config) -> std::io::Result<()> {
        let mut current = self.config.lock().unwrap_or_else(PoisonError::into_inner);
        store.save(FILE, &next)?;
        *current = next;
        Ok(())
    }

    pub fn allows(&self, cookies: Option<&str>) -> bool {
        let config = self.config.lock().unwrap_or_else(PoisonError::into_inner);
        !config.enabled
            || cookies
                .and_then(session_hash)
                .is_some_and(|hash| config.sessions.contains(&hash))
    }

    /// Fem forkerte forsøg fra samme adresse spærrer i et minut.
    fn check(&self, peer: IpAddr, config: &Config, pin: &str) -> Result<(), ApiError> {
        let now = unix_seconds();
        let mut wrong = self.wrong.lock().unwrap_or_else(PoisonError::into_inner);
        wrong.retain(|_, (_, since)| now < *since + LOCK_SECONDS);
        if wrong.get(&peer).is_some_and(|(count, _)| *count >= MAX_WRONG) {
            return Err(error(
                StatusCode::TOO_MANY_REQUESTS,
                "For mange forkerte forsøg. Vent et minut, og prøv igen.",
            ));
        }
        if hash_pin(&config.salt, pin) == config.hash {
            wrong.remove(&peer);
            return Ok(());
        }
        let entry = wrong.entry(peer).or_insert((0, now));
        entry.0 += 1;
        entry.1 = now;
        Err(error(StatusCode::UNAUTHORIZED, "Forkert kode."))
    }

    /// Opretter en ny session og returnerer cookien til den.
    fn sign_in(&self, store: &Store, mut config: Config) -> Result<String, ApiError> {
        let token = random().map_err(storage)?;
        config.sessions.push(hex(&Sha256::digest(&token)));
        let excess = config.sessions.len().saturating_sub(MAX_SESSIONS);
        config.sessions.drain(..excess);
        self.replace(store, config).map_err(storage)?;
        Ok(format!(
            "{COOKIE}={token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000"
        ))
    }
}

#[derive(Serialize)]
struct Access {
    enabled: bool,
    ok: bool,
}

fn reply(enabled: bool, ok: bool, cookie: Option<String>) -> Response {
    let cookie = cookie.map(|value| (header::SET_COOKIE, value));
    (AppendHeaders(cookie), Json(Access { enabled, ok })).into_response()
}

pub async fn status(State(app): State<App>, headers: HeaderMap) -> Response {
    let cookies = headers.get(header::COOKIE).and_then(|v| v.to_str().ok());
    reply(app.0.access.config().enabled, app.0.access.allows(cookies), None)
}

#[derive(Deserialize)]
pub struct Login {
    pin: String,
}

pub async fn login(
    State(app): State<App>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Json(input): Json<Login>,
) -> Result<Response, ApiError> {
    blocking(move || {
        let config = app.0.access.config();
        if !config.enabled {
            return Ok(reply(false, true, None));
        }
        app.0.access.check(peer.ip(), &config, &input.pin)?;
        let cookie = app.0.access.sign_in(&app.0.store, config)?;
        Ok(reply(true, true, Some(cookie)))
    })
    .await
}

#[derive(Deserialize)]
pub struct Setup {
    enabled: bool,
    #[serde(default)]
    pin: String,
    #[serde(default)]
    current_pin: String,
}

pub async fn setup(
    State(app): State<App>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Json(input): Json<Setup>,
) -> Result<Response, ApiError> {
    blocking(move || {
        let current = app.0.access.config();
        if current.enabled {
            app.0
                .access
                .check(peer.ip(), &current, &input.current_pin)?;
        }
        if !input.enabled {
            app.0
                .access
                .replace(&app.0.store, Config::default())
                .map_err(storage)?;
            return Ok(reply(false, true, None));
        }
        let length = input.pin.chars().count();
        if !(4..=32).contains(&length) {
            return Err(invalid("Koden skal være på mindst 4 og højst 32 tegn.".into()));
        }
        let salt = random().map_err(storage)?;
        let next = Config {
            enabled: true,
            hash: hash_pin(&salt, &input.pin),
            salt,
            sessions: Vec::new(),
        };
        let cookie = app.0.access.sign_in(&app.0.store, next)?;
        Ok(reply(true, true, Some(cookie)))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::tests::Folder;

    #[test]
    fn stop_never_needs_the_code() {
        for path in ["/api/laser/stop", "/api/jobs/3/stop", "/api/access"] {
            assert!(!needs_code(&Method::POST, path), "{path}");
        }
        for (method, path) in [
            (Method::POST, "/api/laser/run-gcode"),
            (Method::POST, "/api/jobs/3/start"),
            (Method::DELETE, "/api/projects/x"),
            (Method::GET, "/api/laser/camera/still"),
            (Method::GET, "/api/backup"),
        ] {
            assert!(needs_code(&method, path), "{path}");
        }
        assert!(!needs_code(&Method::GET, "/api/status"));
    }

    #[test]
    fn five_wrong_codes_lock_for_a_minute_and_sessions_survive_restart() {
        let folder = Folder::new("access");
        let store = Store::new(folder.0.clone());
        let gate = Gate::load(&store);
        assert!(gate.allows(None));
        let config = Config {
            enabled: true,
            salt: "s".into(),
            hash: hash_pin("s", "1234"),
            sessions: Vec::new(),
        };
        let peer: IpAddr = "192.168.1.20".parse().unwrap();
        for _ in 0..5 {
            assert_eq!(
                gate.check(peer, &config, "0000").unwrap_err().0,
                StatusCode::UNAUTHORIZED
            );
        }
        assert_eq!(
            gate.check(peer, &config, "1234").unwrap_err().0,
            StatusCode::TOO_MANY_REQUESTS
        );
        assert!(gate.check("192.168.1.21".parse().unwrap(), &config, "1234").is_ok());
        let cookie = gate.sign_in(&store, config).ok().unwrap();
        let pair = cookie.split(';').next().unwrap();
        assert!(!gate.allows(None));
        assert!(!gate.allows(Some("kerfbound_kode=forkert")));
        assert!(gate.allows(Some(pair)));
        assert!(Gate::load(&store).allows(Some(pair)));
    }
}
