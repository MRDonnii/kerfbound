//! Vinylkøen: job lægges i kø, sendes til skæreren og kan køres igen.

use crate::{
    App,
    design::Design,
    history,
    plan::{Command, Plan, Settings, Summary},
    serial::Port,
    store::write_atomic,
    update::UPDATE_RUNNING,
    web::{ApiError, Json, error, invalid, storage},
};
use axum::{
    extract::{Path, State},
    http::StatusCode,
};
use serde::{Deserialize, Serialize};
use std::{
    io,
    panic::{AssertUnwindSafe, catch_unwind},
    sync::{MutexGuard, PoisonError, atomic::Ordering},
    thread,
    time::{Duration, Instant},
};

const MAX_JOBS: usize = 24;
const QUEUE: &str = "jobs.json";
const PROGRESS: &str = "job-progress.json";

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Queue {
    sequence: u32,
    jobs: Vec<Job>,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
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

#[derive(Serialize, Deserialize)]
struct Progress {
    id: u32,
    progress: usize,
}

#[derive(Default, Deserialize)]
struct VinylSettings {
    #[serde(flatten)]
    layout: Settings,
    #[serde(default)]
    blade_offset: f64,
}

#[derive(Deserialize)]
pub struct JobRequest {
    #[serde(default)]
    name: String,
    design: Design,
    #[serde(default)]
    settings: VinylSettings,
    #[serde(default)]
    dry: bool,
    #[serde(default)]
    frame: bool,
}

impl JobRequest {
    /// Samme beregning for forhåndsvisning og kø, så de aldrig er uenige.
    fn into_job(self, id: u32) -> Result<(Job, Vec<Command>), String> {
        let VinylSettings {
            mut layout,
            blade_offset,
        } = self.settings;
        if !(0.0..=2.0).contains(&blade_offset) {
            return Err("Knivens forskydning skal være mellem 0 og 2 mm.".into());
        }
        if layout.area_x == 0.0 {
            layout.area_x = layout.machine_width;
        }
        let mut plan = Plan::new(self.design, layout)?;
        plan.blade_offset = blade_offset;
        if self.frame {
            plan = plan.into_frame();
        }
        let dry = self.dry || self.frame;
        let commands = plan.commands(dry);
        let name: String = self
            .name
            .trim()
            .chars()
            .filter(|c| !c.is_control())
            .take(100)
            .collect();
        let job = Job {
            id,
            name: if name.is_empty() {
                "Uden titel".into()
            } else {
                name
            },
            dry,
            frame: self.frame,
            stage: Stage::Ready,
            progress: 0,
            total: commands.len(),
            note: None,
            plan,
        };
        Ok((job, commands))
    }
}

#[derive(Serialize)]
pub struct Status {
    version: &'static str,
    connected: bool,
    laser_connected: bool,
    simulate: bool,
    port: String,
    stopping: bool,
    jobs: Vec<JobRow>,
    warnings: Vec<String>,
}

#[derive(Serialize)]
struct JobRow {
    id: String,
    name: String,
    dry: bool,
    frame: bool,
    stage: Stage,
    progress: usize,
    total: usize,
    note: Option<String>,
}

pub async fn status(State(app): State<App>) -> Json<Status> {
    let queue = app.queue();
    Json(Status {
        version: crate::update::VERSION,
        connected: app.0.port.exists(),
        laser_connected: !app.0.simulate && app.0.laser_port.exists(),
        simulate: app.0.simulate,
        port: app.0.port.display().to_string(),
        stopping: app.0.stop.load(Ordering::Relaxed) && queue.sending(),
        jobs: queue
            .jobs
            .iter()
            .rev()
            .map(|job| JobRow {
                id: job.id.to_string(),
                name: job.name.clone(),
                dry: job.dry,
                frame: job.frame,
                stage: job.stage,
                progress: job.progress,
                total: job.total,
                note: job.note.clone(),
            })
            .collect(),
        warnings: app.0.store.warnings(),
    })
}

pub async fn preview(Json(input): Json<JobRequest>) -> Result<Json<Summary>, ApiError> {
    let (_, commands) = input.into_job(0).map_err(invalid)?;
    Ok(Json(Summary::of(&commands)))
}

#[derive(Serialize)]
pub struct Added {
    id: String,
}

pub async fn add(
    State(app): State<App>,
    Json(input): Json<JobRequest>,
) -> Result<Json<Added>, ApiError> {
    let (mut job, _) = input.into_job(0).map_err(invalid)?;
    let mut queue = app.queue();
    let mut next = queue.clone();
    if next.jobs.len() >= MAX_JOBS {
        let old = next
            .jobs
            .iter()
            .position(|job| matches!(job.stage, Stage::Sent | Stage::Stopped | Stage::Failed))
            .ok_or_else(|| {
                error(
                    StatusCode::CONFLICT,
                    "Køen er fuld. Slet et job, du ikke skal bruge.",
                )
            })?;
        next.jobs.remove(old);
    }
    next.sequence = next.sequence.wrapping_add(1);
    job.id = next.sequence;
    let id = job.id.to_string();
    next.jobs.push(job);
    app.0.store.save(QUEUE, &next).map_err(storage)?;
    *queue = next;
    Ok(Json(Added { id }))
}

pub async fn start(State(app): State<App>, Path(id): Path<u32>) -> Result<StatusCode, ApiError> {
    let mut queue = app.queue();
    if UPDATE_RUNNING.load(Ordering::Acquire) {
        return Err(error(
            StatusCode::CONFLICT,
            "Kerfbound opdateres. Vent, til det er færdigt.",
        ));
    }
    if queue.sending() {
        return Err(error(
            StatusCode::CONFLICT,
            "Skæreren er i gang med et job. Vent, eller stop det først.",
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
    let commands = job.plan.commands(job.dry);
    job.stage = Stage::Sending;
    job.progress = 0;
    job.total = commands.len();
    job.note = None;
    app.0.store.save(QUEUE, &next).map_err(storage)?;
    *queue = next;
    app.0.stop.store(false, Ordering::Relaxed);
    app.0.vinyl_sending.store(true, Ordering::Release);
    let spawned = thread::Builder::new().name("megacut-serial".into()).spawn({
        let app = app.clone();
        move || app.run(id, commands)
    });
    if spawned.is_err() {
        app.0.vinyl_sending.store(false, Ordering::Release);
        let job = queue.find(id)?;
        job.stage = Stage::Failed;
        job.note = Some("Afsendelsen kunne ikke startes.".into());
        app.0.store.save(QUEUE, &*queue).map_err(storage)?;
        return Err(error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Afsendelsen kunne ikke startes. Genstart Pi’en.",
        ));
    }
    Ok(StatusCode::ACCEPTED)
}

pub async fn stop(State(app): State<App>, Path(id): Path<u32>) -> Result<StatusCode, ApiError> {
    if app.queue().find(id)?.stage != Stage::Sending {
        return Err(error(StatusCode::CONFLICT, "Jobbet skæres ikke lige nu."));
    }
    app.0.stop.store(true, Ordering::Relaxed);
    Ok(StatusCode::ACCEPTED)
}

pub async fn remove(State(app): State<App>, Path(id): Path<u32>) -> Result<StatusCode, ApiError> {
    let mut queue = app.queue();
    let mut next = queue.clone();
    if next.find(id)?.stage == Stage::Sending {
        return Err(error(
            StatusCode::CONFLICT,
            "Stop jobbet, før det fjernes.",
        ));
    }
    next.jobs.retain(|job| job.id != id);
    app.0.store.save(QUEUE, &next).map_err(storage)?;
    *queue = next;
    Ok(StatusCode::NO_CONTENT)
}

impl Queue {
    pub fn sending(&self) -> bool {
        self.jobs.iter().any(|job| job.stage == Stage::Sending)
    }

    fn find(&mut self, id: u32) -> Result<&mut Job, ApiError> {
        self.jobs
            .iter_mut()
            .find(|job| job.id == id)
            .ok_or_else(|| error(StatusCode::NOT_FOUND, "Jobbet findes ikke længere."))
    }
}

/// Styresystemets fejltekster er engelske; kun vores egne vises direkte.
fn describe(failure: &io::Error) -> String {
    if failure.get_ref().is_some() {
        failure.to_string()
    } else {
        "Forbindelsen til skæreren fejlede. Kontrollér USB-kablet, og at skæreren er tændt.".into()
    }
}

impl App {
    pub fn queue(&self) -> MutexGuard<'_, Queue> {
        self.0.queue.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn send(&self, id: u32, commands: &[Command]) -> io::Result<()> {
        let cancelled = || self.0.stop.load(Ordering::Relaxed);
        let mut port = if self.0.simulate {
            None
        } else {
            Some(Port::open(&self.0.port)?)
        };
        let mut saved = Instant::now();
        for (index, command) in commands.iter().enumerate() {
            let sent = if cancelled() {
                Err(io::ErrorKind::Interrupted.into())
            } else if let Some(port) = &mut port {
                port.send(command, &cancelled)
            } else {
                thread::sleep(Duration::from_millis(32));
                Ok(())
            };
            if let Err(failure) = sent {
                if let Some(port) = &mut port {
                    port.lift();
                }
                return Err(failure);
            }
            if let Ok(job) = self.queue().find(id) {
                job.progress = index + 1;
            }
            // Fremgangen gemmes for sig; hele køen er for stor at skrive hele tiden.
            if saved.elapsed() >= Duration::from_secs(1) {
                saved = Instant::now();
                let progress = Progress {
                    id,
                    progress: index + 1,
                };
                if let Ok(bytes) = serde_json::to_vec(&progress) {
                    let _ = write_atomic(&self.0.store.path(PROGRESS), &bytes);
                }
            }
        }
        Ok(())
    }

    fn run(&self, id: u32, commands: Vec<Command>) {
        let started = Instant::now();
        let result = catch_unwind(AssertUnwindSafe(|| self.send(id, &commands)))
            .unwrap_or_else(|_| Err(io::Error::other("Der opstod en intern fejl.")));
        let stopped = self.0.stop.load(Ordering::Relaxed);
        let mut finished = None;
        {
            let mut queue = self.queue();
            if let Ok(job) = queue.find(id) {
                let status = match result {
                    Ok(()) => {
                        job.stage = Stage::Sent;
                        "done"
                    }
                    Err(_) if stopped => {
                        job.stage = Stage::Stopped;
                        job.note = Some(
                            "Stoppet, og kniven er løftet. Bevæger skæreren sig stadig, så tryk RESET på den."
                                .into(),
                        );
                        "stopped"
                    }
                    Err(failure) => {
                        job.stage = Stage::Failed;
                        job.note = Some(describe(&failure));
                        "error"
                    }
                };
                if !job.dry {
                    finished = Some((job.name.clone(), status));
                }
            }
            if let Err(failure) = self.0.store.save(QUEUE, &*queue) {
                eprintln!("Jobstatus kunne ikke gemmes: {failure}");
            }
        }
        let _ = self.0.store.remove(PROGRESS);
        self.0.vinyl_sending.store(false, Ordering::Release);
        if let Some((name, status)) = finished {
            history::finished(self, "vinyl", &name, status, started.elapsed().as_secs());
        }
    }
}

pub fn load(store: &crate::store::Store) -> Queue {
    store.load(QUEUE, "Jobkøen").unwrap_or_default()
}

/// Efter en genstart midt i et job: løft kniven, og fortæl, hvor langt det nåede.
pub fn recover(app: &App) {
    let progress: Option<Progress> = app.0.store.load(PROGRESS, "Jobfremgangen");
    let mut interrupted = Vec::new();
    {
        let mut queue = app.queue();
        for job in &mut queue.jobs {
            if job.stage != Stage::Sending {
                continue;
            }
            if let Some(progress) = progress.as_ref().filter(|p| p.id == job.id) {
                job.progress = progress.progress;
            }
            job.stage = Stage::Failed;
            job.note = Some(format!(
                "Kerfbound blev genstartet under skæringen (nåede {} af {} bevægelser). Kontrollér folien og nulpunktet, før jobbet køres igen.",
                job.progress, job.total
            ));
            interrupted.push((job.name.clone(), job.dry));
        }
        if !interrupted.is_empty()
            && let Err(failure) = app.0.store.save(QUEUE, &*queue)
        {
            eprintln!("Jobstatus kunne ikke gemmes: {failure}");
        }
    }
    let _ = app.0.store.remove(PROGRESS);
    if interrupted.is_empty() {
        return;
    }
    if !app.0.simulate {
        match Port::open(&app.0.port) {
            Ok(mut port) => port.lift(),
            Err(failure) => eprintln!("Kniven kunne ikke løftes ved opstart: {failure}"),
        }
    }
    for (name, dry) in interrupted {
        if !dry {
            history::finished(app, "vinyl", &name, "error", 0);
        }
    }
}

/// Ved lukning stoppes et igangværende job, så kniven når at blive løftet.
pub async fn shutdown(app: &App) {
    app.0.stop.store(true, Ordering::Relaxed);
    for _ in 0..80 {
        if !app.queue().sending() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(extra: &str) -> JobRequest {
        serde_json::from_str(&format!(
            r#"{{"name":"L","design":{{"paths":[[[0,10],[0,0],[5,0]]],"width":5,"height":10}}{extra}}}"#
        ))
        .unwrap()
    }

    fn hpgl(extra: &str) -> String {
        let (_, commands) = request(extra).into_job(1).unwrap();
        Summary::of(&commands).hpgl
    }

    #[test]
    fn name_and_design_are_enough() {
        assert_eq!(hpgl(""), "PU;PA;PU0,400;PD0,0;PD200,0;PU0,0;");
    }

    #[test]
    fn mirror_copies_and_weeding_frame_are_placed_in_millimetres() {
        let text = hpgl(
            r#","settings":{"mirror":true,"copies":2,"columns":2,"spacing":3,"weed":2,"return_to_origin":false}"#,
        );
        // Spejlet L: stregen står til højre (5+2 mm = 280), næste kopi 12 mm senere.
        assert!(text.starts_with("PU;PA;PU280,480;PD280,80;PD80,80;PU0,0;PD360,0;PD360,560;"));
        assert!(text.contains("PU760,480;PD760,80;PD560,80;PU480,0;PD840,0;"));
    }

    #[test]
    fn frame_and_dry_never_lower_the_knife() {
        for extra in [r#","frame":true"#, r#","dry":true,"settings":{"blade_offset":0.25}"#] {
            assert!(!hpgl(extra).contains("PD"), "{extra}");
        }
    }

    #[test]
    fn summary_measures_travel_and_cut() {
        let (_, commands) = request("").into_job(1).unwrap();
        let summary = Summary::of(&commands);
        assert_eq!(summary.cut_mm, 15.0);
        assert_eq!(summary.travel_mm, 15.0);
        assert!(summary.seconds > 1.0 && summary.seconds < 2.0);
    }
}
