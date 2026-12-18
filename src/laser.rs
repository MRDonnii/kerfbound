use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs::{File, OpenOptions};
use std::io::{self, Read, Write};
use std::mem::MaybeUninit;
use std::os::fd::AsRawFd;
use std::os::unix::fs::OpenOptionsExt;
use std::path::Path;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const USB_PATH: &str = "/dev/serial/by-id/usb-1a86_USB_Serial-if00-port0";

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Profile {
    pub firmware: String,
    pub settings: BTreeMap<u16, f64>,
    pub reports: BTreeMap<String, Vec<String>>,
    pub read_at: u64,
}

#[derive(Clone, Debug, Serialize)]
pub struct Position {
    pub state: String,
    pub machine: [f64; 3],
    pub power: f64,
    pub raw: String,
}

#[derive(Deserialize)]
pub struct Jog {
    pub x: i8,
    pub y: i8,
    pub step: f64,
}

#[derive(Default)]
pub struct Session {
    port: Option<Port>,
    pub position: Option<Position>,
    pub profile: Option<Profile>,
    pub homed: bool,
}

impl Session {
    pub fn status(&mut self, path: &Path) -> io::Result<Position> {
        let result = self.port(path).and_then(Port::status);
        self.update(result)
    }

    pub fn inspect(&mut self, path: &Path) -> io::Result<()> {
        self.status(path)?;
        if !matches!(
            self.position.as_ref().map(|pos| pos.state.as_str()),
            Some("Idle" | "Alarm" | "Door" | "Sleep" | "Check")
        ) {
            return Err(problem(
                "Laseren er optaget. Vent med at læse konfigurationen.",
            ));
        }
        let port = self.port(path)?;
        let mut profile = Profile::default();
        for command in ["$I", "$$", "$G", "$#", "$N", "$"] {
            let lines = port.query(command, Duration::from_secs(3))?;
            if command == "$I" {
                profile.firmware = lines
                    .iter()
                    .find_map(|line| line.strip_prefix("[VER:")?.strip_suffix(']'))
                    .unwrap_or_default()
                    .trim_end_matches(':')
                    .to_owned();
            }
            if command == "$$" {
                for line in &lines {
                    if let Some((key, value)) =
                        line.strip_prefix('$').and_then(|line| line.split_once('='))
                        && let (Ok(key), Ok(value)) = (key.parse(), value.parse::<f64>())
                        && value.is_finite()
                    {
                        profile.settings.insert(key, value);
                    }
                }
            }
            profile.reports.insert(command.to_owned(), lines);
        }
        if profile.firmware.is_empty() || profile.settings.is_empty() {
            return Err(problem("Controlleren gav en ufuldstændig konfiguration."));
        }
        profile.read_at = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        self.profile = Some(profile);
        Ok(())
    }

    pub fn home(&mut self, path: &Path) -> io::Result<()> {
        let state = self.status(path)?;
        if !matches!(state.state.as_str(), "Alarm" | "Idle") || state.power != 0.0 {
            return Err(problem(
                "Homing kræver en stillestående laser med udgangen på nul.",
            ));
        }
        if !self
            .profile
            .as_ref()
            .is_some_and(|profile| profile.settings.get(&22) == Some(&1.0))
        {
            return Err(problem(
                "Læs konfigurationen, og kontrollér, at homing er slået til.",
            ));
        }
        self.homed = false;
        let port = self.port(path)?;
        port.ensure_off()?;
        let result = port.home();
        self.update(result)?;
        self.homed = true;
        Ok(())
    }

    pub fn jog(&mut self, path: &Path, jog: Jog) -> io::Result<()> {
        if i16::from(jog.x).abs() + i16::from(jog.y).abs() != 1
            || ![1.0, 5.0, 10.0].contains(&jog.step)
        {
            return Err(problem("Vælg én retning og et trin på 1, 5 eller 10 mm."));
        }
        let position = self.status(path)?;
        if !self.homed || position.state != "Idle" || position.power != 0.0 {
            return Err(problem(
                "Kør til hjemmepositionen i Kerfbound, før du bruger pilene.",
            ));
        }
        let area = self.motion_area()?;
        let delta = [f64::from(jog.x) * jog.step, f64::from(jog.y) * jog.step];
        let target = [
            position.machine[0] + delta[0],
            position.machine[1] + delta[1],
        ];
        if !inside(target, area) {
            return Err(problem(
                "Trinnet vil gå uden for området mellem laserens endestop.",
            ));
        }
        let port = self.port(path)?;
        port.ensure_off()?;
        let result = port.jog(delta, target);
        self.update(result)?;
        Ok(())
    }

