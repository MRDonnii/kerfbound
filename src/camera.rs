//! Kameraet. Ét ffmpeg henter billederne, og alle seere får dem herfra. Når den sidste går, lukkes det.

use axum::body::Bytes;
use futures_util::Stream;
use std::io;
use std::process::Stdio;
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::sync::watch;

use crate::laser::lock;

const BOUNDARY: &str = "kerfbound";
const FIRST_IMAGE: Duration = Duration::from_secs(10);
const NEXT_IMAGE: Duration = Duration::from_secs(12);
/// Efter et enkeltbillede holdes kameraet varmt lidt, så næste billede kommer straks.
const LINGER: Duration = Duration::from_secs(5);
const MAX_IMAGE: usize = 8 * 1024 * 1024;

pub enum Trouble {
    NoProgram,
    NoImage,
}

/// En fælles strøm. Så længe nogen holder den, kører ffmpeg.
pub struct Feed {
    url: String,
    images: watch::Receiver<Bytes>,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for Feed {
    fn drop(&mut self) {
        self.task.abort();
    }
}

#[derive(Default)]
pub struct Camera {
    feed: Mutex<Weak<Feed>>,
}

impl Camera {
    fn join(&self, url: &str) -> Result<Arc<Feed>, Trouble> {
        let mut current = lock(&self.feed);
        if let Some(feed) = current.upgrade()
            && feed.url == url
            && !feed.task.is_finished()
        {
            return Ok(feed);
        }
        let mut command = tokio::process::Command::new("ffmpeg");
        command
            .args(["-nostdin", "-loglevel", "error", "-rtsp_transport", "tcp", "-timeout", "5000000", "-i"])
            .arg(url)
            .args(["-map", "0:v:0", "-an", "-vf", "fps=5,scale=640:-2", "-f", "mpjpeg", "-boundary_tag", BOUNDARY, "pipe:1"])
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        // Billedet må aldrig tage regnekraft fra laseren.
        unsafe {
            command.pre_exec(|| {
                libc::nice(10);
                Ok(())
            });
        }
        let mut child = command.spawn().map_err(|_| Trouble::NoProgram)?;
        let stdout = child.stdout.take().ok_or(Trouble::NoProgram)?;
        let (sender, images) = watch::channel(Bytes::new());
        let task = tokio::spawn(async move {
            let _child = child;
            let mut reader = BufReader::with_capacity(65536, stdout);
            while let Ok(Ok(image)) = tokio::time::timeout(NEXT_IMAGE, next_image(&mut reader)).await {
                if sender.send(image).is_err() {
                    break;
                }
            }
        });
        let feed = Arc::new(Feed { url: url.to_owned(), images, task });
        *current = Arc::downgrade(&feed);
        Ok(feed)
    }

    pub async fn still(&self, url: &str) -> Result<Bytes, Trouble> {
        let feed = self.join(url)?;
        let mut images = feed.images.clone();
        let image = next(&mut images, FIRST_IMAGE).await.ok_or(Trouble::NoImage)?;
        tokio::spawn(async move {
            tokio::time::sleep(LINGER).await;
            drop(feed);
        });
        Ok(image)
    }

    pub async fn live(&self, url: &str) -> Result<impl Stream<Item = io::Result<Bytes>> + use<>, Trouble> {
        let feed = self.join(url)?;
        let mut images = feed.images.clone();
        let first = next(&mut images, FIRST_IMAGE).await.ok_or(Trouble::NoImage)?;
        Ok(futures_util::stream::unfold((feed, images, Some(first)), |(feed, mut images, first)| async move {
            let image = match first {
                Some(image) => image,
                None => next(&mut images, NEXT_IMAGE).await?,
            };
            let mut part = format!("--{BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: {}\r\n\r\n", image.len()).into_bytes();
            part.extend_from_slice(&image);
            part.extend_from_slice(b"\r\n");
            Some((Ok(Bytes::from(part)), (feed, images, None)))
        }))
    }
}

pub fn content_type() -> String {
    format!("multipart/x-mixed-replace; boundary={BOUNDARY}")
}

/// Næste billede. En langsom seer springer billeder over i stedet for at komme bagud.
async fn next(images: &mut watch::Receiver<Bytes>, patience: Duration) -> Option<Bytes> {
    tokio::time::timeout(patience, images.changed()).await.ok()?.ok()?;
    Some(images.borrow_and_update().clone())
}

async fn next_image(reader: &mut (impl AsyncBufReadExt + Unpin)) -> io::Result<Bytes> {
    let mut length = None;
    let mut line = String::new();
    loop {
        line.clear();
        if reader.read_line(&mut line).await? == 0 {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        let text = line.trim();
        if let Some((name, value)) = text.split_once(':')
            && name.eq_ignore_ascii_case("content-length")
        {
            length = value.trim().parse::<usize>().ok();
        }
        if text.is_empty() && let Some(length) = length {
            if length > MAX_IMAGE {
                return Err(io::ErrorKind::InvalidData.into());
            }
            let mut image = vec![0; length];
            reader.read_exact(&mut image).await?;
            return Ok(image.into());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn images_are_cut_out_of_the_stream() {
        let source = b"--kerfbound\r\nContent-type: image/jpeg\r\nContent-length: 3\r\n\r\na\nb\r\n--kerfbound\r\nContent-type: image/jpeg\r\nContent-length: 2\r\n\r\ncd\r\n";
        let mut reader = BufReader::new(&source[..]);
        assert_eq!(&next_image(&mut reader).await.unwrap()[..], b"a\nb");
        assert_eq!(&next_image(&mut reader).await.unwrap()[..], b"cd");
        assert!(next_image(&mut reader).await.is_err());
    }
}
