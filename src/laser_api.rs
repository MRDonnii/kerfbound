//! Alt under `/api/laser`: selve laseren, luft og udsugning og kameraet.

use crate::camera::{self, Camera, Trouble};
use crate::gcode::{self, Limits};
use crate::laser::{Jog, JobKind, Last, Laser, Notice, Op, Outcome, Ready, Reply, STOP_FAILED, View, lock};
use crate::laser_port::Fault;
use crate::peripherals::{self, Relay, RelayStatus, Setup, Tool, Tools};
use crate::store::Store;
use crate::update::UPDATE_RUNNING;
use crate::web::{ApiError, Json, error, invalid, storage};
use crate::App;
use axum::{
    Router,
    body::Body,
    extract::{FromRequestParts, Path, State},
    http::{StatusCode, request::Parts},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, mpsc};
use std::time::{Duration, Instant};
use std::{env, io, path::PathBuf, thread};

/// Så længe suger udsugningen videre efter et job.
const EXHAUST_AFTER: Duration = Duration::from_secs(20);

/// Lasersiden af den fælles tilstand.
pub struct LaserPart {
    pub laser: Laser,
    tools: Tools,
    camera: Camera,
    setup_guard: Mutex<()>,
    /// Relæer, som et job har tændt, og som skal slukkes igen: udsugning og luft.
    lent: [AtomicBool; 2],
}

const PROFILE_FILE: &str = "laser-profile.json";
const TOOLS_FILE: &str = "laser-tools.json";

impl LaserPart {
    /// Kanalen gives videre til `start`, når resten af serveren er klar.
    pub fn load(store: &Store, port: PathBuf, enabled: bool) -> io::Result<(Self, mpsc::Receiver<Notice>)> {
        let (sender, notices) = mpsc::channel();
        let profile = store.load(PROFILE_FILE, "Laserens opsætning");
        let setup = store
            .load(TOOLS_FILE, "Udstyrsopsætningen")
            .unwrap_or_default();
        Ok((
            Self {
                laser: Laser::start(port, enabled, profile, sender)?,
                tools: Tools::new(setup),
                camera: Camera::default(),
                setup_guard: Mutex::new(()),
                lent: Default::default(),
            },
            notices,
        ))
    }

    pub fn busy(&self) -> bool {
        self.laser.busy()
    }

    pub fn replace_tools(&self, setup: Setup) {
        let _guard = lock(&self.setup_guard);
        let configured = [setup.exhaust.is_some(), setup.air.is_some()];
        self.tools.replace(setup);
        for (i, is_configured) in configured.into_iter().enumerate() {
            if !is_configured {
                self.lent[i].store(false, Ordering::Release);
            }
        }
    }
}

/// Starter det, der følger med laseren: relæer, historik og den gemte opsætning.
pub fn start(app: &App, notices: mpsc::Receiver<Notice>) {
    let relays = [Tool::Exhaust, Tool::Air].map(|tool| {
        let (sender, orders) = mpsc::channel();
        let app = app.clone();
        thread::spawn(move || serve_relay(&app, tool, &orders));
        sender
    });
    let app = app.clone();
    thread::spawn(move || {
        let mut current = 0;
        for notice in notices {
            let order = |tool: Tool, order: Order| {
                let _ = relays[tool as usize].send(order);
            };
            match notice {
                Notice::Started { job, kind } => {
                    current = job;
                    if matches!(kind, JobKind::Job | JobKind::Test) {
                        order(Tool::Exhaust, Order { job, on: true, after: Duration::ZERO });
                    }
                }
                Notice::Air { job, on } => order(Tool::Air, Order { job, on, after: Duration::ZERO }),
                Notice::Finished { last } => {
                    order(Tool::Air, Order { job: current, on: false, after: Duration::ZERO });
                    order(Tool::Exhaust, Order { job: current, on: false, after: EXHAUST_AFTER });
                    record(&app, last);
                }
                Notice::Profile(profile) => {
                    if let Err(failure) = app.0.store.save(PROFILE_FILE, &profile) {
                        eprintln!("Laserens opsætning kunne ikke gemmes: {failure}");
                    }
                }
            }
        }
    });
}

