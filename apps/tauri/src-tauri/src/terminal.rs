//! Terminals (issue #99, ADR-0028): a shell in a pseudo-terminal, one per
//! terminal tab. The webview draws it with xterm.js and talks to it through
//! the commands at the bottom; `@rocky/client/tauri` is the other side, so
//! keep the two in step.
//!
//! Desktop only. Rocky's own native features are compiled into the app
//! (ADR-0029), so no plugin code runs outside the webview for this.

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{Sender, channel};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use portable_pty::{ChildKiller, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde::Serialize;
use tauri::ipc::{Channel, InvokeResponseBody};

use crate::open_vault::OpenVault;

/// What to start in a pseudo-terminal.
#[derive(Debug, Clone)]
pub struct Spawn {
    pub program: String,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    pub cols: u16,
    pub rows: u16,
}

/// A running pseudo-terminal. Dropping it ends the program, and the threads
/// that read and write it: neither waits for a program that goes on.
pub struct Pty {
    master: Box<dyn MasterPty + Send>,
    /// What the user typed or pasted, for the writer thread. A program that
    /// does not read its input fills the terminal, and the next write waits
    /// for it, so writes have a thread of their own.
    input: Sender<Vec<u8>>,
    killer: Box<dyn ChildKiller + Send + Sync>,
    /// Closing it ends the waits of both threads.
    _open: ready::Open,
    /// Lives as long as the threads do.
    #[cfg(test)]
    alive: std::sync::Weak<()>,
}

impl Pty {
    /// Starts `spawn` in a new pseudo-terminal. `on_data` gets what the
    /// program prints, as it arrives (any bytes: a character can be split
    /// between two calls); `on_exit` gets the exit code, once, after the
    /// program ended and all its output was handed over. Both run on a
    /// thread of their own.
    pub fn spawn(
        spawn: &Spawn,
        mut on_data: impl FnMut(&[u8]) + Send + 'static,
        on_exit: impl FnOnce(Option<u32>) + Send + 'static,
    ) -> Result<Self, String> {
        let pair = native_pty_system()
            .openpty(size(spawn.cols, spawn.rows))
            .map_err(|error| error.to_string())?;
        let mut command = CommandBuilder::new(&spawn.program);
        command.args(&spawn.args);
        command.cwd(&spawn.cwd);
        command.env("TERM", "xterm-256color");
        command.env("COLORTERM", "truecolor");
        let mut child = pair
            .slave
            .spawn_command(command)
            .map_err(|error| format!("could not start {}: {error}", spawn.program))?;
        // The program holds the slave side; ours must close so the reader
        // sees the end when it exits.
        drop(pair.slave);
        let (open, wait) = ready::waits(pair.master.as_ref())?;
        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|error| error.to_string())?;
        let mut writer = pair
            .master
            .take_writer()
            .map_err(|error| error.to_string())?;
        let killer = child.clone_killer();
        let (input, pending) = channel::<Vec<u8>>();
        #[cfg(test)]
        let (reading, alive) = {
            let threads = Arc::new(());
            let alive = Arc::downgrade(&threads);
            (threads, alive)
        };
        #[cfg(test)]
        let writing = reading.clone();
        let write_wait = wait.try_clone()?;
        std::thread::spawn(move || {
            #[cfg(test)]
            let _writing = writing;
            while let Ok(data) = pending.recv() {
                if write_wait.write_all(&mut writer, &data).is_err() {
                    break;
                }
            }
        });
        std::thread::spawn(move || {
            #[cfg(test)]
            let reading = reading;
            let mut buffer = [0_u8; 8192];
            // A read error is how the end of a pseudo-terminal shows on
            // Linux (EIO), so both end the loop.
            while let Ok(read) = wait.read(&mut reader, &mut buffer) {
                if read == 0 {
                    break;
                }
                on_data(&buffer[..read]);
            }
            // The terminal hangs up once nothing here holds it.
            drop((reader, wait));
            #[cfg(test)]
            drop(reading);
            on_exit(child.wait().ok().map(|status| status.exit_code()));
        });
        Ok(Self {
            master: pair.master,
            input,
            killer,
            _open: open,
            #[cfg(test)]
            alive,
        })
    }

    /// Sends keystrokes (or pasted text) to the program, after what was sent
    /// before. Never waits for the program to read them.
    pub fn write(&self, data: &[u8]) -> Result<(), String> {
        self.input
            .send(data.to_vec())
            .map_err(|_| "the terminal takes no more input".to_owned())
    }

    /// Tells the program the terminal is now `cols` by `rows` characters.
    pub fn resize(&self, cols: u16, rows: u16) -> Result<(), String> {
        self.master
            .resize(size(cols, rows))
            .map_err(|error| error.to_string())
    }

    /// Ends the program, if it still runs.
    pub fn kill(&mut self) {
        // Already gone is fine.
        let _ = self.killer.kill();
    }
}

