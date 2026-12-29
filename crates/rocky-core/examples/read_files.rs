//! What reading each file on its own costs the vault, to find one that hangs or
//! ends the app: `cargo run --release -p rocky-core --example read_files`, with
//! folders as arguments, or the paths of files on its input.
//!
//! Each is read as it is when a vault with it opens, and searched. Printed are
//! those that make Rocky panic, take over a tenth of a second or a microsecond
//! a byte, or need over 100 MB, with how the time grew from half of the file to
//! all of it: 2 is as it should be, 4 is the square of the size. One that takes
//! over `ROCKY_READ_LIMIT` seconds (default 20) is left behind. With
//! `ROCKY_READ_AS=md`, say, every file is read as if it were one of those.

#[cfg(target_arch = "wasm32")]
fn main() {}

#[cfg(not(target_arch = "wasm32"))]
fn main() {
    native::run();
}

#[cfg(not(target_arch = "wasm32"))]
mod native {
    use std::fs;
    use std::io::BufRead as _;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, mpsc};
    use std::time::{Duration, Instant};

    use pollster::block_on;
    use rocky_core::{MemoryStorage, Vault};

    const ON: &[u8] = br#"{ "enabledPlugins": ["markdown", "excalidraw", "spreadsheet"] }"#;

    /// What the core reads of its own accord.
    const READ: [&str; 5] = ["md", "typ", "excalidraw", "csv", "xlsx"];

    static PANICS: AtomicUsize = AtomicUsize::new(0);

    /// Opens a vault with only this file, and searches it.
    fn read(name: &str, bytes: &[u8]) -> Duration {
        let files = [(".rocky/settings.json", ON), (name, bytes)];
        let storage = MemoryStorage::with_files(files);
        let start = Instant::now();
        let vault = block_on(Vault::open(storage)).expect("the vault opens");
        let found = block_on(vault.search("e")).expect("the vault is searched");
        let took = start.elapsed();
        drop((vault, found));
        took
    }

    /// The most memory this process had since the last call, in MB.
    fn most_memory() -> usize {
        let status = fs::read_to_string("/proc/self/status").unwrap_or_default();
        let _ = fs::write("/proc/self/clear_refs", "5");
        let line = status.lines().find_map(|line| line.strip_prefix("VmHWM:"));
        let kilobytes = line.and_then(|line| line.trim().strip_suffix(" kB")?.parse().ok());
        kilobytes.unwrap_or(0_usize) / 1024
    }

    /// What is worth telling of the file `bytes`, if anything.
    fn told(name: &str, bytes: &[u8]) -> Option<String> {
        let before = PANICS.load(Ordering::Relaxed);
        most_memory();
        let start = most_memory();
        let took = read(name, bytes);
        let memory = most_memory().saturating_sub(start);
        if PANICS.load(Ordering::Relaxed) > before {
            return Some("PANICS".into());
        }
        let per_byte = |took: Duration| took.as_nanos() as f64 / bytes.len().max(1) as f64;
        let slow = |took| {
            took > Duration::from_millis(100)
                || (took > Duration::from_millis(1) && per_byte(took) > 1000.0)
        };
        if !slow(took) && memory < 100 {
            return None;
        }
        let best = |bytes| (0..3).map(|_| read(name, bytes)).min().unwrap_or_default();
        let took = if took < Duration::from_secs(2) {
            best(bytes)
        } else {
            took
        };
        if !slow(took) && memory < 100 {
            return None;
        }
        let half = best(&bytes[..bytes.len() / 2]);
        Some(format!(
            "{:>9.1} ms {:>7.0} ns/byte  x{:<5.1} {memory:>5} MB",
            took.as_secs_f64() * 1000.0,
            per_byte(took),
            took.as_secs_f64() / half.as_secs_f64(),
        ))
    }

    fn walk(folder: &Path, files: &mut Vec<PathBuf>) {
        for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
            match entry.file_type() {
                Ok(kind) if kind.is_dir() => walk(&entry.path(), files),
                Ok(kind) if kind.is_file() => files.push(entry.path()),
                _ => {}
            }
        }
    }

    type Answer = (usize, Option<String>);

    /// Reads `files` from the one at `next` on, each on its turn.
    fn start(files: &Arc<Vec<PathBuf>>, next: usize) -> mpsc::Receiver<Answer> {
        let (sender, answers) = mpsc::channel();
        let files = Arc::clone(files);
        std::thread::spawn(move || {
            let read_as = std::env::var("ROCKY_READ_AS").ok();
            for (at, path) in files.iter().enumerate().skip(next) {
                let extension = path.extension().and_then(|extension| extension.to_str());
                let extension = read_as.as_deref().or(extension).unwrap_or_default();
                let answer = match fs::read(path) {
                    Ok(bytes) if READ.contains(&extension) => {
                        told(&format!("folder/file.{extension}"), &bytes)
                    }
                    _ => None,
                };
                if sender.send((at, answer)).is_err() {
                    return;
                }
            }
        });
        answers
    }

    pub fn run() {
        std::panic::set_hook(Box::new(|panic| {
            PANICS.fetch_add(1, Ordering::Relaxed);
            eprintln!("{panic}");
        }));
        let mut files = Vec::new();
        for folder in std::env::args().skip(1) {
            walk(Path::new(&folder), &mut files);
        }
        if files.is_empty() {
            let paths = std::io::stdin().lock().lines().map_while(Result::ok);
            files.extend(paths.map(PathBuf::from));
        }
        let limit = std::env::var("ROCKY_READ_LIMIT").ok();
        let limit = limit.and_then(|limit| limit.parse().ok()).unwrap_or(20);
        // What ends the process, such as a stack that is too small, leaves the
        // name of the file here.
        let now = std::env::temp_dir().join(format!("rocky-read-files-{}", std::process::id()));
        let files = Arc::new(files);
        let mut answers = start(&files, 0);
        let mut next = 0;
        while let Some(path) = files.get(next) {
            let _ = fs::write(&now, path.as_os_str().as_encoded_bytes());
            let answer = answers.recv_timeout(Duration::from_secs(limit));
            let answer = answer.unwrap_or_else(|_| {
                answers = start(&files, next + 1);
                (next, Some(format!("OVER {limit} s")))
            });
            if let (_, Some(told)) = answer {
                println!("{told}  {}", path.display());
            }
            next += 1;
        }
        let _ = fs::remove_file(&now);
        println!("{} files", files.len());
    }
}