    pub fn frame(
        &mut self,
        path: &Path,
        design: crate::design::Design,
        dry: bool,
        cancelled: &impl Fn() -> bool,
        observe: &impl Fn(&Position, usize, usize),
    ) -> io::Result<bool> {
        design.validate().map_err(problem)?;
        let pos = self.status(path)?;
        if !self.homed || pos.state != "Idle" || pos.power != 0.0 {
            return Err(problem(
                "Kør til hjemmepositionen i Kerfbound, før du starter rammetesten.",
            ));
        }
        let start = [pos.machine[0], pos.machine[1]];
        let area = self.motion_area()?;
        let targets = if dry {
            let mut points = crate::laser_export::contour_route(&design.paths)
                .into_iter()
                .flatten()
                .map(|p| [start[0] + p[0], start[1] + p[1]])
                .collect::<Vec<_>>();
            if points.len() > 2000 {
                return Err(problem(
                    "Fysisk tørtest understøtter op til 2.000 punkter. Brug simulatoren til større designs.",
                ));
            }
            points.push(start);
            if !inside(start, area) || !points.iter().all(|point| inside(*point, area)) {
                return Err(problem(
                    "Banen går uden for arbejdsområdet fra hovedets aktuelle position.",
                ));
            }
            points
        } else {
            frame_targets(start, &design, area)?.to_vec()
        };
        let total = targets.len();
        observe(&pos, 0, total);
        let port = self.port(path)?;
        port.ensure_off()?;
        let mut current = pos;
        for (index, target) in targets.into_iter().enumerate() {
            if cancelled() {
                self.position = Some(current);
                return Ok(true);
            }
            let delta = [
                target[0] - current.machine[0],
                target[1] - current.machine[1],
            ];
            if delta[0].hypot(delta[1]) < 0.025 {
                observe(&current, index + 1, total);
                continue;
            }
            match port.jog_until(delta, target, cancelled, &|pos| observe(pos, index, total)) {
                Ok((pos, true)) => {
                    observe(&pos, index, total);
                    self.position = Some(pos);
                    return Ok(true);
                }
                Ok((pos, false)) => {
                    observe(&pos, index + 1, total);
                    current = pos;
                }
                Err(failure) => {
                    let _ = port.cancel_jog();
                    return self.update(Err(failure)).map(|_| false);
                }
            }
        }
        self.position = Some(current);
        Ok(false)
    }

    pub fn power_test(
        &mut self,
        path: &Path,
        feed: u32,
        cancelled: &impl Fn() -> bool,
        observe: &impl Fn(&Position, usize, usize),
    ) -> io::Result<bool> {
        self.inspect(path)?;
        let start = self.status(path)?;
        if !self.homed || start.state != "Idle" || start.power != 0.0 {
            return Err(problem(
                "Kør til hjemmepositionen, og vent til laseren står klar.",
            ));
        }
        let profile = self
            .profile
            .as_ref()
            .ok_or_else(|| problem("Læs laserens konfiguration først."))?;
        let settings = &profile.settings;
        let max_power = settings.get(&30).copied().unwrap_or_default();
        let max_feed = settings.get(&110).copied().unwrap_or_default();
        if settings.get(&13) != Some(&0.0)
            || settings.get(&32) != Some(&1.0)
            || settings.get(&31) != Some(&0.0)
            || !(1.0..=100_000.0).contains(&max_power)
            || !(300..=3000).contains(&feed)
            || f64::from(feed) > max_feed
        {
            return Err(problem(
                "Kontrollér lasertilstand, effektområde og testhastighed.",
            ));
        }
        let area = self.motion_area()?;
        let [x, y, _] = start.machine;
        let targets = [[x, y], [x + 10.0, y], [x, y + 3.0], [x + 10.0, y + 3.0]];
        if !targets.into_iter().all(|point| inside(point, area)) {
            return Err(problem(
                "Testen kræver 10 × 3 mm plads fra hovedets aktuelle position.",
            ));
        }

        let port = self.port(path)?;
        port.ensure_off()?;
        let result = port.power_test(start, targets, feed, max_power, cancelled, observe);
        match result {
            Ok((position, false)) => {
                self.position = Some(position);
                Ok(false)
            }
            outcome => {
                let stopped = port.stop_power_test();
                self.homed = false;
                let position = self.update(stopped)?;
                if position.power != 0.0 {
                    return Err(problem(
                        "Controlleren kunne ikke bekræfte, at laserudgangen er slukket.",
                    ));
                }
                outcome.map(|(_, stopped)| stopped)
            }
        }
    }