impl Drop for Pty {
    fn drop(&mut self) {
        self.kill();
    }
}

/// Reads and writes of a pseudo-terminal that end when it is closed, whatever
/// its program does.
#[cfg(unix)]
mod ready {
    use std::io::{Error, ErrorKind, Read, Result, Write};

    use filedescriptor::{
        AsRawSocketDescriptor as _, FileDescriptor, POLLIN, POLLOUT, Pipe, poll, pollfd,
    };
    use portable_pty::MasterPty;

    /// The end of a pipe nothing is written to: closing it wakes the other.
    pub type Open = FileDescriptor;

    pub struct Wait {
        pty: FileDescriptor,
        closed: FileDescriptor,
    }

    /// Makes `master`, and so its reader and writer, answer at once instead of
    /// waiting; [`Wait`] waits for them, until [`Open`] is dropped.
    pub fn waits(master: &(dyn MasterPty + Send)) -> std::result::Result<(Open, Wait), String> {
        let fd = master
            .as_raw_fd()
            .ok_or_else(|| "the terminal has no descriptor".to_owned())?;
        let waits = || {
            let mut pty = FileDescriptor::dup(&fd)?;
            pty.set_non_blocking(true)?;
            let pipe = Pipe::new()?;
            let closed = pipe.read;
            Ok::<_, filedescriptor::Error>((pipe.write, Wait { pty, closed }))
        };
        waits().map_err(|error| error.to_string())
    }

    impl Wait {
        pub fn try_clone(&self) -> std::result::Result<Self, String> {
            let clone = || {
                Ok::<_, filedescriptor::Error>(Self {
                    pty: self.pty.try_clone()?,
                    closed: self.closed.try_clone()?,
                })
            };
            clone().map_err(|error| error.to_string())
        }

        /// Waits until the terminal can be read or written, by `events`.
        /// Fails once it is closed.
        fn until(&self, events: i16) -> Result<()> {
            let on = |fd: &FileDescriptor, events| pollfd {
                fd: fd.as_socket_descriptor(),
                events,
                revents: 0,
            };
            loop {
                let mut fds = [on(&self.closed, POLLIN), on(&self.pty, events)];
                match poll(&mut fds, None) {
                    Ok(_) if fds[0].revents != 0 => return Err(ErrorKind::BrokenPipe.into()),
                    Ok(_) if fds[1].revents != 0 => return Ok(()),
                    Ok(_) => {}
                    // On macOS it is an `Io` one.
                    Err(filedescriptor::Error::Poll(error) | filedescriptor::Error::Io(error))
                        if error.kind() == ErrorKind::Interrupted => {}
                    Err(error) => return Err(Error::other(error)),
                }
            }
        }

        pub fn read(&self, from: &mut dyn Read, buffer: &mut [u8]) -> Result<usize> {
            loop {
                self.until(POLLIN)?;
                match from.read(buffer) {
                    Err(error) if is_not_ready(&error) => {}
                    read => return read,
                }
            }
        }

        pub fn write_all(&self, to: &mut dyn Write, mut data: &[u8]) -> Result<()> {
            while !data.is_empty() {
                self.until(POLLOUT)?;
                match to.write(data) {
                    Ok(0) => return Err(ErrorKind::WriteZero.into()),
                    Ok(written) => data = &data[written..],
                    Err(error) if is_not_ready(&error) => {}
                    Err(error) => return Err(error),
                }
            }
            Ok(())
        }
    }

    fn is_not_ready(error: &Error) -> bool {
        matches!(error.kind(), ErrorKind::WouldBlock | ErrorKind::Interrupted)
    }
}

/// On Windows closing the pseudo-console breaks its pipes, which ends a read
/// or write that waits.
#[cfg(not(unix))]
mod ready {
    use std::io::{Read, Result, Write};

    use portable_pty::MasterPty;

    pub struct Open;

    pub struct Wait;

    pub fn waits(_: &(dyn MasterPty + Send)) -> std::result::Result<(Open, Wait), String> {
        Ok((Open, Wait))
    }

