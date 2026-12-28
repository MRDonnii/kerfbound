//! Den ene USB-forbindelse til laseren. Kun arbejdstråden i `laser.rs` ejer den, og hver eneste
//! ventetid går gennem `wait`, som vågner med det samme, når nogen trykker stop.

use crate::laser::{Position, Shared};
use std::fs::{File, OpenOptions};
use std::io::{self, Read, Write};
use std::mem::MaybeUninit;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::os::unix::fs::OpenOptionsExt;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

/// Så længe må en rigtig laser tie, før forbindelsen regnes for tabt.
pub const SILENCE: Duration = Duration::from_secs(5);

/// Grunde til, at noget ikke lykkedes. Teksterne kan vises direkte.
#[derive(Clone, Debug, PartialEq)]
pub enum Fault {
    /// Nogen har trykket stop.
    Stopped,
    /// Det kan ikke lade sig gøre lige nu, men laseren har det godt.
    Refused(String),
    /// Laseren afviste en linje (`error:N`).
    Rejected(u16),
    Alarm(u16),
    /// Laserens styring startede forfra midt i det hele.
    Restarted,
    /// Forbindelsen er væk.
    Lost(String),
}

impl Fault {
    pub fn silent() -> Self {
        Self::Lost("Laseren svarer ikke. Tjek, at den er tændt, og at USB-kablet sidder fast. Hjælper det ikke, så sluk og tænd den.".into())
    }

    pub fn unplugged() -> Self {
        Self::Lost("Der er ingen forbindelse til laseren. Tjek USB-kablet, og at laseren er tændt.".into())
    }
}

impl std::fmt::Display for Fault {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Stopped => f.write_str("Stoppet."),
            Self::Refused(text) | Self::Lost(text) => f.write_str(text),
            Self::Rejected(code) => write!(f, "{} (Laserens kode: error:{code})", rejection(*code)),
            Self::Alarm(code) => write!(f, "{} (Laserens kode: ALARM:{code})", alarm(*code)),
            Self::Restarted => f.write_str("Laserens styring startede forfra. Det sker typisk ved strømudfald eller støj på USB-kablet. Kør hjem, før du starter igen."),
        }
    }
}

fn rejection(code: u16) -> &'static str {
    match code {
        1 | 2 | 23..=37 => "Laseren forstod ikke en linje, og der blev stoppet. Er det en kommando fra konsollen, så tjek stavningen. Ellers prøv igen, og skift USB-kabel, hvis det gentager sig.",
        3 => "Laseren kender ikke den $-kommando. Tjek stavningen.",
        4 => "Værdien må ikke være negativ.",
        5 => "Laseren kan ikke køre hjem, fordi dens endestop er slået fra ($22=0).",
        7 => "Laserens hukommelse kunne ikke læses, og dens opsætning er sat tilbage til fabrikkens. Læs opsætningen, og tjek den.",
        8 => "Det kan kun lade sig gøre, når laseren står stille. Vent, til den er færdig.",
        9 => "Laseren er låst. Tryk »Lås op«, og kør hjem, før du fortsætter.",
        10 => "Grænserne for bordet kræver, at endestop er slået til ($22=1).",
        11 | 14 => "Linjen er for lang til laseren.",
        12 => "Værdien er højere, end laseren kan klare.",
        13 => "Lågen er åben. Luk den, og prøv igen.",
        15 => "Flytningen går ud over bordet.",
        16 => "Flytningen er skrevet forkert.",
        17 => "Lasertilstand kan ikke slås til på denne styring.",
        20 => "Laseren kender ikke en af kommandoerne på linjen.",
        21 => "Der står to kommandoer på linjen, som ikke kan bruges sammen.",
        22 => "Der mangler en hastighed (F) på linjen.",
        _ => "Laseren afviste en linje, og der blev stoppet. Prøv igen.",
    }
}