    pub fn run_job(
        &mut self,
        path: &Path,
        job: crate::laser_export::LayeredJob,
        cancelled: &impl Fn() -> bool,
        observe: &impl Fn(&Position, usize, usize),
    ) -> io::Result<bool> {
        self.inspect(path)?;
        let start = self.status(path)?;
        if !self.homed || start.state != "Idle" || start.power != 0.0 {
            return Err(problem(
                "Kør til hjemmepositionen, og vent til laseren står klar.",
            ));
        }
        let profile = self
            .profile
            .as_ref()
            .ok_or_else(|| problem("Læs laserens konfiguration først."))?;
        if profile.settings.get(&13) != Some(&0.0) || profile.settings.get(&31) != Some(&0.0) {
            return Err(problem(
                "Laserjob kræver positioner i mm og en nedre effektgrænse på nul.",
            ));
        }
        let mut moves = job.export(profile).map_err(problem)?.moves;
        if !moves
            .iter()
            .any(|movement| matches!(movement.cut, Some((_, power)) if power > 0.0))
        {
            return Err(problem(
                "Ingen valgte operationer bruger lasereffekt. Brug Kør tørtest.",
            ));
        }
        let area = self.motion_area()?;
        let [x, y, _] = start.machine;
        for movement in &mut moves {
            movement.to = [x + movement.to[0], y + movement.to[1]];
        }
        if !inside([x, y], area) || moves.iter().any(|movement| !inside(movement.to, area)) {
            return Err(problem(
                "Jobbet går uden for arbejdsområdet fra hovedets aktuelle position.",
            ));
        }
        let port = self.port(path)?;
        port.ensure_off()?;
        let result = port.run_job(start, &moves, cancelled, observe);
        match result {
            Ok((position, false)) => {
                self.position = Some(position);
                Ok(false)
            }
            outcome => {
                let stopped = port.stop_power_test();
                self.homed = false;
                self.update(stopped)?;
                outcome.map(|(_, stopped)| stopped)
            }
        }
    }

    pub fn console_command(&mut self, path: &Path, command: &str) -> io::Result<Vec<String>> {
        let cmd = command.trim();
        if cmd.is_empty() {
            return Ok(Vec::new());
        }
        if cmd == "?" {
            let pos = self.status(path)?;
            return Ok(vec![pos.raw]);
        }
        if cmd == "!" || cmd == "~" {
            let port = self.port(path)?;
            port.file.write_all(cmd.as_bytes())?;
            std::thread::sleep(Duration::from_millis(80));
            let pos = port.status()?;
            self.position = Some(pos.clone());
            return Ok(vec![pos.raw]);
        }
        let port = self.port(path)?;
        let lines = port.query(cmd, Duration::from_secs(12))?;
        if let Ok(pos) = port.status() {
            self.position = Some(pos);
        }
        Ok(lines)
    }

    pub fn fire(&mut self, path: &Path, on: bool, power_percent: f64) -> io::Result<Position> {
        let max_s = self
            .profile
            .as_ref()
            .and_then(|p| p.settings.get(&30).copied())
            .filter(|v| *v > 0.0)
            .unwrap_or(1000.0);
        let pct = power_percent.clamp(0.0, 10.0);
        let port = self.port(path)?;
        if on && pct > 0.0 {
            let s_val = (max_s * (pct / 100.0)).round().max(1.0) as u32;
            port.query(&format!("G1 F100 M3 S{s_val}"), Duration::from_secs(3))?;
        } else {
            port.query("M5 S0", Duration::from_secs(3))?;
        }
        let pos = port.status()?;
        self.position = Some(pos.clone());
        Ok(pos)
    }

