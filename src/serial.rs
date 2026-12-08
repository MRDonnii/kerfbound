use crate::plan::Command;
use std::{
    fs::{File, OpenOptions},
    io::{self, Write},
    mem::MaybeUninit,
    os::{fd::AsRawFd, unix::fs::OpenOptionsExt},
    path::Path,
    thread,
    time::{Duration, Instant},
};

pub struct Port {
    file: File,
    original: libc::termios,
    original_dtr: bool,
}

impl Port {
    pub fn open(path: &Path) -> io::Result<Self> {
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .custom_flags(libc::O_NOCTTY | libc::O_NONBLOCK)
            .open(path)?;
        let fd = file.as_raw_fd();
        let mut original = MaybeUninit::uninit();
        check(unsafe { libc::tcgetattr(fd, original.as_mut_ptr()) })?;
        let original = unsafe { original.assume_init() };
        let lines = modem_lines(fd)?;
        check(unsafe { libc::ioctl(fd, libc::TIOCEXCL) })?;
        let port = Self {
            file,
            original,
            original_dtr: lines & libc::TIOCM_DTR != 0,
        };
        let mut mode = original;
        unsafe { libc::cfmakeraw(&mut mode) };
        mode.c_iflag &= !(libc::IXON | libc::IXOFF | libc::IXANY);
        mode.c_cflag &= !(libc::CSIZE | libc::PARENB | libc::CSTOPB | libc::HUPCL);
        mode.c_cflag |= libc::CS8 | libc::CLOCAL | libc::CREAD | libc::CRTSCTS;
        check(unsafe { libc::cfsetispeed(&mut mode, libc::B9600) })?;
        check(unsafe { libc::cfsetospeed(&mut mode, libc::B9600) })?;
        check(unsafe { libc::tcsetattr(fd, libc::TCSANOW, &mode) })?;
        set_dtr(fd, false)?;
        Ok(port)
    }

    pub fn send(&mut self, command: &Command, cancelled: &impl Fn() -> bool) -> io::Result<()> {
        self.write(&command.bytes, cancelled)?;
        let seconds = command.distance / 30.0 + command.bytes.len() as f64 / 960.0 + 0.015;
        let until = Instant::now() + Duration::from_secs_f64(seconds);
        loop {
            let remaining = until.saturating_duration_since(Instant::now());
            if cancelled() {
                return Err(stopped());
            }
            if remaining.is_zero() {
                return Ok(());
            }
            thread::sleep(remaining.min(Duration::from_millis(40)));
        }
    }

    pub fn lift(&mut self) {
        let _ = self.write("PU;", &|| false);
        thread::sleep(Duration::from_millis(35));
    }

    fn write(&mut self, bytes: &str, cancelled: &impl Fn() -> bool) -> io::Result<()> {
        let fd = self.file.as_raw_fd();
        let limit = Instant::now() + Duration::from_secs(3);
        let mut remaining = bytes.as_bytes();
        while !remaining.is_empty() {
            if cancelled() {
                return Err(stopped());
            }
            if Instant::now() >= limit {
                return Err(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "CTS blev ikke klar, eller USB-porten kunne ikke sende.",
                ));
            }
            let lines = modem_lines(fd)?;
            if lines & libc::TIOCM_CTS == 0 {
                thread::sleep(Duration::from_millis(30));
                continue;
            }
            let mut poll = libc::pollfd {
                fd,
                events: libc::POLLOUT,
                revents: 0,
            };
            let ready = unsafe { libc::poll(&mut poll, 1, 50) };
            if ready < 0 {
                return Err(io::Error::last_os_error());
            }
            if poll.revents & (libc::POLLHUP | libc::POLLERR | libc::POLLNVAL) != 0 {
                return Err(io::Error::new(
                    io::ErrorKind::BrokenPipe,
                    "USB-forbindelsen blev afbrudt.",
                ));
            }
            if ready == 0 {
                continue;
            }
            match self.file.write(remaining) {
                Ok(0) => return Err(io::ErrorKind::WriteZero.into()),
                Ok(written) => remaining = &remaining[written..],
                Err(error)
                    if matches!(
                        error.kind(),
                        io::ErrorKind::Interrupted | io::ErrorKind::WouldBlock
                    ) => {}
                Err(error) => return Err(error),
            }
        }
        Ok(())
    }
}

impl Drop for Port {
    fn drop(&mut self) {
        let fd = self.file.as_raw_fd();
        unsafe {
            libc::tcsetattr(fd, libc::TCSANOW, &self.original);
            libc::ioctl(fd, libc::TIOCNXCL);
        }
        let _ = set_dtr(fd, self.original_dtr);
    }
}

fn stopped() -> io::Error {
    io::Error::new(io::ErrorKind::Interrupted, "Afsendelsen blev stoppet.")
}

fn check(status: libc::c_int) -> io::Result<()> {
    if status < 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

fn modem_lines(fd: libc::c_int) -> io::Result<libc::c_int> {
    let mut flags = 0;
    check(unsafe { libc::ioctl(fd, libc::TIOCMGET, &mut flags) })?;
    Ok(flags)
}

fn set_dtr(fd: libc::c_int, enabled: bool) -> io::Result<()> {
    let line = libc::TIOCM_DTR;
    let operation = if enabled {
        libc::TIOCMBIS
    } else {
        libc::TIOCMBIC
    };
    check(unsafe { libc::ioctl(fd, operation, &line) })
}
