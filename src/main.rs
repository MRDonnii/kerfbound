mod access;
mod ai;
mod backup;
mod camera;
mod curl;
mod design;
mod fonts;
mod gcode;
mod history;
mod jobs;
mod laser;
mod laser_api;
mod laser_port;
mod library;
mod network;
mod peripherals;
mod plan;
mod projects;
mod serial;
mod store;
mod text;
mod update;
mod web;

use axum::{
    Router,
    extract::DefaultBodyLimit,
    middleware,
    routing::{get, post},
};
use std::{
    env, fs, io,
    net::SocketAddr,
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};
use usvg::fontdb::Database;
use web::Json;

const PORT_PATH: &str = "/dev/serial/by-id/kerfbound-vinyl";

#[derive(Clone)]
struct App(Arc<Shared>);

struct Shared {
    port: PathBuf,
    laser_port: PathBuf,
    laser: laser_api::LaserPart,
    hostnames: Vec<String>,
    bind: String,
    http_port: u16,
    data: PathBuf,
    simulate: bool,
    store: store::Store,
    access: access::Gate,
    network: network::Rollback,
    queue: Mutex<jobs::Queue>,
    fonts: Mutex<Arc<Database>>,
    stop: AtomicBool,
    vinyl_sending: AtomicBool,
}

impl App {
    fn apply_tools(&self, setup: peripherals::Setup) {
        self.0.laser.replace_tools(setup);
    }

    fn apply_laser_profile(&self, profile: laser::Profile) {
        self.0.laser.laser.set_profile(profile);
    }
}

/// Ved panik uden for lasertråden stoppes både laser (0x18/M5 via arbejdstråden) og vinylskærer
/// (kniv løftes), uden at der tages låse, som den fejlede tråd kan holde.
fn install_panic_hook(app: App) {
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        static IN_HOOK: AtomicBool = AtomicBool::new(false);
        default(info);
        if IN_HOOK.swap(true, Ordering::AcqRel) {
            return;
        }
        struct Reset;
        impl Drop for Reset {
            fn drop(&mut self) {
                IN_HOOK.store(false, Ordering::Release);
            }
        }
        let _reset = Reset;
        app.0.stop.store(true, Ordering::Release);
        // Lasertråden fanger selv sin panik i `Worker::run` og kalder `kill()` straks.
        if thread::current().name() == Some("laser") {
            return;
        }
        let wanted = app.0.laser.laser.trigger_stop();
        let deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < deadline {
            let laser_done = wanted.is_none_or(|seq| app.0.laser.laser.stop_completed(seq));
            let vinyl_done = !app.0.vinyl_sending.load(Ordering::Acquire);
            if laser_done && vinyl_done {
                break;
            }
            thread::sleep(Duration::from_millis(10));
        }
    }));
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let bind = env::var("MEGACUT_BIND").unwrap_or_else(|_| "127.0.0.1:8080".into());
    let data = PathBuf::from(env::var("MEGACUT_DATA").unwrap_or_else(|_| ".megacut".into()));
    fs::create_dir_all(data.join(fonts::UPLOADS))?;
    let store = store::Store::new(data.clone());
    let simulate = env::var("MEGACUT_SIMULATE").as_deref() == Ok("1");
    let port = env::var("MEGACUT_PORT").map_or_else(|_| PORT_PATH.into(), PathBuf::from);
    let laser_port = env::var("KERFBOUND_LASER_PORT")
        .map_or_else(|_| laser::USB_PATH.into(), PathBuf::from);
    let (laser, laser_notices) =
        laser_api::LaserPart::load(&store, laser_port.clone(), !simulate && laser_port != port)?;
    backup::verify(&store);
    let listener = tokio::net::TcpListener::bind(&bind).await?;
    let address = listener.local_addr()?;
    let app = App(Arc::new(Shared {
        port,
        laser_port,
        laser,
        hostnames: env::var("MEGACUT_HOSTS")
            .unwrap_or_else(|_| bind.clone())
            .split(',')
            .map(str::trim)
            .map(str::to_owned)
            .collect(),
        http_port: address.port(),
        bind,
        data,
        simulate,
        queue: Mutex::new(jobs::load(&store)),
        fonts: Mutex::new(Arc::new(fonts::load(&store))),
        access: access::Gate::load(&store),
        network: network::Rollback::default(),
        store,
        stop: AtomicBool::new(false),
        vinyl_sending: AtomicBool::new(false),
    }));
    install_panic_hook(app.clone());
    laser_api::start(&app, laser_notices);
    jobs::recover(&app);
    network::resume(&app);
    println!("Kerfbound lytter på {address}");
    let service = router(app.clone()).into_make_service_with_connect_info::<SocketAddr>();
    let stopped = shutdown_signal()?;
    let failed = tokio::select! {
        served = axum::serve(listener, service) => served.is_err(),
        () = stopped => false,
    };
    tokio::join!(laser_api::shutdown(&app), jobs::shutdown(&app));
    // Kamerastrømme og kørende tråde må ikke holde processen i live.
    std::process::exit(i32::from(failed));
}

fn shutdown_signal() -> io::Result<impl Future<Output = ()>> {
    use tokio::signal::unix::{SignalKind, signal};
    let mut terminate = signal(SignalKind::terminate())?;
    let mut interrupt = signal(SignalKind::interrupt())?;
    Ok(async move {
        tokio::select! {
            _ = terminate.recv() => {}
            _ = interrupt.recv() => {}
        }
    })
}

fn router(app: App) -> Router {
    Router::new()
        .route("/api/status", get(jobs::status))
        .route(
            "/api/version",
            get(|| async { Json(serde_json::json!({"version": update::VERSION})) }),
        )
        .route("/api/update", get(update::check).post(update::start))
        .route("/api/serial-ports", get(serial::list_ports))
        .route("/api/network", get(network::info).post(network::change))
        .route("/api/access", get(access::status).post(access::login))
        .route("/api/access/setup", post(access::setup))
        .route("/api/backup", get(backup::download).post(backup::upload))
        .route(
            "/api/materials",
            get(library::materials).post(library::save_materials),
        )
        .route(
            "/api/machines",
            get(library::machines).post(library::save_machines),
        )
        .route(
            "/api/vinyl/archive",
            get(library::archive).post(library::save_archive),
        )
        .route("/api/vinyl/archive/{id}", post(library::delete_archive))
        .route("/api/history", get(history::list).post(history::add))
        .route(
            "/api/notify",
            get(history::get_notify).post(history::save_notify),
        )
        .route("/api/notify/test", post(history::test_notify))
        .route("/api/ai/config", get(ai::get_config).post(ai::save_config))
        .route("/api/ai/models", get(ai::models))
        .route("/api/ai/chat", post(ai::ask))
        .route("/api/projects", get(projects::list).post(projects::save))
        .route(
            "/api/projects/{id}",
            get(projects::get).delete(projects::delete),
        )
        .merge(laser_api::routes())
        .route("/api/fonts", get(fonts::list).post(fonts::add))
        .route("/api/text", post(text::handle))
        .route("/api/design", post(design::import))
        .route("/api/jobs", post(jobs::add))
        .route("/api/jobs/preview", post(jobs::preview))
        .route("/api/jobs/{id}/start", post(jobs::start))
        .route("/api/jobs/{id}/stop", post(jobs::stop))
        .route("/api/jobs/{id}/remove", post(jobs::remove))
        .fallback(web::serve_spa)
        .layer(DefaultBodyLimit::max(web::BODY_LIMIT))
        .layer(middleware::from_fn_with_state(app.clone(), web::guard))
        .layer(middleware::from_fn(web::finish))
        .with_state(app)
}