fn alarm(code: u16) -> &'static str {
    match code {
        1 => "Hovedet ramte et endestop, og laseren er slukket. Tjek, at intet sidder i vejen, tryk »Lås op«, og kør hjem.",
        2 => "Bevægelsen ville gå ud over bordet, så laseren stoppede. Flyt tegningen ind på bordet, tryk »Lås op«, og kør hjem.",
        3 => "Laseren blev stoppet, mens den kørte, og kender ikke længere sin position. Tryk »Lås op«, og kør hjem.",
        4 | 5 => "Målingen med føleren mislykkedes. Tryk »Lås op«, og kør hjem.",
        6 => "Hjemkørslen blev afbrudt. Kør hjem igen.",
        7 => "Hjemkørslen blev afbrudt, fordi lågen blev åbnet. Luk den, og kør hjem igen.",
        8 => "Hovedet kunne ikke komme fri af endestoppet. Tjek, at det kan bevæge sig frit, og kør hjem igen.",
        9 => "Hovedet fandt ikke endestoppet. Tjek, at det kan køre frit hele vejen, og at endestoppets ledning sidder fast. Kør så hjem igen.",
        _ => "Laseren gik i alarm og er slukket. Tryk »Lås op«, og kør hjem.",
    }
}

#[derive(Debug, PartialEq)]
pub enum Event {
    Ok,
    Error(u16),
    Alarm(u16),
    Greeting,
    Report(Position),
    Text(String),
}

pub struct Port {
    file: File,
    original: libc::termios,
    buffer: Vec<u8>,
    shared: Arc<Shared>,
    /// Slået fra, mens selve stoppet udføres.
    pub interruptible: bool,
    /// Kun mens et job kører, må pause og fortsæt sendes. I hvile ville `!` låse laseren.
    pub pausable: bool,
    /// Statusspørgsmål uden svar endnu.
    asked: u32,
}

