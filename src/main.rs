mod design;
mod laser;
mod laser_export;
mod ai;
mod network;
mod peripherals;
mod plan;
mod serial;

use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Path, Request, State},
    http::{StatusCode, Uri, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use rust_embed::RustEmbed;
use design::{Design, Input};
use plan::{Plan, Settings};
use serde::{Deserialize, Serialize};
use serial::Port;
use std::{
    collections::BTreeSet,
    env, fs, io,
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU8, Ordering},
    },
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use usvg::fontdb::Database;

const MAX_JOBS: usize = 24;
const PORT_PATH: &str = "/dev/serial/by-id/kerfbound-vinyl";

#[derive(Clone)]
struct App(Arc<Shared>);

struct Shared {
    port: PathBuf,
    laser_port: PathBuf,
    laser: Mutex<laser::Session>,
    laser_frame: AtomicU8,
    frame_live: Mutex<FrameLive>,
    tools: Mutex<peripherals::Tools>,
    camera_limit: Arc<tokio::sync::Semaphore>,
    hostnames: Vec<String>,
    data: PathBuf,
    simulate: bool,
    queue: Mutex<Queue>,
    fonts: Mutex<Arc<Database>>,
    stop: AtomicBool,
}

#[derive(Clone, Default, Serialize, Deserialize)]
struct Queue {
    sequence: u32,
    jobs: Vec<Job>,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Stage {
    Ready,
    Sending,
    Sent,
    Stopped,
    Failed,
}

#[derive(Clone, Serialize, Deserialize)]
struct Job {
    id: u32,
    name: String,
    dry: bool,
    #[serde(default)]
    frame: bool,
    stage: Stage,
    progress: usize,
    total: usize,
    note: Option<String>,
    plan: Plan,
}

#[derive(Deserialize)]
struct Preview {
    design: Design,
    settings: Settings,
}

#[derive(Deserialize)]
struct NewJob {
    name: String,
    dry: bool,
    #[serde(default)]
    frame: bool,
    #[serde(flatten)]
    preview: Preview,
}

type ApiError = (StatusCode, Json<ErrorMessage>);

#[derive(Serialize)]
struct ErrorMessage {
    error: String,
}

fn error(status: StatusCode, message: impl Into<String>) -> ApiError {
    (
        status,
        Json(ErrorMessage {
            error: message.into(),
        }),
    )
}

fn invalid(message: String) -> ApiError {
    error(StatusCode::UNPROCESSABLE_ENTITY, message)
}

fn storage(e: io::Error) -> ApiError {
    eprintln!("Joblager {e}");
    error(
        StatusCode::INTERNAL_SERVER_ERROR,
        "Joblisten kunne ikke gemmes på Pi’en.",
    )
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let bind = env::var("MEGACUT_BIND").unwrap_or_else(|_| "127.0.0.1:8080".into());
    let data = PathBuf::from(env::var("MEGACUT_DATA").unwrap_or_else(|_| ".megacut".into()));
    fs::create_dir_all(data.join("uploads"))?;
    let mut fonts = Database::new();
    fonts.load_system_fonts();
    fonts.load_fonts_dir(data.join("fonts"));
    fonts.load_fonts_dir(data.join("uploads"));
    let mut queue: Queue = match fs::read(data.join("jobs.json")) {
        Ok(contents) => serde_json::from_slice(&contents)?,
        Err(e) if e.kind() == io::ErrorKind::NotFound => Queue::default(),
        Err(e) => return Err(e.into()),
    };
    for job in &mut queue.jobs {
        if job.stage == Stage::Sending {
            job.stage = Stage::Failed;
            job.note = Some(
                "Tjenesten blev genstartet under afsendelsen. Kontrollér maskinen og nulpunktet."
                    .into(),
            );
        }
    }
    let mut laser_session = laser::Session::default();
    match fs::read(data.join("laser-profile.json")) {
        Ok(contents) => laser_session.profile = Some(serde_json::from_slice(&contents)?),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error.into()),
    }
    let tools = match fs::read(data.join("laser-tools.json")) {
        Ok(contents) => peripherals::Tools::from_setup(serde_json::from_slice(&contents)?),
        Err(error) if error.kind() == io::ErrorKind::NotFound => peripherals::Tools::default(),
        Err(error) => return Err(error.into()),
    };
    let app = App(Arc::new(Shared {
        port: env::var("MEGACUT_PORT").map_or_else(|_| PORT_PATH.into(), PathBuf::from),
        laser_port: env::var("KERFBOUND_LASER_PORT")
            .map_or_else(|_| laser::USB_PATH.into(), PathBuf::from),
        laser: Mutex::new(laser_session),
        laser_frame: AtomicU8::new(FRAME_IDLE),
        frame_live: Mutex::new(FrameLive::default()),
        tools: Mutex::new(tools),
        camera_limit: Arc::new(tokio::sync::Semaphore::new(1)),
        hostnames: env::var("MEGACUT_HOSTS")
            .unwrap_or_else(|_| bind.clone())
            .split(',')
            .map(str::trim)
            .map(str::to_owned)
            .collect(),
        data,
        simulate: env::var("MEGACUT_SIMULATE").as_deref() == Ok("1"),
        queue: Mutex::new(queue),
        fonts: Mutex::new(Arc::new(fonts)),
        stop: AtomicBool::new(false),
    }));
    app.save(&app.0.queue.lock().unwrap())?;

    let router = Router::new()
        .route("/api/status", get(status))
        .route(
            "/api/version",
            get(|| async { Json(serde_json::json!({"version": VERSION})) }),
        )
        .route("/api/update", get(update_check).post(update_start))
        .route("/api/serial-ports", get(list_serial_ports))
        .route("/api/network", get(get_network).post(set_network))
        .route("/api/materials", get(get_materials).post(save_materials))
        .route("/api/machines", get(get_machines).post(save_machines))
        .route("/api/vinyl/archive", get(get_vinyl_archive).post(save_vinyl_archive))
        .route("/api/vinyl/archive/{id}", post(delete_vinyl_archive))
        .route("/api/history", get(get_job_history).post(add_job_history))
        .route("/api/notify", get(get_notify_config).post(save_notify_config))
        .route("/api/notify/test", post(test_notify))
        .route("/api/ai/config", get(get_ai_config).post(save_ai_config))
        .route("/api/ai/models", get(get_ai_models))
        .route("/api/ai/chat", post(ai_chat))
        .route("/api/projects", get(list_projects).post(save_project))
        .route("/api/projects/{id}", get(get_project).delete(delete_project))
        .route("/api/laser", get(laser_cached))
        .route("/api/laser/status", get(laser_status))
        .route("/api/laser/read", post(laser_read))
        .route("/api/laser/home", post(laser_home))
        .route("/api/laser/jog", post(laser_jog))
        .route("/api/laser/console", post(laser_console))
        .route("/api/laser/fire", post(laser_fire))
        .route("/api/laser/realtime", post(laser_realtime))
        .route("/api/laser/run-gcode", post(laser_run_gcode))
        .route(
            "/api/laser/frame",
            get(laser_frame_status).post(laser_frame_start),
        )
        .route("/api/laser/frame/stop", post(laser_frame_stop))
        .route("/api/laser/power-test", post(laser_power_test))
        .route("/api/laser/run-job", post(laser_run_job))
        .route("/api/laser/export", post(export_laser_job))
        .route("/api/laser/export-layers", post(export_laser_layers))
        .route("/api/laser/tools", get(tools_status))
        .route("/api/laser/setup", post(save_laser_setup))
        .route("/api/laser/tools/read", post(tools_read))
        .route("/api/laser/tools/{name}", post(tools_set))
        .route("/api/laser/camera", get(camera))
        .route("/api/fonts", get(font_list).post(add_font))
        .route("/api/design", post(import_design))
        .route("/api/preview", post(preview))
        .route("/api/jobs", post(add_job))
        .route("/api/jobs/{id}/start", post(start))
        .route("/api/jobs/{id}/stop", post(stop))
        .route("/api/jobs/{id}/remove", post(remove))
        .fallback(serve_spa)
        .layer(DefaultBodyLimit::max(20 * 1024 * 1024))
        .layer(middleware::from_fn_with_state(app.clone(), same_origin))
        .with_state(app);
    let listener = tokio::net::TcpListener::bind(&bind).await?;
    println!("Kerfbound lytter på {}", listener.local_addr()?);
    axum::serve(listener, router).await?;
    Ok(())
}

