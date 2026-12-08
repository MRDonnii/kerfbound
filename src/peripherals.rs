use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::io::{self, Write};
use std::process::{Command, Stdio};
use std::{thread, time::Duration};

#[derive(Clone, Default, Deserialize, Serialize)]
pub struct Setup {
    pub exhaust: Option<Relay>,
    pub air: Option<Relay>,
    pub camera_rtsp: Option<String>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(tag = "via", rename_all = "snake_case")]
pub enum Relay {
    Shelly {
        url: String,
        channel: u8,
    },
    HomeAssistant {
        url: String,
        entity: String,
        token: String,
    },
}

#[derive(Clone, Copy, Default, Serialize)]
pub struct RelayStatus {
    pub configured: bool,
    pub on: Option<bool>,
}

#[derive(Default)]
pub struct Tools {
    pub setup: Setup,
    pub exhaust: RelayStatus,
    pub air: RelayStatus,
}

impl Tools {
    pub fn from_setup(setup: Setup) -> Self {
        Self {
            exhaust: RelayStatus {
                configured: setup.exhaust.is_some(),
                on: None,
            },
            air: RelayStatus {
                configured: setup.air.is_some(),
                on: None,
            },
            setup,
        }
    }

    pub fn refresh(&mut self) {
        for (relay, state) in [
            (&self.setup.exhaust, &mut self.exhaust),
            (&self.setup.air, &mut self.air),
        ] {
            state.on = relay.as_ref().and_then(|relay| relay.get().ok());
        }
    }

    pub fn set(&mut self, name: &str, on: bool) -> io::Result<()> {
        let (relay, status) = match name {
            "exhaust" => (&self.setup.exhaust, &mut self.exhaust),
            "air" => (&self.setup.air, &mut self.air),
            _ => return Err(invalid("Ukendt relæudgang.")),
        };
        let relay = relay
            .as_ref()
            .ok_or_else(|| invalid("Udgangen er ikke konfigureret."))?;
        status.on = None;
        relay.set(on)?;
        for _ in 0..3 {
            if let Ok(actual) = relay.get() {
                status.on = Some(actual);
                if actual == on {
                    return Ok(());
                }
            }
            thread::sleep(Duration::from_millis(250));
        }
        Err(invalid("Relæet bekræftede ikke den ønskede tilstand."))
    }
}

impl Relay {
    fn get(&self) -> io::Result<bool> {
        match self {
            Self::Shelly { url, channel } => {
                let value = request(
                    url,
                    "/rpc",
                    None,
                    Some(json!({
                        "id": 1, "method": "Switch.GetStatus", "params": {"id": channel}
                    })),
                )?;
                value
                    .pointer("/result/output")
                    .and_then(Value::as_bool)
                    .ok_or_else(|| invalid("Shelly gav intet brugbart statussvar."))
            }
            Self::HomeAssistant { url, entity, token } => {
                validate_entity(entity)?;
                let value = request(url, &format!("/api/states/{entity}"), Some(token), None)?;
                match value["state"].as_str() {
                    Some("on") => Ok(true),
                    Some("off") => Ok(false),
                    _ => Err(invalid("Home Assistant meldte ukendt relæstatus.")),
                }
            }
        }
    }

    fn set(&self, on: bool) -> io::Result<()> {
        match self {
            Self::Shelly { url, channel } => {
                let value = request(
                    url,
                    "/rpc",
                    None,
                    Some(json!({
                        "id": 1, "method": "Switch.Set", "params": {"id": channel, "on": on}
                    })),
                )?;
                if !value.get("result").is_some() || !value.get("error").is_none() {
                    return Err(invalid("Shelly afviste relækommandoen."));
                }
            }
            Self::HomeAssistant { url, entity, token } => {
                validate_entity(entity)?;
                let service = if on {
                    "/api/services/switch/turn_on"
                } else {
                    "/api/services/switch/turn_off"
                };
                request(
                    url,
                    service,
                    Some(token),
                    Some(json!({"entity_id": entity})),
                )?;
            }
        }
        Ok(())
    }
}

fn request(url: &str, path: &str, token: Option<&str>, body: Option<Value>) -> io::Result<Value> {
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err(invalid(
            "Relæadressen skal begynde med http:// eller https://.",
        ));
    }
    let mut command = Command::new("curl");
    command
        .args([
            "-q",
            "--fail",
            "--silent",
            "--max-time",
            "2",
            "--max-filesize",
            "65536",
            "--noproxy",
            "*",
            "--proto",
            "=http,https",
            "--url",
        ])
        .arg(format!("{}{path}", url.trim_end_matches('/')));
    command.stdout(Stdio::piped()).stderr(Stdio::null());
    if let Some(body) = body {
        command
            .args([
                "--header",
                "Content-Type: application/json",
                "--data-binary",
            ])
            .arg(body.to_string());
    }
    if token.is_some() {
        command.args(["--header", "@-"]).stdin(Stdio::piped());
    }
    let mut process = command
        .spawn()
        .map_err(|_| invalid("Kunne ikke kontakte relæet."))?;
    if let Some(token) = token {
        if token.bytes().any(|byte| matches!(byte, b'\r' | b'\n')) {
            let _ = process.kill();
            let _ = process.wait();
            return Err(invalid("Home Assistant-tokenet har ugyldigt format."));
        }
        if let Some(mut stdin) = process.stdin.take() {
            if writeln!(stdin, "Authorization: Bearer {token}").is_err() {
                let _ = process.kill();
                let _ = process.wait();
                return Err(invalid("Kunne ikke sende Home Assistant-forespørgslen."));
            }
        }
    }
    let reply = process.wait_with_output()?;
    if !reply.status.success() {
        return Err(invalid(
            "Relæet kunne ikke kontaktes eller afviste forespørgslen.",
        ));
    }
    serde_json::from_slice(&reply.stdout).map_err(|_| invalid("Relæet gav et ugyldigt svar."))
}

fn validate_entity(entity: &str) -> io::Result<()> {
    if let Some(name) = entity.strip_prefix("switch.")
        && !name.is_empty()
        && name
            .bytes()
            .all(|v| v.is_ascii_lowercase() || v.is_ascii_digit() || v == b'_')
    {
        Ok(())
    } else {
        Err(invalid(
            "Home Assistant-udgangen skal have et switch-entity-ID.",
        ))
    }
}

fn invalid(message: impl Into<String>) -> io::Error {
    io::Error::other(message.into())
}