impl Port {
    pub fn open(path: &Path, shared: Arc<Shared>) -> io::Result<Self> {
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
            shared,
            interruptible: true,
            pausable: false,
            asked: 0,
        };
        let mut mode = original;
        unsafe { libc::cfmakeraw(&mut mode) };
        mode.c_iflag &= !(libc::IXON | libc::IXOFF | libc::IXANY);
        mode.c_cflag &= !(libc::CRTSCTS | libc::HUPCL);
        mode.c_cflag |= libc::CLOCAL | libc::CREAD;
        check(unsafe { libc::cfsetispeed(&mut mode, libc::B115200) })?;
        check(unsafe { libc::cfsetospeed(&mut mode, libc::B115200) })?;
        check(unsafe { libc::tcsetattr(fd, libc::TCSANOW, &mode) })?;
        check(unsafe { libc::tcflush(fd, libc::TCIOFLUSH) })?;
        Ok(port)
    }

    /// Venter til der er noget at læse. Falsk, når tiden er gået.
    fn wait(&mut self, deadline: Instant, events: libc::c_short) -> Result<bool, Fault> {
        loop {
            self.obey()?;
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Ok(false);
            }
            let mut polls = [
                libc::pollfd { fd: self.file.as_raw_fd(), events, revents: 0 },
                libc::pollfd { fd: self.shared.wake.as_raw_fd(), events: libc::POLLIN, revents: 0 },
            ];
            let timeout = remaining.as_micros().div_ceil(1000).min(60_000) as libc::c_int;
            let ready = unsafe { libc::poll(polls.as_mut_ptr(), 2, timeout) };
            if ready < 0 && io::Error::last_os_error().kind() != io::ErrorKind::Interrupted {
                return Err(Fault::unplugged());
            }
            if ready > 0 && polls[1].revents != 0 {
                self.shared.wake.clear();
                // Nye opgaver skal også ses, når laseren er ledig.
                if !self.pausable && self.interruptible && self.shared.has_waiting() {
                    self.obey()?;
                    return Ok(false);
                }
                continue;
            }
            if ready > 0 {
                if polls[0].revents & (libc::POLLERR | libc::POLLHUP | libc::POLLNVAL) != 0 {
                    return Err(Fault::unplugged());
                }
                if polls[0].revents & events != 0 {
                    return Ok(true);
                }
            }
        }
    }

    fn obey(&mut self) -> Result<(), Fault> {
        if self.interruptible && self.shared.stop_wanted() {
            return Err(Fault::Stopped);
        }
        let byte = match self.shared.hold.swap(0, Ordering::AcqRel) {
            1 if self.pausable => b'!',
            2 => b'~',
            _ => return Ok(()),
        };
        match self.file.write(&[byte]) {
            Ok(_) => Ok(()),
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => Ok(()),
            Err(_) => Err(Fault::unplugged()),
        }
    }

    pub fn write(&mut self, mut bytes: &[u8]) -> Result<(), Fault> {
        let deadline = Instant::now() + SILENCE;
        while !bytes.is_empty() {
            match self.file.write(bytes) {
                Ok(0) => return Err(Fault::unplugged()),
                Ok(count) => bytes = &bytes[count..],
                Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                    if !self.wait(deadline, libc::POLLOUT)? && Instant::now() >= deadline {
                        return Err(Fault::silent());
                    }
                }
                Err(_) => return Err(Fault::unplugged()),
            }
        }
        Ok(())
    }

    /// Smider alt, der venter begge veje, og sender stop og nulstilling som det allerførste.
    pub fn reset(&mut self) -> Result<(), Fault> {
        self.interruptible = false;
        unsafe { libc::tcflush(self.file.as_raw_fd(), libc::TCIOFLUSH) };
        self.buffer.clear();
        self.asked = 0;
        self.write(b"!\x18")
    }

    pub fn ask(&mut self) -> Result<(), Fault> {
        self.asked += 1;
        self.write(b"?")
    }

    /// Næste besked fra laseren uden at dømme den. `None`, når tiden er gået, eller der er nyt at lave.
    pub fn event(&mut self, deadline: Instant) -> Result<Option<Event>, Fault> {
        loop {
            // Stop skal virke, også når laseren sender uafbrudt.
            self.obey()?;
            if let Some(end) = self.buffer.iter().position(|byte| *byte == b'\n') {
                let bytes: Vec<_> = self.buffer.drain(..=end).collect();
                let line = String::from_utf8_lossy(&bytes);
                let line = line.trim();
                if line.is_empty() {
                    continue;
                }
                return Ok(Some(self.interpret(line)));
            }
            if !self.wait(deadline, libc::POLLIN)? {
                return Ok(None);
            }
            let mut bytes = [0; 1024];
            match self.file.read(&mut bytes) {
                Ok(0) => return Err(Fault::unplugged()),
                Ok(count) => self.buffer.extend_from_slice(&bytes[..count]),
                Err(e) if matches!(e.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted) => {}
                Err(_) => return Err(Fault::unplugged()),
            }
            if self.buffer.len() > 32768 {
                self.buffer.clear();
                return Err(Fault::silent());
            }
        }
    }

    fn interpret(&mut self, line: &str) -> Event {
        let number = |text: &str| text.trim().parse().unwrap_or(0);
        if line == "ok" {
            return Event::Ok;
        }
        if let Some(code) = line.strip_prefix("error:") {
            return Event::Error(number(code));
        }
        if let Some(code) = line.strip_prefix("ALARM:") {
            self.shared.lose_position();
            return Event::Alarm(number(code));
        }
        if line.starts_with("Grbl ") {
            return Event::Greeting;
        }
        if let Some(report) = Report::parse(line) {
            self.asked = self.asked.saturating_sub(1);
            return match self.shared.observe(report) {
                Some(position) => Event::Report(position),
                None => Event::Text(line.to_owned()),
            };
        }
        Event::Text(line.to_owned())
    }

    /// Næste besked under almindeligt arbejde, hvor alarm og genstart altid er en fejl.
    pub fn expect(&mut self, deadline: Instant) -> Result<Option<Event>, Fault> {
        match self.event(deadline)? {
            Some(Event::Alarm(code)) => Err(Fault::Alarm(code)),
            Some(Event::Greeting) => {
                self.shared.restarted();
                Err(Fault::Restarted)
            }
            other => Ok(other),
        }
    }

    pub fn status(&mut self) -> Result<Position, Fault> {
        let deadline = Instant::now() + SILENCE;
        let mut ask = Instant::now();
        while Instant::now() < deadline {
            if Instant::now() >= ask {
                // Laseren slår to hurtige spørgsmål sammen til ét svar, så der begyndes forfra med at tælle.
                self.asked = 0;
                self.ask()?;
                ask = Instant::now() + Duration::from_millis(150);
            }
            match self.expect(ask)? {
                Some(Event::Report(position)) if self.asked == 0 => return Ok(position),
                Some(Event::Text(line)) if line.starts_with('<') => {
                    // Laseren melder kun sin arbejdsposition ($10=0), og nulpunktet er endnu ukendt.
                    self.read_offset()?;
                    ask = Instant::now();
                }
                _ => {}
            }
        }
        Err(Fault::silent())
    }

    /// Sender en linje og venter på `ok`. Så længe laseren svarer på `?`, må det tage den tid, det tager.
    pub fn query(&mut self, command: &str) -> Result<Vec<String>, Fault> {
        self.query_within(command, SILENCE)
    }

    pub fn query_within(&mut self, command: &str, silence: Duration) -> Result<Vec<String>, Fault> {
        self.write(format!("{command}\n").as_bytes())?;
        let mut lines = Vec::new();
        let mut heard = Instant::now();
        let mut busy = heard;
        // Under en pause (G4) melder laseren sig ledig, selv om den venter.
        let patience = Duration::from_secs(if command.to_ascii_uppercase().contains("G4") { 70 } else { 5 });
        let mut ask = heard + Duration::from_millis(500);
        loop {
            match self.expect(ask)? {
                Some(Event::Ok) => return Ok(lines),
                Some(Event::Error(code)) => return Err(Fault::Rejected(code)),
                Some(Event::Text(line)) => {
                    heard = Instant::now();
                    if !line.starts_with('<') && lines.len() < 256 {
                        lines.push(line);
                    }
                }
                Some(event) => {
                    heard = Instant::now();
                    if !matches!(&event, Event::Report(p) if matches!(p.state.as_str(), "Idle" | "Alarm")) {
                        busy = heard;
                    } else if busy.elapsed() >= patience.max(silence) {
                        return Err(Fault::Refused("Laseren kvitterede ikke for kommandoen. Prøv igen.".into()));
                    }
                }
                None if heard.elapsed() >= silence => return Err(Fault::silent()),
                None => {
                    if Instant::now() >= ask {
                        self.ask()?;
                        ask = Instant::now() + Duration::from_millis(500);
                    }
                }
            }
        }
    }

    /// Regner det aktive nulpunkt ud fra laserens egne tal (G54-G59 plus G92).
    pub fn read_offset(&mut self) -> Result<(), Fault> {
        let modal = self.query("$G")?;
        let offsets = self.query("$#")?;
        if let Some(offset) = work_offset(&modal, &offsets) {
            self.shared.set_offset(Some(offset));
        }
        Ok(())
    }

    pub fn forget_offset(&self) {
        self.shared.set_offset(None);
    }

    /// Laserens egen tilstand skal sige M5.
    pub fn is_off(&mut self) -> Result<bool, Fault> {
        Ok(self
            .query("$G")?
            .iter()
            .any(|line| line.starts_with("[GC:") && line.trim_end_matches(']').split_whitespace().any(|w| w == "M5")))
    }
}