const VERSION: &str = env!("CARGO_PKG_VERSION");
const UPDATER: &str = include_str!("../deploy/update.py");
static UPDATE_RUNNING: AtomicBool = AtomicBool::new(false);

async fn update_check() -> Result<Json<serde_json::Value>, ApiError> {
    let output = tokio::process::Command::new("python3")
        .args(["-c", UPDATER, "check", VERSION])
        .output()
        .await
        .map_err(|_| error(StatusCode::BAD_GATEWAY, "Kunne ikke tjekke GitHub."))?;
    if !output.status.success() {
        return Err(error(
            StatusCode::BAD_GATEWAY,
            "Kunne ikke læse en gyldig udgivelse fra GitHub.",
        ));
    }
    serde_json::from_slice(&output.stdout)
        .map(Json)
        .map_err(|_| error(StatusCode::BAD_GATEWAY, "GitHub gav et ugyldigt svar."))
}

async fn update_start(State(app): State<App>) -> Result<StatusCode, ApiError> {
    if app.0.simulate || env::var("KERFBOUND_MANAGED").as_deref() != Ok("1") {
        return Err(error(
            StatusCode::CONFLICT,
            "Automatisk opdatering kræver systemd-installationen på Pi’en.",
        ));
    }
    let queue = app.0.queue.lock().unwrap();
    let _laser = app
        .0
        .laser
        .try_lock()
        .map_err(|_| error(StatusCode::CONFLICT, "Laseren er optaget."))?;
    if queue.jobs.iter().any(|job| job.stage == Stage::Sending)
        || UPDATE_RUNNING.swap(true, Ordering::AcqRel)
    {
        return Err(error(
            StatusCode::CONFLICT,
            "Der kører allerede et job eller en opdatering.",
        ));
    }
    let result = (|| {
        let binary = env::current_exe()?;
        std::process::Command::new("systemd-run")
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
            .status()
    })();
    match result {
        Ok(status) if status.success() => {
            // A successful installation restarts the server. Release the guard if the update fails.
            tokio::spawn(async {
                tokio::time::sleep(Duration::from_secs(2)).await;
                loop {
                    let running = tokio::process::Command::new("systemctl")
                        .args(["--user", "is-active", "--quiet", "kerfbound-update.service"])
                        .status()
                        .await;
                    if !running.is_ok_and(|status| status.success()) {
                        break;
                    }
                    tokio::time::sleep(Duration::from_secs(2)).await;
                }
                UPDATE_RUNNING.store(false, Ordering::Release);
            });
            Ok(StatusCode::ACCEPTED)
        }
        _ => {
            UPDATE_RUNNING.store(false, Ordering::Release);
            Err(error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Opdateringen kunne ikke startes.",
            ))
        }
    }
}

#[allow(dead_code)]
fn asset(kind: &'static str, text: &'static str) -> impl IntoResponse {
    (
        [
            ("content-type", kind),
            ("x-content-type-options", "nosniff"),
            ("cache-control", "no-store"),
        ],
        text,
    )
}

fn is_allowed_host(host: &str, configured: &[String]) -> bool {
    if configured.iter().any(|allowed| host.eq_ignore_ascii_case(allowed)) {
        return true;
    }
    let bare = host.split(':').next().unwrap_or(host).to_ascii_lowercase();
    if bare == "localhost" || bare == "127.0.0.1" || bare.ends_with(".local") {
        return true;
    }
    if let Ok(ip) = bare.parse::<std::net::Ipv4Addr>() {
        return ip.is_private() || ip.is_loopback() || ip.is_link_local();
    }
    false
}

async fn same_origin(State(app): State<App>, req: Request, next: Next) -> Response {
    let host = req
        .headers()
        .get("host")
        .and_then(|host| host.to_str().ok());
    if !host.is_some_and(|host| is_allowed_host(host, &app.0.hostnames)) {
        return error(
            StatusCode::FORBIDDEN,
            "Åbn Kerfbound på Pi’ens lokale adresse.",
        )
        .into_response();
    }
    if req.method() == axum::http::Method::POST {
        let header = |name| {
            req.headers()
                .get(name)
                .and_then(|value| value.to_str().ok())
        };
        let valid = header("x-megacut") == Some("1")
            && header("sec-fetch-site").is_none_or(|value| value == "same-origin")
            && header("origin").is_none_or(|origin| {
                origin
                    .strip_prefix("http://")
                    .or_else(|| origin.strip_prefix("https://"))
                    == header("host")
            });
        if !valid {
            return error(
                StatusCode::FORBIDDEN,
                "Åbn webappen direkte for at sende denne handling.",
            )
            .into_response();
        }
    }
    let mut response = next.run(req).await;
    response.headers_mut().insert(
        "content-security-policy",
        "default-src 'self'; img-src 'self' blob: data:; style-src 'self'; frame-ancestors 'none'; base-uri 'none'".parse().unwrap(),
    );
    response
}

#[derive(Serialize)]
struct Status<'a> {
    connected: bool,
    laser_connected: bool,
    simulated: bool,
    stopping: bool,
    jobs: Vec<JobRow<'a>>,
}

#[derive(Serialize)]
struct JobRow<'a> {
    id: u32,
    name: &'a str,
    dry: bool,
    frame: bool,
    stage: Stage,
    progress: usize,
    total: usize,
    note: &'a Option<String>,
}

async fn status(State(app): State<App>) -> Response {
    let queue = app.0.queue.lock().unwrap();
    Json(Status {
        connected: app.0.port.exists(),
        laser_connected: !app.0.simulate && app.0.laser_port.exists(),
        simulated: app.0.simulate,
        stopping: app.0.stop.load(Ordering::Relaxed)
            && queue.jobs.iter().any(|job| job.stage == Stage::Sending),
        jobs: queue
            .jobs
            .iter()
            .rev()
            .map(|job| JobRow {
                id: job.id,
                name: &job.name,
                dry: job.dry,
                frame: job.frame,
                stage: job.stage,
                progress: job.progress,
                total: job.total,
                note: &job.note,
            })
            .collect(),
    })
    .into_response()
}

#[derive(Serialize)]
struct LaserView {
    connected: bool,
    position: Option<laser::Position>,
    profile: Option<laser::Profile>,
    homed: bool,
}

impl App {
    fn laser_view(&self, device: &laser::Session) -> LaserView {
        let connected = !self.0.simulate && self.0.laser_port.exists();
        LaserView {
            connected,
            position: if connected {
                device.position.clone()
            } else {
                None
            },
            profile: device.profile.clone(),
            homed: connected && device.homed,
        }
    }
}

async fn laser_cached(State(app): State<App>) -> Result<Json<LaserView>, ApiError> {
    let device = app
        .0
        .laser
        .try_lock()
        .map_err(|_| error(StatusCode::CONFLICT, "Laseren er optaget."))?;
    Ok(Json(app.laser_view(&device)))
}

async fn laser_status(State(app): State<App>) -> Result<Json<LaserView>, ApiError> {
    if app.0.simulate || app.0.laser_port == app.0.port || !app.0.laser_port.exists() {
        return laser_cached(State(app)).await;
    }
    laser_action(app, |device, path| device.status(path).map(|_| ()), false).await
}

