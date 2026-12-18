use serde::{Deserialize, Serialize};
use std::net::Ipv4Addr;
use std::process::Command;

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

#[derive(Clone, Debug, Deserialize)]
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
        .map_err(|e| format!("Kunne ikke køre nmcli: {e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let msg = if err.is_empty() {
            String::from_utf8_lossy(&out.stdout).trim().to_string()
        } else {
            err
        };
        return Err(if msg.is_empty() {
            "nmcli returnerede fejl".to_string()
        } else {
            msg
        });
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

pub fn validate_update(req: &NetworkUpdate) -> Result<String, String> {
    let (connection, _) = active_connection()?;
    if !check_can_modify() {
        return Err("Kerfbound mangler NetworkManager-rettigheder (Polkit) til at ændre netværket.".to_string());
    }
    match req.method.as_str() {
        "auto" => Ok(connection),
        "manual" => {
            req.ip
                .trim()
                .parse::<Ipv4Addr>()
                .map_err(|_| "Ugyldig IPv4-adresse.".to_string())?;
            if !(8..=30).contains(&req.prefix) {
                return Err("Subnet-præfiks skal være mellem 8 og 30 (typisk 24).".to_string());
            }
            if !req.gateway.trim().is_empty() {
                req.gateway
                    .trim()
                    .parse::<Ipv4Addr>()
                    .map_err(|_| "Ugyldig gateway-adresse.".to_string())?;
            }
            for d in &req.dns {
                let t = d.trim();
                if !t.is_empty() {
                    t.parse::<Ipv4Addr>()
                        .map_err(|_| format!("Ugyldig DNS-adresse: {t}"))?;
                }
            }
            Ok(connection)
        }
        _ => Err("Tilstand skal være 'auto' (DHCP) eller 'manual' (Fast IP).".to_string()),
    }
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