    impl Wait {
        pub fn try_clone(&self) -> std::result::Result<Self, String> {
            Ok(Self)
        }

        pub fn read(&self, from: &mut dyn Read, buffer: &mut [u8]) -> Result<usize> {
            from.read(buffer)
        }

        pub fn write_all(&self, to: &mut dyn Write, data: &[u8]) -> Result<()> {
            to.write_all(data)?;
            to.flush()
        }
    }
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        rows: rows.max(1),
        cols: cols.max(1),
        pixel_width: 0,
        pixel_height: 0,
    }
}

/// The folder a terminal starts in: `relative` (vault-relative, `/`
/// separated) inside the vault at `root`, or `root` itself when `relative`
/// is empty, leaves the vault, or is not a folder that exists.
pub fn start_folder(root: &Path, relative: &str) -> PathBuf {
    let path = Path::new(relative);
    let inside = path
        .components()
        .all(|component| matches!(component, Component::Normal(_)));
    if relative.is_empty() || !inside {
        return root.to_path_buf();
    }
    let folder = root.join(path);
    if folder.is_dir() {
        folder
    } else {
        root.to_path_buf()
    }
}

/// The user's shell, from the environment (`SHELL`, or `COMSPEC` on Windows),
/// with a plain shell as the fallback.
pub fn shell_program(env: impl Fn(&str) -> Option<String>) -> (String, Vec<String>) {
    let var = if cfg!(windows) { "COMSPEC" } else { "SHELL" };
    let program = env(var)
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| (if cfg!(windows) { "cmd.exe" } else { "/bin/sh" }).to_owned());
    // A desktop launcher gives a macOS app almost no environment; a login
    // shell reads the user's profile (their PATH, for one).
    let args = if cfg!(target_os = "macos") {
        vec!["-l".to_owned()]
    } else {
        Vec::new()
    };
    (program, args)
}

/// What a terminal tells the window it is in.
pub enum Output {
    Data(Vec<u8>),
    /// The program ended, with this code; none when a signal ended it.
    Exit(Option<u32>),
}

type Listener = Box<dyn Fn(Output) + Send>;

/// Where a terminal's output goes: to a window, or nowhere yet while it is
/// between two of them.
struct Outlet {
    to: Listener,
    /// What came since the window let go of the terminal.
    held: Option<Vec<Output>>,
    /// The bytes that `to` was given.
    sent: u64,
}