/// Slukker laseren og det, et job har tændt. Kaldes, når programmet skal lukke.
pub async fn shutdown(app: &App) {
    app.0.laser.laser.shutdown().await;
    let app = app.clone();
    let relays = tokio::task::spawn_blocking(move || {
        for tool in [Tool::Air, Tool::Exhaust] {
            if app.0.laser.lent[tool as usize].swap(false, Ordering::AcqRel) {
                let _ = app.0.laser.tools.set(tool, false);
            }
        }
    });
    let _ = tokio::time::timeout(Duration::from_secs(5), relays).await;
}

fn record(app: &App, last: Last) {
    if !matches!(last.kind, JobKind::Job | JobKind::Test) {
        return;
    }
    let app = app.clone();
    thread::spawn(move || {
        let status = match last.status {
            Outcome::Done => "done",
            Outcome::Stopped => "stopped",
            Outcome::Error => "error",
        };
        crate::history::finished(&app, "laser", &last.name, status, last.duration_s);
    });
}

struct Order {
    job: u64,
    on: bool,
    after: Duration,
}

/// Ét relæ. En ny ordre afløser en, der venter, så udsugningen ikke slukkes midt i næste job.
fn serve_relay(app: &App, tool: Tool, orders: &mpsc::Receiver<Order>) {
    let part = &app.0.laser;
    let mut waiting: Option<(Instant, Order)> = None;
    loop {
        let next = match &waiting {
            Some((due, _)) => orders.recv_timeout(due.saturating_duration_since(Instant::now())),
            None => orders.recv().map_err(|_| mpsc::RecvTimeoutError::Disconnected),
        };
        let order = match next {
            Ok(order) if order.after.is_zero() => {
                waiting = None;
                order
            }
            Ok(order) => {
                waiting = Some((Instant::now() + order.after, order));
                continue;
            }
            Err(mpsc::RecvTimeoutError::Timeout) => match waiting.take() {
                Some((_, order)) => order,
                None => continue,
            },
            Err(mpsc::RecvTimeoutError::Disconnected) => return,
        };
        if !part.tools.configured(tool) {
            continue;
        }
        let lent = &part.lent[tool as usize];
        if order.on {
            lent.store(true, Ordering::Release);
        } else if !lent.swap(false, Ordering::AcqRel) {
            continue;
        }
        if let Err(failure) = part.tools.set(tool, order.on) {
            eprintln!("{} kunne ikke skiftes: {failure}", tool.label());
            let state = if order.on { "blev ikke tændt" } else { "blev måske ikke slukket" };
            part.laser.warn(order.job, &format!("{} {state}: relæet svarede ikke rigtigt. Tjek den på maskinen.", tool.label()));
        }
    }
}

pub fn routes() -> Router<App> {
    Router::new()
        .route("/api/laser", get(view))
        .route("/api/laser/status", get(status))
        .route("/api/laser/read", post(read))
        .route("/api/laser/home", post(home))
        .route("/api/laser/jog", post(jog))
        .route("/api/laser/move", post(move_to))
        .route("/api/laser/origin", post(origin))
        .route("/api/laser/console", post(console))
        .route("/api/laser/fire", post(fire))
        .route("/api/laser/stop", post(stop))
        .route("/api/laser/pause", post(pause))
        .route("/api/laser/resume", post(resume))
        .route("/api/laser/run-gcode", post(run_gcode))
        .route("/api/laser/power-test", post(power_test))
        .route("/api/laser/setup", post(save_setup))
        .route("/api/laser/tools", get(tools))
        .route("/api/laser/tools/{name}", post(set_tool))
        .route("/api/laser/camera", get(live_camera))
        .route("/api/laser/camera/still", get(still_camera))
}

fn failed(fault: Fault) -> ApiError {
    let status = match fault {
        Fault::Lost(_) => StatusCode::SERVICE_UNAVAILABLE,
        _ => StatusCode::CONFLICT,
    };
    error(status, fault.to_string())
}

fn not_updating() -> Result<(), ApiError> {
    if UPDATE_RUNNING.load(Ordering::Acquire) {
        return Err(error(StatusCode::CONFLICT, "Kerfbound er ved at blive opdateret. Vent et øjeblik."));
    }
    Ok(())
}