impl Drop for Port {
    fn drop(&mut self) {
        let fd = self.file.as_raw_fd();
        unsafe {
            // Ellers kan close() vente i op til 30 sekunder på en laser, der ikke tager imod.
            libc::tcflush(fd, libc::TCIOFLUSH);
            libc::tcsetattr(fd, libc::TCSANOW, &self.original);
            libc::ioctl(fd, libc::TIOCNXCL);
        }
    }
}

fn work_offset(modal: &[String], offsets: &[String]) -> Option<[f64; 3]> {
    let system = modal.iter().find_map(|line| {
        line.strip_prefix("[GC:")?.split_whitespace().find(|w| matches!(*w, "G54" | "G55" | "G56" | "G57" | "G58" | "G59"))
    })?;
    let values = |name: &str| {
        offsets
            .iter()
            .find_map(|line| triple(line.strip_prefix('[')?.strip_prefix(name)?.strip_prefix(':')?.strip_suffix(']')?))
    };
    let (base, extra) = (values(system)?, values("G92").unwrap_or_default());
    Some([0, 1, 2].map(|i| base[i] + extra[i]))
}

fn triple(text: &str) -> Option<[f64; 3]> {
    let values: Vec<f64> = text.split(',').map(str::parse).collect::<Result<_, _>>().ok()?;
    match values[..] {
        [x, y, z, ..] if values.iter().all(|v| v.is_finite()) => Some([x, y, z]),
        _ => None,
    }
}