async fn laser_read(State(app): State<App>) -> Result<Json<LaserView>, ApiError> {
    laser_action(app, |device, path| device.inspect(path), true).await
}

async fn laser_home(State(app): State<App>) -> Result<Json<LaserView>, ApiError> {
    laser_action(app, |device, path| device.home(path), false).await
}

async fn laser_jog(
    State(app): State<App>,
    Json(jog): Json<laser::Jog>,
) -> Result<Json<LaserView>, ApiError> {
    laser_action(app, |device, path| device.jog(path, jog), false).await
}

const FRAME_IDLE: u8 = 0;
const FRAME_RUNNING: u8 = 1;
const FRAME_STOPPING: u8 = 2;

#[derive(Clone, Default, Serialize)]
struct FrameLive {
    job: bool,
    powered: bool,
    position: Option<[f64; 3]>,
    completed: usize,
    total: usize,
    trail: Vec<[f64; 2]>,
}

#[derive(Serialize)]
struct FrameStatus {
    live: FrameLive,
    active: bool,
    stopping: bool,
}

async fn laser_frame_status(State(app): State<App>) -> Json<FrameStatus> {
    let state = app.0.laser_frame.load(Ordering::Acquire);
    Json(FrameStatus {
        live: app.0.frame_live.lock().unwrap().clone(),
        active: state != FRAME_IDLE,
        stopping: state == FRAME_STOPPING,
    })
}

#[derive(Serialize)]
struct FrameResult {
    stopped: bool,
    laser: LaserView,
}

#[derive(Deserialize)]
struct LaserTest {
    #[serde(flatten)]
    design: Design,
    #[serde(default)]
    dry: bool,
}

async fn laser_frame_start(
    State(app): State<App>,
    Json(test): Json<LaserTest>,
) -> Result<Json<FrameResult>, ApiError> {
    run_laser_test(app, PhysicalLaserTest::Frame(test)).await
}

#[derive(Deserialize)]
struct PowerTest {
    feed: u32,
}

async fn laser_power_test(
    State(app): State<App>,
    Json(test): Json<PowerTest>,
) -> Result<Json<FrameResult>, ApiError> {
    run_laser_test(app, PhysicalLaserTest::Power(test.feed)).await
}

async fn laser_run_job(
    State(app): State<App>,
    Json(job): Json<laser_export::LayeredJob>,
) -> Result<Json<FrameResult>, ApiError> {
    run_laser_test(app, PhysicalLaserTest::Job(job)).await
}

enum PhysicalLaserTest {
    Frame(LaserTest),
    Power(u32),
    Job(laser_export::LayeredJob),
    Gcode(String),
}

async fn run_laser_test(app: App, test: PhysicalLaserTest) -> Result<Json<FrameResult>, ApiError> {
    tokio::task::spawn_blocking(move || {
        if app.0.simulate || app.0.laser_port == app.0.port {
            return Err(error(
                StatusCode::CONFLICT,
                "Laserstyring kræver sin egen USB-port.",
            ));
        }
        let mut device = app
            .0
            .laser
            .try_lock()
            .map_err(|_| error(StatusCode::CONFLICT, "Laseren er optaget."))?;
        if UPDATE_RUNNING.load(Ordering::Acquire) {
            return Err(error(StatusCode::CONFLICT, "Kerfbound opdateres."));
        }
        *app.0.frame_live.lock().unwrap() = FrameLive {
            powered: !matches!(test, PhysicalLaserTest::Frame(_)),
            job: matches!(test, PhysicalLaserTest::Job(_)),
            ..FrameLive::default()
        };
        app.0.laser_frame.store(FRAME_RUNNING, Ordering::Release);
        let cancelled = || app.0.laser_frame.load(Ordering::Acquire) == FRAME_STOPPING;
        let observe = |position: &laser::Position, completed, total| {
            let mut live = app.0.frame_live.lock().unwrap();
            live.position = Some(position.machine);
            live.completed = completed;
            live.total = total;
            let point = [position.machine[0], position.machine[1]];
            if live.trail.last() != Some(&point) {
                if live.trail.len() == 500 {
                    live.trail.remove(0);
                }
                live.trail.push(point);
            }
        };
        let result = match test {
            PhysicalLaserTest::Frame(test) => device.frame(
                &app.0.laser_port,
                test.design,
                test.dry,
                &cancelled,
                &observe,
            ),
            PhysicalLaserTest::Job(job) => {
                device.run_job(&app.0.laser_port, job, &cancelled, &observe)
            }
            PhysicalLaserTest::Power(feed) => {
                device.power_test(&app.0.laser_port, feed, &cancelled, &observe)
            }
            PhysicalLaserTest::Gcode(gcode) => {
                device.run_gcode(&app.0.laser_port, &gcode, &cancelled, &observe)
            }
        };
        app.0.laser_frame.store(FRAME_IDLE, Ordering::Release);
        let stopped = result.map_err(|failure| error(StatusCode::CONFLICT, failure.to_string()))?;
        Ok(Json(FrameResult {
            stopped,
            laser: app.laser_view(&device),
        }))
    })
    .await
    .map_err(|_| {
        error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Rammetesten blev afbrudt.",
        )
    })?
}

async fn laser_frame_stop(State(app): State<App>) -> Result<StatusCode, ApiError> {
    match app.0.laser_frame.compare_exchange(
        FRAME_RUNNING,
        FRAME_STOPPING,
        Ordering::AcqRel,
        Ordering::Acquire,
    ) {
        Ok(_) | Err(FRAME_STOPPING) => Ok(StatusCode::NO_CONTENT),
        Err(_) => Err(error(StatusCode::CONFLICT, "Der kører ingen rammetest.")),
    }
}

async fn export_laser_job(
    State(app): State<App>,
    Json(job): Json<laser_export::Job>,
) -> Result<Json<laser_export::Export>, ApiError> {
    let profile = app
        .0
        .laser
        .try_lock()
        .map_err(|_| error(StatusCode::CONFLICT, "Laseren er optaget."))?
        .profile
        .clone()
        .ok_or_else(|| error(StatusCode::CONFLICT, "Læs laserens konfiguration først."))?;
    tokio::task::spawn_blocking(move || job.export(&profile))
        .await
        .map_err(|_| {
            error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Laserfilen kunne ikke behandles.",
            )
        })?
        .map(Json)
        .map_err(invalid)
}

async fn export_laser_layers(
    State(app): State<App>,
    Json(job): Json<laser_export::LayeredJob>,
) -> Result<Json<laser_export::Export>, ApiError> {
    let profile = app
        .0
        .laser
        .try_lock()
        .map_err(|_| error(StatusCode::CONFLICT, "Laseren er optaget."))?
        .profile
        .clone()
        .ok_or_else(|| error(StatusCode::CONFLICT, "Læs laserens konfiguration først."))?;
    tokio::task::spawn_blocking(move || job.export(&profile))
        .await
        .map_err(|_| {
            error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Laserfilen kunne ikke behandles.",
            )
        })?
        .map(Json)
        .map_err(invalid)
}