async fn act(app: &App, op: Op) -> Result<Json<View>, ApiError> {
    not_updating()?;
    let laser = &app.0.laser.laser;
    laser.perform(op, laser.ticket(), false).await.map_err(failed)?;
    Ok(Json(laser.view()))
}

async fn view(State(app): State<App>) -> Json<View> {
    Json(app.0.laser.laser.view())
}

async fn status(State(app): State<App>) -> Json<View> {
    app.0.laser.laser.refresh().await;
    Json(app.0.laser.laser.view())
}

async fn read(State(app): State<App>) -> Result<Json<View>, ApiError> {
    act(&app, Op::Inspect).await
}

async fn jog(State(app): State<App>, Json(jog): Json<Jog>) -> Result<Json<View>, ApiError> {
    act(&app, Op::Jog(jog)).await
}

#[derive(Deserialize)]
struct Target {
    x: f64,
    y: f64,
}

async fn move_to(State(app): State<App>, Json(to): Json<Target>) -> Result<Json<View>, ApiError> {
    act(&app, Op::MoveTo([to.x, to.y])).await
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum OriginAction {
    Set,
    Clear,
}

#[derive(Deserialize)]
struct OriginRequest {
    action: OriginAction,
}

async fn origin(State(app): State<App>, Json(request): Json<OriginRequest>) -> Result<Json<View>, ApiError> {
    act(&app, Op::Origin { set: matches!(request.action, OriginAction::Set) }).await
}

async fn home(State(app): State<App>) -> Result<Json<View>, ApiError> {
    not_updating()?;
    let laser = &app.0.laser.laser;
    let ticket = laser.ticket();
    let job = laser.reserve(JobKind::Homing, "Kør hjem").map_err(failed)?;
    let answer = laser.submit(Op::Home(job), ticket, true).map_err(failed)?;
    // På et stort bord tager det længere, end browseren vil vente. Så følger skærmen den i `job`.
    match tokio::time::timeout(Duration::from_secs(15), answer).await {
        Ok(Ok(Err(fault))) => Err(failed(fault)),
        _ => Ok(Json(laser.view())),
    }
}

#[derive(Deserialize)]
struct ConsoleRequest {
    command: String,
}

#[derive(Serialize)]
struct ConsoleReply {
    lines: Vec<String>,
    laser: View,
}

async fn console(State(app): State<App>, Json(request): Json<ConsoleRequest>) -> Result<Json<ConsoleReply>, ApiError> {
    let laser = &app.0.laser.laser;
    let command = request.command.trim();
    // De her tegn er ikke linjer, men skal virke midt i alt andet, præcis som knapperne.
    let lines = match command.to_ascii_uppercase().as_str() {
        "!" => laser.pause(true).await.map(|()| Vec::new()).map_err(failed)?,
        "~" => laser.pause(false).await.map(|()| Vec::new()).map_err(failed)?,
        "\u{18}" | "^X" | "CTRL-X" | "0X18" => {
            let _ = stop(State(app.clone())).await?;
            Vec::new()
        }
        "$H" => {
            let _ = home(State(app.clone())).await?;
            Vec::new()
        }
        "?" if laser.busy() => laser.view().position.map(|p| p.raw).into_iter().collect(),
        _ => {
            not_updating()?;
            match laser.perform(Op::Console(command.to_owned()), laser.ticket(), false).await.map_err(failed)? {
                Reply::Lines(lines) => lines,
                _ => Vec::new(),
            }
        }
    };
    Ok(Json(ConsoleReply { lines, laser: laser.view() }))
}

#[derive(Deserialize)]
struct FireRequest {
    on: bool,
    #[serde(default = "one_percent")]
    power: f64,
}

fn one_percent() -> f64 {
    1.0
}

async fn fire(State(app): State<App>, Json(request): Json<FireRequest>) -> Result<Json<View>, ApiError> {
    act(&app, Op::Fire { on: request.on, percent: request.power }).await
}

#[derive(Serialize)]
struct Stopped {
    confirmed: bool,
}

async fn stop(State(app): State<App>) -> Result<Json<Stopped>, ApiError> {
    if app.0.laser.laser.stop().await {
        Ok(Json(Stopped { confirmed: true }))
    } else {
        Err(error(StatusCode::BAD_GATEWAY, STOP_FAILED))
    }
}

async fn pause(State(app): State<App>) -> Result<StatusCode, ApiError> {
    app.0.laser.laser.pause(true).await.map_err(failed)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn resume(State(app): State<App>) -> Result<StatusCode, ApiError> {
    app.0.laser.laser.pause(false).await.map_err(failed)?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
enum RunKind {
    Job,
    Frame,
    Test,
}

#[derive(Deserialize)]
struct RunRequest {
    gcode: String,
    #[serde(default)]
    name: String,
    kind: RunKind,
    origin: gcode::Origin,
    #[serde(default)]
    unhomed_ok: bool,
}

#[derive(Serialize)]
struct Started {
    started: bool,
}

/// Tages, når kaldet begynder. Et stort job kan være længe undervejs, og et stop imens skal gælde.
struct Ticket(u64);

impl FromRequestParts<App> for Ticket {
    type Rejection = std::convert::Infallible;

    async fn from_request_parts(_: &mut Parts, app: &App) -> Result<Self, Self::Rejection> {
        Ok(Self(app.0.laser.laser.ticket()))
    }
}

async fn run_gcode(
    ticket: Ticket,
    State(app): State<App>,
    Json(request): Json<RunRequest>,
) -> Result<Json<Started>, ApiError> {
    launch(&app, ticket, request).await?;
    Ok(Json(Started { started: true }))
}

/// Godkender hele jobbet og sætter det i gang. Svaret er jobbets nummer.
async fn launch(app: &App, Ticket(ticket): Ticket, request: RunRequest) -> Result<u64, ApiError> {
    not_updating()?;
    let laser = &app.0.laser.laser;
    if laser.just_stopped() {
        // Start og stop trykket lige efter hinanden kan nå frem i omvendt rækkefølge.
        return Err(cancelled(Fault::Stopped));
    }
    let kind = match request.kind {
        RunKind::Job => gcode::Kind::Job,
        RunKind::Frame => gcode::Kind::Frame,
        RunKind::Test => gcode::Kind::Test,
    };
    let name = request.name.trim();
    let name: String = if name.is_empty() { "Uden navn".into() } else { name.chars().take(120).collect() };
    let job = laser.reserve(kind.into(), &name).map_err(failed)?;
    // Lukker vinduet mellem `not_updating()` og reservationen, så opdatering og job ikke overlapper.
    not_updating()?;
    let id = job.id;
    let RunRequest { gcode: source, origin, unhomed_ok, .. } = request;
    let parsed = heavy(move || gcode::parse(&source)).await?;
    let Reply::Ready(ready) = laser.perform(Op::Prepare, ticket, true).await.map_err(cancelled)? else {
        return Err(failed(Fault::silent()));
    };
    ready.check(unhomed_ok).map_err(|text| error(StatusCode::CONFLICT, text))?;
    let checked: Ready = ready.clone();
    let program = heavy(move || parsed.place(kind, &Limits::from_profile(&checked.profile)?, &checked.placement(origin))).await?;
    laser
        .perform(Op::Run { job, program, ready: Box::new(ready) }, ticket, true)
        .await
        .map_err(cancelled)?;
    Ok(id)
}

fn cancelled(fault: Fault) -> ApiError {
    match fault {
        Fault::Stopped => error(StatusCode::CONFLICT, "Jobbet blev stoppet, før det gik i gang."),
        other => failed(other),
    }
}

/// Et stort job tager tid at regne igennem på en lille Pi og må ikke holde på resten af serveren.
async fn heavy<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, ApiError> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|_| error(StatusCode::INTERNAL_SERVER_ERROR, "Jobbet kunne ikke regnes igennem. Prøv igen."))?
        .map_err(invalid)
}

#[derive(Deserialize)]
struct PowerTest {
    feed: u32,
}

#[derive(Serialize)]
struct TestReply {
    stopped: bool,
    laser: View,
}

/// To linjer på 10 mm med 5 og 15 % effekt fra hovedets sted.
async fn power_test(ticket: Ticket, State(app): State<App>, Json(test): Json<PowerTest>) -> Result<Json<TestReply>, ApiError> {
    if !(300..=3000).contains(&test.feed) {
        return Err(invalid("Vælg en hastighed mellem 300 og 3000 mm/min til prøven.".into()));
    }
    let laser = &app.0.laser.laser;
    let max = laser
        .view()
        .profile
        .and_then(|p| p.settings.get(&30).copied())
        .ok_or_else(|| error(StatusCode::CONFLICT, "Laserens opsætning er ikke læst endnu. Tryk »Læs opsætning«."))?;
    let gcode = format!(
        "G90\nM4 S{:.2}\nG1 X10 Y0 F{feed}\nM5\nG0 X0 Y3\nM4 S{:.2}\nG1 X10 Y3\nM5\nG0 X0 Y0",
        max * 0.05,
        max * 0.15,
        feed = test.feed
    );
    let request = RunRequest {
        gcode,
        name: "Effektprøve".into(),
        kind: RunKind::Test,
        origin: gcode::Origin::Current,
        unhomed_ok: false,
    };
    let id = launch(&app, ticket, request).await?;
    laser.wait_for(id).await;
    let view = laser.view();
    match &view.job.last {
        Some(last) if last.status == Outcome::Error => Err(error(StatusCode::CONFLICT, last.message.clone())),
        last => {
            let stopped = last.as_ref().is_some_and(|l| l.status == Outcome::Stopped);
            Ok(Json(TestReply { stopped, laser: view }))
        }
    }
}

// --- Luft, udsugning og kamera ---

#[derive(Serialize)]
struct CameraStatus {
    configured: bool,
}

#[derive(Serialize)]
struct ToolsView {
    exhaust: RelayStatus,
    air: RelayStatus,
    camera: CameraStatus,
}

fn tools_view(app: &App) -> Json<ToolsView> {
    let [exhaust, air] = app.0.laser.tools.status();
    Json(ToolsView { exhaust, air, camera: CameraStatus { configured: camera_url(app).is_some() } })
}

fn camera_url(app: &App) -> Option<String> {
    app.0.laser.tools.setup().camera_rtsp.filter(|url| url.starts_with("rtsp://") || url.starts_with("rtsps://"))
}

async fn with_tools<T: Send + 'static>(app: &App, work: impl FnOnce(&App) -> T + Send + 'static) -> Result<T, ApiError> {
    let app = app.clone();
    tokio::task::spawn_blocking(move || work(&app))
        .await
        .map_err(|_| error(StatusCode::INTERNAL_SERVER_ERROR, "Relæet kunne ikke spørges. Prøv igen."))
}

