//! Datafiler på SD-kortet: atomisk skrivning, `.bak` af seneste gode udgave og
//! gendannelse, så et strømsvigt hverken stopper serveren eller sletter noget.

use serde::{Serialize, de::DeserializeOwned, de::IgnoredAny};
use std::{
    fs,
    io::{self, Write},
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    sync::{
        Mutex, MutexGuard, PoisonError,
        atomic::{AtomicU64, Ordering},
    },
    time::{SystemTime, UNIX_EPOCH},
};

pub struct Store {
    root: PathBuf,
    lock: Mutex<()>,
    warnings: Mutex<Vec<String>>,
}

pub fn unix_seconds() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

pub fn unix_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn sibling(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(suffix);
    path.with_file_name(name)
}

fn temporary(path: &Path) -> PathBuf {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let number = COUNTER.fetch_add(1, Ordering::Relaxed);
    sibling(path, &format!(".{}-{number}.tmp", std::process::id()))
}

/// Skriver filen, så der altid ligger enten den gamle eller den nye udgave.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let next = temporary(path);
    let written = (|| {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&next)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        fs::rename(&next, path)
    })();
    if written.is_err() {
        let _ = fs::remove_file(&next);
        return written;
    }
    // Selve omdøbningen skal også ned på kortet; ikke alle filsystemer kan det.
    if let Some(dir) = path.parent()
        && let Ok(dir) = fs::File::open(dir)
    {
        let _ = dir.sync_all();
    }
    Ok(())
}

impl Store {
    /// Rydder op efter afbrudte skrivninger.
    pub fn new(root: PathBuf) -> Self {
        for dir in [root.clone(), root.join("projects"), root.join("uploads")] {
            for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
                if entry.path().extension().is_some_and(|ext| ext == "tmp") {
                    let _ = fs::remove_file(entry.path());
                }
            }
        }
        Self {
            root,
            lock: Mutex::new(()),
            warnings: Mutex::new(Vec::new()),
        }
    }

    pub fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }

    /// Holdes over læs-ret-skriv, så samtidige ændringer ikke overskriver hinanden.
    pub fn lock(&self) -> MutexGuard<'_, ()> {
        self.lock.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn warn(&self, message: String) {
        eprintln!("{message}");
        let mut warnings = self
            .warnings
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if !warnings.contains(&message) {
            warnings.push(message);
        }
    }

    pub fn warnings(&self) -> Vec<String> {
        self.warnings
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    /// Flytter en ulæselig fil til side under navnet `.skadet-<tid>`.
    pub fn set_aside(&self, path: &Path) -> Option<String> {
        let aside = sibling(path, &format!(".skadet-{}", unix_millis()));
        fs::rename(path, &aside).ok()?;
        aside.file_name().map(|name| name.to_string_lossy().into_owned())
    }

    /// `None`, når filen ikke findes, eller hverken den eller `.bak` kan læses.
    /// `what` er det navn, brugeren får at se i advarslen.
    pub fn load<T: DeserializeOwned>(&self, name: &str, what: &str) -> Option<T> {
        let _guard = self.lock();
        self.load_locked(name, what)
    }

    /// Som `load`, når kalderen allerede holder `lock()`.
    pub fn load_locked<T: DeserializeOwned>(&self, name: &str, what: &str) -> Option<T> {
        let path = self.path(name);
        match fs::read(&path) {
            Ok(bytes) => {
                if let Ok(value) = serde_json::from_slice(&bytes) {
                    return Some(value);
                }
            }
            Err(failure) if failure.kind() == io::ErrorKind::NotFound => return None,
            Err(failure) => eprintln!("{}: {failure}", path.display()),
        }
        let kept = self
            .set_aside(&path)
            .map(|file| format!(" Den beskadigede fil er gemt som {file}."))
            .unwrap_or_default();
        let backup = fs::read(sibling(&path, ".bak")).ok().and_then(|bytes| {
            let value = serde_json::from_slice(&bytes).ok()?;
            Some((value, bytes))
        });
        match backup {
            Some((value, bytes)) => {
                if let Err(failure) = write_atomic(&path, &bytes) {
                    eprintln!("{}: {failure}", path.display());
                }
                self.warn(format!(
                    "{what} var beskadiget og er hentet fra den seneste gode udgave. Kontrollér, at de nyeste ændringer er med.{kept}"
                ));
                Some(value)
            }
            None => {
                self.warn(format!(
                    "{what} var beskadiget og kunne ikke gendannes. Der startes forfra.{kept}"
                ));
                None
            }
        }
    }

    pub fn save<T: Serialize + ?Sized>(&self, name: &str, value: &T) -> io::Result<()> {
        let _guard = self.lock();
        self.save_locked(name, value)
    }

    /// Som `save`, når kalderen allerede holder `lock()`.
    pub fn save_locked<T: Serialize + ?Sized>(&self, name: &str, value: &T) -> io::Result<()> {
        let path = self.path(name);
        if let Some(dir) = path.parent() {
            fs::create_dir_all(dir)?;
        }
        let bytes = serde_json::to_vec(value).map_err(io::Error::other)?;
        keep_backup(&path);
        write_atomic(&path, &bytes)
    }

    /// Sletter filen og dens sikkerhedskopi.
    pub fn remove(&self, name: &str) -> io::Result<()> {
        let _guard = self.lock();
        let path = self.path(name);
        let _ = fs::remove_file(sibling(&path, ".bak"));
        match fs::remove_file(path) {
            Err(failure) if failure.kind() != io::ErrorKind::NotFound => Err(failure),
            _ => Ok(()),
        }
    }
}