async fn laser_action(
    app: App,
    operation: impl FnOnce(&mut laser::Session, &std::path::Path) -> io::Result<()> + Send + 'static,
    save: bool,
) -> Result<Json<LaserView>, ApiError> {
    tokio::task::spawn_blocking(move || {
        if app.0.simulate || app.0.laser_port == app.0.port {
            return Err(error(
                StatusCode::CONFLICT,
                "Laserstyring kræver sin egen USB-port.",
            ));
        }
        let mut device = app
            .0
            .laser
            .try_lock()
            .map_err(|_| error(StatusCode::CONFLICT, "Laseren er optaget."))?;
        if UPDATE_RUNNING.load(Ordering::Acquire) {
            return Err(error(StatusCode::CONFLICT, "Kerfbound opdateres."));
        }
        operation(&mut device, &app.0.laser_port)
            .map_err(|failure| error(StatusCode::CONFLICT, failure.to_string()))?;
        if save && let Some(profile) = &device.profile {
            let temporary = app.0.data.join("laser-profile.tmp");
            let file = fs::File::create(&temporary).map_err(storage)?;
            serde_json::to_writer_pretty(&file, profile)
                .map_err(io::Error::other)
                .map_err(storage)?;
            file.sync_all().map_err(storage)?;
            fs::rename(temporary, app.0.data.join("laser-profile.json")).map_err(storage)?;
        }
        Ok(Json(app.laser_view(&device)))
    })
    .await
    .map_err(|_| {
        error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Laserens svar kunne ikke behandles.",
        )
    })?
}

#[derive(Serialize)]
struct ToolsView {
    exhaust: peripherals::RelayStatus,
    air: peripherals::RelayStatus,
    camera: bool,
}

impl From<&peripherals::Tools> for ToolsView {
    fn from(tools: &peripherals::Tools) -> Self {
        Self {
            exhaust: tools.exhaust,
            air: tools.air,
            camera: tools
                .setup
                .camera_rtsp
                .as_ref()
                .is_some_and(|url| url.starts_with("rtsp://") || url.starts_with("rtsps://")),
        }
    }
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct SetupChange {
    key: String,
    token: String,
    camera: String,
    remove_camera: bool,
    air: RelayChange,
    exhaust: RelayChange,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct RelayChange {
    via: String,
    url: String,
    channel: Option<u8>,
    entity: String,
}

impl RelayChange {
    fn apply(self, previous: &mut Option<peripherals::Relay>, token: &str) -> Result<(), ApiError> {
        match self.via.as_str() {
            "" => {}
            "remove" => *previous = None,
            "shelly" => {
                let ip: std::net::Ipv4Addr = self
                    .url
                    .parse()
                    .ok()
                    .filter(std::net::Ipv4Addr::is_private)
                    .ok_or_else(|| invalid("Angiv Shelly-relæets lokale IPv4-adresse.".into()))?;
                let channel = self
                    .channel
                    .filter(|id| *id <= 15)
                    .ok_or_else(|| invalid("Ugyldig Shelly-kanal.".into()))?;
                *previous = Some(peripherals::Relay::Shelly {
                    url: format!("http://{ip}"),
                    channel,
                });
            }
            "home_assistant" => {
                if !(self.url.starts_with("http://") || self.url.starts_with("https://"))
                    || self.url.contains(char::is_whitespace)
                    || !self.entity.starts_with("switch.")
                {
                    return Err(invalid(
                        "Angiv Home Assistant-adressen og en switch-entitet.".into(),
                    ));
                }
                let token = if !token.is_empty() {
                    token.to_owned()
                } else if let Some(peripherals::Relay::HomeAssistant { token, .. }) = previous {
                    token.clone()
                } else {
                    return Err(invalid("Indtast et Home Assistant-token.".into()));
                };
                *previous = Some(peripherals::Relay::HomeAssistant {
                    url: self.url,
                    entity: self.entity,
                    token,
                });
            }
            _ => return Err(invalid("Ukendt relætype.".into())),
        }
        Ok(())
    }
}

async fn save_laser_setup(
    State(app): State<App>,
    Json(change): Json<SetupChange>,
) -> Result<Json<ToolsView>, ApiError> {
    use std::os::unix::fs::OpenOptionsExt;
    if !change.air.via.is_empty() || !change.exhaust.via.is_empty() {
        let key = env::var("KERFBOUND_SETUP_KEY")
            .ok()
            .filter(|key| !key.is_empty())
            .ok_or_else(|| {
                error(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "Opsætningsnøglen er ikke indstillet på Pi’en.",
                )
            })?;
        if change.key != key {
            return Err(error(StatusCode::FORBIDDEN, "Forkert opsætningsnøgle."));
        }
    }
    let mut tools = app
        .0
        .tools
        .try_lock()
        .map_err(|_| error(StatusCode::CONFLICT, "Tilbehøret er optaget."))?;
    if app.0.laser_frame.load(Ordering::Acquire) != FRAME_IDLE {
        return Err(error(
            StatusCode::CONFLICT,
            "Vent til rammetesten er færdig.",
        ));
    }
    let mut next = tools.setup.clone();
    change.air.apply(&mut next.air, &change.token)?;
    change.exhaust.apply(&mut next.exhaust, &change.token)?;
    if change.remove_camera {
        next.camera_rtsp = None;
    } else if !change.camera.is_empty() {
        if !(change.camera.starts_with("rtsp://") || change.camera.starts_with("rtsps://"))
            || change.camera.contains(char::is_whitespace)
        {
            return Err(invalid(
                "Kameraadressen skal begynde med rtsp:// eller rtsps://.".into(),
            ));
        }
        next.camera_rtsp = Some(change.camera);
    }
    let temporary = app.0.data.join("laser-tools.tmp");
    let file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&temporary)
        .map_err(storage)?;
    let saved = (|| {
        serde_json::to_writer_pretty(&file, &next).map_err(io::Error::other)?;
        file.sync_all()?;
        fs::rename(&temporary, app.0.data.join("laser-tools.json"))
    })();
    if let Err(failure) = saved {
        let _ = fs::remove_file(temporary);
        return Err(storage(failure));
    }
    *tools = peripherals::Tools::from_setup(next);
    Ok(Json(ToolsView::from(&*tools)))
}

async fn tools_status(State(app): State<App>) -> Result<Json<ToolsView>, ApiError> {
    let tools = app
        .0
        .tools
        .try_lock()
        .map_err(|_| error(StatusCode::CONFLICT, "Relæerne er optaget."))?;
    Ok(Json(ToolsView::from(&*tools)))
}

async fn tools_read(State(app): State<App>) -> Result<Json<ToolsView>, ApiError> {
    tools_action(app, |tools| {
        tools.refresh();
        Ok(())
    })
    .await
}

#[derive(Deserialize)]
struct RelayAction {
    on: bool,
}

async fn tools_set(
    State(app): State<App>,
    Path(name): Path<String>,
    Json(action): Json<RelayAction>,
) -> Result<Json<ToolsView>, ApiError> {
    tools_action(app, move |tools| tools.set(&name, action.on)).await
}

async fn tools_action(
    app: App,
    apply: impl FnOnce(&mut peripherals::Tools) -> io::Result<()> + Send + 'static,
) -> Result<Json<ToolsView>, ApiError> {
    tokio::task::spawn_blocking(move || {
        let mut tools = app
            .0
            .tools
            .try_lock()
            .map_err(|_| error(StatusCode::CONFLICT, "Relæerne er optaget."))?;
        apply(&mut tools).map_err(|failure| error(StatusCode::BAD_GATEWAY, failure.to_string()))?;
        Ok(Json(ToolsView::from(&*tools)))
    })
    .await
    .map_err(|_| {
        error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Relæforespørgslen kunne ikke udføres.",
        )
    })?
}

