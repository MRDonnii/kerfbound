use crate::laser::lock;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::io::{self, Write};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::{
    thread,
    time::{Duration, Instant},
};

/// En aflæsning af relæerne bruges igen i så lang tid.
const FRESH: Duration = Duration::from_secs(5);

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default)]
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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tool {
    Exhaust,
    Air,
}

impl Tool {
    pub fn named(name: &str) -> Option<Self> {
        match name {
            "exhaust" => Some(Self::Exhaust),
            "air" => Some(Self::Air),
            _ => None,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Exhaust => "Udsugningen",
            Self::Air => "Luften",
        }
    }
}

#[derive(Clone, Default, Serialize)]
pub struct RelayStatus {
    pub configured: bool,
    /// `null`, når relæet ikke har svaret, og tilstanden derfor er ukendt.
    pub on: Option<bool>,
    pub error: Option<String>,
}

#[derive(Default)]
struct State {
    setup: Setup,
    status: [RelayStatus; 2],
    read_at: Option<Instant>,
}

/// Relæerne til luft og udsugning. Netværkskald sker uden at holde låsen, så ingen venter på dem.
#[derive(Default)]
pub struct Tools {
    state: Mutex<State>,
}

impl Tools {
    pub fn new(setup: Setup) -> Self {
        let tools = Self::default();
        tools.replace(setup);
        tools
    }

    pub fn setup(&self) -> Setup {
        lock(&self.state).setup.clone()
    }

    pub fn replace(&self, setup: Setup) {
        let status = [&setup.exhaust, &setup.air].map(|relay| RelayStatus {
            configured: relay.is_some(),
            ..RelayStatus::default()
        });
        *lock(&self.state) = State { setup, status, read_at: None };
    }

    pub fn status(&self) -> [RelayStatus; 2] {
        lock(&self.state).status.clone()
    }

    fn relay(&self, tool: Tool) -> Option<Relay> {
        let state = lock(&self.state);
        match tool {
            Tool::Exhaust => state.setup.exhaust.clone(),
            Tool::Air => state.setup.air.clone(),
        }
    }

    pub fn configured(&self, tool: Tool) -> bool {
        self.relay(tool).is_some()
    }

    fn store(&self, tool: Tool, result: &io::Result<bool>) {
        let status = &mut lock(&self.state).status[tool as usize];
        status.on = result.as_ref().ok().copied();
        status.error = result.as_ref().err().map(io::Error::to_string);
    }

    /// Spørger begge relæer på samme tid, hvis det er lidt siden sidst.
    pub fn refresh(&self) {
        {
            let mut state = lock(&self.state);
            if state.read_at.is_some_and(|t| t.elapsed() < FRESH) {
                return;
            }
            state.read_at = Some(Instant::now());
        }
        thread::scope(|scope| {
            for tool in [Tool::Exhaust, Tool::Air] {
                if let Some(relay) = self.relay(tool) {
                    scope.spawn(move || self.store(tool, &relay.get()));
                }
            }
        });
    }

    /// Skifter relæet og lader det selv bekræfte. Kan det ikke, er tilstanden ukendt.
    pub fn set(&self, tool: Tool, on: bool) -> io::Result<()> {
        let relay = self
            .relay(tool)
            .ok_or_else(|| invalid(format!("{} er ikke sat op. Det gøres under Indstillinger.", tool.label())))?;
        let result = (|| {
            relay.set(on)?;
            for _ in 0..3 {
                if relay.get()? == on {
                    return Ok(on);
                }
                thread::sleep(Duration::from_millis(250));
            }
            Err(invalid("Relæet fik besked, men skiftede ikke."))
        })();
        self.store(tool, &result);
        result.map(|_| ())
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
                    .ok_or_else(|| invalid("Shelly-relæet gav et svar, der ikke kunne læses. Tjek kanalen."))
            }
            Self::HomeAssistant { url, entity, token } => {
                validate_entity(entity)?;
                let value = request(url, &format!("/api/states/{entity}"), Some(token), None)?;
                match value["state"].as_str() {
                    Some("on") => Ok(true),
                    Some("off") => Ok(false),
                    _ => Err(invalid("Home Assistant kender ikke relæets tilstand. Er det tændt og på nettet?")),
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
                    return Err(invalid("Shelly-relæet afviste at skifte. Tjek kanalen."));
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
    crate::curl::check_url(url).map_err(invalid)?;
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
        .map_err(|_| invalid("Relæet kunne ikke kontaktes. Tjek adressen."))?;
    if let Some(token) = token {
        if token.bytes().any(|byte| matches!(byte, b'\r' | b'\n')) {
            let _ = process.kill();
            let _ = process.wait();
            return Err(invalid("Nøglen til Home Assistant har et forkert format. Kopiér den igen."));
        }
        if let Some(mut stdin) = process.stdin.take()
            && writeln!(stdin, "Authorization: Bearer {token}").is_err()
        {
            let _ = process.kill();
            let _ = process.wait();
            return Err(invalid("Home Assistant kunne ikke kontaktes."));
        }
    }
    let reply = process.wait_with_output()?;
    if !reply.status.success() {
        return Err(invalid(
            "Relæet svarer ikke. Tjek adressen, og at det er tændt og på nettet.",
        ));
    }
    serde_json::from_slice(&reply.stdout).map_err(|_| invalid("Relæet gav et svar, der ikke kunne læses. Tjek adressen."))
}

pub fn validate_entity(entity: &str) -> io::Result<()> {
    if let Some(name) = entity.strip_prefix("switch.")
        && !name.is_empty()
        && name
            .bytes()
            .all(|v| v.is_ascii_lowercase() || v.is_ascii_digit() || v == b'_')
    {
        Ok(())
    } else {
        Err(invalid(
            "Navnet fra Home Assistant skal være skrevet som switch.navn med små bogstaver, tal og _.",
        ))
    }
}

fn invalid(message: impl Into<String>) -> io::Error {
    io::Error::other(message.into())
}