    pub fn realtime_cmd(&mut self, path: &Path, action: &str) -> io::Result<Position> {
        let byte: u8 = match action {
            "pause" => b'!',
            "resume" => b'~',
            "reset" => 0x18,
            _ => return Err(problem("Ukendt realtidskommando.")),
        };
        let pos = {
            let port = self.port(path)?;
            port.file.write_all(&[byte])?;
            if byte == 0x18 {
                std::thread::sleep(Duration::from_millis(400));
                let _ = unsafe { libc::tcflush(port.file.as_raw_fd(), libc::TCIFLUSH) };
            } else {
                std::thread::sleep(Duration::from_millis(80));
            }
            port.status()?
        };
        if byte == 0x18 {
            self.homed = false;
        }
        self.position = Some(pos.clone());
        Ok(pos)
    }

    pub fn run_gcode(
        &mut self,
        path: &Path,
        gcode: &str,
        cancelled: &impl Fn() -> bool,
        observe: &impl Fn(&Position, usize, usize),
    ) -> io::Result<bool> {
        let lines: Vec<&str> = gcode
            .lines()
            .map(|l| l.split(';').next().unwrap_or("").trim())
            .filter(|l| !l.is_empty() && !l.starts_with('('))
            .collect();
        if lines.is_empty() {
            return Err(problem("Ingen G-code kommandoer at afvikle."));
        }
        let start = self.status(path)?;
        if start.state != "Idle" {
            return Err(problem("Laseren står ikke i Idle. Vent eller nulstil først."));
        }
        let total = lines.len();
        let mut last_pos = start;
        let outcome: io::Result<bool> = {
            let port = self.port(path)?;
            let mut last_poll = Instant::now();
            let mut stopped = false;
            for (idx, line) in lines.iter().enumerate() {
                if cancelled() {
                    let _ = port.stop_power_test();
                    stopped = true;
                    break;
                }
                if let Err(err) = port.query(line, Duration::from_secs(30)) {
                    let _ = port.stop_power_test();
                    return Err(err);
                }
                if idx == 0 || idx + 1 == total || last_poll.elapsed() >= Duration::from_millis(250) {
                    if let Ok(pos) = port.status() {
                        observe(&pos, idx + 1, total);
                        last_pos = pos;
                    }
                    last_poll = Instant::now();
                }
            }
            if !stopped {
                let _ = port.query("M5 S0", Duration::from_secs(3));
                if let Ok(pos) = port.status() {
                    observe(&pos, total, total);
                    last_pos = pos;
                }
            }
            Ok(stopped)
        };
        self.position = Some(last_pos);
        match outcome {
            Ok(false) => Ok(false),
            Ok(true) => {
                self.homed = false;
                Ok(true)
            }
            Err(e) => {
                self.homed = false;
                Err(e)
            }
        }
    }

    fn motion_area(&self) -> io::Result<([f64; 2], [f64; 2])> {
        let profile = self
            .profile
            .as_ref()
            .ok_or_else(|| problem("Læs laserens konfiguration først."))?;
        let limit = |key| {
            profile
                .settings
                .get(&key)
                .copied()
                .filter(|v| (1.0..=2000.0).contains(v))
        };
        let (Some(x_limit), Some(y_limit)) = (limit(130), limit(131)) else {
            return Err(problem("Laserens arbejdsområde kunne ikke fastslås."));
        };
        // The M81 homes toward the lower X/Y ends. Leave its configured pull-off at both ends.
        let margin = profile.settings.get(&27).copied().unwrap_or(3.0).max(0.5);
        Ok(([margin; 2], [x_limit - margin, y_limit - margin]))
    }

    fn port(&mut self, path: &Path) -> io::Result<&mut Port> {
        if !path.exists() {
            self.port = None;
            self.homed = false;
            self.position = None;
            return Err(io::Error::new(
                io::ErrorKind::NotFound,
                "Laserens USB-kabel er frakoblet.",
            ));
        }
        if self.port.is_none() {
            self.homed = false;
            self.port = Some(Port::open(path)?);
        }
        Ok(self.port.as_mut().unwrap())
    }