impl Outlet {
    fn send(&mut self, output: Output) {
        match &mut self.held {
            Some(held) => held.push(output),
            None => {
                if let Output::Data(bytes) = &output {
                    self.sent += bytes.len() as u64;
                }
                (self.to)(output);
            }
        }
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    // A panic while holding the lock leaves a usable value.
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The open terminals, by id. Shared with the threads that report a
/// program's end.
#[derive(Clone, Default)]
pub struct Terminals(Arc<Inner>);

#[derive(Default)]
struct Inner {
    next: AtomicU64,
    open: Mutex<HashMap<u64, Open>>,
}

struct Open {
    /// The label of the window it is in.
    window: String,
    /// None once the program ended, while no window has heard of it.
    pty: Option<Pty>,
    outlet: Arc<Mutex<Outlet>>,
}

fn closed(id: u64) -> String {
    format!("terminal {id} is closed")
}

impl Terminals {
    fn lock(&self) -> MutexGuard<'_, HashMap<u64, Open>> {
        lock(&self.0.open)
    }

    /// Starts a terminal for `window` and registers it; resolves to its id.
    pub fn open(
        &self,
        window: &str,
        spawn: &Spawn,
        listener: impl Fn(Output) + Send + 'static,
    ) -> Result<u64, String> {
        let id = self.0.next.fetch_add(1, Ordering::SeqCst) + 1;
        let terminals = self.clone();
        let outlet = Arc::new(Mutex::new(Outlet {
            to: Box::new(listener),
            held: None,
            sent: 0,
        }));
        let (data, exit) = (outlet.clone(), outlet.clone());
        // Held until it is registered, so that a program that ends at once is
        // not registered after its end.
        let mut open = self.lock();
        let pty = Pty::spawn(
            spawn,
            move |bytes| lock(&data).send(Output::Data(bytes.to_vec())),
            move |code| {
                // The program ended by itself or was closed: either way the
                // terminal is gone from the list, once a window knows.
                let ended = terminals.end(id);
                drop(ended);
                lock(&exit).send(Output::Exit(code));
            },
        )?;
        open.insert(
            id,
            Open {
                window: window.to_owned(),
                pty: Some(pty),
                outlet,
            },
        );
        Ok(id)
    }

    /// The program of terminal `id` ended.
    fn end(&self, id: u64) -> Option<Pty> {
        let mut open = self.lock();
        let terminal = open.get_mut(&id)?;
        let between = lock(&terminal.outlet).held.is_some();
        if between {
            terminal.pty.take()
        } else {
            open.remove(&id)?.pty
        }
    }

    /// Keeps what terminal `id` prints from now on until a window takes it.
    /// Gives how many bytes its window was sent before.
    pub fn release(&self, id: u64) -> Result<u64, String> {
        let open = self.lock();
        let terminal = open.get(&id).ok_or_else(|| closed(id))?;
        let mut outlet = lock(&terminal.outlet);
        outlet.held.get_or_insert_default();
        Ok(outlet.sent)
    }

    /// Gives terminal `id`, which its window released, to `window`: `listener`
    /// gets what it printed since, and what it prints from now on.
    pub fn take(
        &self,
        id: u64,
        window: &str,
        listener: impl Fn(Output) + Send + 'static,
    ) -> Result<(), String> {
        let mut open = self.lock();
        let terminal = open.get_mut(&id).ok_or_else(|| closed(id))?;
        {
            let mut outlet = lock(&terminal.outlet);
            let Some(held) = outlet.held.take() else {
                return Err(format!("terminal {id} is in another window"));
            };
            outlet.to = Box::new(listener);
            outlet.sent = 0;
            for output in held {
                outlet.send(output);
            }
        }
        window.clone_into(&mut terminal.window);
        if terminal.pty.is_none() {
            open.remove(&id);
        }
        Ok(())
    }

    /// Runs `act` on the program of terminal `id`.
    fn with<T>(&self, id: u64, act: impl FnOnce(&Pty) -> Result<T, String>) -> Result<T, String> {
        match self.lock().get(&id).and_then(|open| open.pty.as_ref()) {
            Some(pty) => act(pty),
            None => Err(closed(id)),
        }
    }

    /// Sends text to terminal `id`, without waiting for its program.
    pub fn write(&self, id: u64, data: &str) -> Result<(), String> {
        self.with(id, |pty| pty.write(data.as_bytes()))
    }

    /// Resizes terminal `id`.
    pub fn resize(&self, id: u64, cols: u16, rows: u16) -> Result<(), String> {
        self.with(id, |pty| pty.resize(cols, rows))
    }

    /// Ends terminal `id` (nothing happens when it is already gone).
    pub fn close(&self, id: u64) {
        let ended = self.lock().remove(&id);
        drop(ended);
    }

    /// Ends every terminal (the app is quitting).
    pub fn close_all(&self) {
        let ended: Vec<_> = self.lock().drain().collect();
        drop(ended);
    }

    /// Ends the terminals of `window`, which is gone.
    pub fn close_of(&self, window: &str) {
        let ended: Vec<_> = self
            .lock()
            .extract_if(|_, open| open.window == window)
            .collect();
        drop(ended);
    }

    /// How many terminals run.
    #[cfg(test)]
    pub fn count(&self) -> usize {
        self.lock().len()
    }
}

/// What a terminal's channel carries besides raw output bytes: the end of
/// the program, as JSON `{"exit": <code or null>}`.
#[derive(Serialize)]
struct Exit {
    exit: Option<u32>,
}

/// Sends what a terminal prints to a page. A window that is gone ends the
/// program on its own, so a page that does not hear is no error.
fn to_page(events: Channel<InvokeResponseBody>) -> impl Fn(Output) + Send + 'static {
    move |output| {
        let body = match output {
            Output::Data(bytes) => InvokeResponseBody::Raw(bytes),
            Output::Exit(exit) => match serde_json::to_string(&Exit { exit }) {
                Ok(json) => InvokeResponseBody::Json(json),
                Err(_) => return,
            },
        };
        let _ = events.send(body);
    }
}

