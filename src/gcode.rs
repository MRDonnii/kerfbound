//! Kontrol af G-kode, før den sendes. Hele jobbet gennemregnes i bordets millimeter, og først når alt
//! er i orden, skrives det om til korte linjer, der passer til laserens aktive nulpunkt.

use crate::laser::Profile;
use std::f64::consts::TAU;
use std::fmt::Write;

/// Længste ophold på ét punkt med strålen tændt.
const MAX_BURN_DWELL_S: f64 = 10.0;
const MAX_DWELL_S: f64 = 60.0;
const MAX_LINES: usize = 3_000_000;
/// Rammen må højst lyse svagt.
const MAX_FRAME_POWER: f64 = 0.1;
/// GRBL har plads til 15 bevægelser i kø foruden den linje, der er ved at blive læst.
const PLANNER_LINES: usize = 17;

pub type Point = [f64; 2];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Job,
    Frame,
    Test,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Origin {
    Machine,
    Work,
    Current,
}

/// Det, laseren selv har oplyst, og som jobbet skal holde sig inden for.
#[derive(Clone, Debug)]
pub struct Limits {
    pub bed: Point,
    /// Så tæt på endestoppene må hovedet ikke komme.
    pub margin: f64,
    pub max_s: f64,
    pub rate: Point,
    pub accel: Point,
    pub deviation: f64,
}

impl Limits {
    pub fn from_profile(profile: &Profile) -> Result<Self, String> {
        let get = |key: u16| profile.settings.get(&key).copied();
        let need = |key: u16, low: f64, high: f64| {
            get(key).filter(|v| (low..=high).contains(v)).ok_or_else(|| {
                format!("Laserens opsætning mangler en brugbar værdi for ${key}. Tryk »Læs opsætning«, og prøv igen.")
            })
        };
        let homing = get(22).is_some_and(|v| v != 0.0);
        Ok(Self {
            bed: [need(130, 1.0, 5000.0)?, need(131, 1.0, 5000.0)?],
            margin: if homing { get(27).unwrap_or(3.0).clamp(0.5, 20.0) } else { 0.0 },
            max_s: need(30, 1.0, 100_000.0)?,
            rate: [need(110, 1.0, 200_000.0)?, need(111, 1.0, 200_000.0)?],
            accel: [
                get(120).filter(|v| *v > 0.0).unwrap_or(500.0),
                get(121).filter(|v| *v > 0.0).unwrap_or(500.0),
            ],
            deviation: get(11).filter(|v| *v > 0.0).unwrap_or(0.01),
        })
    }

    pub fn low(&self) -> f64 {
        self.margin
    }

    pub fn high(&self) -> Point {
        [self.bed[0] - self.margin, self.bed[1] - self.margin]
    }

    pub fn on_bed(&self, p: Point) -> bool {
        (0..2).all(|i| (-0.001..=self.bed[i] + 0.001).contains(&p[i]))
    }

    pub fn reachable(&self, p: Point) -> bool {
        let high = self.high();
        (0..2).all(|i| (self.low() - 0.001..=high[i] + 0.001).contains(&p[i]))
    }

    pub fn clamp(&self, p: Point) -> Point {
        let high = self.high();
        [p[0].clamp(self.low(), high[0]), p[1].clamp(self.low(), high[1])]
    }
}