async fn camera(State(app): State<App>) -> Result<Response, ApiError> {
    use tokio::io::AsyncReadExt;
    let url = {
        let tools = app
            .0
            .tools
            .try_lock()
            .map_err(|_| error(StatusCode::CONFLICT, "Tilbehøret er optaget."))?;
        tools
            .setup
            .camera_rtsp
            .clone()
            .filter(|url| url.starts_with("rtsp://") || url.starts_with("rtsps://"))
            .ok_or_else(|| error(StatusCode::NOT_FOUND, "Intet RTSP-kamera er konfigureret."))?
    };
    let slot = app
        .0
        .camera_limit
        .clone()
        .try_acquire_owned()
        .map_err(|_| {
            error(
                StatusCode::CONFLICT,
                "Livebilledet er åbent på en anden enhed.",
            )
        })?;
    let mut child = tokio::process::Command::new("ffmpeg")
        .args([
            "-nostdin",
            "-loglevel",
            "error",
            "-rtsp_transport",
            "tcp",
            "-timeout",
            "5000000",
            "-i",
        ])
        .arg(url)
        .args([
            "-map",
            "0:v:0",
            "-an",
            "-vf",
            "fps=5,scale=640:-2",
            "-f",
            "mpjpeg",
            "-boundary_tag",
            "kerfbound",
            "pipe:1",
        ])
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| {
            error(
                StatusCode::SERVICE_UNAVAILABLE,
                "Pi’en mangler FFmpeg til kameraet.",
            )
        })?;
    let mut stdout = child.stdout.take().unwrap();
    let mut first = vec![0; 16384];
    let length = tokio::time::timeout(Duration::from_secs(8), stdout.read(&mut first))
        .await
        .ok()
        .and_then(Result::ok)
        .filter(|length| *length > 0)
        .ok_or_else(|| error(StatusCode::BAD_GATEWAY, "Kameraet gav intet billede."))?;
    first.truncate(length);
    let stream = futures_util::stream::unfold(
        (stdout, child, slot, Some(first)),
        |(mut stdout, child, slot, first)| async move {
            if let Some(first) = first {
                return Some((Ok::<_, io::Error>(first), (stdout, child, slot, None)));
            }
            let mut bytes = vec![0; 16384];
            let length = tokio::time::timeout(Duration::from_secs(12), stdout.read(&mut bytes))
                .await
                .ok()?
                .ok()?;
            if length == 0 {
                return None;
            }
            bytes.truncate(length);
            Some((Ok(bytes), (stdout, child, slot, None)))
        },
    );
    Ok((
        [
            (
                "content-type",
                "multipart/x-mixed-replace; boundary=kerfbound",
            ),
            ("cache-control", "no-store"),
        ],
        axum::body::Body::from_stream(stream),
    )
        .into_response())
}

fn families(database: &Database) -> Vec<String> {
    database
        .faces()
        .filter(|face| !face.families.is_empty())
        .map(|face| face.families[0].0.clone())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect()
}

async fn font_list(State(app): State<App>) -> Json<Vec<String>> {
    Json(families(&app.0.fonts.lock().unwrap()))
}

async fn add_font(State(app): State<App>, bytes: Bytes) -> Result<Json<Vec<String>>, ApiError> {
    if !matches!(
        bytes.get(..4),
        Some(b"OTTO" | b"\x00\x01\x00\x00" | b"ttcf")
    ) {
        return Err(invalid("Vælg en TTF-, OTF- eller TTC-skrifttype.".into()));
    }
    tokio::task::spawn_blocking(move || {
        let mut current = app.0.fonts.lock().unwrap();
        let mut updated = current.as_ref().clone();
        let count = updated.faces().count();
        let uploads = app.0.data.join("uploads");
        if fs::read_dir(&uploads).map_err(storage)?.count() >= 75 {
            return Err(invalid(
                "Der kan gemmes op til 75 ekstra skrifttypefiler.".into(),
            ));
        }
        let name = format!(
            "font-{}.otf",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        );
        updated.load_font_data(bytes.to_vec());
        if updated.faces().count() == count {
            return Err(invalid("Skrifttypefilen kunne ikke læses.".into()));
        }
        let temporary = uploads.join("upload.tmp");
        fs::write(&temporary, &bytes).map_err(storage)?;
        fs::rename(temporary, uploads.join(name)).map_err(storage)?;
        let result = families(&updated);
        *current = Arc::new(updated);
        Ok(Json(result))
    })
    .await
    .map_err(|_| {
        error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Skrifttypen kunne ikke behandles.",
        )
    })?
}

async fn import_design(
    State(app): State<App>,
    Json(input): Json<Input>,
) -> Result<Json<Design>, ApiError> {
    let fonts = app.0.fonts.lock().unwrap().clone();
    tokio::task::spawn_blocking(move || Design::from_input(input, fonts))
        .await
        .map_err(|_| {
            error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Designet kunne ikke behandles.",
            )
        })?
        .map(Json)
        .map_err(invalid)
}

async fn preview(Json(input): Json<Preview>) -> Result<Json<Plan>, ApiError> {
    Plan::new(input.design, input.settings)
        .map(Json)
        .map_err(invalid)
}

async fn add_job(State(app): State<App>, Json(input): Json<NewJob>) -> Result<Json<u32>, ApiError> {
    let plan = Plan::new(input.preview.design, input.preview.settings).map_err(invalid)?;
    let plan = if input.frame { plan.into_frame() } else { plan };
    let dry = input.dry || input.frame;
    let total = plan.commands(dry).len();
    let mut queue = app.0.queue.lock().unwrap();
    let mut next = queue.clone();
    if next.jobs.len() >= MAX_JOBS {
        let old = next
            .jobs
            .iter()
            .position(|job| matches!(job.stage, Stage::Sent | Stage::Stopped | Stage::Failed))
            .ok_or_else(|| error(StatusCode::CONFLICT, "Jobkøen er fuld."))?;
        next.jobs.remove(old);
    }
    let id = next
        .sequence
        .checked_add(1)
        .ok_or_else(|| error(StatusCode::CONFLICT, "Jobnummeret kan ikke øges."))?;
    next.sequence = id;
    let name: String = input
        .name
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(100)
        .collect();
    next.jobs.push(Job {
        id,
        name: if name.is_empty() {
            "Uden titel".into()
        } else {
            name
        },
        dry,
        frame: input.frame,
        stage: Stage::Ready,
        progress: 0,
        total,
        note: None,
        plan,
    });
    app.save(&next).map_err(storage)?;
    *queue = next;
    Ok(Json(id))
}

async fn start(State(app): State<App>, Path(id): Path<u32>) -> Result<StatusCode, ApiError> {
    let mut queue = app.0.queue.lock().unwrap();
    if UPDATE_RUNNING.load(Ordering::Acquire) {
        return Err(error(StatusCode::CONFLICT, "Kerfbound opdateres."));
    }
    if queue.jobs.iter().any(|job| job.stage == Stage::Sending) {
        return Err(error(
            StatusCode::CONFLICT,
            "Et job er allerede ved at blive sendt.",
        ));
    }
    if !app.0.simulate && !app.0.port.exists() {
        return Err(error(
            StatusCode::SERVICE_UNAVAILABLE,
            "Tilslut skærerens USB-kabel til Pi’en.",
        ));
    }
    let mut next = queue.clone();
    let job = next.find(id)?;
    if job.stage != Stage::Ready {
        return Err(error(
            StatusCode::CONFLICT,
            "Jobbet er allerede startet. Gem et nyt job for at gentage det.",
        ));
    }
    job.stage = Stage::Sending;
    let commands = job.plan.commands(job.dry || job.frame);
    app.save(&next).map_err(storage)?;
    *queue = next;
    app.0.stop.store(false, Ordering::Relaxed);
    drop(queue);
    if let Err(failure) = thread::Builder::new().name("megacut-serial".into()).spawn({
        let app = app.clone();
        move || app.run(id, commands)
    }) {
        let mut queue = app.0.queue.lock().unwrap();
        if let Ok(job) = queue.find(id) {
            job.stage = Stage::Failed;
            job.note = Some(failure.to_string());
        }
        app.save(&queue).map_err(storage)?;
        return Err(error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Afsendelsen kunne ikke startes.",
        ));
    }
    Ok(StatusCode::ACCEPTED)
}