/// En statuslinje, som laseren skrev den.
#[derive(Clone, Debug, PartialEq)]
pub struct Report {
    pub state: String,
    pub machine: Option<[f64; 3]>,
    pub work: Option<[f64; 3]>,
    pub offset: Option<[f64; 3]>,
    pub power: f64,
    pub raw: String,
}

impl Report {
    pub fn parse(line: &str) -> Option<Self> {
        let mut fields = line.strip_prefix('<')?.strip_suffix('>')?.split('|');
        let mut report = Self {
            state: fields.next()?.split(':').next()?.to_owned(),
            machine: None,
            work: None,
            offset: None,
            power: 0.0,
            raw: line.to_owned(),
        };
        for field in fields {
            match field.split_once(':') {
                Some(("MPos", v)) => report.machine = Some(triple(v)?),
                Some(("WPos", v)) => report.work = Some(triple(v)?),
                Some(("WCO", v)) => report.offset = Some(triple(v)?),
                Some(("FS", v)) => report.power = v.split(',').nth(1)?.parse().ok().filter(|v: &f64| v.is_finite())?,
                _ => {}
            }
        }
        (report.machine.is_some() || report.work.is_some()).then_some(report)
    }
}

/// Vækker arbejdstråden, uanset hvad den venter på.
pub struct Wake(OwnedFd);

impl Wake {
    pub fn new() -> io::Result<Self> {
        let fd = unsafe { libc::eventfd(0, libc::EFD_NONBLOCK | libc::EFD_CLOEXEC) };
        check(fd)?;
        Ok(Self(unsafe { OwnedFd::from_raw_fd(fd) }))
    }

    pub fn ring(&self) {
        let one = 1u64;
        unsafe { libc::write(self.0.as_raw_fd(), (&raw const one).cast(), 8) };
    }

    pub fn clear(&self) {
        let mut count = 0u64;
        unsafe { libc::read(self.0.as_raw_fd(), (&raw mut count).cast(), 8) };
    }

    pub fn sleep(&self, time: Duration) {
        let mut poll = libc::pollfd { fd: self.0.as_raw_fd(), events: libc::POLLIN, revents: 0 };
        if unsafe { libc::poll(&mut poll, 1, time.as_millis().min(60_000) as libc::c_int) } > 0 {
            self.clear();
        }
    }
}

impl AsRawFd for Wake {
    fn as_raw_fd(&self) -> libc::c_int {
        self.0.as_raw_fd()
    }
}

fn check(result: libc::c_int) -> io::Result<()> {
    if result < 0 { Err(io::Error::last_os_error()) } else { Ok(()) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_with_machine_or_work_position() {
        let report = Report::parse("<Idle|MPos:3.000,4.125,0.000|FS:0,0|Pn:Z0>").unwrap();
        assert_eq!(report.machine, Some([3.0, 4.125, 0.0]));
        assert_eq!(report.power, 0.0);
        let report = Report::parse("<Hold:0|WPos:1.000,2.000,0.000|FS:300,120|WCO:10.000,20.000,0.000>").unwrap();
        assert_eq!((report.state.as_str(), report.power), ("Hold", 120.0));
        assert_eq!(report.offset, Some([10.0, 20.0, 0.0]));
        assert!(Report::parse("<Idle|MPos:3,4,0|F:0>").is_some());
        assert!(Report::parse("<Idle|FS:0,0>").is_none());
        assert!(Report::parse("<Idle|MPos:x,4,0|FS:0,0>").is_none());
    }

    #[test]
    fn offset_adds_the_active_system_and_g92() {
        let modal = vec!["[GC:G0 G55 G17 G21 G90 G94 M5 M9 T0 F0 S0]".to_owned()];
        let offsets = ["[G54:1.000,1.000,0.000]", "[G55:10.000,20.000,0.000]", "[G92:0.500,-1.000,0.000]"]
            .map(str::to_owned);
        assert_eq!(work_offset(&modal, &offsets), Some([10.5, 19.0, 0.0]));
        assert_eq!(work_offset(&[], &offsets), None);
    }

    #[test]
    fn every_known_code_is_plain_danish() {
        for code in 0..=38 {
            assert!(!rejection(code).is_empty() && !alarm(code).is_empty());
        }
        assert!(Fault::Alarm(1).to_string().contains("endestop"));
    }
}