    fn update(&mut self, result: io::Result<Position>) -> io::Result<Position> {
        match result {
            Ok(pos) => {
                if pos.state == "Alarm" {
                    self.homed = false;
                }
                self.position = Some(pos.clone());
                Ok(pos)
            }
            Err(error) => {
                self.homed = false;
                self.port = None;
                self.position = None;
                Err(error)
            }
        }
    }
}

fn inside(point: [f64; 2], area: ([f64; 2], [f64; 2])) -> bool {
    (0..2).all(|axis| (area.0[axis]..=area.1[axis]).contains(&point[axis]))
}

fn frame_targets(
    start: [f64; 2],
    design: &crate::design::Design,
    area: ([f64; 2], [f64; 2]),
) -> io::Result<[[f64; 2]; 6]> {
    let mut min = [f64::INFINITY; 2];
    let mut max = [f64::NEG_INFINITY; 2];
    for point in design.paths.iter().flatten() {
        for axis in 0..2 {
            min[axis] = min[axis].min(start[axis] + point[axis]);
            max[axis] = max[axis].max(start[axis] + point[axis]);
        }
    }
    if max[0] - min[0] < 0.025 || max[1] - min[1] < 0.025 {
        return Err(problem(
            "En rammetest kræver et design med både bredde og højde.",
        ));
    }
    let corners = [min, [max[0], min[1]], max, [min[0], max[1]], min, start];
    if !corners.into_iter().all(|target| inside(target, area)) {
        return Err(problem(
            "Rammen går uden for arbejdsområdet fra hovedets aktuelle position.",
        ));
    }
    Ok(corners)
}

struct Port {
    file: File,
    original: libc::termios,
    buffer: Vec<u8>,
}

impl Port {
    fn open(path: &Path) -> io::Result<Self> {
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .custom_flags(libc::O_NONBLOCK | libc::O_NOCTTY)
            .open(path)?;
        let fd = file.as_raw_fd();
        let mut original = MaybeUninit::uninit();
        check(unsafe { libc::tcgetattr(fd, original.as_mut_ptr()) })?;
        let original = unsafe { original.assume_init() };
        check(unsafe { libc::ioctl(fd, libc::TIOCEXCL) })?;
        let port = Self {
            file,
            original,
            buffer: Vec::new(),
        };
        let mut mode = original;
        unsafe { libc::cfmakeraw(&mut mode) };
        mode.c_iflag &= !(libc::IXON | libc::IXOFF | libc::IXANY);
        mode.c_cflag &= !(libc::CRTSCTS | libc::HUPCL);
        mode.c_cflag |= libc::CLOCAL | libc::CREAD;
        check(unsafe { libc::cfsetispeed(&mut mode, libc::B115200) })?;
        check(unsafe { libc::cfsetospeed(&mut mode, libc::B115200) })?;
        check(unsafe { libc::tcsetattr(fd, libc::TCSANOW, &mode) })?;
        std::thread::sleep(Duration::from_millis(250));
        check(unsafe { libc::tcflush(fd, libc::TCIFLUSH) })?;
        Ok(port)
    }

    fn status(&mut self) -> io::Result<Position> {
        self.file.write_all(b"?")?;
        let deadline = Instant::now() + Duration::from_secs(2);
        while let Some(line) = self.line(deadline)? {
            if let Some(position) = parse_position(&line) {
                return Ok(position);
            }
        }
        Err(problem("Laseren svarede ikke med en læsbar position."))
    }

    fn query(&mut self, command: &str, timeout: Duration) -> io::Result<Vec<String>> {
        writeln!(self.file, "{command}")?;
        let deadline = Instant::now() + timeout;
        let mut lines = Vec::new();
        while let Some(line) = self.line(deadline)? {
            if line == "ok" {
                return Ok(lines);
            }
            if line.starts_with("error:") || line.starts_with("ALARM:") {
                return Err(problem(line));
            }
            if !line.starts_with('<') && !line.is_empty() {
                if lines.len() >= 256 {
                    return Err(problem("Controllerens svar var for stort."));
                }
                lines.push(line);
            }
        }
        Err(problem(format!(
            "Controlleren svarede ikke færdigt på {command}."
        )))
    }

