//! Laseren. Én arbejdstråd ejer USB-porten og udfører opgaverne én ad gangen. Alle andre læser et
//! øjebliksbillede, lægger opgaver i kø eller hejser stopflaget, og ingen af delene venter på USB.

use crate::gcode::{self, Limits, Placement, Program};
use crate::laser_port::{Event, Fault, Port, Report, SILENCE, Wake};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, VecDeque};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU8, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, mpsc};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::{oneshot, watch};

pub const USB_PATH: &str = "/dev/serial/by-id/usb-1a86_USB_Serial-if00-port0";
pub const STOP_FAILED: &str = "Stop nåede ikke frem til laseren. Brug afbryderen på maskinen.";

/// Så længe lyser fokus-prikken uden fornyelse, og så længe i alt.
const FIRE_KEEP: Duration = Duration::from_secs(5);
const FIRE_MAX: Duration = Duration::from_secs(120);
/// GRBL's modtagebuffer er 128 tegn, og den sidste plads bruges ikke.
const RX_BUFFER: usize = 127;
/// Så længe må en laser, der siger den kører, stå helt stille, før noget er galt.
const STUCK: Duration = Duration::from_secs(30);
const TRAIL_POINTS: usize = 500;

/// En panik i én tråd må ikke gøre låsen ubrugelig for resten.
pub fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn refused(text: impl Into<String>) -> Fault {
    Fault::Refused(text.into())
}

pub fn unix_now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs()
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Profile {
    pub firmware: String,
    pub settings: BTreeMap<u16, f64>,
    pub reports: BTreeMap<String, Vec<String>>,
    pub read_at: u64,
}

impl Profile {
    fn is(&self, key: u16, value: f64) -> bool {
        self.settings.get(&key) == Some(&value)
    }