async fn tools(State(app): State<App>) -> Result<Json<ToolsView>, ApiError> {
    with_tools(&app, |app| app.0.laser.tools.refresh()).await?;
    Ok(tools_view(&app))
}

#[derive(Deserialize)]
struct Switch {
    on: bool,
}

async fn set_tool(
    State(app): State<App>,
    Path(name): Path<String>,
    Json(switch): Json<Switch>,
) -> Result<Json<ToolsView>, ApiError> {
    let tool = Tool::named(&name).ok_or_else(|| error(StatusCode::NOT_FOUND, "Det udstyr findes ikke."))?;
    with_tools(&app, move |app| {
        // Har man selv rørt knappen, bestemmer man også selv, hvornår der slukkes.
        app.0.laser.lent[tool as usize].store(false, Ordering::Release);
        app.0.laser.tools.set(tool, switch.on)
    })
    .await?
    .map_err(|failure| error(StatusCode::BAD_GATEWAY, failure.to_string()))?;
    Ok(tools_view(&app))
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
    fn apply(self, previous: &mut Option<Relay>, token: &str) -> Result<(), ApiError> {
        match self.via.as_str() {
            "" => {}
            "remove" => *previous = None,
            "shelly" => {
                let ip: std::net::Ipv4Addr = self
                    .url
                    .trim()
                    .parse()
                    .ok()
                    .filter(std::net::Ipv4Addr::is_private)
                    .ok_or_else(|| invalid("Skriv Shelly-relæets adresse på dit eget net, fx 192.168.1.40.".into()))?;
                let channel = self
                    .channel
                    .filter(|id| *id <= 15)
                    .ok_or_else(|| invalid("Vælg en kanal på Shelly-relæet mellem 0 og 15.".into()))?;
                *previous = Some(Relay::Shelly { url: format!("http://{ip}"), channel });
            }
            "home_assistant" => {
                let url = self.url.trim().to_owned();
                if !(url.starts_with("http://") || url.starts_with("https://")) || url.contains(char::is_whitespace) {
                    return Err(invalid("Adressen til Home Assistant skal begynde med http:// eller https://.".into()));
                }
                let entity = self.entity.trim().to_owned();
                peripherals::validate_entity(&entity).map_err(|failure| invalid(failure.to_string()))?;
                let token = if !token.is_empty() {
                    token.to_owned()
                } else if let Some(Relay::HomeAssistant { token, .. }) = previous {
                    token.clone()
                } else {
                    return Err(invalid("Indsæt en adgangsnøgle fra Home Assistant.".into()));
                };
                *previous = Some(Relay::HomeAssistant { url, entity, token });
            }
            _ => return Err(invalid("Den slags relæ kender Kerfbound ikke.".into())),
        }
        Ok(())
    }
}