    fn ensure_off(&mut self) -> io::Result<()> {
        let modal = self.query("$G", Duration::from_secs(2))?;
        if modal.iter().any(|line| {
            line.starts_with("[GC:") && line.split_whitespace().any(|word| word == "M5")
        }) {
            Ok(())
        } else {
            Err(problem(
                "Controlleren bekræftede ikke, at laseren er slukket.",
            ))
        }
    }

    fn home(&mut self) -> io::Result<Position> {
        self.query("$H", Duration::from_secs(65))?;
        let position = self.status()?;
        if position.state != "Idle" || position.power != 0.0 {
            return Err(problem(
                "Homing blev kvitteret, men laseren står ikke klar.",
            ));
        }
        Ok(position)
    }

    fn jog(&mut self, delta: [f64; 2], target: [f64; 2]) -> io::Result<Position> {
        self.jog_until(delta, target, &|| false, &|_| {})
            .map(|(pos, _)| pos)
    }

    fn jog_until(
        &mut self,
        delta: [f64; 2],
        target: [f64; 2],
        cancelled: &impl Fn() -> bool,
        observe: &impl Fn(&Position),
    ) -> io::Result<(Position, bool)> {
        self.query(
            &format!("$J=G91 G21 X{:.3} Y{:.3} F600", delta[0], delta[1]),
            Duration::from_secs(3),
        )?;
        let deadline =
            Instant::now() + Duration::from_secs_f64(delta[0].hypot(delta[1]) / 10.0 + 5.0);
        loop {
            if cancelled() {
                return self.cancel_jog().map(|pos| (pos, true));
            }
            let pos = self.status()?;
            observe(&pos);
            if pos.state == "Idle"
                && pos.power == 0.0
                && (pos.machine[0] - target[0]).abs() < 0.06
                && (pos.machine[1] - target[1]).abs() < 0.06
            {
                return Ok((pos, false));
            }
            if pos.power != 0.0
                || !matches!(pos.state.as_str(), "Idle" | "Jog")
                || Instant::now() >= deadline
            {
                return Err(problem(format!(
                    "Laseren bekræftede ikke den ønskede position. {}",
                    pos.raw
                )));
            }
            std::thread::sleep(Duration::from_millis(120));
        }
    }

