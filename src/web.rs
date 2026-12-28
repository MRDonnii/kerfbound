//! Fælles for alle endepunkter: danske fejl, adgangskontrol, komprimering og
//! de indlejrede filer til browseren.

use crate::{App, access};
use axum::{
    body::{Body, to_bytes},
    extract::{ConnectInfo, FromRequest, Request, State, rejection::JsonRejection},
    http::{HeaderMap, HeaderValue, Method, StatusCode, Uri, header},
    middleware::Next,
    response::{IntoResponse, Response},
};
use rust_embed::RustEmbed;
use serde::{Serialize, de::DeserializeOwned};
use std::{
    collections::HashMap,
    io::{self, Write},
    net::SocketAddr,
    sync::{Mutex, OnceLock, PoisonError},
};

pub const BODY_LIMIT: usize = 64 * 1024 * 1024;

pub type ApiError = (StatusCode, Json<ErrorMessage>);

#[derive(Serialize)]
pub struct ErrorMessage {
    pub error: String,
}

pub fn error(status: StatusCode, message: impl Into<String>) -> ApiError {
    (
        status,
        Json(ErrorMessage {
            error: message.into(),
        }),
    )
}

pub fn invalid(message: String) -> ApiError {
    error(StatusCode::UNPROCESSABLE_ENTITY, message)
}

pub fn storage(failure: io::Error) -> ApiError {
    eprintln!("Datalager: {failure}");
    error(
        StatusCode::INTERNAL_SERVER_ERROR,
        "Oplysningerne kunne ikke gemmes på Pi’en. Kontrollér, at SD-kortet ikke er fyldt.",
    )
}

/// Kører diskarbejde og andre blokerende kald uden for serverens tråde.
pub async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, ApiError> + Send + 'static,
) -> Result<T, ApiError> {
    tokio::task::spawn_blocking(work).await.map_err(|_| {
        error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Pi’en kunne ikke udføre handlingen. Prøv igen.",
        )
    })?
}

/// Som axums `Json`, men afvisninger er danske.
pub struct Json<T>(pub T);

impl<S: Send + Sync, T: DeserializeOwned> FromRequest<S> for Json<T> {
    type Rejection = ApiError;

    async fn from_request(request: Request, state: &S) -> Result<Self, ApiError> {
        match axum::Json::<T>::from_request(request, state).await {
            Ok(axum::Json(value)) => Ok(Self(value)),
            Err(rejection) => Err(explain(&rejection)),
        }
    }
}

impl<T: Serialize> IntoResponse for Json<T> {
    fn into_response(self) -> Response {
        axum::Json(self.0).into_response()
    }
}

fn explain(rejection: &JsonRejection) -> ApiError {
    let status = rejection.status();
    let message = match rejection {
        JsonRejection::MissingJsonContentType(_) => "Oplysningerne skal sendes som JSON.".into(),
        JsonRejection::JsonSyntaxError(_) => {
            "Oplysningerne nåede kun delvist frem eller var beskadigede. Prøv igen.".into()
        }
        JsonRejection::JsonDataError(failure) => explain_data(&failure.body_text()),
        _ => plain_message(status).into(),
    };
    error(status, message)
}

/// Gør serdes »sti: besked at line …« til en sætning med feltets navn.
fn explain_data(text: &str) -> String {
    let detail = text.split_once("target type: ").map_or(text, |(_, rest)| rest);
    let (path, message) = match detail.split_once(": ") {
        Some((path, message)) if !path.contains(' ') => (path, message),
        _ => ("", detail),
    };
    if let Some(field) = message
        .strip_prefix("missing field `")
        .and_then(|rest| rest.split_once('`'))
    {
        let full = if path.is_empty() {
            field.0.to_string()
        } else {
            format!("{path}.{}", field.0)
        };
        return format!("Der mangler oplysningen »{full}«.");
    }
    if path.is_empty() {
        "En af oplysningerne har en forkert værdi.".into()
    } else {
        format!("Oplysningen »{path}« har en forkert værdi.")
    }
}