    fn homing(&self) -> bool {
        self.settings.get(&22).is_some_and(|v| *v != 0.0)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Position {
    pub state: String,
    pub machine: [f64; 3],
    pub power: f64,
    pub raw: String,
}

#[derive(Clone, Copy, Debug, Deserialize)]
pub struct Jog {
    pub x: i8,
    pub y: i8,
    pub step: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum JobKind {
    Job,
    Frame,
    Test,
    Homing,
}

impl From<gcode::Kind> for JobKind {
    fn from(kind: gcode::Kind) -> Self {
        match kind {
            gcode::Kind::Job => Self::Job,
            gcode::Kind::Frame => Self::Frame,
            gcode::Kind::Test => Self::Test,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Done,
    Stopped,
    Error,
}

#[derive(Clone, Debug, Serialize)]
pub struct Last {
    pub seq: u64,
    pub kind: JobKind,
    pub name: String,
    pub status: Outcome,
    pub message: String,
    pub finished_at: u64,
    pub duration_s: u64,
}

struct Active {
    id: u64,
    kind: JobKind,
    name: String,
    started: Instant,
    paused_since: Option<Instant>,
    paused_for: Duration,
    completed: usize,
    total: usize,
    done_s: f64,
    total_s: f64,
    trail: Vec<[f64; 2]>,
    warnings: Vec<String>,
}

impl Active {
    fn running(&self) -> f64 {
        let paused = self.paused_for + self.paused_since.map_or(Duration::ZERO, |t| t.elapsed());
        self.started.elapsed().saturating_sub(paused).as_secs_f64()
    }

    fn remaining(&self) -> Option<f64> {
        if self.total_s <= 0.0 {
            return None;
        }
        let left = (self.total_s - self.done_s).max(0.0);
        // Når jobbet er kommet i gang, rettes skønnet til efter den fart, laseren faktisk holder.
        let ratio = if self.done_s >= 5.0 { self.running() / self.done_s } else { 1.0 };
        Some(left * ratio)
    }
}

#[derive(Default)]
struct State {
    position: Option<Position>,
    profile: Option<Profile>,
    homed: bool,
    offset: Option<[f64; 3]>,
    active: Option<Active>,
    last: Option<Last>,
    fire_until: Option<Instant>,
    stopped_at: Option<Instant>,
    /// Arbejdstråden udfører en opgave lige nu.
    working: bool,
}

pub struct Shared {
    state: Mutex<State>,
    queue: Mutex<VecDeque<Request>>,
    stop_asked: AtomicU64,
    stop_done: AtomicU64,
    /// 1 = sæt på pause, 2 = fortsæt.
    pub hold: AtomicU8,
    pub wake: Wake,
    jobs: AtomicU64,
    closing: AtomicBool,
}

impl Shared {
    pub fn stop_wanted(&self) -> bool {
        self.stop_asked.load(Ordering::Acquire) > self.stop_done.load(Ordering::Acquire)
    }

    pub fn has_waiting(&self) -> bool {
        !lock(&self.queue).is_empty()
    }

    pub fn lose_position(&self) {
        lock(&self.state).homed = false;
    }

    /// Efter en genstart er position, G92 og valg af nulpunkt glemt.
    pub fn restarted(&self) {
        let mut state = lock(&self.state);
        state.homed = false;
        state.offset = None;
    }

    pub fn set_offset(&self, offset: Option<[f64; 3]>) {
        lock(&self.state).offset = offset;
    }

    /// Gemmer en statuslinje. `None`, hvis maskinens position ikke kan regnes ud endnu.
    pub fn observe(&self, report: Report) -> Option<Position> {
        let mut state = lock(&self.state);
        if report.offset.is_some() {
            state.offset = report.offset;
        }
        if report.state == "Alarm" {
            state.homed = false;
        }
        let machine = match (report.machine, report.work, state.offset) {
            (Some(machine), ..) => machine,
            (None, Some(work), Some(offset)) => [0, 1, 2].map(|i| work[i] + offset[i]),
            _ => return None,
        };
        let position = Position { state: report.state, machine, power: report.power, raw: report.raw };
        state.position = Some(position.clone());
        if let Some(active) = &mut state.active {
            let now = Instant::now();
            if matches!(position.state.as_str(), "Hold" | "Door") {
                active.paused_since.get_or_insert(now);
            } else if let Some(since) = active.paused_since.take() {
                active.paused_for += now - since;
            }
            let point = [machine[0], machine[1]];
            if active.trail.last().is_none_or(|p| (p[0] - point[0]).hypot(p[1] - point[1]) >= 0.2) {
                if active.trail.len() >= TRAIL_POINTS {
                    active.trail.remove(0);
                }
                active.trail.push(point);
            }
        }
        Some(position)
    }
}

/// Det, `GET /api/laser` svarer med.
#[derive(Serialize)]
pub struct View {
    pub connected: bool,
    pub port: String,
    pub homed: bool,
    pub position: Option<Position>,
    pub profile: Option<Profile>,
    pub job: JobView,
    /// Det aktive nulpunkt (WCO) i bordets mm, y opad. `[0, 0]`, når der ikke er sat et, og `null`,
    /// indtil laseren har oplyst det.
    pub work_offset: Option<[f64; 2]>,
    /// Det område, hovedet kan nå uden at røre endestoppene.
    pub reach: Option<Reach>,
}

#[derive(Serialize)]
pub struct Reach {
    min: [f64; 2],
    max: [f64; 2],
}

#[derive(Serialize)]
pub struct JobView {
    pub active: bool,
    kind: Option<JobKind>,
    name: String,
    stopping: bool,
    paused: bool,
    completed: usize,
    total: usize,
    progress: f64,
    elapsed_s: u64,
    remaining_s: Option<u64>,
    trail: Vec<[f64; 2]>,
    warning: Option<String>,
    pub last: Option<Last>,
    fire_off_in_s: Option<u64>,
}

/// Ting, der skal ske uden for laseren, og som den aldrig må vente på.
#[derive(Debug)]
pub enum Notice {
    Started { job: u64, kind: JobKind },
    Air { job: u64, on: bool },
    Finished { last: Last },
    Profile(Profile),
}

pub enum Op {
    Status,
    Inspect,
    Home(Reservation),
    Jog(Jog),
    MoveTo([f64; 2]),
    Origin { set: bool },
    Console(String),
    Fire { on: bool, percent: f64 },
    Prepare,
    Run { job: Reservation, program: Program, ready: Box<Ready> },
}

pub enum Reply {
    Done,
    Lines(Vec<String>),
    Ready(Ready),
}

/// Det, jobbet blev regnet ud fra. Har noget ændret sig, når det skal til at køre, startes det ikke.
#[derive(Clone, Debug)]
pub struct Ready {
    pub profile: Profile,
    pub head: [f64; 2],
    pub offset: [f64; 2],
    pub homed: bool,
}

impl Ready {
    /// De faste krav til en laser, der skal køre et job.
    pub fn check(&self, unhomed_ok: bool) -> Result<(), String> {
        let profile = &self.profile;
        if !self.homed && profile.homing() {
            return Err("Laseren kender ikke sin position. Tryk »Hjem« først.".into());
        }
        if !self.homed && !unhomed_ok {
            return Err("Laseren har ikke endestop og kender derfor ikke sin position. Stil hovedet det rigtige sted, og bekræft det, før du starter.".into());
        }
        if !profile.is(32, 1.0) {
            return Err("Lasertilstand er slået fra på laseren ($32=0), så strålen ville brænde videre, når hovedet står stille. Skriv $32=1 i konsollen, og prøv igen.".into());
        }
        if profile.settings.get(&13).is_some_and(|v| *v != 0.0) {
            return Err("Laseren er sat til at melde i tommer ($13=1). Skriv $13=0 i konsollen, og prøv igen.".into());
        }
        if profile.settings.get(&31).is_some_and(|v| *v != 0.0) {
            return Err("Laserens laveste effekt er ikke 0 ($31), så svage effekter ville blive for kraftige. Skriv $31=0 i konsollen, og prøv igen.".into());
        }
        Ok(())
    }

    pub fn placement(&self, origin: gcode::Origin) -> Placement {
        Placement {
            origin,
            head: self.head,
            work_offset: self.offset,
            unknown_position: !self.homed,
        }
    }
}

struct Request {
    op: Op,
    ticket: u64,
    reply: oneshot::Sender<Result<Reply, Fault>>,
}

/// Holder laseren optaget fra det øjeblik, nogen trykker start. Slippes den uden at være kørt færdig,
/// er laseren ledig igen.
pub struct Reservation {
    shared: Arc<Shared>,
    pub id: u64,
}

impl Drop for Reservation {
    fn drop(&mut self) {
        let mut state = lock(&self.shared.state);
        if state.active.as_ref().is_some_and(|a| a.id == self.id) {
            state.active = None;
        }
    }
}

#[derive(Clone, Copy, Debug, Default)]
struct StopResult {
    done: u64,
    ok: bool,
}

pub struct Laser {
    shared: Arc<Shared>,
    path: PathBuf,
    enabled: bool,
    stopped: watch::Receiver<StopResult>,
    finished: watch::Receiver<u64>,
}

impl Laser {
    pub fn start(
        path: PathBuf,
        enabled: bool,
        profile: Option<Profile>,
        notices: mpsc::Sender<Notice>,
    ) -> std::io::Result<Self> {
        let shared = Arc::new(Shared {
            state: Mutex::new(State { profile, ..State::default() }),
            queue: Mutex::new(VecDeque::new()),
            stop_asked: AtomicU64::new(0),
            stop_done: AtomicU64::new(0),
            hold: AtomicU8::new(0),
            wake: Wake::new()?,
            jobs: AtomicU64::new(0),
            closing: AtomicBool::new(false),
        });
        let (stop_result, stopped) = watch::channel(StopResult::default());
        let (finish, finished) = watch::channel(0);
        if enabled {
            let worker = Worker {
                shared: shared.clone(),
                path: path.clone(),
                port: None,
                notices,
                stop_result,
                finish,
                fire: None,
                fire_locked: None,
                next_connect: Instant::now(),
                next_poll: Instant::now(),
                heard: Instant::now(),
            };
            std::thread::Builder::new().name("laser".into()).spawn(move || worker.run())?;
        }
        Ok(Self { shared, path, enabled, stopped, finished })
    }

    pub fn connected(&self) -> bool {
        self.enabled && self.path.exists()
    }

    pub fn busy(&self) -> bool {
        lock(&self.shared.state).active.is_some()
    }

    pub fn set_profile(&self, profile: Profile) {
        lock(&self.shared.state).profile = Some(profile);
    }

    /// Låsefri nødstop-udløser til panic-hook. Returnerer opgavenummeret, hvis laseren skal ventes på.
    pub fn trigger_stop(&self) -> Option<u64> {
        if !self.enabled || !self.connected() {
            return None;
        }
        let wanted = self.shared.stop_asked.fetch_add(1, Ordering::AcqRel) + 1;
        self.shared.wake.ring();
        Some(wanted)
    }

    pub fn stop_completed(&self, wanted: u64) -> bool {
        self.shared.stop_done.load(Ordering::Acquire) >= wanted
    }

    /// Et opgavenummer. Trykkes der stop, efter det er taget, bliver opgaven aldrig udført.
    pub fn ticket(&self) -> u64 {
        self.shared.stop_asked.load(Ordering::Acquire)
    }

    pub fn just_stopped(&self) -> bool {
        lock(&self.shared.state).stopped_at.is_some_and(|t| t.elapsed() < Duration::from_millis(400))
    }

    pub fn view(&self) -> View {
        let connected = self.connected();
        let state = lock(&self.shared.state);
        let whole = |seconds: f64| seconds.round() as u64;
        let active = state.active.as_ref();
        let limits = state.profile.as_ref().and_then(|p| Limits::from_profile(p).ok());
        View {
            connected,
            port: self.path.display().to_string(),
            homed: connected && state.homed,
            position: state.position.clone().filter(|_| connected),
            profile: state.profile.clone(),
            work_offset: state.offset.filter(|_| connected).map(|o| [o[0], o[1]]),
            reach: limits.map(|l| Reach { min: [l.low(); 2], max: l.high() }),
            job: JobView {
                active: active.is_some(),
                kind: active.map(|a| a.kind),
                name: active.map_or_else(String::new, |a| a.name.clone()),
                stopping: self.shared.stop_wanted(),
                paused: active.is_some_and(|a| a.paused_since.is_some()),
                completed: active.map_or(0, |a| a.completed),
                total: active.map_or(0, |a| a.total),
                progress: active
                    .filter(|a| a.total_s > 0.0)
                    .map_or(0.0, |a| ((a.done_s / a.total_s).clamp(0.0, 1.0) * 10000.0).round() / 10000.0),
                elapsed_s: active.map_or(0, |a| a.started.elapsed().as_secs()),
                remaining_s: active.and_then(Active::remaining).map(whole),
                trail: active.map_or_else(Vec::new, |a| a.trail.clone()),
                warning: active.filter(|a| !a.warnings.is_empty()).map(|a| a.warnings.join(" ")),
                last: state.last.clone(),
                fire_off_in_s: state
                    .fire_until
                    .map(|t| t.saturating_duration_since(Instant::now()).as_secs_f64().ceil() as u64),
            },
        }
    }

    pub fn reserve(&self, kind: JobKind, name: &str) -> Result<Reservation, Fault> {
        self.available()?;
        let mut state = lock(&self.shared.state);
        if let Some(active) = &state.active {
            return Err(occupied(active));
        }
        let id = self.shared.jobs.fetch_add(1, Ordering::AcqRel) + 1;
        state.active = Some(Active {
            id,
            kind,
            name: name.to_owned(),
            started: Instant::now(),
            paused_since: None,
            paused_for: Duration::ZERO,
            completed: 0,
            total: 0,
            done_s: 0.0,
            total_s: 0.0,
            trail: Vec::new(),
            warnings: Vec::new(),
        });
        Ok(Reservation { shared: self.shared.clone(), id })
    }

    fn available(&self) -> Result<(), Fault> {
        if !self.enabled {
            return Err(refused("Laseren er ikke sat op på denne Pi. Den skal have sin egen USB-port."));
        }
        if self.shared.closing.load(Ordering::Acquire) {
            return Err(refused("Kerfbound er ved at lukke. Prøv igen om et øjeblik."));
        }
        Ok(())
    }

    /// Lægger en opgave i kø. `reserved` er kun sandt for den, der selv holder laseren.
    pub fn submit(&self, op: Op, ticket: u64, reserved: bool) -> Result<oneshot::Receiver<Result<Reply, Fault>>, Fault> {
        self.available()?;
        if !reserved && let Some(active) = &lock(&self.shared.state).active {
            return Err(occupied(active));
        }
        let (reply, answer) = oneshot::channel();
        lock(&self.shared.queue).push_back(Request { op, ticket, reply });
        self.shared.wake.ring();
        Ok(answer)
    }

    pub async fn perform(&self, op: Op, ticket: u64, reserved: bool) -> Result<Reply, Fault> {
        self.submit(op, ticket, reserved)?.await.unwrap_or_else(|_| {
            Err(refused("Der skete en uventet fejl, og laseren blev stoppet. Prøv igen."))
        })
    }

    /// Opdaterer positionen, hvis laseren ikke har andet at lave.
    pub async fn refresh(&self) {
        let quiet = {
            let state = lock(&self.shared.state);
            state.active.is_none() && !state.working
        };
        if quiet && self.connected() {
            let _ = tokio::time::timeout(Duration::from_millis(1500), self.perform(Op::Status, self.ticket(), false)).await;
        }
    }

    /// Stopper alt. Sandt først, når laseren selv har meldt, at strålen er slukket.
    pub async fn stop(&self) -> bool {
        if !self.enabled {
            return false;
        }
        let mut stopped = self.stopped.clone();
        let wanted = self.shared.stop_asked.fetch_add(1, Ordering::AcqRel) + 1;
        self.shared.wake.ring();
        lock(&self.shared.state).stopped_at = Some(Instant::now());
        let result = tokio::time::timeout(Duration::from_millis(5500), stopped.wait_for(|r| r.done >= wanted)).await;
        matches!(result, Ok(Ok(r)) if r.ok)
    }

    pub async fn pause(&self, pause: bool) -> Result<(), Fault> {
        self.available()?;
        {
            let state = lock(&self.shared.state);
            let held = state.position.as_ref().is_some_and(|p| matches!(p.state.as_str(), "Hold" | "Door"));
            match &state.active {
                Some(active) if active.kind == JobKind::Homing => {
                    return Err(refused("Hjemkørslen kan ikke sættes på pause. Brug Stop, hvis den skal standses."));
                }
                Some(active) if active.total == 0 => return Err(refused("Jobbet er ved at blive gjort klar. Prøv igen om et øjeblik.")),
                Some(_) => {}
                None if held && !pause => {}
                None => return Err(refused("Der kører ikke noget lige nu.")),
            }
        }
        self.shared.hold.store(if pause { 1 } else { 2 }, Ordering::Release);
        self.shared.wake.ring();
        let deadline = Instant::now() + Duration::from_secs(4);
        while Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(40)).await;
            let state = lock(&self.shared.state);
            let held = state.position.as_ref().is_some_and(|p| matches!(p.state.as_str(), "Hold" | "Door"));
            if held == pause {
                return Ok(());
            }
            if state.active.is_none() {
                return Err(refused("Jobbet nåede at slutte."));
            }
        }
        Err(refused(if pause {
            "Laseren gik ikke på pause. Brug Stop, hvis den skal standses."
        } else {
            "Laseren fortsatte ikke. Er lågen åben, så luk den, og prøv igen."
        }))
    }

    /// Venter til et bestemt job er slut.
    pub async fn wait_for(&self, job: u64) {
        let _ = self.finished.clone().wait_for(|done| *done >= job).await;
    }

    /// Lægger en advarsel på jobbet, eller på resultatet, hvis det nåede at slutte.
    pub fn warn(&self, job: u64, text: &str) {
        let mut state = lock(&self.shared.state);
        if let Some(active) = state.active.as_mut().filter(|a| a.id == job) {
            if !active.warnings.iter().any(|w| w == text) {
                active.warnings.push(text.to_owned());
            }
        } else if *self.finished.borrow() == job
            && let Some(last) = state.last.as_mut().filter(|l| !l.message.contains(text))
        {
            last.message = format!("{} {text}", last.message);
        }
    }

    /// Slukker laseren, før programmet lukker.
    pub async fn shutdown(&self) {
        self.shared.closing.store(true, Ordering::Release);
        if self.connected() && !self.stop().await {
            eprintln!("{STOP_FAILED}");
        }
    }
}

fn occupied(active: &Active) -> Fault {
    refused(match active.kind {
        JobKind::Homing => "Laseren er ved at køre hjem. Vent, til den er færdig.",
        JobKind::Frame => "Laseren er ved at køre en ramme. Vent, til den er færdig, eller tryk Stop.",
        _ => "Laseren er i gang med et job. Vent, til det er færdigt, eller tryk Stop.",
    })
}

struct Fire {
    until: Instant,
    since: Instant,
    power: u32,
}

struct Worker {
    shared: Arc<Shared>,
    path: PathBuf,
    port: Option<Port>,
    notices: mpsc::Sender<Notice>,
    stop_result: watch::Sender<StopResult>,
    finish: watch::Sender<u64>,
    fire: Option<Fire>,
    /// Fokus-prikken har brugt sin tid og må først tændes igen, når ingen har bedt om den et stykke tid.
    fire_locked: Option<Instant>,
    next_connect: Instant,
    next_poll: Instant,
    heard: Instant,
}

impl Worker {
    fn run(mut self) {
        loop {
            if catch_unwind(AssertUnwindSafe(|| self.turn())).is_err() {
                eprintln!("Uventet fejl i laserstyringen. Laseren stoppes.");
                // Er selve stoppet det, der fejler, lukkes porten, og forbindelsen tages forfra.
                if catch_unwind(AssertUnwindSafe(|| self.kill().is_ok())).is_err() {
                    self.disconnect();
                }
                self.finish(Outcome::Error, "Der skete en uventet fejl i Kerfbound, og laseren blev stoppet. Kør hjem, og prøv igen.");
                self.set_working(false);
            }
        }
    }

    fn turn(&mut self) {
        if self.shared.stop_wanted() {
            self.stop();
            return;
        }
        let next = lock(&self.shared.queue).pop_front();
        match next {
            Some(request) => self.handle(request),
            None => self.idle(),
        }
    }

    fn handle(&mut self, request: Request) {
        let Request { op, ticket, reply } = request;
        if ticket < self.shared.stop_done.load(Ordering::Acquire) {
            let _ = reply.send(Err(Fault::Stopped));
            return;
        }
        self.set_working(true);
        let mut reply = Some(reply);
        let result = match op {
            Op::Status => self.refresh(),
            Op::Inspect => self.inspect(),
            Op::Home(job) => self.home(job),
            Op::Jog(jog) => self.jog(jog),
            Op::MoveTo(to) => self.move_to(to),
            Op::Origin { set } => self.origin(set),
            Op::Console(command) => self.console(&command),
            Op::Fire { on, percent } => self.set_fire(on, percent),
            Op::Prepare => self.prepare(),
            Op::Run { job, program, ready } => self.run_job(job, &program, &ready, &mut reply),
        };
        if let Err(fault) = &result {
            self.recover(fault);
        }
        self.heard = Instant::now();
        self.set_working(false);
        if let Some(reply) = reply {
            let _ = reply.send(result);
        }
    }

    fn set_working(&self, working: bool) {
        lock(&self.shared.state).working = working;
    }

    /// Bringer billedet af laseren i orden efter en fejl.
    fn recover(&mut self, fault: &Fault) {
        match fault {
            Fault::Stopped if self.shared.stop_wanted() => self.stop(),
            Fault::Lost(_) => {
                if self.port.is_some() {
                    let _ = self.kill();
                }
                self.disconnect();
            }
            Fault::Alarm(_) | Fault::Restarted => {
                self.fire = None;
                lock(&self.shared.state).fire_until = None;
                self.next_poll = Instant::now();
            }
            Fault::Stopped | Fault::Refused(_) | Fault::Rejected(_) => {}
        }
    }

    fn disconnect(&mut self) {
        self.port = None;
        self.fire = None;
        self.next_connect = Instant::now() + Duration::from_secs(3);
        let mut state = lock(&self.shared.state);
        state.homed = false;
        state.position = None;
        state.offset = None;
        state.fire_until = None;
    }

    fn port(&mut self) -> Result<&mut Port, Fault> {
        self.port.as_mut().ok_or_else(Fault::unplugged)
    }

    // --- Stop ---

    fn stop(&mut self) {
        let ok = self.kill().is_ok();
        // Alt, der blev bedt om, før stoppet var i hus, er nu annulleret.
        let done = self.shared.stop_asked.load(Ordering::Acquire);
        self.shared.stop_done.store(done, Ordering::Release);
        let _ = self.stop_result.send(StopResult { done, ok });
        // Et nulpunkt sat med G92 forsvinder ved nulstilling.
        if ok && let Some(port) = &mut self.port && let Err(fault) = port.read_offset() && fault != Fault::Stopped {
            self.recover(&fault);
        }
        self.heard = Instant::now();
    }

    /// Nulstiller laseren og venter på dens egen besked om, at strålen er slukket.
    fn kill(&mut self) -> Result<(), Fault> {
        self.fire = None;
        self.shared.hold.store(0, Ordering::Release);
        if self.port.is_none() {
            if !self.path.exists() {
                return Err(Fault::unplugged());
            }
            self.port = Some(Port::open(&self.path, self.shared.clone()).map_err(|_| Fault::unplugged())?);
        }
        let port = self.port.as_mut().unwrap();
        port.pausable = false;
        let result = Self::kill_port(port);
        port.interruptible = true;
        lock(&self.shared.state).fire_until = None;
        if result.is_err() {
            self.disconnect();
        }
        result
    }

    fn kill_port(port: &mut Port) -> Result<(), Fault> {
        port.reset()?;
        let started = Instant::now();
        let mut again = started + Duration::from_millis(700);
        let mut greeted = false;
        while started.elapsed() < Duration::from_millis(4000) {
            if Instant::now() >= again {
                // Styringen er måske selv ved at starte op og hørte ikke den første.
                port.write(if greeted { b"?" } else { b"\x18?" })?;
                again = Instant::now() + Duration::from_millis(700);
            }
            match port.event(Instant::now() + Duration::from_millis(50))? {
                Some(Event::Greeting) => {
                    greeted = true;
                    port.write(b"?")?;
                }
                Some(Event::Report(p)) if greeted && Self::is_quiet(&p.state, p.power) => break,
                // Med $10=0 kan positionen ikke regnes ud, før nulpunktet er læst igen.
                Some(Event::Text(line))
                    if greeted
                        && Report::parse(&line).is_some_and(|r| Self::is_quiet(&r.state, r.power)) =>
                {
                    break;
                }
                _ => {}
            }
        }
        // G92 og valget af nulpunkt er glemt efter en nulstilling.
        port.forget_offset();
        if greeted && port.is_off()? { Ok(()) } else { Err(Fault::silent()) }
    }

    fn is_quiet(state: &str, power: f64) -> bool {
        power == 0.0 && !matches!(state, "Run" | "Jog" | "Home" | "Hold")
    }

    // --- Forbindelse ---

    fn connect(&mut self) -> Result<(), Fault> {
        if !self.path.exists() {
            if self.port.is_some() {
                self.disconnect();
            }
            return Err(Fault::unplugged());
        }
        if self.port.is_some() {
            return Ok(());
        }
        self.port = Some(Port::open(&self.path, self.shared.clone()).map_err(|e| {
            if e.raw_os_error() == Some(libc::EBUSY) {
                Fault::Lost("Et andet program bruger laserens USB-port. Luk det, og prøv igen.".into())
            } else {
                Fault::unplugged()
            }
        })?);
        self.shared.restarted();
        // Kommer hilsenen sent, begynder samtalen bare forfra.
        let result = match self.greet() {
            Err(Fault::Restarted) => self.greet(),
            other => other,
        };
        if let Err(Fault::Lost(_)) = &result {
            self.disconnect();
        }
        result
    }

    /// Mange styringer genstarter, når porten åbnes, og er døve i et par sekunder.
    fn greet(&mut self) -> Result<(), Fault> {
        let port = self.port()?;
        let deadline = Instant::now() + Duration::from_secs(7);
        let mut state = None;
        let mut ask = Instant::now() + Duration::from_millis(250);
        while state.is_none() {
            if Instant::now() >= deadline {
                return Err(Fault::silent());
            }
            match port.event(ask)? {
                Some(Event::Greeting) => port.ask()?,
                Some(Event::Report(p)) => state = Some((p.state, p.power)),
                Some(Event::Text(line)) => state = Report::parse(&line).map(|r| (r.state, r.power)),
                _ => {}
            }
            if Instant::now() >= ask {
                port.ask()?;
                ask = Instant::now() + Duration::from_millis(400);
            }
        }
        let (state, power) = state.unwrap_or_default();
        // Kører eller lyser laseren allerede, er den efterladt af en server, der gik ned.
        if !Self::is_quiet(&state, power) || !self.port()?.is_off()? {
            eprintln!("Laseren var i gang, da forbindelsen blev åbnet ({state}). Den er stoppet.");
            self.kill()?;
        }
        self.read_profile()
    }

    fn read_profile(&mut self) -> Result<(), Fault> {
        let port = self.port()?;
        let mut profile = Profile::default();
        for command in ["$I", "$$", "$G", "$#", "$N", "$"] {
            let lines = match port.query(command) {
                Err(Fault::Rejected(_)) => Vec::new(),
                other => other?,
            };
            if command == "$I" {
                profile.firmware = lines
                    .iter()
                    .find_map(|line| line.strip_prefix("[VER:")?.strip_suffix(']'))
                    .unwrap_or_default()
                    .trim_end_matches(':')
                    .to_owned();
            }
            if command == "$$" {
                profile.settings = lines.iter().filter_map(|line| setting(line)).collect();
            }
            profile.reports.insert(command.to_owned(), lines);
        }
        port.read_offset()?;
        port.status()?;
        self.heard = Instant::now();
        if profile.settings.is_empty() {
            return Err(refused("Laseren ville ikke vise sin opsætning. Vent, til den står stille, og prøv igen."));
        }
        profile.read_at = unix_now();
        lock(&self.shared.state).profile = Some(profile.clone());
        let _ = self.notices.send(Notice::Profile(profile));
        Ok(())
    }

    fn profile(&self) -> Result<Profile, Fault> {
        lock(&self.shared.state)
            .profile
            .clone()
            .ok_or_else(|| refused("Laserens opsætning er ikke læst endnu. Tryk »Læs opsætning«."))
    }

    fn homed(&self) -> bool {
        lock(&self.shared.state).homed
    }

    fn limits(&self) -> Result<Limits, Fault> {
        Limits::from_profile(&self.profile()?).map_err(Fault::Refused)
    }

    fn idle(&mut self) {
        let result = self.watch();
        if let Err(fault) = result {
            // Et stop håndteres i næste omgang.
            if fault != Fault::Stopped {
                self.recover(&fault);
            }
        }
    }

    /// Holder øje med laseren, mens den er ledig: stikket, alarmer, fokus-prikken og positionen.
    fn watch(&mut self) -> Result<(), Fault> {
        let now = Instant::now();
        if !self.path.exists() && self.port.is_some() {
            return Err(Fault::unplugged());
        }
        if self.port.is_none() {
            if now >= self.next_connect && self.path.exists() {
                self.next_connect = now + Duration::from_secs(5);
                return self.connect();
            }
            let wait = self.next_connect.saturating_duration_since(now);
            self.shared.wake.sleep(wait.clamp(Duration::from_millis(20), Duration::from_secs(1)));
            return Ok(());
        }
        if let Some(fire) = &self.fire {
            let end = fire.until.min(fire.since + FIRE_MAX);
            if now >= end {
                if now >= fire.since + FIRE_MAX {
                    self.fire_locked = Some(now);
                }
                return self.douse();
            }
        }
        if now >= self.next_poll {
            self.port()?.ask()?;
            self.next_poll = now + Duration::from_millis(if self.fire.is_some() { 400 } else { 1000 });
        }
        if self.heard.elapsed() >= SILENCE {
            return Err(Fault::silent());
        }
        let mut deadline = self.next_poll;
        if let Some(fire) = &self.fire {
            deadline = deadline.min(fire.until).min(fire.since + FIRE_MAX);
        }
        match self.port()?.expect(deadline)? {
            Some(Event::Report(position)) => {
                self.heard = Instant::now();
                self.guard_beam(&position);
            }
            Some(Event::Text(line)) if line.starts_with('<') => {
                self.port()?.read_offset()?;
            }
            Some(_) => self.heard = Instant::now(),
            None => {}
        }
        if lock(&self.shared.state).offset.is_none() {
            // Laseren er genstartet af sig selv.
            self.port()?.read_offset()?;
        }
        Ok(())
    }

    /// Er strålen tændt på stedet, fx fra konsollen, slukkes den efter samme regel som fokus-prikken.
    fn guard_beam(&mut self, position: &Position) {
        if position.state == "Idle" && position.power > 0.0 && self.fire.is_none() {
            let now = Instant::now();
            self.fire = Some(Fire { until: now + FIRE_KEEP, since: now, power: position.power as u32 });
            lock(&self.shared.state).fire_until = Some(now + FIRE_KEEP);
        }
    }

    // --- Opgaver ---

    fn refresh(&mut self) -> Result<Reply, Fault> {
        self.connect()?;
        self.port()?.status()?;
        Ok(Reply::Done)
    }

    fn inspect(&mut self) -> Result<Reply, Fault> {
        self.connect()?;
        let position = self.port()?.status()?;
        if !matches!(position.state.as_str(), "Idle" | "Alarm" | "Door" | "Sleep" | "Check") {
            return Err(refused("Laseren er i bevægelse. Vent, til den står stille, og prøv igen."));
        }
        self.read_profile()?;
        Ok(Reply::Done)
    }

    /// Laseren skal stå stille med slukket stråle og uden alarm.
    fn ready(&mut self) -> Result<Position, Fault> {
        self.connect()?;
        self.douse()?;
        let position = self.port()?.status()?;
        match position.state.as_str() {
            "Idle" if position.power == 0.0 => Ok(position),
            "Idle" => Err(refused("Strålen er tændt. Tryk Stop, og prøv igen.")),
            "Alarm" => Err(refused("Laseren er låst efter en alarm. Tryk »Lås op«, og kør hjem.")),
            "Door" => Err(refused("Lågen er åben. Luk den, og prøv igen.")),
            "Hold" => Err(refused("Laseren er på pause. Tryk »Fortsæt« eller Stop.")),
            "Sleep" => Err(refused("Laseren sover. Tryk Stop for at vække den, og kør hjem.")),
            "Check" => Err(refused("Laseren er i prøvetilstand. Skriv $C i konsollen for at slå den fra.")),
            _ => Err(refused("Laseren er i bevægelse. Vent, til den står stille, og prøv igen.")),
        }
    }

    fn home(&mut self, job: Reservation) -> Result<Reply, Fault> {
        self.home_ready()?;
        let result = self.home_now();
        self.conclude(&result, "Laseren er kørt hjem.");
        drop(job);
        result.map(|()| Reply::Done)
    }

    fn home_ready(&mut self) -> Result<(), Fault> {
        self.connect()?;
        self.douse()?;
        let position = self.port()?.status()?;
        if !matches!(position.state.as_str(), "Alarm" | "Idle") || position.power != 0.0 {
            self.ready()?;
        }
        if !self.profile()?.homing() {
            return Err(refused("Denne laser har ikke endestop slået til ($22=0), så den kan ikke selv køre hjem. Flyt hovedet på plads med pilene i stedet."));
        }
        if !self.port()?.is_off()? {
            return Err(refused("Laseren bekræftede ikke, at strålen er slukket. Tryk Stop, og prøv igen."));
        }
        Ok(())
    }

    fn home_now(&mut self) -> Result<(), Fault> {
        self.shared.lose_position();
        let port = self.port()?;
        // Mange lasere svarer slet ikke, mens de kører hjem.
        port.query_within("$H", Duration::from_secs(120))?;
        let position = port.status()?;
        if position.state != "Idle" || position.power != 0.0 {
            return Err(refused("Laseren kørte hjem, men står ikke klar. Prøv at køre hjem igen."));
        }
        port.read_offset()?;
        lock(&self.shared.state).homed = true;
        Ok(())
    }

    fn jog(&mut self, jog: Jog) -> Result<Reply, Fault> {
        if i16::from(jog.x).abs() + i16::from(jog.y).abs() != 1
            || ![0.1, 1.0, 5.0, 10.0, 50.0, 100.0].contains(&jog.step)
        {
            return Err(refused("Vælg én retning og et trin på 0,1, 1, 5, 10, 50 eller 100 mm."));
        }
        // Prikken slukkes under flytningen og tændes igen bagefter, så man kan sigte med den.
        let dot = self.fire.as_ref().map(|f| (f.since, f.until, f.power));
        let position = self.ready()?;
        let limits = self.limits()?;
        let homing = self.profile()?.homing();
        let homed = self.homed();
        if homing && !homed {
            return Err(refused("Laseren kender ikke sin position. Tryk »Hjem«, før du bruger pilene."));
        }
        let delta = [f64::from(jog.x) * jog.step, f64::from(jog.y) * jog.step];
        let target = [position.machine[0] + delta[0], position.machine[1] + delta[1]];
        if homed && !limits.reachable(target) {
            return Err(refused("Så langt kan hovedet ikke køre i den retning. Vælg et kortere trin."));
        }
        let top = limits.rate[0].min(limits.rate[1]);
        let feed = if !homed { 1000.0 } else if jog.step <= 1.0 { 600.0 } else { 3000.0_f64 }.min(top);
        self.port()?.query(&format!("$J=G91 G21 X{:.3} Y{:.3} F{feed:.0}", delta[0], delta[1]))?;
        self.settle(target)?;
        if let Some((since, until, power)) = dot && Instant::now() < until {
            self.light(power, since, until)?;
        }
        Ok(Reply::Done)
    }

    fn move_to(&mut self, to: [f64; 2]) -> Result<Reply, Fault> {
        self.ready()?;
        if !self.homed() {
            return Err(refused(if self.profile()?.homing() {
                "Laseren kender ikke sin position. Tryk »Hjem« først."
            } else {
                "Laseren har ikke endestop og kender derfor ikke sin position på bordet. Flyt hovedet med pilene i stedet."
            }));
        }
        let limits = self.limits()?;
        if !to.iter().all(|v| v.is_finite()) || !limits.on_bed(to) {
            return Err(refused("Punktet ligger uden for bordet."));
        }
        let to = limits.clamp(to);
        let port = self.port()?;
        port.query("M5 S0")?;
        port.query(&format!("G21 G90 G53 G0 X{:.3} Y{:.3}", to[0], to[1]))?;
        self.settle(to)?;
        Ok(Reply::Done)
    }

    /// Venter til hovedet står stille på det rigtige sted.
    fn settle(&mut self, target: [f64; 2]) -> Result<(), Fault> {
        let port = self.port()?;
        let mut seen: Option<Position> = None;
        let mut changed = Instant::now();
        loop {
            let now = port.status()?;
            let near = (0..2).all(|i| (now.machine[i] - target[i]).abs() < 0.06);
            match now.state.as_str() {
                "Idle" if near => break,
                "Idle" if changed.elapsed() > Duration::from_secs(1) => {
                    return Err(refused("Hovedet nåede ikke frem. Kør hjem, og prøv igen."));
                }
                "Alarm" => return Err(Fault::Alarm(0)),
                _ if changed.elapsed() > STUCK => {
                    return Err(refused("Hovedet er gået i stå. Tryk Stop, og tjek, om noget sidder i vejen."));
                }
                _ => {}
            }
            if seen.as_ref().is_none_or(|p| p.machine != now.machine || p.state != now.state) {
                changed = Instant::now();
            }
            seen = Some(now);
            port.expect(Instant::now() + Duration::from_millis(50))?;
        }
        Ok(())
    }

    fn origin(&mut self, set: bool) -> Result<Reply, Fault> {
        self.ready()?;
        let port = self.port()?;
        // Et gammelt G92 ligger oven i nulpunktet og ville forskyde det.
        port.query("G92.1")?;
        port.query("G21 G90 G54")?;
        port.query(if set { "G10 L20 P1 X0 Y0" } else { "G10 L2 P1 X0 Y0" })?;
        port.read_offset()?;
        port.status()?;
        Ok(Reply::Done)
    }

    fn console(&mut self, command: &str) -> Result<Reply, Fault> {
        let command = command.trim();
        if command == "?" {
            self.connect()?;
            return Ok(Reply::Lines(vec![self.port()?.status()?.raw]));
        }
        if command.is_empty() {
            return Ok(Reply::Lines(Vec::new()));
        }
        if command.len() > 78 || command.bytes().any(|b| !(b' '..=b'~').contains(&b) || matches!(b, b'?' | b'!' | b'~')) {
            return Err(refused("Kommandoen indeholder tegn, som laseren ikke forstår. Skriv én kommando ad gangen."));
        }
        self.connect()?;
        self.douse()?;
        let port = self.port()?;
        let lines = port.query(command)?;
        let upper = command.to_ascii_uppercase();
        if upper.starts_with('$') && upper.contains('=') && !upper.starts_with("$J") {
            self.read_profile()?;
        }
        let port = self.port()?;
        let position = port.status()?;
        if matches!(position.state.as_str(), "Idle" | "Alarm") {
            port.read_offset()?;
        }
        self.guard_beam(&position);
        Ok(Reply::Lines(lines))
    }

    // --- Fokus-prik ---

    fn set_fire(&mut self, on: bool, percent: f64) -> Result<Reply, Fault> {
        self.connect()?;
        let now = Instant::now();
        if !on || percent.is_nan() || percent <= 0.0 {
            self.fire_locked = None;
            self.douse()?;
            self.port()?.status()?;
            return Ok(Reply::Done);
        }
        if let Some(asked) = self.fire_locked {
            if asked.elapsed() < FIRE_KEEP {
                self.fire_locked = Some(now);
                return Err(refused("Fokus-prikken har været tændt i 2 minutter og er slukket. Sluk den på knappen, før du tænder den igen."));
            }
            self.fire_locked = None;
        }
        let max = self.profile()?.settings.get(&30).copied().filter(|v| *v > 0.0);
        let max = max.ok_or_else(|| refused("Laserens opsætning er ikke læst endnu. Tryk »Læs opsætning«."))?;
        let power = (max * percent.min(10.0) / 100.0).floor().max(1.0) as u32;
        if let Some(fire) = &mut self.fire
            && fire.power == power
        {
            fire.until = now + FIRE_KEEP;
            let until = fire.until.min(fire.since + FIRE_MAX);
            lock(&self.shared.state).fire_until = Some(until);
            return Ok(Reply::Done);
        }
        let since = self.fire.as_ref().map_or(now, |f| f.since);
        self.ready()?;
        self.light(power, since, now + FIRE_KEEP)?;
        Ok(Reply::Done)
    }

    fn light(&mut self, power: u32, since: Instant, until: Instant) -> Result<(), Fault> {
        // Uret startes, før strålen tændes, så intet svar og ingen fejl kan efterlade den tændt.
        self.fire = Some(Fire { until, since, power });
        lock(&self.shared.state).fire_until = Some(until.min(since + FIRE_MAX));
        let port = self.port()?;
        port.query(&format!("G21 G90 G1 F100 M3 S{power}"))?;
        port.status()?;
        Ok(())
    }

    /// Slukker fokus-prikken, hvis den er tændt.
    fn douse(&mut self) -> Result<(), Fault> {
        if self.fire.is_none() {
            return Ok(());
        }
        let port = self.port()?;
        let off = match port.query("M5 S0") {
            Ok(_) => port.status()?.power == 0.0,
            Err(Fault::Rejected(_)) => false,
            Err(fault) => return Err(fault),
        };
        if !off {
            return self.kill();
        }
        self.fire = None;
        lock(&self.shared.state).fire_until = None;
        Ok(())
    }

    // --- Job ---

    fn prepare(&mut self) -> Result<Reply, Fault> {
        self.ready()?;
        // Læses hver gang: en gammel $30 kan gøre 35 % til fuld styrke.
        self.read_profile()?;
        Ok(Reply::Ready(self.snapshot()?))
    }

    fn snapshot(&mut self) -> Result<Ready, Fault> {
        let profile = self.profile()?;
        let state = lock(&self.shared.state);
        let (Some(position), Some(offset)) = (&state.position, state.offset) else {
            return Err(refused("Laserens position er ukendt. Prøv igen om et øjeblik."));
        };
        Ok(Ready {
            profile,
            head: [position.machine[0], position.machine[1]],
            offset: [offset[0], offset[1]],
            homed: state.homed,
        })
    }

    fn run_job(
        &mut self,
        job: Reservation,
        program: &Program,
        ready: &Ready,
        reply: &mut Option<oneshot::Sender<Result<Reply, Fault>>>,
    ) -> Result<Reply, Fault> {
        self.begin(ready)?;
        let kind = {
            let mut state = lock(&self.shared.state);
            let Some(active) = state.active.as_mut().filter(|a| a.id == job.id) else {
                return Err(Fault::Stopped);
            };
            active.started = Instant::now();
            active.total = program.segments();
            active.total_s = program.seconds();
            active.kind
        };
        let _ = self.notices.send(Notice::Started { job: job.id, kind });
        if let Some(reply) = reply.take() {
            let _ = reply.send(Ok(Reply::Done));
        }
        let result = self.stream(job.id, program);
        if let Some(port) = &mut self.port {
            port.pausable = false;
        }
        self.shared.hold.store(0, Ordering::Release);
        self.conclude(&result, if kind == JobKind::Frame { "Rammen er kørt." } else { "Færdig." });
        drop(job);
        result.map(|()| Reply::Done)
    }

    /// Sidste kontrol lige før start: intet må have ændret sig, siden jobbet blev regnet igennem.
    fn begin(&mut self, ready: &Ready) -> Result<(), Fault> {
        self.ready()?;
        let now = self.snapshot()?;
        let same = |a: [f64; 2], b: [f64; 2]| (0..2).all(|i| (a[i] - b[i]).abs() < 0.002);
        if !same(now.head, ready.head) || !same(now.offset, ready.offset) || now.homed != ready.homed {
            return Err(refused("Laseren blev flyttet, mens jobbet blev gjort klar. Prøv igen."));
        }
        let port = self.port()?;
        if !port.is_off()? {
            return Err(refused("Laseren bekræftede ikke, at strålen er slukket. Tryk Stop, og prøv igen."));
        }
        port.query("G21 G90 G94 G17")?;
        Ok(())
    }

    fn stream(&mut self, job: u64, program: &Program) -> Result<(), Fault> {
        let shared = self.shared.clone();
        let notices = self.notices.clone();
        let port = self.port()?;
        port.pausable = true;
        let stuck = STUCK + Duration::from_secs_f64(program.longest_dwell_s);
        let mut pending: VecDeque<usize> = VecDeque::new();
        let (mut sent, mut accepted, mut used, mut done) = (0, 0, 0, 0);
        let mut next_status = Instant::now();
        let mut heard = Instant::now();
        let mut moved = Instant::now();
        let mut seen = (0, String::new(), [0.0; 3]);
        let mut batch = Vec::with_capacity(RX_BUFFER);
        loop {
            batch.clear();
            while sent < program.len() && used + program.line(sent).len() <= RX_BUFFER {
                let line = program.line(sent).as_bytes();
                batch.extend_from_slice(line);
                used += line.len();
                pending.push_back(line.len());
                sent += 1;
            }
            port.write(&batch)?;
            if Instant::now() >= next_status {
                port.ask()?;
                next_status = Instant::now() + Duration::from_millis(200);
            }
            match port.expect(next_status)? {
                Some(Event::Ok) => {
                    heard = Instant::now();
                    if let Some(length) = pending.pop_front() {
                        used -= length;
                        if let Some(on) = program.air(accepted) {
                            let _ = notices.send(Notice::Air { job, on });
                        }
                        accepted += 1;
                    }
                }
                Some(Event::Error(code)) => return Err(Fault::Rejected(code)),
                Some(Event::Report(position)) => {
                    heard = Instant::now();
                    let head = [position.machine[0], position.machine[1]];
                    let (index, seconds) = program.locate(accepted, head, done);
                    done = index;
                    if let Some(active) = lock(&shared.state).active.as_mut() {
                        active.completed = done;
                        active.done_s = active.done_s.max(seconds);
                    }
                    match position.state.as_str() {
                        "Alarm" => return Err(Fault::Alarm(0)),
                        "Sleep" | "Check" => return Err(Fault::Restarted),
                        "Hold" | "Door" => moved = Instant::now(),
                        "Idle" if accepted == program.len() && position.power == 0.0 => {
                            let near = (0..2).all(|i| (head[i] - program.target[i]).abs() < 0.06);
                            if near {
                                break;
                            }
                            if moved.elapsed() > Duration::from_secs(2) {
                                return Err(refused("Laseren standsede et andet sted end ventet. Kør hjem, og tjek emnet, før du starter igen."));
                            }
                        }
                        _ => {}
                    }
                    let now = (accepted, position.state, position.machine);
                    if now != seen {
                        moved = Instant::now();
                        seen = now;
                    } else if moved.elapsed() > stuck {
                        return Err(refused("Laseren gik i stå midt i jobbet og er stoppet. Tjek, om noget sidder i vejen, og kør hjem."));
                    }
                }
                _ => {}
            }
            if heard.elapsed() >= SILENCE {
                return Err(Fault::silent());
            }
        }
        port.pausable = false;
        if !port.is_off()? {
            return Err(refused("Laseren bekræftede ikke, at strålen er slukket. Den er nulstillet."));
        }
        Ok(())
    }

    /// Slutter et job eller en hjemkørsel. Efter en fejl nulstilles laseren altid, før der meldes noget.
    fn conclude(&mut self, result: &Result<(), Fault>, done: &str) {
        let Err(fault) = result else {
            self.finish(Outcome::Done, done);
            return;
        };
        if *fault == Fault::Stopped {
            // Selve stoppet udføres her, så resultatet passer med det, laseren svarede.
            self.stop();
            let ok = self.stop_result.borrow().ok;
            if ok {
                self.finish(Outcome::Stopped, "Stoppet.");
            } else {
                self.finish(Outcome::Error, STOP_FAILED);
            }
            return;
        }
        let reached = self.kill().is_ok();
        let text = if reached {
            fault.to_string()
        } else {
            format!("{fault} Laseren har ikke bekræftet, at strålen er slukket. Brug afbryderen på maskinen.")
        };
        self.finish(Outcome::Error, &text);
    }

    fn finish(&mut self, status: Outcome, message: &str) {
        let last = {
            let mut state = lock(&self.shared.state);
            let Some(active) = state.active.take() else { return };
            let mut message = message.to_owned();
            for warning in &active.warnings {
                message = format!("{message} {warning}");
            }
            let last = Last {
                seq: state.last.as_ref().map_or(0, |l| l.seq) + 1,
                kind: active.kind,
                name: active.name.clone(),
                status,
                message,
                finished_at: unix_now(),
                duration_s: active.started.elapsed().as_secs_f64().round() as u64,
            };
            state.last = Some(last.clone());
            let _ = self.finish.send(active.id);
            last
        };
        let _ = self.notices.send(Notice::Finished { last });
    }
}

fn setting(line: &str) -> Option<(u16, f64)> {
    let (key, value) = line.strip_prefix('$')?.split_once('=')?;
    // Nogle styringer skriver en forklaring i parentes efter tallet.
    let value: f64 = value.split_whitespace().next()?.parse().ok()?;
    Some((key.parse().ok()?, value)).filter(|(_, v)| v.is_finite())
}