    fn power_test(
        &mut self,
        mut pos: Position,
        targets: [[f64; 2]; 4],
        feed: u32,
        max_power: f64,
        cancelled: &impl Fn() -> bool,
        observe: &impl Fn(&Position, usize, usize),
    ) -> io::Result<(Position, bool)> {
        let timeout = Duration::from_secs(2);
        observe(&pos, 0, 3);
        for (index, percent) in [5, 15].into_iter().enumerate() {
            if index == 1 {
                if cancelled() {
                    return Ok((pos, true));
                }
                let (next, stopped) =
                    self.jog_until([-10.0, 3.0], targets[2], cancelled, &|p| observe(p, 1, 3))?;
                pos = next;
                if stopped {
                    return Ok((pos, true));
                }
                observe(&pos, 2, 3);
            }
            self.query("G21 G91 G94 M4 S0", timeout)?;
            if cancelled() {
                return Ok((pos, true));
            }
            let power = max_power * f64::from(percent) / 100.0;
            self.query(&format!("G1 X10 F{feed} S{power:.3}"), timeout)?;

            let deadline = Instant::now() + Duration::from_secs(6);
            let target = targets[2 * index + 1];
            loop {
                if cancelled() {
                    return Ok((pos, true));
                }
                pos = self.status()?;
                observe(&pos, 2 * index, 3);
                if pos.state == "Idle"
                    && pos.power == 0.0
                    && (pos.machine[0] - target[0]).abs() < 0.06
                    && (pos.machine[1] - target[1]).abs() < 0.06
                {
                    break;
                }
                if !matches!(pos.state.as_str(), "Run" | "Idle") || Instant::now() >= deadline {
                    return Err(problem("Controlleren bekræftede ikke testlinjen."));
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            self.query("M5 G90 S0", timeout)?;
            self.ensure_off()?;
            observe(&pos, 2 * index + 1, 3);
        }
        Ok((pos, false))
    }

    fn run_job(
        &mut self,
        mut position: Position,
        moves: &[crate::laser_export::LaserMove],
        cancelled: &impl Fn() -> bool,
        observe: &impl Fn(&Position, usize, usize),
    ) -> io::Result<(Position, bool)> {
        let timeout = Duration::from_secs(2);
        let total = moves.len();
        if cancelled() {
            return Ok((position, true));
        }
        self.query("G21 G90 G94 M4 S0", timeout)?;
        let mut next_status = Instant::now();
        let mut previous = [position.machine[0], position.machine[1]];
        let mut motion_time = 0.0;
        for (index, movement) in moves.iter().enumerate() {
            if cancelled() {
                return Ok((position, true));
            }
            let [x, y] = movement.to;
            let command = match movement.cut {
                Some((feed, power)) => format!("G53 G1 X{x:.3} Y{y:.3} F{feed} S{power:.2}"),
                None => format!("G53 G0 X{x:.3} Y{y:.3} S0"),
            };
            let feed = movement.cut.map_or(300, |(feed, _)| feed);
            motion_time += (x - previous[0]).hypot(y - previous[1]) * 60.0 / f64::from(feed);
            previous = movement.to;
            writeln!(self.file, "{command}")?;
            let reply_deadline = Instant::now() + Duration::from_secs_f64(motion_time + 10.0);
            loop {
                if cancelled() {
                    return Ok((position, true));
                }
                let now = Instant::now();
                if now >= reply_deadline {
                    return Err(problem(
                        "Controlleren kvitterede ikke for næste jobbevægelse.",
                    ));
                }
                if now >= next_status {
                    self.file.write_all(b"?")?;
                    next_status = now + Duration::from_millis(300);
                }
                let Some(line) = self.line(now + Duration::from_millis(100))? else {
                    continue;
                };
                if line == "ok" {
                    break;
                }
                if line.starts_with("error:")
                    || line.starts_with("ALARM:")
                    || line.starts_with("Grbl ")
                {
                    return Err(problem(line));
                }
                if let Some(report) = parse_position(&line) {
                    if !matches!(report.state.as_str(), "Run" | "Idle") {
                        return Err(problem(format!("Jobbet blev afbrudt. {}", report.raw)));
                    }
                    position = report;
                    observe(&position, index, total);
                }
            }
        }
        let settle = Instant::now() + Duration::from_secs_f64(motion_time + 10.0);
        loop {
            if cancelled() {
                return Ok((position, true));
            }
            position = self.status()?;
            observe(&position, total, total);
            if position.state == "Idle"
                && position.power == 0.0
                && (position.machine[0] - previous[0]).abs() < 0.06
                && (position.machine[1] - previous[1]).abs() < 0.06
            {
                break;
            }
            if !matches!(position.state.as_str(), "Run" | "Idle") || Instant::now() >= settle {
                return Err(problem(
                    "Controlleren bekræftede ikke, at jobbet er færdigt.",
                ));
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        self.query("M5 S0", timeout)?;
        self.ensure_off()?;
        Ok((position, false))
    }

    fn stop_power_test(&mut self) -> io::Result<Position> {
        let _ = self.file.write_all(b"!");
        self.file.write_all(&[0x18])?;
        std::thread::sleep(Duration::from_millis(300));
        self.buffer.clear();
        check(unsafe { libc::tcflush(self.file.as_raw_fd(), libc::TCIFLUSH) })?;
        let position = self.status()?;
        if !matches!(position.state.as_str(), "Idle" | "Alarm") || position.power != 0.0 {
            return Err(problem(
                "Controlleren bekræftede ikke stop. Stop maskinen lokalt.",
            ));
        }
        self.ensure_off()?;
        Ok(position)
    }

    fn cancel_jog(&mut self) -> io::Result<Position> {
        self.file.write_all(&[0x85])?;
        let deadline = Instant::now() + Duration::from_secs(4);
        loop {
            let pos = self.status()?;
            if pos.state == "Idle" && pos.power == 0.0 {
                return Ok(pos);
            }
            if Instant::now() >= deadline || pos.power != 0.0 || pos.state != "Jog" {
                return Err(problem(format!(
                    "Controlleren kunne ikke bekræfte stop. {}",
                    pos.raw
                )));
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }

    fn line(&mut self, deadline: Instant) -> io::Result<Option<String>> {
        loop {
            if let Some(end) = self.buffer.iter().position(|byte| *byte == b'\n') {
                let bytes: Vec<_> = self.buffer.drain(..=end).collect();
                return Ok(Some(String::from_utf8_lossy(&bytes).trim().to_owned()));
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Ok(None);
            }
            let mut poll = libc::pollfd {
                fd: self.file.as_raw_fd(),
                events: libc::POLLIN,
                revents: 0,
            };
            let ready =
                unsafe { libc::poll(&mut poll, 1, remaining.as_millis().max(1) as libc::c_int) };
            if ready < 0 {
                return Err(io::Error::last_os_error());
            }
            if ready == 0 {
                return Ok(None);
            }
            if poll.revents & (libc::POLLERR | libc::POLLHUP | libc::POLLNVAL) != 0 {
                return Err(problem("Laserens USB-forbindelse blev afbrudt."));
            }
            let mut bytes = [0; 1024];
            match self.file.read(&mut bytes) {
                Ok(0) => return Err(problem("Laserens USB-forbindelse blev afbrudt.")),
                Ok(count) => self.buffer.extend_from_slice(&bytes[..count]),
                Err(error)
                    if matches!(
                        error.kind(),
                        io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted
                    ) =>
                {
                    continue;
                }
                Err(error) => return Err(error),
            }
            if self.buffer.len() > 32768 {
                return Err(problem("Controlleren sendte et uventet langt svar."));
            }
        }
    }
}

impl Drop for Port {
    fn drop(&mut self) {
        let fd = self.file.as_raw_fd();
        unsafe {
            libc::tcsetattr(fd, libc::TCSANOW, &self.original);
            libc::ioctl(fd, libc::TIOCNXCL);
        }
    }
}

fn parse_position(line: &str) -> Option<Position> {
    let mut fields = line.strip_prefix('<')?.strip_suffix('>')?.split('|');
    let state = fields.next()?.split(':').next()?.to_owned();
    let mut machine = None;
    let mut power = None;
    for field in fields {
        if let Some(raw) = field.strip_prefix("MPos:") {
            let values: Vec<f64> = raw
                .split(',')
                .map(str::parse)
                .collect::<Result<_, _>>()
                .ok()?;
            if values.len() >= 3 && values[..3].iter().all(|v| v.is_finite()) {
                machine = Some([values[0], values[1], values[2]]);
            }
        }
        if let Some(raw) = field.strip_prefix("FS:") {
            power = raw
                .split(',')
                .nth(1)?
                .parse::<f64>()
                .ok()
                .filter(|v| v.is_finite());
        }
    }
    Some(Position {
        state,
        machine: machine?,
        power: power?,
        raw: line.into(),
    })
}

fn check(result: libc::c_int) -> io::Result<()> {
    if result < 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

fn problem(message: impl Into<String>) -> io::Error {
    io::Error::other(message.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn frame_uses_current_origin_and_rejects_all_motion_if_a_corner_is_outside() {
        let design = crate::design::Design {
            paths: vec![vec![[2.0, 3.0], [22.0, 13.0]]],
            width: 22.0,
            height: 13.0,
        };
        let area = ([3.0, 3.0], [807.0, 457.0]);
        assert_eq!(
            frame_targets([10.0, 20.0], &design, area).unwrap(),
            [
                [12.0, 23.0],
                [32.0, 23.0],
                [32.0, 33.0],
                [12.0, 33.0],
                [12.0, 23.0],
                [10.0, 20.0]
            ]
        );
        assert!(frame_targets([790.0, 20.0], &design, area).is_err());
    }

    #[test]
    fn report_requires_machine_position_and_laser_output() {
        let report = parse_position("<Idle|MPos:3.000,4.125,0.000|FS:0,0|Pn:Z0>").unwrap();
        assert_eq!(report.machine, [3.0, 4.125, 0.0]);
        assert_eq!(report.power, 0.0);
        assert!(parse_position("<Idle|MPos:3,4,0>").is_none());
        assert!(parse_position("<Idle|WPos:3,4,0|FS:0,0>").is_none());
    }
}
