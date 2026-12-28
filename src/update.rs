//! Opdatering fra GitHub. Selve arbejdet ligger i `deploy/update.py`.

use crate::{
    App,
    web::{ApiError, Json, blocking, error},
};
use axum::{extract::State, http::StatusCode};
use serde_json::{Value, json};
use std::{
    env, fs,
    net::SocketAddr,
    process::Command,
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::Duration,
};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
const UPDATER: &str = include_str!("../deploy/update.py");
const RESULT: &str = "update-result.json";
pub static UPDATE_RUNNING: AtomicBool = AtomicBool::new(false);

pub async fn check(State(app): State<App>) -> Result<Json<Value>, ApiError> {
    blocking(move || {
        let failed = || {
            error(
                StatusCode::BAD_GATEWAY,
                "Der kunne ikke søges efter opdateringer. Kontrollér, at Pi’en har internet.",
            )
        };
        let output = Command::new("python3")
            .args(["-c", UPDATER, "check", VERSION])
            .output()
            .map_err(|_| failed())?;
        if !output.status.success() {
            return Err(failed());
        }
        let mut reply: Value = serde_json::from_slice(&output.stdout).map_err(|_| failed())?;
        reply["current"] = VERSION.into();
        // Udfaldet af den seneste opdatering, fx en tilbagerulning.
        reply["last"] = app
            .0
            .store
            .load::<Value>(RESULT, "Resultatet af sidste opdatering")
            .unwrap_or(Value::Null);
        Ok(Json(reply))
    })
    .await
}

/// Den adresse, serveren selv kan spørges på efter genstart.
fn health_url(bind: &str) -> String {
    let address = match bind.parse::<SocketAddr>() {
        Ok(address) if address.ip().is_unspecified() => format!("127.0.0.1:{}", address.port()),
        _ => bind.to_string(),
    };
    format!("http://{address}/api/version")
}

pub async fn start(State(app): State<App>) -> Result<(StatusCode, Json<Value>), ApiError> {
    if app.0.simulate || env::var("KERFBOUND_MANAGED").as_deref() != Ok("1") {
        return Err(error(
            StatusCode::CONFLICT,
            "Automatisk opdatering virker kun, når Kerfbound er installeret som tjeneste på Pi’en.",
        ));
    }
    blocking(move || {
        {
            if UPDATE_RUNNING.swap(true, Ordering::AcqRel) {
                return Err(error(
                    StatusCode::CONFLICT,
                    "Der kører allerede en opdatering.",
                ));
            }
            let queue = app.queue();
            if app.0.laser.busy() {
                UPDATE_RUNNING.store(false, Ordering::Release);
                return Err(error(
                    StatusCode::CONFLICT,
                    "Vent, til laseren er færdig, før du opdaterer.",
                ));
            }
            if queue.sending() {
                UPDATE_RUNNING.store(false, Ordering::Release);
                return Err(error(
                    StatusCode::CONFLICT,
                    "Der kører allerede et job. Vent, til det er færdigt.",
                ));
            }
        }
        let _ = app.0.store.remove(RESULT);
        let started = env::current_exe().and_then(|binary| {
            let data = fs::canonicalize(&app.0.data)?;
            Command::new("systemd-run")
                .args([
                    "--user",
                    "--collect",
                    "--unit=kerfbound-update",
                    "python3",
                    "-c",
                    UPDATER,
                    "install",
                    VERSION,
                ])
                .arg(binary)
                .arg(data)
                .arg(health_url(&app.0.bind))
                .status()
        });
        if !started.is_ok_and(|status| status.success()) {
            UPDATE_RUNNING.store(false, Ordering::Release);
            return Err(error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Opdateringen kunne ikke startes.",
            ));
        }
        // Lykkes den, genstartes serveren. Ellers frigives spærringen igen.
        thread::spawn(|| {
            loop {
                thread::sleep(Duration::from_secs(2));
                let running = Command::new("systemctl")
                    .args(["--user", "is-active", "--quiet", "kerfbound-update.service"])
                    .status();
                if !running.is_ok_and(|status| status.success()) {
                    break;
                }
            }
            UPDATE_RUNNING.store(false, Ordering::Release);
        });
        Ok((StatusCode::ACCEPTED, Json(json!({ "started": true }))))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn health_check_uses_the_configured_address() {
        assert_eq!(health_url("0.0.0.0:9000"), "http://127.0.0.1:9000/api/version");
        assert_eq!(
            health_url("192.168.1.4:8080"),
            "http://192.168.1.4:8080/api/version"
        );
    }

    #[test]
    fn updater_passes_its_tests() {
        let output = Command::new("python3")
            .args([
                "-I",
                concat!(env!("CARGO_MANIFEST_DIR"), "/deploy/test_update.py"),
            ])
            .output()
            .expect("python3");
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
}
