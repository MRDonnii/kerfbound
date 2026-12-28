//! Netværksopsætning via NetworkManager, med tilbagerulning hvis ingen kan nå
//! Pi'en bagefter.

use crate::{
    App,
    web::{ApiError, Json, blocking, error, invalid, storage},
};
use axum::{extract::State, http::StatusCode};
use serde::{Deserialize, Serialize};
use std::{
    net::{IpAddr, Ipv4Addr},
    process::Command,
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::{Duration, Instant},
};

const PENDING: &str = "network-pending.json";
const CONFIRM_WITHIN: Duration = Duration::from_secs(60);

#[derive(Clone, Debug, Serialize)]
pub struct NetworkInfo {
    pub available: bool,
    pub can_modify: bool,
    pub connection: String,
    pub device: String,
    pub method: String, // "auto" | "manual"
    pub ip: String,
    pub prefix: u8,
    pub gateway: String,
    pub dns: Vec<String>,
    pub hostname: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct NetworkUpdate {
    pub method: String, // "auto" | "manual"
    #[serde(default)]
    pub ip: String,
    #[serde(default = "default_prefix")]
    pub prefix: u8,
    #[serde(default)]
    pub gateway: String,
    #[serde(default)]
    pub dns: Vec<String>,
}

fn default_prefix() -> u8 {
    24
}

fn run_nmcli(args: &[&str]) -> Result<String, String> {
    let out = Command::new("nmcli")
        .args(args)
        .output()
        .map_err(|_| "Netværket kan ikke styres på denne Pi (NetworkManager mangler).".to_string())?;
    if !out.status.success() {
        eprintln!("nmcli: {}", String::from_utf8_lossy(&out.stderr).trim());
        return Err("Netværket kunne ikke læses eller ændres på Pi’en.".into());
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

fn active_connection() -> Result<(String, String), String> {
    let out = run_nmcli(&["-t", "-f", "NAME,TYPE,DEVICE,STATE", "con", "show", "--active"])?;
    for line in out.lines() {
        let parts: Vec<&str> = line.split(':').collect();
        if parts.len() >= 4 && parts[1] != "loopback" && parts[3] == "activated" {
            return Ok((parts[0].to_string(), parts[2].to_string()));
        }
    }
    Err("Ingen aktiv netværksforbindelse fundet.".to_string())
}

fn check_can_modify() -> bool {
    let Ok(out) = run_nmcli(&["general", "permissions"]) else {
        return false;
    };
    let mut modify_ok = false;
    let mut control_ok = false;
    for line in out.lines() {
        let mut parts = line.split_whitespace();
        let Some(perm) = parts.next() else { continue };
        let Some(val) = parts.next() else { continue };
        if perm == "org.freedesktop.NetworkManager.settings.modify.system" && val == "yes" {
            modify_ok = true;
        }
        if perm == "org.freedesktop.NetworkManager.network-control" && val == "yes" {
            control_ok = true;
        }
    }
    modify_ok && control_ok
}

pub fn read_network() -> NetworkInfo {
    let hostname = std::fs::read_to_string("/etc/hostname")
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|_| "megacut".to_string());

    let Ok((connection, device)) = active_connection() else {
        return NetworkInfo {
            available: false,
            can_modify: false,
            connection: String::new(),
            device: String::new(),
            method: "auto".to_string(),
            ip: String::new(),
            prefix: 24,
            gateway: String::new(),
            dns: Vec::new(),
            hostname,
        };
    };

    let details = run_nmcli(&[
        "-t",
        "-f",
        "ipv4.method,ipv4.addresses,ipv4.gateway,ipv4.dns,IP4.ADDRESS,IP4.GATEWAY,IP4.DNS",
        "con",
        "show",
        &connection,
    ])
    .unwrap_or_default();

    let mut method = "auto".to_string();
    let mut cfg_addr = String::new();
    let mut live_addr = String::new();
    let mut cfg_gw = String::new();
    let mut live_gw = String::new();
    let mut cfg_dns: Vec<String> = Vec::new();
    let mut live_dns: Vec<String> = Vec::new();

    for line in details.lines() {
        let Some((key, val)) = line.split_once(':') else {
            continue;
        };
        let val = val.trim();
        if val.is_empty() || val == "--" {
            continue;
        }
        match key {
            "ipv4.method" => method = val.to_string(),
            "ipv4.addresses" => cfg_addr = val.split(',').next().unwrap_or("").trim().to_string(),
            "ipv4.gateway" => cfg_gw = val.to_string(),
            "ipv4.dns" => {
                cfg_dns = val
                    .split([',', ' '])
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(String::from)
                    .collect();
            }
            k if k.starts_with("IP4.ADDRESS") && live_addr.is_empty() => live_addr = val.to_string(),
            "IP4.GATEWAY" => live_gw = val.to_string(),
            k if k.starts_with("IP4.DNS") => live_dns.push(val.to_string()),
            _ => {}
        }
    }

    let chosen_addr = if method == "manual" && !cfg_addr.is_empty() {
        cfg_addr
    } else {
        live_addr
    };
    let (ip, prefix) = match chosen_addr.split_once('/') {
        Some((ip_s, pref_s)) => (ip_s.to_string(), pref_s.parse::<u8>().unwrap_or(24)),
        None => (chosen_addr, 24),
    };
    let gateway = if method == "manual" && !cfg_gw.is_empty() {
        cfg_gw
    } else {
        live_gw
    };
    let dns = if method == "manual" && !cfg_dns.is_empty() {
        cfg_dns
    } else {
        live_dns
    };

    NetworkInfo {
        available: true,
        can_modify: check_can_modify(),
        connection,
        device,
        method,
        ip,
        prefix,
        gateway,
        dns,
        hostname,
    }
}

/// Afviser adresser, som ville gøre Pi'en umulig at nå på hjemmenettet.
pub fn check_addresses(req: &NetworkUpdate) -> Result<(), String> {
    match req.method.as_str() {
        "auto" => return Ok(()),
        "manual" => {}
        _ => return Err("Vælg automatisk eller fast IP-adresse.".into()),
    }
    let parse = |text: &str, what: &str| {
        text.trim()
            .parse::<Ipv4Addr>()
            .map_err(|_| format!("{what} »{}« er ikke en gyldig adresse.", text.trim()))
    };
    let ip = parse(&req.ip, "IP-adressen")?;
    if !(8..=30).contains(&req.prefix) {
        return Err("Netmasken skal være mellem 8 og 30 (typisk 24).".into());
    }
    let mask = u32::MAX << (32 - req.prefix);
    let network = u32::from(ip) & mask;
    let usable = |address: Ipv4Addr| {
        let value = u32::from(address);
        value != network && value != network | !mask
    };
    if !(ip.is_private() || ip.is_link_local()) {
        return Err(
            "Vælg en adresse på hjemmenettet, fx 192.168.x.x eller 10.x.x.x.".into(),
        );
    }
    if !usable(ip) {
        return Err("Adressen er selve nettet eller fællesadressen. Vælg en anden.".into());
    }
    if !req.gateway.trim().is_empty() {
        let gateway = parse(&req.gateway, "Routerens adresse")?;
        if u32::from(gateway) & mask != network || gateway == ip || !usable(gateway) {
            return Err(
                "Routerens adresse skal ligge i samme net som Pi’en og være en anden end Pi’ens."
                    .into(),
            );
        }
    }
    for server in req.dns.iter().filter(|s| !s.trim().is_empty()) {
        let address = parse(server, "DNS-adressen")?;
        if address.is_unspecified() || address.is_broadcast() || address.is_multicast() {
            return Err(format!("DNS-adressen »{address}« kan ikke bruges."));
        }
    }
    Ok(())
}

pub fn validate_update(req: &NetworkUpdate) -> Result<String, String> {
    check_addresses(req)?;
    let (connection, _) = active_connection()?;
    if !check_can_modify() {
        return Err("Kerfbound har ikke lov til at ændre netværket på denne Pi.".into());
    }
    Ok(connection)
}

pub fn apply_update(connection: &str, req: &NetworkUpdate) -> Result<(), String> {
    if req.method == "auto" {
        run_nmcli(&[
            "con",
            "mod",
            connection,
            "ipv4.method",
            "auto",
            "ipv4.addresses",
            "",
            "ipv4.gateway",
            "",
            "ipv4.dns",
            "",
        ])?;
    } else {
        let cidr = format!("{}/{}", req.ip.trim(), req.prefix);
        let gw = req.gateway.trim();
        let dns_joined = req
            .dns
            .iter()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(" ");
        run_nmcli(&[
            "con",
            "mod",
            connection,
            "ipv4.method",
            "manual",
            "ipv4.addresses",
            &cidr,
            "ipv4.gateway",
            gw,
            "ipv4.dns",
            &dns_joined,
        ])?;
    }
    run_nmcli(&["con", "up", connection])?;
    Ok(())
}

/// Holder øje med, om nogen når Pi'en efter en ændring.
#[derive(Default)]
pub struct Rollback {
    busy: AtomicBool,
    waiting: AtomicBool,
    confirmed: AtomicBool,
}

impl Rollback {
    /// Enhver forespørgsel udefra efter ændringen viser, at Pi'en kan nås.
    pub fn seen(&self, peer: IpAddr) {
        if !peer.is_loopback() && self.waiting.load(Ordering::Acquire) {
            self.confirmed.store(true, Ordering::Release);
        }
    }

    fn wait(&self, limit: Duration) -> bool {
        self.confirmed.store(false, Ordering::Release);
        self.waiting.store(true, Ordering::Release);
        let until = Instant::now() + limit;
        while Instant::now() < until && !self.confirmed.load(Ordering::Acquire) {
            thread::sleep(Duration::from_millis(200));
        }
        self.waiting.store(false, Ordering::Release);
        self.confirmed.load(Ordering::Acquire)
    }
}

#[derive(Serialize, Deserialize)]
struct Previous {
    connection: String,
    settings: NetworkUpdate,
}

/// Venter på bekræftelse og sætter ellers den gamle opsætning tilbage.
fn supervise(app: &App, previous: Previous) {
    if !app.0.network.wait(CONFIRM_WITHIN) {
        match apply_update(&previous.connection, &previous.settings) {
            Ok(()) => app.0.store.warn(
                "Ingen forbandt til Pi’en inden 60 sekunder efter netværksændringen, så den gamle opsætning er sat tilbage."
                    .into(),
            ),
            Err(failure) => app.0.store.warn(format!(
                "Den gamle netværksopsætning kunne ikke sættes tilbage: {failure}"
            )),
        }
    }
    let _ = app.0.store.remove(PENDING);
    app.0.network.busy.store(false, Ordering::Release);
}

/// Blev Pi'en genstartet før bekræftelsen, ventes der igen.
pub fn resume(app: &App) {
    let Some(previous) = app.0.store.load::<Previous>(PENDING, "Netværksændringen") else {
        return;
    };
    app.0.network.busy.store(true, Ordering::Release);
    let app = app.clone();
    thread::spawn(move || supervise(&app, previous));
}

pub async fn info() -> Result<Json<NetworkInfo>, ApiError> {
    blocking(|| Ok(Json(read_network()))).await
}

#[derive(Serialize)]
pub struct Applied {
    ok: bool,
    method: String,
    target_url: Option<String>,
    fallback_url: String,
    revert_after_s: u64,
}

pub async fn change(
    State(app): State<App>,
    Json(req): Json<NetworkUpdate>,
) -> Result<Json<Applied>, ApiError> {
    blocking(move || {
        if app.queue().sending() || app.0.laser.busy() {
            return Err(error(
                StatusCode::CONFLICT,
                "Vent, til maskinen er færdig, før netværket ændres.",
            ));
        }
        let connection = validate_update(&req).map_err(invalid)?;
        let current = read_network();
        let manual = current.method == "manual";
        let previous = Previous {
            connection: connection.clone(),
            settings: NetworkUpdate {
                method: if manual { "manual" } else { "auto" }.into(),
                ip: if manual { current.ip } else { String::new() },
                prefix: current.prefix,
                gateway: if manual { current.gateway } else { String::new() },
                dns: if manual { current.dns } else { Vec::new() },
            },
        };
        if app.0.network.busy.swap(true, Ordering::AcqRel) {
            return Err(error(
                StatusCode::CONFLICT,
                "En netværksændring er allerede i gang. Vent et minut.",
            ));
        }
        if let Err(failure) = app.0.store.save(PENDING, &previous) {
            app.0.network.busy.store(false, Ordering::Release);
            return Err(storage(failure));
        }
        let port = app.0.http_port;
        let host = std::fs::read_to_string("/etc/hostname")
            .map(|s| s.trim().to_ascii_lowercase())
            .unwrap_or_else(|_| "megacut".into());
        let reply = Applied {
            ok: true,
            method: req.method.clone(),
            target_url: (req.method == "manual")
                .then(|| format!("http://{}:{port}/", req.ip.trim())),
            fallback_url: format!("http://{host}.local:{port}/"),
            revert_after_s: CONFIRM_WITHIN.as_secs(),
        };
        thread::spawn(move || {
            // Svaret skal nå frem, før forbindelsen skiftes.
            thread::sleep(Duration::from_millis(450));
            if let Err(failure) = apply_update(&connection, &req) {
                app.0
                    .store
                    .warn(format!("Netværksændringen mislykkedes. {failure}"));
                let _ = apply_update(&previous.connection, &previous.settings);
                let _ = app.0.store.remove(PENDING);
                app.0.network.busy.store(false, Ordering::Release);
                return;
            }
            supervise(&app, previous);
        });
        Ok(Json(reply))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn manual(ip: &str, gateway: &str) -> Result<(), String> {
        check_addresses(&NetworkUpdate {
            method: "manual".into(),
            ip: ip.into(),
            prefix: 24,
            gateway: gateway.into(),
            dns: vec!["1.1.1.1".into()],
        })
    }

    #[test]
    fn addresses_that_would_lock_the_user_out_are_refused() {
        assert!(manual("192.168.1.50", "192.168.1.1").is_ok());
        assert!(manual("10.0.0.20", "").is_ok());
        for (ip, gateway) in [
            ("8.8.8.8", ""),
            ("127.0.0.1", ""),
            ("10.0.0.255", ""),
            ("10.0.0.0", ""),
            ("10.0.0.5", "192.168.55.1"),
            ("10.0.0.5", "10.0.0.5"),
            ("ikke", ""),
        ] {
            assert!(manual(ip, gateway).is_err(), "{ip} {gateway}");
        }
    }

    #[test]
    fn only_requests_from_outside_confirm_a_change() {
        let rollback = std::sync::Arc::new(Rollback::default());
        assert!(!rollback.wait(Duration::from_millis(300)));
        let other = rollback.clone();
        let visitor = thread::spawn(move || {
            thread::sleep(Duration::from_millis(100));
            other.seen("127.0.0.1".parse().unwrap());
            other.seen("192.168.1.7".parse().unwrap());
        });
        assert!(rollback.wait(Duration::from_secs(5)));
        visitor.join().unwrap();
    }
}
