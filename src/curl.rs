//! Udgående kald med curl. Adresse og hemmeligheder gives på stdin, så de aldrig
//! står i proceslisten.

use crate::store::write_atomic;
use std::{
    fs,
    io::Write,
    path::Path,
    process::{Command, Stdio},
};

pub struct Request<'a> {
    pub url: &'a str,
    pub headers: &'a [String],
    /// `None` giver GET, ellers POST med JSON.
    pub body: Option<&'a [u8]>,
    pub timeout_secs: u64,
}

pub enum Failure {
    Unreachable,
    TooSlow,
    Other,
}

/// Kun rigtige webadresser. En adresse, der begynder med `-` eller `file:`, afvises.
pub fn check_url(url: &str) -> Result<(), String> {
    let rest = url
        .strip_prefix("http://")
        .or_else(|| url.strip_prefix("https://"));
    match rest {
        Some(rest)
            if !rest.is_empty()
                && !rest.starts_with('/')
                && !url.chars().any(|c| c.is_whitespace() || c.is_control()) =>
        {
            Ok(())
        }
        _ => Err("Adressen skal begynde med http:// eller https:// og være uden mellemrum.".into()),
    }
}

fn quote(text: &str) -> String {
    let escaped = text
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('\n', "\\n")
        .replace('\r', "\\r")
        .replace('\t', "\\t");
    format!("\"{escaped}\"")
}

fn config(request: &Request, body_file: Option<&Path>) -> String {
    let mut lines = format!(
        "url = {}\nmax-time = {}\nwrite-out = \"\\n%{{http_code}}\"\n",
        quote(request.url),
        request.timeout_secs
    );
    for header in request.headers {
        lines.push_str(&format!("header = {}\n", quote(header)));
    }
    if let Some(file) = body_file {
        lines.push_str("header = \"Content-Type: application/json\"\n");
        lines.push_str(&format!(
            "data-binary = {}\n",
            quote(&format!("@{}", file.display()))
        ));
    }
    lines
}

/// Returnerer statuskode og svar. `scratch` er en mappe til forespørgslens indhold.
pub fn send(request: &Request, scratch: &Path) -> Result<(u16, Vec<u8>), Failure> {
    check_url(request.url).map_err(|_| Failure::Other)?;
    let body_file = match request.body {
        Some(body) => {
            let file = scratch.join(format!(
                "curl-{}-{:?}.tmp",
                crate::store::unix_millis(),
                std::thread::current().id()
            ));
            write_atomic(&file, body).map_err(|_| Failure::Other)?;
            Some(file)
        }
        None => None,
    };
    let output = (|| {
        let mut child = Command::new("curl")
            .args(["-q", "-sS", "--proto", "=http,https", "--config", "-"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin.write_all(config(request, body_file.as_deref()).as_bytes())?;
        }
        child.wait_with_output()
    })();
    if let Some(file) = body_file {
        let _ = fs::remove_file(file);
    }
    let output = output.map_err(|_| Failure::Other)?;
    match output.status.code() {
        Some(0) => {}
        Some(5..=7) => return Err(Failure::Unreachable),
        Some(28) => return Err(Failure::TooSlow),
        _ => return Err(Failure::Other),
    }
    let mut reply = output.stdout;
    let split = reply
        .iter()
        .rposition(|&byte| byte == b'\n')
        .ok_or(Failure::Other)?;
    let status = std::str::from_utf8(&reply[split + 1..])
        .ok()
        .and_then(|code| code.parse().ok())
        .ok_or(Failure::Other)?;
    reply.truncate(split);
    Ok((status, reply))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_web_addresses_are_accepted() {
        assert!(check_url("http://10.0.0.5:11434/api/chat").is_ok());
        assert!(check_url("https://example.dk/hook?a=1").is_ok());
        for bad in [
            "",
            "-V",
            "--output",
            "file:///etc/hostname",
            "http://",
            "http:///etc",
            "ftp://x",
            "http://a b",
            "http://a\nheader = x",
        ] {
            assert!(check_url(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn config_keeps_secrets_quoted_on_one_line() {
        let headers = vec!["Authorization: Bearer a\"b\\c\nurl = \"http://ond\"".to_string()];
        let text = config(
            &Request {
                url: "http://x",
                headers: &headers,
                body: None,
                timeout_secs: 5,
            },
            None,
        );
        assert_eq!(text.lines().filter(|l| l.starts_with("url = ")).count(), 1);
        assert_eq!(text.lines().count(), 4);
    }
}