fn plain_message(status: StatusCode) -> &'static str {
    match status {
        StatusCode::NOT_FOUND => "Det findes ikke på Pi’en.",
        StatusCode::METHOD_NOT_ALLOWED => "Handlingen understøttes ikke. Genindlæs siden.",
        StatusCode::PAYLOAD_TOO_LARGE => {
            "Det er for stort til at sende. Grænsen er 64 MB; brug et mindre billede."
        }
        StatusCode::BAD_REQUEST => "Pi’en kunne ikke forstå forespørgslen. Genindlæs siden.",
        _ => "Pi’en kunne ikke udføre handlingen. Prøv igen.",
    }
}

fn is_allowed_host(host: &str, configured: &[String]) -> bool {
    if configured
        .iter()
        .any(|allowed| host.eq_ignore_ascii_case(allowed))
    {
        return true;
    }
    let bare = host.split(':').next().unwrap_or(host).to_ascii_lowercase();
    if bare == "localhost" || bare.ends_with(".local") {
        return true;
    }
    bare.parse::<std::net::Ipv4Addr>()
        .is_ok_and(|ip| ip.is_private() || ip.is_loopback() || ip.is_link_local())
}

fn text<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name).and_then(|value| value.to_str().ok())
}

fn same_origin(headers: &HeaderMap) -> bool {
    text(headers, "x-megacut") == Some("1")
        && text(headers, "sec-fetch-site").is_none_or(|value| value == "same-origin")
        && text(headers, "origin").is_none_or(|origin| {
            origin
                .strip_prefix("http://")
                .or_else(|| origin.strip_prefix("https://"))
                == text(headers, "host")
        })
}

/// Værtsnavn, oprindelse og kode til maskinen.
pub async fn guard(State(app): State<App>, request: Request, next: Next) -> Response {
    let headers = request.headers();
    if !text(headers, "host").is_some_and(|host| is_allowed_host(host, &app.0.hostnames)) {
        return error(
            StatusCode::FORBIDDEN,
            "Åbn Kerfbound på Pi’ens lokale adresse.",
        )
        .into_response();
    }
    let method = request.method();
    let reading = matches!(*method, Method::GET | Method::HEAD | Method::OPTIONS);
    if !reading && !same_origin(headers) {
        return error(
            StatusCode::FORBIDDEN,
            "Åbn webappen direkte for at sende denne handling.",
        )
        .into_response();
    }
    if access::needs_code(method, request.uri().path())
        && !app.0.access.allows(text(headers, "cookie"))
    {
        return error(
            StatusCode::UNAUTHORIZED,
            "Indtast koden til maskinen først.",
        )
        .into_response();
    }
    if let Some(ConnectInfo(peer)) = request.extensions().get::<ConnectInfo<SocketAddr>>() {
        app.0.network.seen(peer.ip());
    }
    let mut response = next.run(request).await;
    response.headers_mut().insert(
        "content-security-policy",
        HeaderValue::from_static(
            "default-src 'self'; img-src 'self' blob: data:; style-src 'self'; frame-ancestors 'none'; base-uri 'none'",
        ),
    );
    response
}

fn wants_gzip(headers: &HeaderMap) -> bool {
    text(headers, "accept-encoding").is_some_and(|list| {
        list.split(',')
            .any(|item| item.trim().split(';').next() == Some("gzip"))
    })
}

fn compressible(kind: &str) -> bool {
    kind.starts_with("application/json")
        || kind.starts_with("text/")
        || kind.starts_with("image/svg")
}

fn gzip(data: &[u8], level: u32) -> Vec<u8> {
    let mut encoder =
        flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::new(level));
    // Skrivning til en Vec kan ikke fejle.
    let _ = encoder.write_all(data);
    encoder.finish().unwrap_or_default()
}

/// Gør alle fejlsvar til dansk JSON og komprimerer tekstsvar. Kamerastrømmen
/// har en anden indholdstype og røres ikke.
pub async fn finish(request: Request, next: Next) -> Response {
    let compress = wants_gzip(request.headers());
    let response = next.run(request).await;
    let status = response.status();
    let kind = text(response.headers(), "content-type").unwrap_or_default();
    if (status.is_client_error() || status.is_server_error())
        && !kind.starts_with("application/json")
    {
        return error(status, plain_message(status)).into_response();
    }
    if !compress
        || !compressible(kind)
        || response.headers().contains_key(header::CONTENT_ENCODING)
    {
        return response;
    }
    let (mut parts, body) = response.into_parts();
    let Ok(bytes) = to_bytes(body, usize::MAX).await else {
        return error(
            StatusCode::INTERNAL_SERVER_ERROR,
            plain_message(StatusCode::INTERNAL_SERVER_ERROR),
        )
        .into_response();
    };
    if bytes.len() < 1024 {
        return Response::from_parts(parts, Body::from(bytes));
    }
    parts.headers.remove(header::CONTENT_LENGTH);
    parts
        .headers
        .insert(header::CONTENT_ENCODING, HeaderValue::from_static("gzip"));
    parts
        .headers
        .insert(header::VARY, HeaderValue::from_static("accept-encoding"));
    Response::from_parts(parts, Body::from(gzip(&bytes, 1)))
}