/// Hvor jobbet skal ligge.
#[derive(Clone, Debug)]
pub struct Placement {
    pub origin: Origin,
    /// Hovedets sted i maskinens mm.
    pub head: Point,
    /// Afstanden fra maskinens nulpunkt til laserens aktive nulpunkt.
    pub work_offset: Point,
    /// Hovedets sted i maskinens mm er ukendt (laser uden endestop). Så kan kun størrelsen kontrolleres.
    pub unknown_position: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Motion {
    Rapid,
    Line,
    /// Midtpunktets afstand fra startpunktet.
    Arc { clockwise: bool, center: Point },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Beam {
    Off,
    Constant,
    Dynamic,
}

#[derive(Clone, Copy, Debug)]
enum Step {
    Move { motion: Motion, x: Option<f64>, y: Option<f64>, feed: f64, power: f64, beam: Beam },
    Dwell { seconds: f64, power: f64, beam: Beam },
    Air(bool),
}

/// En fortolket fil: kun kendte kommandoer, men endnu ikke lagt på bordet.
#[derive(Debug)]
pub struct Parsed {
    steps: Vec<(u32, Step)>,
}

fn at(line: usize, text: impl std::fmt::Display) -> String {
    format!("Linje {line} i jobbet kan ikke bruges: {text}")
}

pub fn parse(source: &str) -> Result<Parsed, String> {
    let mut steps = Vec::new();
    let mut motion: Option<u8> = None;
    let mut beam = Beam::Off;
    let (mut feed, mut power) = (0.0, 0.0);
    let mut absolute = false;
    for (index, raw) in source.lines().enumerate() {
        let number = index + 1;
        if number > MAX_LINES {
            return Err("Jobbet er for stort. Brug færre linjer pr. mm, eller del det op.".into());
        }
        let words = words(raw).map_err(|text| at(number, text))?;
        if words.is_empty() {
            continue;
        }
        let mut axes: [Option<f64>; 2] = [None; 2];
        let mut center: [Option<f64>; 2] = [None; 2];
        let mut dwell = None;
        let mut is_dwell = false;
        let (mut set_motion, mut set_beam, mut set_air) = (None, None, None);
        let (mut set_feed, mut set_power) = (None, None);
        for (letter, value) in words {
            let twice = |seen: bool| {
                if seen { Err(at(number, format!("{letter} står der to gange."))) } else { Ok(()) }
            };
            let code = (value * 10.0).round() / 10.0;
            let unknown = || {
                at(number, format!("{letter}{value} er ikke tilladt. Kerfbound sender kun almindelige flytninger, og hvad der hører til laseren."))
            };
            match letter {
                'G' if code == 90.0 => absolute = true,
                'G' if code == 21.0 => {}
                'G' if code == 4.0 => is_dwell = true,
                'G' if [0.0, 1.0, 2.0, 3.0].contains(&code) => {
                    twice(set_motion.is_some())?;
                    set_motion = Some(code as u8);
                }
                'M' if [3.0, 4.0, 5.0].contains(&code) => {
                    twice(set_beam.is_some())?;
                    set_beam = Some(match code as u8 {
                        3 => Beam::Constant,
                        4 => Beam::Dynamic,
                        _ => Beam::Off,
                    });
                }
                'M' if [7.0, 8.0, 9.0].contains(&code) => {
                    twice(set_air.is_some())?;
                    set_air = Some(code != 9.0);
                }
                'F' if value > 0.0 => {
                    twice(set_feed.is_some())?;
                    set_feed = Some(value);
                }
                'F' => return Err(at(number, "hastigheden skal være over 0.")),
                'S' if value >= 0.0 => {
                    twice(set_power.is_some())?;
                    set_power = Some(value);
                }
                'S' => return Err(at(number, "effekten kan ikke være negativ.")),
                'P' => {
                    twice(dwell.is_some())?;
                    dwell = Some(value);
                }
                'X' | 'Y' => {
                    let axis = usize::from(letter == 'Y');
                    twice(axes[axis].is_some())?;
                    axes[axis] = Some(value);
                }
                'I' | 'J' => {
                    let axis = usize::from(letter == 'J');
                    twice(center[axis].is_some())?;
                    center[axis] = Some(value);
                }
                _ => return Err(unknown()),
            }
        }
        feed = set_feed.unwrap_or(feed);
        power = set_power.unwrap_or(power);
        beam = set_beam.unwrap_or(beam);
        motion = set_motion.or(motion);
        let line = number as u32;
        if let Some(on) = set_air {
            steps.push((line, Step::Air(on)));
        }
        let has_axes = axes.iter().any(Option::is_some);
        let has_center = center.iter().any(Option::is_some);
        if is_dwell {
            let seconds = dwell.ok_or_else(|| at(number, "pausen mangler en længde."))?;
            if has_axes || has_center || set_motion.is_some() {
                return Err(at(number, "en pause og en flytning kan ikke stå på samme linje."));
            }
            let burning = beam != Beam::Off && power > 0.0;
            let longest = if burning { MAX_BURN_DWELL_S } else { MAX_DWELL_S };
            if !(0.0..=longest).contains(&seconds) {
                return Err(at(number, format!("pausen må højst vare {longest:.0} sekunder.")));
            }
            steps.push((line, Step::Dwell { seconds, power, beam }));
            continue;
        }
        if dwell.is_some() {
            return Err(at(number, "P hører kun til en pause (G4)."));
        }
        if !has_axes && !has_center {
            continue;
        }
        if !absolute {
            return Err(at(number, "G90 mangler, før hovedet flyttes."));
        }
        let motion = match motion {
            None => return Err(at(number, "der står ikke, hvordan hovedet skal flyttes.")),
            Some(code @ 0..=1) => {
                if has_center {
                    return Err(at(number, "I og J hører kun til buer."));
                }
                if code == 0 { Motion::Rapid } else { Motion::Line }
            }
            Some(code) => {
                if !has_center || !has_axes {
                    return Err(at(number, "en bue skal have både slutpunkt og midtpunkt."));
                }
                Motion::Arc {
                    clockwise: code == 2,
                    center: center.map(|v| v.unwrap_or(0.0)),
                }
            }
        };
        if motion != Motion::Rapid && feed <= 0.0 {
            return Err(at(number, "hastigheden mangler."));
        }
        steps.push((line, Step::Move { motion, x: axes[0], y: axes[1], feed, power, beam }));
    }
    if !steps.iter().any(|(_, step)| matches!(step, Step::Move { .. })) {
        return Err("Der er intet at køre. Tjek, at der ligger noget på et lag, som er slået til.".into());
    }
    Ok(Parsed { steps })
}

fn words(raw: &str) -> Result<Vec<(char, f64)>, String> {
    let mut clean = String::with_capacity(raw.len());
    let mut depth = false;
    for c in raw.chars() {
        match c {
            ';' if !depth => break,
            '(' => depth = true,
            ')' => depth = false,
            _ if depth || c.is_whitespace() => {}
            _ => clean.push(c.to_ascii_uppercase()),
        }
    }
    let mut result = Vec::new();
    let mut rest = clean.as_str();
    while let Some(letter) = rest.chars().next() {
        if !letter.is_ascii_uppercase() {
            return Err(format!("»{letter}« er ikke en kommando, Kerfbound sender."));
        }
        let tail = &rest[1..];
        let end = tail
            .find(|c: char| !(c.is_ascii_digit() || matches!(c, '.' | '-' | '+')))
            .unwrap_or(tail.len());
        let value: f64 = tail[..end]
            .parse()
            .map_err(|_| format!("tallet efter {letter} mangler eller er forkert."))?;
        result.push((letter, value));
        rest = &tail[end..];
    }
    Ok(result)
}

#[derive(Clone, Copy, Debug)]
struct Segment {
    from: Point,
    to: Point,
    /// Samlet tid ved slutningen af stykket.
    until: f64,
}

#[derive(Clone, Copy, Debug)]
struct Line {
    end: u32,
    /// Antal vejstykker, når linjen er kørt.
    segments: u32,
    air: Option<bool>,
}

/// Et godkendt job: linjerne til laseren og vejen, hovedet kommer til at køre.
#[derive(Debug)]
pub struct Program {
    text: String,
    lines: Vec<Line>,
    path: Vec<Segment>,
    pub target: Point,
    pub longest_dwell_s: f64,
}

impl Program {
    pub fn len(&self) -> usize {
        self.lines.len()
    }

    pub fn line(&self, index: usize) -> &str {
        let start = index.checked_sub(1).map_or(0, |i| self.lines[i].end as usize);
        &self.text[start..self.lines[index].end as usize]
    }

    pub fn air(&self, index: usize) -> Option<bool> {
        self.lines[index].air
    }

    pub fn segments(&self) -> usize {
        self.path.len()
    }

    pub fn seconds(&self) -> f64 {
        self.path.last().map_or(0.0, |s| s.until)
    }

    /// Finder, hvor langt hovedet er nået, ud fra de linjer laseren har taget imod, og hovedets sted.
    /// Svaret er det aktuelle vejstykke og den forventede tid indtil nu.
    pub fn locate(&self, accepted: usize, head: Point, before: usize) -> (usize, f64) {
        let segments = |line: usize| line.checked_sub(1).map_or(0, |i| self.lines[i].segments as usize);
        let first = segments(accepted.saturating_sub(PLANNER_LINES)).max(before);
        let last = segments(accepted);
        let mut best = (f64::INFINITY, first, 0.0);
        for (index, segment) in self.path.iter().enumerate().take(last).skip(first) {
            let (dx, dy) = (segment.to[0] - segment.from[0], segment.to[1] - segment.from[1]);
            let square = dx * dx + dy * dy;
            let part = if square > 0.0 {
                (((head[0] - segment.from[0]) * dx + (head[1] - segment.from[1]) * dy) / square).clamp(0.0, 1.0)
            } else {
                1.0
            };
            let away = (segment.from[0] + dx * part - head[0]).hypot(segment.from[1] + dy * part - head[1]);
            if away + 0.02 < best.0 {
                best = (away, index, part);
            }
        }
        let start = best.1.checked_sub(1).map_or(0.0, |i| self.path[i].until);
        let end = self.path.get(best.1).map_or(start, |s| s.until);
        (best.1, start + (end - start) * best.2)
    }
}

struct Writer {
    text: String,
    lines: Vec<Line>,
    path: Vec<Segment>,
    speeds: Vec<Planned>,
    offset: Point,
    sent: [i64; 2],
    motion: Option<u8>,
    feed: f64,
    power: f64,
    beam: Beam,
}

#[derive(Clone, Copy)]
struct Planned {
    length: f64,
    speed: f64,
    accel: f64,
    /// Hovedet holder helt stille, før stykket begynder, og så længe.
    stop_before: Option<f64>,
}

impl Writer {
    fn push(&mut self, air: Option<bool>) {
        self.text.push('\n');
        self.lines.push(Line {
            end: self.text.len() as u32,
            segments: self.path.len() as u32,
            air,
        });
    }

    fn beam(&mut self, beam: Beam, power: f64) {
        let word = match beam {
            Beam::Off => "M5",
            Beam::Constant => "M3",
            Beam::Dynamic => "M4",
        };
        self.text.push_str(word);
        let power = if beam == Beam::Off { 0.0 } else { power };
        self.word('S', power, 2);
        self.beam = beam;
        self.power = power;
        self.push(None);
    }

    fn word(&mut self, letter: char, value: f64, decimals: usize) {
        self.text.push(letter);
        let start = self.text.len();
        write!(self.text, "{value:.decimals$}").unwrap();
        while self.text.len() > start + 1 && self.text.ends_with('0') {
            self.text.pop();
        }
        if self.text.ends_with('.') {
            self.text.pop();
        }
        if &self.text[start..] == "-0" {
            self.text.replace_range(start.., "0");
        }
    }

    fn coordinate(&self, p: Point) -> [i64; 2] {
        [0, 1].map(|i| ((p[i] - self.offset[i]) * 1000.0).round() as i64)
    }
}

impl Parsed {
    /// Lægger jobbet på bordet, kontrollerer hver bevægelse og skriver de linjer, der skal sendes.
    pub fn place(self, kind: Kind, limits: &Limits, placement: &Placement) -> Result<Program, String> {
        let shift = match placement.origin {
            Origin::Machine => [0.0; 2],
            Origin::Work => placement.work_offset,
            Origin::Current => placement.head,
        };
        let size_only = placement.unknown_position && placement.origin != Origin::Machine;
        let mut out = Writer {
            text: String::new(),
            lines: Vec::new(),
            path: Vec::new(),
            speeds: Vec::new(),
            offset: placement.work_offset,
            sent: [i64::MIN; 2],
            motion: None,
            feed: 0.0,
            power: 0.0,
            beam: Beam::Off,
        };
        // `wanted` er stedet ifølge jobbet, `head` er det, hovedet får besked på (rykket fri af endestoppet).
        let mut wanted = placement.head;
        let mut head = placement.head;
        let mut extent = [[f64::INFINITY; 2], [f64::NEG_INFINITY; 2]];
        let mut burns = false;
        let mut air = false;
        let mut stop_before = Some(0.0);
        let mut longest_dwell_s: f64 = 0.0;
        for (line, step) in self.steps {
            let number = line as usize;
            match step {
                Step::Air(on) => {
                    if air != on {
                        out.text.push_str(if on { "M8" } else { "M9" });
                        out.push(Some(on));
                        stop_before = stop_before.or(Some(0.0));
                    }
                    air = on;
                }
                Step::Dwell { seconds, power, beam } => {
                    check_power(kind, limits, beam, power).map_err(|e| at(number, e))?;
                    let power = if beam == Beam::Off { 0.0 } else { power };
                    burns |= power > 0.0;
                    if beam != out.beam || power != out.power {
                        out.beam(beam, power);
                    }
                    out.text.push_str("G4");
                    out.word('P', seconds, 3);
                    out.push(None);
                    longest_dwell_s = longest_dwell_s.max(seconds);
                    stop_before = Some(stop_before.unwrap_or(0.0) + seconds);
                }
                Step::Move { motion, x, y, feed, power, beam } => {
                    let to = [
                        x.map_or(wanted[0], |v| v + shift[0]),
                        y.map_or(wanted[1], |v| v + shift[1]),
                    ];
                    let burning = motion != Motion::Rapid && beam != Beam::Off && power > 0.0;
                    check_power(kind, limits, beam, power).map_err(|e| at(number, e))?;
                    burns |= burning;
                    let mut points = match motion {
                        Motion::Arc { clockwise, center } => {
                            arc(wanted, to, center, clockwise).map_err(|e| at(number, e))?
                        }
                        _ => vec![to],
                    };
                    for p in &points {
                        for axis in 0..2 {
                            extent[0][axis] = extent[0][axis].min(p[axis]);
                            extent[1][axis] = extent[1][axis].max(p[axis]);
                        }
                    }
                    let mut target = to;
                    if !size_only {
                        let arc = matches!(motion, Motion::Arc { .. });
                        for p in &points {
                            if !limits.on_bed(*p) {
                                return Err(outside(limits, *p, placement.origin));
                            }
                            if (burning || arc) && !limits.reachable(*p) {
                                return Err(too_close(limits, *p));
                            }
                        }
                        if burning && !limits.reachable(wanted) {
                            return Err(too_close(limits, wanted));
                        }
                        if !arc {
                            // Uden stråle må jobbet gerne pege helt ud til kanten. Hovedet bliver bare fri af endestoppet.
                            target = limits.clamp(to);
                            points = vec![target];
                        }
                    }
                    let output = out.coordinate(target);
                    let previous = if out.sent[0] == i64::MIN { out.coordinate(head) } else { out.sent };
                    let arc = matches!(motion, Motion::Arc { .. });
                    if output == previous && !arc {
                        wanted = to;
                        continue;
                    }
                    // M4 er slukket, når hovedet står stille eller kører hurtigt, så M5 mellem to snit kan udelades.
                    // M3 brænder videre på stedet og skal altid slukkes med det samme.
                    let power = if beam == Beam::Off { 0.0 } else { power };
                    let new_beam = match beam {
                        Beam::Off if out.beam == Beam::Constant => Some(Beam::Off),
                        Beam::Off => None,
                        _ if beam != out.beam => Some(beam),
                        _ => None,
                    };
                    if let Some(beam) = new_beam {
                        out.beam(beam, 0.0);
                        stop_before = stop_before.or(Some(0.0));
                    }
                    let code = match motion {
                        Motion::Rapid => 0,
                        Motion::Line => 1,
                        Motion::Arc { clockwise: true, .. } => 2,
                        Motion::Arc { .. } => 3,
                    };
                    if out.motion != Some(code) {
                        write!(out.text, "G{code}").unwrap();
                        out.motion = Some(code);
                    }
                    for (axis, letter) in ['X', 'Y'].into_iter().enumerate() {
                        if output[axis] != previous[axis] || out.sent[0] == i64::MIN || arc {
                            out.word(letter, output[axis] as f64 / 1000.0, 3);
                        }
                    }
                    out.sent = output;
                    if let Motion::Arc { center, .. } = motion {
                        out.word('I', center[0], 3);
                        out.word('J', center[1], 3);
                    }
                    let mut speed_limit = f64::INFINITY;
                    if code != 0 {
                        if feed != out.feed {
                            out.word('F', feed, 1);
                            out.feed = feed;
                        }
                        if out.beam != Beam::Off && power != out.power {
                            out.word('S', power, 2);
                            out.power = power;
                        }
                        speed_limit = feed / 60.0;
                    }
                    for p in points {
                        let (dx, dy) = (p[0] - head[0], p[1] - head[1]);
                        let length = dx.hypot(dy);
                        if length < 1e-9 {
                            continue;
                        }
                        let along = |limit: Point| {
                            (limit[0] * length / dx.abs().max(1e-12)).min(limit[1] * length / dy.abs().max(1e-12))
                        };
                        out.speeds.push(Planned {
                            length,
                            speed: along(limits.rate.map(|r| r / 60.0)).min(speed_limit),
                            accel: along(limits.accel),
                            stop_before: stop_before.take(),
                        });
                        out.path.push(Segment { from: head, to: p, until: 0.0 });
                        head = p;
                    }
                    wanted = to;
                    out.push(None);
                }
            }
        }
        if size_only
            && let Some(axis) = (0..2).find(|&i| extent[1][i] - extent[0][i] > limits.bed[i])
        {
            return Err(format!(
                "Jobbet er {} mm {}, men bordet er kun {} mm. Gør det mindre.",
                millimetres(extent[1][axis] - extent[0][axis]),
                ["bredt", "højt"][axis],
                millimetres(limits.bed[axis])
            ));
        }
        if out.path.is_empty() {
            return Err("Der er intet at køre. Tjek, at der ligger noget på et lag, som er slået til.".into());
        }
        if kind != Kind::Frame && !burns {
            return Err("Der er intet at skære, for alle lag har 0 % effekt. Sæt effekten op, eller kør en ramme.".into());
        }
        if out.beam != Beam::Off {
            out.beam(Beam::Off, 0.0);
        }
        if kind == Kind::Frame && placement.origin == Origin::Current {
            // Jobbet bagefter regnes fra hovedets sted, så rammen skal slutte, hvor den begyndte.
            let home = out.coordinate(placement.head);
            if home != out.sent {
                out.text.push_str("G0");
                out.word('X', home[0] as f64 / 1000.0, 3);
                out.word('Y', home[1] as f64 / 1000.0, 3);
                let length = (placement.head[0] - head[0]).hypot(placement.head[1] - head[1]);
                out.speeds.push(Planned {
                    length,
                    speed: limits.rate[0].min(limits.rate[1]) / 60.0,
                    accel: limits.accel[0].min(limits.accel[1]),
                    stop_before: Some(0.0),
                });
                out.path.push(Segment { from: head, to: placement.head, until: 0.0 });
                out.push(None);
                head = placement.head;
            }
        }
        if air {
            out.text.push_str("M9");
            out.push(Some(false));
        }
        schedule(&mut out.path, &out.speeds, limits.deviation);
        Ok(Program {
            text: out.text,
            lines: out.lines,
            path: out.path,
            target: head,
            longest_dwell_s,
        })
    }
}

fn check_power(kind: Kind, limits: &Limits, beam: Beam, power: f64) -> Result<(), String> {
    if beam == Beam::Off || power <= limits.max_s + 1e-6 && kind != Kind::Frame {
        return Ok(());
    }
    if power > limits.max_s + 1e-6 {
        return Err(format!(
            "effekten er sat til {power:.0}, men laserens højeste er {:.0}. Læs laserens opsætning, og prøv igen.",
            limits.max_s
        ));
    }
    if power > limits.max_s * MAX_FRAME_POWER + 1e-6 {
        return Err("rammen må højst bruge 10 % effekt.".into());
    }
    Ok(())
}

pub fn millimetres(value: f64) -> String {
    let text = format!("{value:.1}");
    text.strip_suffix(".0").unwrap_or(&text).replace('.', ",")
}

fn outside(limits: &Limits, p: Point, origin: Origin) -> String {
    let (side, by) = if p[0] < 0.0 {
        ("til venstre", -p[0])
    } else if p[0] > limits.bed[0] {
        ("til højre", p[0] - limits.bed[0])
    } else if p[1] < 0.0 {
        ("forneden", -p[1])
    } else {
        ("foroven", p[1] - limits.bed[1])
    };
    let advice = match origin {
        Origin::Machine => "Flyt eller formindsk tegningen",
        Origin::Work => "Flyt nulpunktet, eller fjern det",
        Origin::Current => "Flyt hovedet, så hele tegningen kan være der",
    };
    format!(
        "Jobbet går {} mm ud over bordet {side}. {advice}, og prøv igen.",
        millimetres((by * 10.0).ceil() / 10.0)
    )
}

fn too_close(limits: &Limits, p: Point) -> String {
    let high = limits.high();
    let axis = usize::from((limits.low()..=high[0]).contains(&p[0]));
    format!(
        "Jobbet går helt ud til kanten {}, hvor endestoppet sidder. Laseren kan skære fra {} til {} mm på den led. Flyt tegningen lidt ind på bordet.",
        match (axis, p[axis] < limits.low()) {
            (0, true) => "til venstre",
            (0, false) => "til højre",
            (_, true) => "forneden",
            (_, false) => "foroven",
        },
        millimetres(limits.low()),
        millimetres(high[axis])
    )
}

/// Punkter langs en bue, tætte nok til både områdekontrol og fremdrift.
fn arc(from: Point, to: Point, center: Point, clockwise: bool) -> Result<Vec<Point>, String> {
    let middle = [from[0] + center[0], from[1] + center[1]];
    let radius = center[0].hypot(center[1]);
    let end = (to[0] - middle[0]).hypot(to[1] - middle[1]);
    let off = (end - radius).abs();
    if radius < 0.001 || off > 0.5 || (off > 0.005 && off > 0.001 * radius) {
        return Err("buens midtpunkt passer ikke til dens ender.".into());
    }
    let first = (from[1] - middle[1]).atan2(from[0] - middle[0]);
    let last = (to[1] - middle[1]).atan2(to[0] - middle[0]);
    let mut sweep = if clockwise { first - last } else { last - first }.rem_euclid(TAU);
    if sweep < 1e-6 {
        sweep = TAU;
    }
    let direction = if clockwise { -1.0 } else { 1.0 };
    let count = ((sweep * radius / 2.0).ceil().max((sweep / 0.2).ceil()) as usize).clamp(1, 2000);
    let mut points: Vec<Point> = (1..count)
        .map(|i| first + direction * sweep * i as f64 / count as f64)
        // Buens yderpunkter skal med, ellers kan den gå ud over bordet mellem to punkter.
        .chain((0..4).map(|q| f64::from(q) * TAU / 4.0).filter_map(|angle| {
            let along = (direction * (angle - first)).rem_euclid(TAU);
            (along < sweep).then_some(first + direction * along)
        }))
        .map(|angle| [middle[0] + radius * angle.cos(), middle[1] + radius * angle.sin()])
        .collect();
    points.sort_by(|a, b| {
        let along = |p: &Point| (direction * ((p[1] - middle[1]).atan2(p[0] - middle[0]) - first)).rem_euclid(TAU);
        along(a).total_cmp(&along(b))
    });
    points.push(to);
    Ok(points)
}

/// Regner tiden, som GRBL selv planlægger farten: fuld fart på lige stræk og langsomt i skarpe hjørner.
fn schedule(path: &mut [Segment], speeds: &[Planned], deviation: f64) {
    let count = path.len();
    let unit = |s: &Segment, length: f64| [(s.to[0] - s.from[0]) / length, (s.to[1] - s.from[1]) / length];
    // Fart i anden ved starten af hvert stykke; den sidste er stilstand.
    let mut entry = vec![0.0f64; count + 1];
    for i in 1..count {
        let (a, b) = (&speeds[i - 1], &speeds[i]);
        if b.stop_before.is_some() {
            continue;
        }
        let (u, v) = (unit(&path[i - 1], a.length), unit(&path[i], b.length));
        let cosine = -(u[0] * v[0] + u[1] * v[1]);
        let nominal = a.speed.min(b.speed).powi(2);
        entry[i] = if cosine > 0.999_999 {
            0.0
        } else if cosine < -0.999_999 {
            nominal
        } else {
            let half = (0.5 * (1.0 - cosine)).sqrt();
            nominal.min(a.accel.min(b.accel) * deviation * half / (1.0 - half))
        };
    }
    for i in (0..count).rev() {
        entry[i] = entry[i].min(entry[i + 1] + 2.0 * speeds[i].accel * speeds[i].length);
    }
    let mut time = 0.0;
    for i in 0..count {
        let Planned { length, speed, accel, stop_before } = speeds[i];
        entry[i + 1] = entry[i + 1].min(entry[i] + 2.0 * accel * length);
        let (v0, v1) = (entry[i].sqrt(), entry[i + 1].sqrt());
        let top = speed.min((accel * length + (entry[i] + entry[i + 1]) / 2.0).sqrt()).max(v0).max(v1);
        let ramps = (2.0 * top * top - entry[i] - entry[i + 1]) / (2.0 * accel);
        time += stop_before.unwrap_or(0.0)
            + (2.0 * top - v0 - v1) / accel
            + (length - ramps).max(0.0) / top.max(1e-6);
        path[i].until = time;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn limits() -> Limits {
        Limits {
            bed: [810.0, 460.0],
            margin: 3.0,
            max_s: 1000.0,
            rate: [10000.0; 2],
            accel: [500.0; 2],
            deviation: 0.01,
        }
    }

    fn placed(source: &str, kind: Kind, origin: Origin, head: Point, wco: Point) -> Result<Program, String> {
        parse(source)?.place(
            kind,
            &limits(),
            &Placement { origin, head, work_offset: wco, unknown_position: false },
        )
    }

    fn all(program: &Program) -> Vec<&str> {
        (0..program.len()).map(|i| program.line(i).trim()).collect()
    }

    const SQUARE: &str = "G21\nG90\nM5 S0\nG0 X10 Y10\nM4 S850\nG1 X110 Y10 F300\nG1 X110 Y110\nG1 X10 Y110\nG1 X10 Y10\nM5 S0";

    #[test]
    fn only_known_commands_pass() {
        for bad in [
            "G91\nG0 X1", "G20", "G28", "G92 X0", "G53 G0 X1", "$H", "M2", "M30", "G0 Z1", "G10 L2 P1 X0",
            "!", "G1 X1 Q2", "G90\nG0 X1 X2", "G90\nG0 G1 X1", "G90 G1 X5", "G4", "G4 P-1", "M4 S500\nG4 P30",
            "G90\nM4 S-1\nG0 X1", "G90\nG1 F0 X1", "G90 G2 X5 Y5 F100", "G0 X1 Y1", "G90 X1", "G90 G1 X F1",
        ] {
            assert!(parse(bad).is_err(), "{bad} slap igennem");
        }
        assert!(parse("; tom\nG21 (mm)\nM5").unwrap_err().contains("intet at køre"));
        assert!(parse(SQUARE).is_ok());
    }

    #[test]
    fn origin_forms_shift_the_same_job() {
        let machine = placed(SQUARE, Kind::Job, Origin::Machine, [3.0, 3.0], [0.0; 2]).unwrap();
        assert_eq!(all(&machine)[0], "G0X10Y10");
        // Et glemt nulpunkt på 300,200 må ikke flytte et job i bordets mm.
        let offset = placed(SQUARE, Kind::Job, Origin::Machine, [3.0, 3.0], [300.0, 200.0]).unwrap();
        assert_eq!(all(&offset)[0], "G0X-290Y-190");
        assert_eq!(offset.target, [10.0, 10.0]);
        let work = placed(SQUARE, Kind::Job, Origin::Work, [3.0, 3.0], [300.0, 200.0]).unwrap();
        assert_eq!(all(&work)[0], "G0X10Y10");
        assert_eq!(work.target, [310.0, 210.0]);
        let current = placed(SQUARE, Kind::Job, Origin::Current, [50.0, 60.0], [300.0, 200.0]).unwrap();
        assert_eq!(all(&current)[0], "G0X-240Y-130");
        assert_eq!(current.target, [60.0, 70.0]);
    }

    #[test]
    fn outside_is_refused_in_every_origin() {
        assert!(placed(SQUARE, Kind::Job, Origin::Work, [3.0; 2], [710.0, 10.0]).unwrap_err().contains("til højre"));
        assert!(placed(SQUARE, Kind::Job, Origin::Current, [20.0, 400.0], [0.0; 2]).unwrap_err().contains("foroven"));
        let far = SQUARE.replace("110", "820");
        assert!(placed(&far, Kind::Job, Origin::Machine, [3.0; 2], [0.0; 2]).unwrap_err().contains("10 mm ud over"));
        // Buen har begge ender på bordet, men buler ud over kanten.
        let arc = "G90\nM4 S500\nG0 X10 Y50\nG2 X10 Y90 I0 J20 F500";
        assert!(placed(arc, Kind::Job, Origin::Machine, [3.0; 2], [0.0; 2]).is_err());
        assert!(placed(&arc.replace("G2", "G3"), Kind::Job, Origin::Machine, [3.0; 2], [0.0; 2]).is_ok());
    }

    #[test]
    fn edge_is_kept_clear_of_the_switch() {
        let home = format!("{SQUARE}\nG0 X0 Y0");
        let program = placed(&home, Kind::Job, Origin::Machine, [3.0; 2], [0.0; 2]).unwrap();
        assert_eq!(program.target, [3.0, 3.0]);
        let edge = SQUARE.replace("X10", "X1");
        assert!(placed(&edge.replace("X110", "X50"), Kind::Job, Origin::Machine, [3.0; 2], [0.0; 2])
            .unwrap_err()
            .contains("endestoppet"));
    }

    #[test]
    fn power_rules() {
        let get = |s: &str, kind| placed(s, kind, Origin::Machine, [3.0; 2], [0.0; 2]);
        assert!(get(&SQUARE.replace("S850", "S1001"), Kind::Job).unwrap_err().contains("højeste"));
        assert!(get(&SQUARE.replace("S850", "S0"), Kind::Job).unwrap_err().contains("intet at skære"));
        assert!(get(&SQUARE.replace("S850", "S0"), Kind::Frame).is_ok());
        assert!(get(&SQUARE.replace("S850", "S10"), Kind::Frame).is_ok());
        assert!(get(SQUARE, Kind::Frame).is_err());
    }

    #[test]
    fn dynamic_power_does_not_stop_between_cuts_but_constant_does() {
        let two = "G90\nM4 S500\nG0 X10 Y10\nG1 X20 F600\nM5 S0\nG0 X30\nM4 S500\nG1 X40\nM5 S0";
        let program = placed(two, Kind::Job, Origin::Machine, [3.0; 2], [0.0; 2]).unwrap();
        assert_eq!(all(&program), ["M4S0", "G0X10Y10", "G1X20F600S500", "G0X30", "G1X40", "M5S0"]);
        let program = placed(&two.replace("M4", "M3"), Kind::Job, Origin::Machine, [3.0; 2], [0.0; 2]).unwrap();
        assert_eq!(
            all(&program),
            ["M3S0", "G0X10Y10", "G1X20F600S500", "M5S0", "G0X30", "M3S0", "G1X40S500", "M5S0"]
        );
        // Et stykke med slukket stråle mellem to snit må ikke arve effekten.
        let gap = "G90\nG0 X10 Y10\nM4 S500\nG1 X20 F600\nM5\nG1 X30\nM4 S500\nG1 X40";
        let program = placed(gap, Kind::Job, Origin::Machine, [3.0; 2], [0.0; 2]).unwrap();
        assert_eq!(all(&program), ["G0X10Y10", "M4S0", "G1X20F600S500", "X30S0", "X40S500", "M5S0"]);
    }

    #[test]
    fn air_is_marked_and_always_ends_off() {
        let program =
            placed(&SQUARE.replace("M4", "M7\nM4"), Kind::Job, Origin::Machine, [3.0; 2], [0.0; 2]).unwrap();
        let marks: Vec<_> = (0..program.len()).filter_map(|i| program.air(i)).collect();
        assert_eq!(marks, [true, false]);
        assert_eq!(all(&program).last(), Some(&"M9"));
    }

    #[test]
    fn frame_from_the_head_returns_to_the_head() {
        let frame = SQUARE.replace("S850", "S0");
        let program = placed(&frame, Kind::Frame, Origin::Current, [50.0, 60.0], [0.0; 2]).unwrap();
        assert_eq!(program.target, [50.0, 60.0]);
    }

    #[test]
    fn time_and_progress_follow_the_path() {
        let program = placed(SQUARE, Kind::Job, Origin::Machine, [10.0, 10.0], [0.0; 2]).unwrap();
        // 400 mm ved 5 mm/s.
        assert!((program.seconds() - 80.0).abs() < 0.5, "{}", program.seconds());
        let lines = program.len();
        let (_, half) = program.locate(lines, [110.0, 110.0], 0);
        assert!((half / program.seconds() - 0.5).abs() < 0.01);
        let (index, late) = program.locate(lines, [10.0, 60.0], 0);
        assert_eq!(index, 3);
        assert!((late / program.seconds() - 0.875).abs() < 0.01);
    }

    #[test]
    fn unknown_position_checks_size_only() {
        let place = |source: &str| {
            parse(source).unwrap().place(
                Kind::Job,
                &limits(),
                &Placement { origin: Origin::Current, head: [0.0; 2], work_offset: [0.0; 2], unknown_position: true },
            )
        };
        assert!(place("G90\nM4 S500\nG0 X-50 Y-50\nG1 X50 F500").is_ok());
        assert!(place("G90\nM4 S500\nG0 X-500 Y-50\nG1 X500 F500").unwrap_err().contains("bredt"));
    }
}