/// Et hårdt link koster ingen ekstra skrivning på SD-kortet.
fn keep_backup(path: &Path) {
    let Ok(bytes) = fs::read(path) else {
        return;
    };
    if serde_json::from_slice::<IgnoredAny>(&bytes).is_err() {
        return;
    }
    let next = temporary(path);
    let linked = fs::hard_link(path, &next)
        .or_else(|_| write_atomic(&next, &bytes))
        .and_then(|()| fs::rename(&next, sibling(path, ".bak")));
    if let Err(failure) = linked {
        let _ = fs::remove_file(next);
        eprintln!("Sikkerhedskopi af {}: {failure}", path.display());
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    pub struct Folder(pub PathBuf);

    impl Folder {
        pub fn new(name: &str) -> Self {
            let path = std::env::temp_dir().join(format!(
                "kerfbound-{name}-{}-{}",
                std::process::id(),
                unix_millis()
            ));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn damaged_files_are_set_aside_and_restored_from_backup() {
        let folder = Folder::new("store");
        let store = Store::new(folder.0.clone());
        store.save("list.json", &vec![1]).unwrap();
        store.save("list.json", &vec![1, 2]).unwrap();
        for damage in ["", "[1,", "\0\0\0\0", "{\"forkert\":true}"] {
            fs::write(folder.0.join("list.json"), damage).unwrap();
            assert_eq!(store.load::<Vec<u8>>("list.json", "Listen"), Some(vec![1]));
        }
        assert!(store.warnings()[0].starts_with("Listen var beskadiget og er hentet"));
        let aside = fs::read_dir(&folder.0)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().contains(".skadet-"))
            .count();
        assert!(aside >= 1);
    }

    #[test]
    fn damaged_file_without_backup_starts_over_and_is_kept() {
        let folder = Folder::new("store-ny");
        fs::write(folder.0.join("list.json"), "halv[").unwrap();
        fs::write(folder.0.join("rest.1-1.tmp"), "x").unwrap();
        let store = Store::new(folder.0.clone());
        assert!(!folder.0.join("rest.1-1.tmp").exists());
        assert_eq!(store.load::<Vec<u8>>("list.json", "Listen"), None);
        assert!(store.warnings()[0].contains("kunne ikke gendannes"));
        assert!(!folder.0.join("list.json").exists());
        store.save("list.json", &vec![3]).unwrap();
        assert_eq!(store.load::<Vec<u8>>("list.json", "Listen"), Some(vec![3]));
    }
}