#[derive(RustEmbed)]
#[folder = "frontend/dist/"]
struct WebAssets;

fn mime_for_path(path: &str) -> &'static str {
    match path.rsplit_once('.').map(|(_, extension)| extension) {
        Some("html") => "text/html; charset=utf-8",
        Some("js" | "mjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("ico") => "image/x-icon",
        Some("json") => "application/json; charset=utf-8",
        Some("woff2") => "font/woff2",
        _ => "application/octet-stream",
    }
}

/// Hver fil komprimeres kun første gang; Pi’en er langsom til det.
fn packed(path: &str, data: &[u8]) -> Vec<u8> {
    static CACHE: OnceLock<Mutex<HashMap<String, Vec<u8>>>> = OnceLock::new();
    let mut cache = CACHE
        .get_or_init(Mutex::default)
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    cache
        .entry(path.to_string())
        .or_insert_with(|| gzip(data, 6))
        .clone()
}

pub async fn serve_spa(uri: Uri, headers: HeaderMap) -> Response {
    let raw = uri.path().trim_start_matches('/');
    if raw == "api" || raw.starts_with("api/") {
        return error(StatusCode::NOT_FOUND, plain_message(StatusCode::NOT_FOUND)).into_response();
    }
    let path = if raw.is_empty() { "index.html" } else { raw };
    let (served_path, file) = match WebAssets::get(path) {
        Some(file) => (path, file),
        None => match WebAssets::get("index.html") {
            Some(file) => ("index.html", file),
            None => return error(StatusCode::NOT_FOUND, "Brugerfladen mangler.").into_response(),
        },
    };
    let cache = if served_path.starts_with("assets/") {
        "public, max-age=31536000, immutable"
    } else {
        "no-store"
    };
    let kind = mime_for_path(served_path);
    let compress = wants_gzip(&headers) && compressible(kind);
    let data = if compress {
        packed(served_path, &file.data)
    } else {
        file.data.into_owned()
    };
    let mut response = (
        [
            (header::CONTENT_TYPE, kind),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (header::CACHE_CONTROL, cache),
            (header::VARY, "accept-encoding"),
        ],
        data,
    )
        .into_response();
    if compress {
        response
            .headers_mut()
            .insert(header::CONTENT_ENCODING, HeaderValue::from_static("gzip"));
    }
    response
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn data_errors_name_the_field_in_danish() {
        let prefix = "Failed to deserialize the JSON body into the target type: ";
        assert_eq!(
            explain_data(&format!("{prefix}missing field `design` at line 1 column 9")),
            "Der mangler oplysningen »design«."
        );
        assert_eq!(
            explain_data(&format!(
                "{prefix}settings.copies: invalid type: string \"to\", expected u16 at line 1"
            )),
            "Oplysningen »settings.copies« har en forkert værdi."
        );
    }

    #[test]
    fn only_local_hosts_are_served() {
        for host in ["192.168.1.9:8080", "megacut.local:8080", "127.0.0.1", "localhost"] {
            assert!(is_allowed_host(host, &[]), "{host}");
        }
        assert!(!is_allowed_host("evil.example.com", &[]));
        assert!(!is_allowed_host("8.8.8.8", &[]));
    }

    #[test]
    fn gzip_round_trips() {
        let data = "streg ".repeat(500);
        let packed = gzip(data.as_bytes(), 6);
        assert!(packed.len() < data.len() / 4);
        let mut plain = String::new();
        std::io::Read::read_to_string(&mut flate2::read::GzDecoder::new(&packed[..]), &mut plain)
            .unwrap();
        assert_eq!(plain, data);
    }
}