async fn stop(State(app): State<App>, Path(id): Path<u32>) -> Result<StatusCode, ApiError> {
    let mut queue = app.0.queue.lock().unwrap();
    if queue.find(id)?.stage != Stage::Sending {
        return Err(error(
            StatusCode::CONFLICT,
            "Jobbet er ikke ved at blive sendt.",
        ));
    }
    app.0.stop.store(true, Ordering::Relaxed);
    Ok(StatusCode::ACCEPTED)
}

async fn remove(State(app): State<App>, Path(id): Path<u32>) -> Result<StatusCode, ApiError> {
    let mut queue = app.0.queue.lock().unwrap();
    let mut next = queue.clone();
    if next.find(id)?.stage == Stage::Sending {
        return Err(error(
            StatusCode::CONFLICT,
            "Stop afsendelsen, før jobbet fjernes.",
        ));
    }
    next.jobs.retain(|job| job.id != id);
    app.save(&next).map_err(storage)?;
    *queue = next;
    Ok(StatusCode::NO_CONTENT)
}

impl Queue {
    fn find(&mut self, id: u32) -> Result<&mut Job, ApiError> {
        self.jobs
            .iter_mut()
            .find(|job| job.id == id)
            .ok_or_else(|| error(StatusCode::NOT_FOUND, "Jobbet findes ikke."))
    }
}

impl App {
    fn save(&self, queue: &Queue) -> io::Result<()> {
        let path = self.0.data.join("jobs.tmp");
        let file = fs::File::create(&path)?;
        serde_json::to_writer(&file, queue)?;
        file.sync_all()?;
        fs::rename(path, self.0.data.join("jobs.json"))
    }

    fn run(&self, id: u32, commands: Vec<plan::Command>) {
        let cancelled = || self.0.stop.load(Ordering::Relaxed);
        let mut port = None;
        let result: io::Result<()> = (|| {
            if !self.0.simulate {
                port = Some(Port::open(&self.0.port)?);
            }
            for (index, command) in commands.iter().enumerate() {
                if cancelled() {
                    return Err(io::ErrorKind::Interrupted.into());
                }
                if let Some(port) = &mut port {
                    port.send(command, &cancelled)?;
                } else {
                    thread::sleep(Duration::from_millis(32));
                }
                if let Ok(job) = self.0.queue.lock().unwrap().find(id) {
                    job.progress = index + 1;
                }
            }
            Ok(())
        })();
        if result.is_err()
            && let Some(port) = &mut port
        {
            port.lift();
        }
        drop(port);
        let mut queue = self.0.queue.lock().unwrap();
        if let Ok(job) = queue.find(id) {
            match result {
                Ok(()) => job.stage = Stage::Sent,
                Err(_) if cancelled() => {
                    job.stage = Stage::Stopped;
                    job.note = Some("Afsendelsen er stoppet. Brug maskinens RESET, hvis den stadig bevæger sig.".into());
                }
                Err(failure) => {
                    job.stage = Stage::Failed;
                    job.note = Some(failure.to_string());
                }
            }
        }
        if let Err(failure) = self.save(&queue) {
            eprintln!("Jobstatus kunne ikke gemmes: {failure}");
        }
    }
}

#[derive(RustEmbed)]
#[folder = "frontend/dist/"]
struct WebAssets;

fn mime_for_path(path: &str) -> &'static str {
    if path.ends_with(".html") {
        "text/html; charset=utf-8"
    } else if path.ends_with(".js") || path.ends_with(".mjs") {
        "text/javascript; charset=utf-8"
    } else if path.ends_with(".css") {
        "text/css; charset=utf-8"
    } else if path.ends_with(".svg") {
        "image/svg+xml"
    } else if path.ends_with(".png") {
        "image/png"
    } else if path.ends_with(".ico") {
        "image/x-icon"
    } else if path.ends_with(".json") {
        "application/json; charset=utf-8"
    } else if path.ends_with(".woff2") {
        "font/woff2"
    } else {
        "application/octet-stream"
    }
}

async fn serve_spa(uri: Uri) -> Response {
    let raw = uri.path().trim_start_matches('/');
    let path = if raw.is_empty() { "index.html" } else { raw };
    let (served_path, file) = match WebAssets::get(path) {
        Some(f) => (path, f),
        None => match WebAssets::get("index.html") {
            Some(f) => ("index.html", f),
            None => return (StatusCode::NOT_FOUND, "Frontend mangler").into_response(),
        },
    };
    let cache = if served_path.starts_with("assets/") {
        "public, max-age=31536000, immutable"
    } else {
        "no-store"
    };
    (
        [
            (header::CONTENT_TYPE, mime_for_path(served_path)),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (header::CACHE_CONTROL, cache),
        ],
        file.data.into_owned(),
    )
        .into_response()
}

#[derive(Deserialize)]
struct ConsoleReq {
    command: String,
}

#[derive(Serialize)]
struct ConsoleResp {
    lines: Vec<String>,
    laser: LaserView,
}

async fn laser_console(
    State(app): State<App>,
    Json(req): Json<ConsoleReq>,
) -> Result<Json<ConsoleResp>, ApiError> {
    tokio::task::spawn_blocking(move || {
        let mut device = app
            .0
            .laser
            .try_lock()
            .map_err(|_| error(StatusCode::CONFLICT, "Laseren er optaget."))?;
        let lines = device
            .console_command(&app.0.laser_port, &req.command)
            .map_err(|e| error(StatusCode::CONFLICT, e.to_string()))?;
        Ok(Json(ConsoleResp {
            lines,
            laser: app.laser_view(&device),
        }))
    })
    .await
    .map_err(|_| error(StatusCode::INTERNAL_SERVER_ERROR, "Konsolkald fejlede."))?
}

#[derive(Deserialize)]
struct FireReq {
    on: bool,
    #[serde(default = "default_fire_power")]
    power: f64,
}

fn default_fire_power() -> f64 {
    1.0
}

async fn laser_fire(
    State(app): State<App>,
    Json(req): Json<FireReq>,
) -> Result<Json<LaserView>, ApiError> {
    tokio::task::spawn_blocking(move || {
        let mut device = app
            .0
            .laser
            .try_lock()
            .map_err(|_| error(StatusCode::CONFLICT, "Laseren er optaget."))?;
        device
            .fire(&app.0.laser_port, req.on, req.power)
            .map_err(|e| error(StatusCode::CONFLICT, e.to_string()))?;
        Ok(Json(app.laser_view(&device)))
    })
    .await
    .map_err(|_| error(StatusCode::INTERNAL_SERVER_ERROR, "Fire-kald fejlede."))?
}

#[derive(Deserialize)]
struct RealtimeReq {
    action: String,
}

async fn laser_realtime(
    State(app): State<App>,
    Json(req): Json<RealtimeReq>,
) -> Result<Json<LaserView>, ApiError> {
    tokio::task::spawn_blocking(move || {
        let mut device = app
            .0
            .laser
            .try_lock()
            .map_err(|_| error(StatusCode::CONFLICT, "Laseren er optaget."))?;
        device
            .realtime_cmd(&app.0.laser_port, &req.action)
            .map_err(|e| error(StatusCode::CONFLICT, e.to_string()))?;
        Ok(Json(app.laser_view(&device)))
    })
    .await
    .map_err(|_| error(StatusCode::INTERNAL_SERVER_ERROR, "Realtidskald fejlede."))?
}

#[derive(Deserialize)]
struct GcodeReq {
    gcode: String,
}

async fn laser_run_gcode(
    State(app): State<App>,
    Json(req): Json<GcodeReq>,
) -> Result<Json<FrameResult>, ApiError> {
    run_laser_test(app, PhysicalLaserTest::Gcode(req.gcode)).await
}