/// Opens a terminal in the vault folder `cwd` (vault-relative; the vault
/// root when empty, outside the vault or missing). `events` carries the
/// program's output as raw bytes and, last, one JSON message for its end.
#[tauri::command]
pub async fn terminal_open(
    open: tauri::State<'_, OpenVault>,
    terminals: tauri::State<'_, Terminals>,
    window: tauri::Window,
    cwd: String,
    cols: u16,
    rows: u16,
    events: Channel<InvokeResponseBody>,
) -> Result<u64, String> {
    let root = open.root().ok_or_else(|| "No vault is open".to_owned())?;
    let (program, args) = shell_program(|name| std::env::var(name).ok());
    let spawn = Spawn {
        program,
        args,
        cwd: start_folder(&root, &cwd),
        cols,
        rows,
    };
    terminals.open(window.label(), &spawn, to_page(events))
}

/// Sends keystrokes or pasted text to terminal `id`.
#[tauri::command]
pub fn terminal_write(
    terminals: tauri::State<'_, Terminals>,
    id: u64,
    data: String,
) -> Result<(), String> {
    terminals.write(id, &data)
}

/// Tells terminal `id` its new size in characters.
#[tauri::command]
pub fn terminal_resize(
    terminals: tauri::State<'_, Terminals>,
    id: u64,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    terminals.resize(id, cols, rows)
}

/// Lets go of terminal `id`, for another window to take: see
/// [`Terminals::release`].
#[tauri::command]
pub fn terminal_release(terminals: tauri::State<'_, Terminals>, id: u64) -> Result<u64, String> {
    terminals.release(id)
}

/// Takes terminal `id`, released by the window it was in, to the calling one.
/// `events` is as for [`terminal_open`].
#[tauri::command]
pub fn terminal_take(
    terminals: tauri::State<'_, Terminals>,
    window: tauri::Window,
    id: u64,
    events: Channel<InvokeResponseBody>,
) -> Result<(), String> {
    terminals.take(id, window.label(), to_page(events))
}

/// Ends terminal `id`'s shell.
#[tauri::command]
pub fn terminal_close(terminals: tauri::State<'_, Terminals>, id: u64) {
    terminals.close(id);
}

#[cfg(test)]
mod tests {
    use std::sync::mpsc::{Receiver, channel};
    use std::time::{Duration, Instant};

    use super::*;

    enum Event {
        Data(Vec<u8>),
        Exit(Option<u32>),
    }