async fn save_setup(State(app): State<App>, Json(change): Json<SetupChange>) -> Result<Json<ToolsView>, ApiError> {
    if !change.air.via.is_empty() || !change.exhaust.via.is_empty() {
        let key = env::var("KERFBOUND_SETUP_KEY").ok().filter(|key| !key.is_empty()).ok_or_else(|| {
            error(StatusCode::SERVICE_UNAVAILABLE, "Opsætningsnøglen er ikke indstillet på Pi’en.")
        })?;
        if change.key != key {
            return Err(error(StatusCode::FORBIDDEN, "Forkert opsætningsnøgle."));
        }
    }
    if app.0.laser.laser.busy() {
        return Err(error(StatusCode::CONFLICT, "Vent med at ændre udstyret, til laseren er færdig."));
    }
    with_tools(&app, move |app| {
        let part = &app.0.laser;
        let _guard = lock(&part.setup_guard);
        let mut next = part.tools.setup();
        change.air.apply(&mut next.air, &change.token)?;
        change.exhaust.apply(&mut next.exhaust, &change.token)?;
        let camera = change.camera.trim();
        if change.remove_camera {
            next.camera_rtsp = None;
        } else if !camera.is_empty() {
            if !(camera.starts_with("rtsp://") || camera.starts_with("rtsps://")) || camera.contains(char::is_whitespace) {
                return Err(invalid("Kameraets adresse skal begynde med rtsp:// eller rtsps://.".into()));
            }
            next.camera_rtsp = Some(camera.to_owned());
        }
        app.0.store.save(TOOLS_FILE, &next).map_err(storage)?;
        part.tools.replace(next);
        // Spørg med det samme, så en forkert adresse eller nøgle ses nu og ikke midt i et job.
        part.tools.refresh();
        Ok(())
    })
    .await??;
    Ok(tools_view(&app))
}