async fn get_materials(State(app): State<App>) -> Result<Json<serde_json::Value>, ApiError> {
    let path = app.0.data.join("materials.json");
    match fs::read_to_string(&path) {
        Ok(text) => {
            let val: serde_json::Value =
                serde_json::from_str(&text).unwrap_or_else(|_| serde_json::json!([]));
            Ok(Json(val))
        }
        Err(_) => Ok(Json(serde_json::json!([]))),
    }
}

async fn save_materials(
    State(app): State<App>,
    Json(val): Json<serde_json::Value>,
) -> Result<StatusCode, ApiError> {
    let path = app.0.data.join("materials.json");
    let text = serde_json::to_string_pretty(&val)
        .map_err(|e| error(StatusCode::BAD_REQUEST, e.to_string()))?;
    fs::write(&path, text).map_err(|e| error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(StatusCode::NO_CONTENT)
}

async fn get_machines(State(app): State<App>) -> Result<Json<serde_json::Value>, ApiError> {
    let path = app.0.data.join("machines.json");
    match fs::read_to_string(&path) {
        Ok(text) => Ok(Json(
            serde_json::from_str(&text).unwrap_or_else(|_| serde_json::json!([])),
        )),
        Err(_) => Ok(Json(serde_json::json!([]))),
    }
}

async fn save_machines(
    State(app): State<App>,
    Json(val): Json<serde_json::Value>,
) -> Result<StatusCode, ApiError> {
    let path = app.0.data.join("machines.json");
    let text = serde_json::to_string_pretty(&val)
        .map_err(|e| error(StatusCode::BAD_REQUEST, e.to_string()))?;
    fs::write(&path, text).map_err(|e| error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Serialize)]
struct SerialPortInfo {
    path: String,
    target: Option<String>,
}

async fn list_serial_ports() -> Json<Vec<SerialPortInfo>> {
    let mut ports = Vec::new();
    for dir in ["/dev/serial/by-id", "/dev"] {
        if let Ok(entries) = fs::read_dir(dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                let name = entry.file_name().to_string_lossy().to_string();
                if dir == "/dev" && !name.starts_with("ttyUSB") && !name.starts_with("ttyACM") {
                    continue;
                }
                let target = fs::read_link(&path)
                    .ok()
                    .map(|t| t.to_string_lossy().to_string());
                ports.push(SerialPortInfo {
                    path: path.to_string_lossy().to_string(),
                    target,
                });
            }
        }
    }
    ports.sort_by(|a, b| a.path.cmp(&b.path));
    Json(ports)
}

async fn get_network() -> Json<network::NetworkInfo> {
    tokio::task::spawn_blocking(network::read_network)
        .await
        .map(Json)
        .unwrap_or_else(|_| {
            Json(network::NetworkInfo {
                available: false,
                can_modify: false,
                connection: String::new(),
                device: String::new(),
                method: "auto".to_string(),
                ip: String::new(),
                prefix: 24,
                gateway: String::new(),
                dns: Vec::new(),
                hostname: "megacut".to_string(),
            })
        })
}

#[derive(Serialize)]
struct NetworkApplyResp {
    ok: bool,
    method: String,
    target_url: Option<String>,
    fallback_url: String,
}

async fn set_network(
    Json(req): Json<network::NetworkUpdate>,
) -> Result<Json<NetworkApplyResp>, ApiError> {
    let connection = tokio::task::spawn_blocking({
        let req_clone = req.clone();
        move || network::validate_update(&req_clone)
    })
    .await
    .map_err(|_| error(StatusCode::INTERNAL_SERVER_ERROR, "Netværksvalidering fejlede."))?
    .map_err(|msg| error(StatusCode::BAD_REQUEST, msg))?;

    let hostname = std::fs::read_to_string("/etc/hostname")
        .map(|s| s.trim().to_ascii_lowercase())
        .unwrap_or_else(|_| "megacut".to_string());
    let fallback_url = format!("http://{hostname}.local:8080/");
    let target_url = if req.method == "manual" {
        Some(format!("http://{}:8080/", req.ip.trim()))
    } else {
        None
    };

    let req_apply = req.clone();
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(450));
        if let Err(err) = network::apply_update(&connection, &req_apply) {
            eprintln!("Netværksændring fejlede: {err}");
        }
    });

    Ok(Json(NetworkApplyResp {
        ok: true,
        method: req.method,
        target_url,
        fallback_url,
    }))
}

async fn get_vinyl_archive(State(app): State<App>) -> Result<Json<serde_json::Value>, ApiError> {
    let path = app.0.data.join("vinyl-archive.json");
    match fs::read_to_string(&path) {
        Ok(text) => {
            let val: serde_json::Value =
                serde_json::from_str(&text).unwrap_or_else(|_| serde_json::json!([]));
            Ok(Json(val))
        }
        Err(_) => Ok(Json(serde_json::json!([]))),
    }
}