    /// A listener for a test that looks at one kind of output.
    fn split(
        on_data: impl Fn(Vec<u8>) + Send + 'static,
        on_exit: impl Fn(Option<u32>) + Send + 'static,
    ) -> impl Fn(Output) + Send + 'static {
        move |output| match output {
            Output::Data(bytes) => on_data(bytes),
            Output::Exit(code) => on_exit(code),
        }
    }

    /// A listener that sends all of it on.
    fn events(tx: Sender<Event>) -> impl Fn(Output) + Send + 'static {
        let exit = tx.clone();
        split(
            move |bytes| drop(tx.send(Event::Data(bytes))),
            move |code| drop(exit.send(Event::Exit(code))),
        )
    }

    fn sh(script: &str, cwd: &Path) -> Spawn {
        Spawn {
            program: "/bin/sh".to_owned(),
            args: vec!["-c".to_owned(), script.to_owned()],
            cwd: cwd.to_path_buf(),
            cols: 80,
            rows: 24,
        }
    }

    fn start(spawn: &Spawn) -> (Pty, Receiver<Event>) {
        let (tx, rx) = channel();
        let data = tx.clone();
        let pty = Pty::spawn(
            spawn,
            move |bytes| {
                let _ = data.send(Event::Data(bytes.to_vec()));
            },
            move |code| {
                let _ = tx.send(Event::Exit(code));
            },
        )
        .expect("spawns");
        (pty, rx)
    }

    /// Reads events until the output holds `needle`; returns all output.
    fn output_until(rx: &Receiver<Event>, needle: &str) -> String {
        let deadline = Instant::now() + Duration::from_secs(20);
        let mut output = String::new();
        while !output.contains(needle) {
            let left = deadline.saturating_duration_since(Instant::now());
            match rx.recv_timeout(left) {
                Ok(Event::Data(bytes)) => output.push_str(&String::from_utf8_lossy(&bytes)),
                Ok(Event::Exit(_)) => break,
                Err(_) => break,
            }
        }
        assert!(output.contains(needle), "{needle:?} not in {output:?}");
        output
    }

    fn exit_of(rx: &Receiver<Event>) -> Option<u32> {
        loop {
            match rx.recv_timeout(Duration::from_secs(20)).expect("an exit") {
                Event::Exit(code) => return code,
                Event::Data(_) => {}
            }
        }
    }

    #[test]
    fn runs_in_the_folder_it_is_given() {
        let folder = tempfile::tempdir().expect("temp dir");
        let canonical = folder.path().canonicalize().expect("canonical");
        let (_pty, rx) = start(&sh("pwd", &canonical));
        output_until(&rx, canonical.to_str().expect("utf-8"));
        assert_eq!(exit_of(&rx), Some(0));
    }

    #[test]
    fn reports_the_exit_code_after_the_output() {
        let folder = tempfile::tempdir().expect("temp dir");
        let (_pty, rx) = start(&sh("echo bye; exit 3", folder.path()));
        output_until(&rx, "bye");
        assert_eq!(exit_of(&rx), Some(3));
    }

    #[test]
    fn typed_text_reaches_the_program() {
        let folder = tempfile::tempdir().expect("temp dir");
        let (pty, rx) = start(&sh(r#"read line; echo "got:$line""#, folder.path()));
        pty.write(b"hello\n").expect("writes");
        output_until(&rx, "got:hello");
    }

    #[test]
    fn resizing_tells_the_program_the_new_size() {
        let folder = tempfile::tempdir().expect("temp dir");
        let (pty, rx) = start(&sh("read x; stty size", folder.path()));
        pty.resize(100, 30).expect("resizes");
        pty.write(b"\n").expect("writes");
        output_until(&rx, "30 100");
    }

    #[test]
    fn killing_ends_a_program_that_would_not_stop() {
        let folder = tempfile::tempdir().expect("temp dir");
        let (mut pty, rx) = start(&sh("sleep 60", folder.path()));
        pty.kill();
        // Ended by a signal: no exit code of 0.
        assert_ne!(exit_of(&rx), Some(0));
    }

    #[test]
    fn a_program_that_does_not_exist_is_an_error() {
        let folder = tempfile::tempdir().expect("temp dir");
        let spawn = Spawn {
            program: "/no/such/shell".to_owned(),
            ..sh("", folder.path())
        };
        assert!(Pty::spawn(&spawn, |_| {}, |_| {}).is_err());
    }

    #[test]
    fn closing_a_terminal_ends_its_shell_and_forgets_it() {
        let folder = tempfile::tempdir().expect("temp dir");
        let terminals = Terminals::default();
        let (tx, rx) = channel();
        let id = terminals
            .open(
                "main",
                &sh("sleep 60", folder.path()),
                split(
                    |_| {},
                    move |code| {
                        let _ = tx.send(code);
                    },
                ),
            )
            .expect("opens");
        assert_eq!(terminals.count(), 1);
        terminals.close(id);
        assert_eq!(terminals.count(), 0);
        let code = rx.recv_timeout(Duration::from_secs(20)).expect("the end");
        assert_ne!(code, Some(0));
        assert!(terminals.write(id, "x").is_err());
    }

    #[test]
    fn a_window_that_is_gone_takes_only_its_own_terminals() {
        let dir = tempfile::tempdir().unwrap();
        let terminals = Terminals::default();
        let (exited, exits) = channel();
        for window in ["main", "window-1"] {
            let exited = exited.clone();
            terminals
                .open(
                    window,
                    &sh("cat", dir.path()),
                    split(
                        |_| {},
                        move |_| {
                            let _ = exited.send(window);
                        },
                    ),
                )
                .unwrap();
        }

        terminals.close_of("window-1");

        assert_eq!(exits.recv_timeout(Duration::from_secs(10)), Ok("window-1"));
        assert_eq!(terminals.count(), 1);
    }

    #[test]
    fn a_terminal_moves_to_another_window_with_its_program() {
        let dir = tempfile::tempdir().unwrap();
        let terminals = Terminals::default();
        let ((here, before), (there, after)) = (channel(), channel());
        let script = r#"echo ready; while read line; do echo "got:$line"; done; exit 4"#;
        let id = terminals
            .open("main", &sh(script, dir.path()), events(here))
            .unwrap();
        let first = output_until(&before, "ready");

        assert!(terminals.take(id, "window-1", |_| {}).is_err());
        let sent = terminals.release(id).unwrap();
        assert!(sent >= first.len() as u64);
        // Printed while no window has it.
        terminals.write(id, "between\n").unwrap();
        std::thread::sleep(Duration::from_millis(200));
        assert!(!before.try_iter().any(|event| match event {
            Event::Data(bytes) => String::from_utf8_lossy(&bytes).contains("got"),
            Event::Exit(_) => true,
        }));
        terminals.take(id, "window-1", events(there)).unwrap();
        output_until(&after, "got:between");
        terminals.write(id, "later\n").unwrap();
        output_until(&after, "got:later");

        // The window it left does not take it along.
        terminals.close_of("main");
        assert_eq!(terminals.count(), 1);
        terminals.write(id, "\u{4}").unwrap();
        assert_eq!(exit_of(&after), Some(4));
        assert_eq!(terminals.count(), 0);
    }

    #[test]
    fn a_program_that_ends_between_two_windows_is_told_of() {
        let dir = tempfile::tempdir().unwrap();
        let terminals = Terminals::default();
        let id = terminals
            .open("main", &sh("read x; exit 3", dir.path()), |_| {})
            .unwrap();
        terminals.release(id).unwrap();
        terminals.write(id, "\n").unwrap();
        let deadline = Instant::now() + Duration::from_secs(10);
        while terminals.write(id, "").is_ok() {
            assert!(Instant::now() < deadline, "it does not end");
            std::thread::sleep(Duration::from_millis(10));
        }
        let (there, after) = channel();
        terminals.take(id, "window-1", events(there)).unwrap();
        assert_eq!(exit_of(&after), Some(3));
        assert_eq!(terminals.count(), 0);
    }

    #[test]
    fn a_shell_that_exits_by_itself_leaves_the_list() {
        let folder = tempfile::tempdir().expect("temp dir");
        let terminals = Terminals::default();
        let (tx, rx) = channel();
        terminals
            .open(
                "main",
                &sh("exit 0", folder.path()),
                split(
                    |_| {},
                    move |code| {
                        let _ = tx.send(code);
                    },
                ),
            )
            .expect("opens");
        assert_eq!(rx.recv_timeout(Duration::from_secs(20)), Ok(Some(0)));
        assert_eq!(terminals.count(), 0);
    }

    #[test]
    fn two_terminals_run_independently() {
        let folder = tempfile::tempdir().expect("temp dir");
        let terminals = Terminals::default();
        let (a_tx, a_rx) = channel();
        let (b_tx, b_rx) = channel();
        let script = r#"read line; echo "echo:$line""#;
        let a = terminals
            .open(
                "main",
                &sh(script, folder.path()),
                split(
                    move |bytes| {
                        let _ = a_tx.send(Event::Data(bytes.to_vec()));
                    },
                    |_| {},
                ),
            )
            .expect("opens");
        let b = terminals
            .open(
                "main",
                &sh(script, folder.path()),
                split(
                    move |bytes| {
                        let _ = b_tx.send(Event::Data(bytes.to_vec()));
                    },
                    |_| {},
                ),
            )
            .expect("opens");
        assert_ne!(a, b);
        terminals.write(a, "one\n").expect("writes");
        terminals.write(b, "two\n").expect("writes");
        let a_out = output_until(&a_rx, "echo:one");
        let b_out = output_until(&b_rx, "echo:two");
        assert!(!a_out.contains("two") || a_out.contains("echo:one"));
        assert!(!b_out.contains("echo:one"));
        terminals.close_all();
        assert_eq!(terminals.count(), 0);
    }

    /// More than any pseudo-terminal holds.
    const LARGE_PASTE: usize = 1 << 20;

    /// `f`, which must not wait for the program.
    fn at_once<T: Send + 'static>(what: &str, f: impl FnOnce() -> T + Send + 'static) -> T {
        let (tx, rx) = channel();
        std::thread::spawn(move || {
            let _ = tx.send(f());
        });
        rx.recv_timeout(Duration::from_secs(5))
            .unwrap_or_else(|_| panic!("{what} waited for the program"))
    }

    /// Opens a terminal whose program says `ready` and never reads.
    #[cfg(unix)]
    fn open_stuck(terminals: &Terminals, script: &str, folder: &Path) -> (u64, Receiver<Event>) {
        let (tx, rx) = channel();
        let id = terminals
            .open("main", &sh(script, folder), events(tx))
            .expect("opens");
        output_until(&rx, "ready");
        (id, rx)
    }

    #[cfg(unix)]
    #[test]
    fn a_large_paste_into_a_program_that_does_not_read_holds_nothing_up() {
        let folder = tempfile::tempdir().expect("temp dir");
        let terminals = Terminals::default();
        let script = "stty raw -echo; echo ready; exec sleep 60";
        let (stuck, stuck_rx) = open_stuck(&terminals, script, folder.path());
        let (tx, rx) = channel();
        let other = terminals
            .open(
                "main",
                &sh(r#"read line; echo "got:$line""#, folder.path()),
                split(
                    move |bytes| {
                        let _ = tx.send(Event::Data(bytes.to_vec()));
                    },
                    |_| {},
                ),
            )
            .expect("opens");

        let all = terminals.clone();
        at_once("a paste", move || {
            all.write(stuck, &"x".repeat(LARGE_PASTE))
        })
        .expect("writes");
        let all = terminals.clone();
        at_once("another terminal", move || all.write(other, "hello\n")).expect("writes");
        output_until(&rx, "got:hello");
        let all = terminals.clone();
        at_once("resizing", move || all.resize(stuck, 100, 30)).expect("resizes");
        let all = terminals.clone();
        at_once("closing", move || all.close(stuck));
        assert_ne!(exit_of(&stuck_rx), Some(0));
        assert_eq!(terminals.count(), 0);
    }

    #[test]
    fn a_large_paste_arrives_whole_and_in_order() {
        let folder = tempfile::tempdir().expect("temp dir");
        let lines: Vec<String> = (0..60_000).map(|n| format!("line {n}\n")).collect();
        let text = lines.concat();
        // The program starts to read late.
        let script = format!(
            "stty raw -echo; echo ready; sleep 1; head -c {} > got; echo done",
            text.len()
        );
        let (pty, rx) = start(&sh(&script, folder.path()));
        output_until(&rx, "ready");
        for piece in text.as_bytes().chunks(50_000) {
            pty.write(piece).expect("writes");
        }
        output_until(&rx, "done");
        let got = std::fs::read_to_string(folder.path().join("got")).expect("the file");
        assert!(got == text, "{} of {} bytes", got.len(), text.len());
    }

    /// The threads that read and write a closed terminal end even when its
    /// program goes on.
    #[cfg(target_os = "linux")]
    #[test]
    fn closing_a_stuck_terminal_ends_its_threads() {
        let folder = tempfile::tempdir().expect("temp dir");
        let terminals = Terminals::default();
        let script = "trap '' HUP; stty raw -echo; echo ready; exec sleep 5";
        let (stuck, rx) = open_stuck(&terminals, script, folder.path());
        let gone = terminals
            .lock()
            .get(&stuck)
            .expect("open")
            .pty
            .as_ref()
            .expect("runs")
            .alive
            .clone();
        terminals
            .write(stuck, &"x".repeat(LARGE_PASTE))
            .expect("writes");
        // Time for the writer to fill the terminal.
        std::thread::sleep(Duration::from_millis(300));
        assert!(gone.upgrade().is_some());

        terminals.close(stuck);

        let deadline = Instant::now() + Duration::from_secs(5);
        while gone.upgrade().is_some() {
            assert!(Instant::now() < deadline, "a thread is still there");
            std::thread::sleep(Duration::from_millis(10));
        }
        drop(rx);
    }

    #[test]
    fn a_start_folder_stays_inside_the_vault() {
        let root = tempfile::tempdir().expect("temp dir");
        std::fs::create_dir_all(root.path().join("Projects/Rocky")).expect("folders");
        std::fs::write(root.path().join("note.typ"), "").expect("file");
        let inside = root.path().join("Projects/Rocky");
        assert_eq!(start_folder(root.path(), "Projects/Rocky"), inside);
        assert_eq!(start_folder(root.path(), ""), root.path());
        assert_eq!(start_folder(root.path(), "../outside"), root.path());
        assert_eq!(start_folder(root.path(), "/etc"), root.path());
        assert_eq!(start_folder(root.path(), "Projects/../.."), root.path());
        assert_eq!(start_folder(root.path(), "Missing"), root.path());
        assert_eq!(start_folder(root.path(), "note.typ"), root.path());
    }

    #[test]
    fn the_shell_comes_from_the_environment_with_a_fallback() {
        let (zsh, _) = shell_program(|_| Some("/usr/bin/zsh".to_owned()));
        let (fallback, _) = shell_program(|_| None);
        let (blank, _) = shell_program(|_| Some("  ".to_owned()));
        if cfg!(windows) {
            assert_eq!(fallback, "cmd.exe");
        } else {
            assert_eq!(zsh, "/usr/bin/zsh");
            assert_eq!(fallback, "/bin/sh");
            assert_eq!(blank, "/bin/sh");
        }
    }
}