fn wanted_camera(app: &App) -> Result<String, ApiError> {
    camera_url(app).ok_or_else(|| error(StatusCode::NOT_FOUND, "Der er ikke sat et kamera op. Det gøres under Indstillinger."))
}

fn camera_failed(trouble: Trouble) -> ApiError {
    match trouble {
        Trouble::NoProgram => error(
            StatusCode::SERVICE_UNAVAILABLE,
            "Programmet, der henter kamerabilledet (ffmpeg), mangler på Pi’en.",
        ),
        Trouble::NoImage => error(
            StatusCode::BAD_GATEWAY,
            "Kameraet sender intet billede. Tjek, at det er tændt, og at adressen er rigtig.",
        ),
    }
}

async fn live_camera(State(app): State<App>) -> Result<Response, ApiError> {
    let url = wanted_camera(&app)?;
    let images = app.0.laser.camera.live(&url).await.map_err(camera_failed)?;
    Ok((
        [("content-type", camera::content_type()), ("cache-control", "no-store".into())],
        Body::from_stream(images),
    )
        .into_response())
}

async fn still_camera(State(app): State<App>) -> Result<Response, ApiError> {
    let url = wanted_camera(&app)?;
    let image = app.0.laser.camera.still(&url).await.map_err(camera_failed)?;
    Ok(([("content-type", "image/jpeg"), ("cache-control", "no-store")], image).into_response())
}