async fn save_vinyl_archive(
    State(app): State<App>,
    Json(item): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let path = app.0.data.join("vinyl-archive.json");
    let mut list: Vec<serde_json::Value> = fs::read_to_string(&path)
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default();
    if let Some(id) = item.get("id").and_then(|v| v.as_str()) {
        list.retain(|x| x.get("id").and_then(|v| v.as_str()) != Some(id));
    }
    list.insert(0, item);
    if list.len() > 100 {
        list.truncate(100);
    }
    let text = serde_json::to_string_pretty(&list)
        .map_err(|e| error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    fs::write(&path, text).map_err(|e| error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(serde_json::Value::Array(list)))
}

async fn delete_vinyl_archive(
    State(app): State<App>,
    Path(id): Path<String>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let path = app.0.data.join("vinyl-archive.json");
    let mut list: Vec<serde_json::Value> = fs::read_to_string(&path)
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default();
    list.retain(|x| x.get("id").and_then(|v| v.as_str()) != Some(id.as_str()));
    let text = serde_json::to_string_pretty(&list)
        .map_err(|e| error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    fs::write(&path, text).map_err(|e| error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(serde_json::Value::Array(list)))
}

async fn get_job_history(State(app): State<App>) -> Result<Json<serde_json::Value>, ApiError> {
    let path = app.0.data.join("job-history.json");
    match fs::read_to_string(&path) {
        Ok(text) => Ok(Json(
            serde_json::from_str(&text).unwrap_or_else(|_| serde_json::json!([])),
        )),
        Err(_) => Ok(Json(serde_json::json!([]))),
    }
}

async fn add_job_history(
    State(app): State<App>,
    Json(entry): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let path = app.0.data.join("job-history.json");
    let mut list: Vec<serde_json::Value> = fs::read_to_string(&path)
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default();
    list.insert(0, entry.clone());
    if list.len() > 100 {
        list.truncate(100);
    }
    let text = serde_json::to_string_pretty(&list)
        .map_err(|e| error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    fs::write(&path, text).map_err(|e| error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    // Trigger optional webhook notification in background when a job completes
    let notify_path = app.0.data.join("notify.json");
    if let Ok(cfg_text) = fs::read_to_string(&notify_path)
        && let Ok(cfg) = serde_json::from_str::<serde_json::Value>(&cfg_text)
        && cfg.get("enabled").and_then(|v| v.as_bool()) == Some(true)
        && let Some(url) = cfg.get("webhook_url").and_then(|v| v.as_str())
        && !url.trim().is_empty()
    {
        let url = url.trim().to_string();
        let payload = serde_json::to_string(&entry).unwrap_or_else(|_| "{}".to_string());
        thread::spawn(move || {
            let _ = std::process::Command::new("curl")
                .args(["-sS", "-m", "5", "-X", "POST", "-H", "Content-Type: application/json", "-d", &payload, &url])
                .output();
        });
    }

    Ok(Json(serde_json::Value::Array(list)))
}

async fn get_notify_config(State(app): State<App>) -> Result<Json<serde_json::Value>, ApiError> {
    let path = app.0.data.join("notify.json");
    match fs::read_to_string(&path) {
        Ok(text) => Ok(Json(
            serde_json::from_str(&text)
                .unwrap_or_else(|_| serde_json::json!({"enabled": false, "webhook_url": ""})),
        )),
        Err(_) => Ok(Json(serde_json::json!({"enabled": false, "webhook_url": ""}))),
    }
}

async fn save_notify_config(
    State(app): State<App>,
    Json(val): Json<serde_json::Value>,
) -> Result<StatusCode, ApiError> {
    let path = app.0.data.join("notify.json");
    let text = serde_json::to_string_pretty(&val)
        .map_err(|e| error(StatusCode::BAD_REQUEST, e.to_string()))?;
    fs::write(&path, text).map_err(|e| error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(StatusCode::NO_CONTENT)
}

async fn test_notify(State(app): State<App>) -> Result<StatusCode, ApiError> {
    let path = app.0.data.join("notify.json");
    let cfg_text = fs::read_to_string(&path)
        .map_err(|_| error(StatusCode::BAD_REQUEST, "Gem en webhook-URL først."))?;
    let cfg: serde_json::Value = serde_json::from_str(&cfg_text)
        .map_err(|_| error(StatusCode::BAD_REQUEST, "Ugyldig notifikationsopsætning."))?;
    let url = cfg
        .get("webhook_url")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| error(StatusCode::BAD_REQUEST, "Webhook-URL mangler."))?
        .to_string();
    let payload = serde_json::json!({
        "event": "kerfbound_test",
        "message": "Testbesked fra Kerfbound Studio på Raspberry Pi."
    })
    .to_string();
    tokio::task::spawn_blocking(move || {
        let out = std::process::Command::new("curl")
            .args(["-sS", "-m", "6", "-X", "POST", "-H", "Content-Type: application/json", "-d", &payload, &url])
            .output()
            .map_err(|e| error(StatusCode::BAD_GATEWAY, format!("curl fejlede: {e}")))?;
        if !out.status.success() {
            return Err(error(StatusCode::BAD_GATEWAY, "Webhook returnerede en fejl."));
        }
        Ok(StatusCode::NO_CONTENT)
    })
    .await
    .map_err(|_| error(StatusCode::INTERNAL_SERVER_ERROR, "Test fejlede."))?
}

async fn get_ai_config(State(app): State<App>) -> Json<ai::AiPublicConfig> {
    let cfg = ai::load_config(&app.0.data);
    Json(ai::to_public(&cfg))
}

async fn save_ai_config(
    State(app): State<App>,
    Json(upd): Json<ai::AiConfigUpdate>,
) -> Result<Json<ai::AiPublicConfig>, ApiError> {
    ai::save_config(&app.0.data, upd)
        .map(Json)
        .map_err(|e| error(StatusCode::INTERNAL_SERVER_ERROR, e))
}

async fn get_ai_models(State(app): State<App>) -> Json<ai::AiModelsResponse> {
    let data = app.0.data.clone();
    tokio::task::spawn_blocking(move || ai::list_models(&data))
        .await
        .map(Json)
        .unwrap_or_else(|_| {
            Json(ai::AiModelsResponse {
                ollama_reachable: false,
                ollama_models: Vec::new(),
                gemini_models: Vec::new(),
                openai_models: Vec::new(),
            })
        })
}

async fn ai_chat(
    State(app): State<App>,
    Json(req): Json<ai::AiChatRequest>,
) -> Result<Json<ai::AiChatResponse>, ApiError> {
    let data = app.0.data.clone();
    tokio::task::spawn_blocking(move || ai::chat(&data, req))
        .await
        .map_err(|_| error(StatusCode::INTERNAL_SERVER_ERROR, "AI-kald fejlede."))?
        .map(Json)
        .map_err(|e| error(StatusCode::BAD_GATEWAY, e))
}

fn sanitize_project_id(raw: &str) -> String {
    raw.chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(64)
        .collect()
}

fn projects_dir(data: &std::path::Path) -> std::path::PathBuf {
    let d = data.join("projects");
    let _ = fs::create_dir_all(&d);
    d
}

#[derive(Serialize)]
struct ProjectSummary {
    id: String,
    name: String,
    mode: String,
    shape_count: usize,
    notes: String,
    updated_at: u64,
}

async fn list_projects(State(app): State<App>) -> Json<Vec<ProjectSummary>> {
    let dir = projects_dir(&app.0.data);
    let mut items = Vec::new();
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            let Ok(text) = fs::read_to_string(&path) else { continue };
            let Ok(val) = serde_json::from_str::<serde_json::Value>(&text) else { continue };
            let id = path.file_stem().and_then(|s| s.to_str()).unwrap_or("").to_string();
            let updated_at = entry
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            items.push(ProjectSummary {
                id,
                name: val.get("name").and_then(|v| v.as_str()).unwrap_or("Unavngivet").to_string(),
                mode: val.get("mode").and_then(|v| v.as_str()).unwrap_or("laser").to_string(),
                shape_count: val.get("shapes").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0),
                notes: val.get("notes").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                updated_at,
            });
        }
    }
    items.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    Json(items)
}

async fn save_project(
    State(app): State<App>,
    Json(mut val): Json<serde_json::Value>,
) -> Result<Json<ProjectSummary>, ApiError> {
    let raw_id = val
        .get("id")
        .and_then(|v| v.as_str())
        .map(sanitize_project_id)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            let name = val.get("name").and_then(|v| v.as_str()).unwrap_or("projekt");
            let slug: String = name
                .to_lowercase()
                .chars()
                .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
                .take(32)
                .collect();
            let ts = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            format!("{}-{ts}", slug.trim_matches('-'))
        });
    let id = sanitize_project_id(&raw_id);
    if id.is_empty() {
        return Err(error(StatusCode::BAD_REQUEST, "Ugyldigt projekt-ID."));
    }
    if let Some(obj) = val.as_object_mut() {
        obj.insert("id".to_string(), serde_json::json!(id));
    }
    let dir = projects_dir(&app.0.data);
    let path = dir.join(format!("{id}.json"));
    let text = serde_json::to_string_pretty(&val)
        .map_err(|e| error(StatusCode::BAD_REQUEST, e.to_string()))?;
    fs::write(&path, text).map_err(|e| error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let updated_at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    Ok(Json(ProjectSummary {
        id,
        name: val.get("name").and_then(|v| v.as_str()).unwrap_or("Unavngivet").to_string(),
        mode: val.get("mode").and_then(|v| v.as_str()).unwrap_or("laser").to_string(),
        shape_count: val.get("shapes").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0),
        notes: val.get("notes").and_then(|v| v.as_str()).unwrap_or("").to_string(),
        updated_at,
    }))
}

async fn get_project(
    State(app): State<App>,
    Path(raw_id): Path<String>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let id = sanitize_project_id(&raw_id);
    let path = projects_dir(&app.0.data).join(format!("{id}.json"));
    let text = fs::read_to_string(&path)
        .map_err(|_| error(StatusCode::NOT_FOUND, "Projekt ikke fundet."))?;
    let val: serde_json::Value = serde_json::from_str(&text)
        .map_err(|e| error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(val))
}

async fn delete_project(
    State(app): State<App>,
    Path(raw_id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let id = sanitize_project_id(&raw_id);
    let path = projects_dir(&app.0.data).join(format!("{id}.json"));
    if path.exists() {
        fs::remove_file(&path)
            .map_err(|e| error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    }
    Ok(StatusCode::NO_CONTENT)
}
