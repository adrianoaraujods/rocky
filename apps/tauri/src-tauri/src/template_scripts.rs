//! The scripts of templates (ADR-0042): programs next to a template that work
//! out values for it. `@rocky/client/tauri` is the other side.
//!
//! A script can do whatever the user can, and a synced vault can bring one and
//! turn the plugin on. So [`TemplateScripts::run`] starts nothing the user has
//! not seen: it reads the script, and unless that very text was approved on this
//! device it gives the text back to be shown. Which program runs a script, and
//! what was approved, is kept in the app's own data, never in the vault.
//! While a script runs, it can ask the user and read notes ([`api`]).

mod api;

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::ffi::{OsStr, OsString};
use std::fs;
use std::io::{Read, Write as _};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, channel};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use rocky_core::VaultPath;
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};

use crate::open_vault::OpenVault;
use api::{Host, Opened, Questions, Told};

/// The plugin that scripts are, off unless the vault's settings list it. Keep in
/// step with `packages/app/src/plugins/template-scripts/`.
const PLUGIN: &str = "template-scripts";

/// How long a script may run, without the time it waits for the user.
const LIMIT: Duration = Duration::from_secs(30);

/// The largest script the user can be asked to look at.
const LARGEST_SCRIPT: u64 = 1024 * 1024;

/// The most a script may print.
const MOST_OUTPUT: usize = 8 * 1024 * 1024;

/// The most of a message that is shown.
const MOST_SHOWN: usize = 2000;

/// How long the output is waited for once the script itself has ended: a
/// program that it left running may hold it open.
const LAST_OUTPUT: Duration = Duration::from_secs(1);

/// How long the user's shell may take to say its PATH.
const SHELL_LIMIT: Duration = Duration::from_secs(10);

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    // A panic while holding the lock leaves a usable value.
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The file the choices are kept in.
#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
struct Saved {
    /// The command for each extension, `.js`.
    commands: BTreeMap<String, String>,
    /// The [`approval`] of each script that may run.
    approved: BTreeSet<String>,
}

impl Default for Saved {
    fn default() -> Self {
        let node = |extension: &str| (extension.to_owned(), "node".to_owned());
        Self {
            commands: [".js", ".mjs"].map(node).into(),
            approved: BTreeSet::new(),
        }
    }
}

/// What a script is told, as one line of JSON on its standard input.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScriptInput {
    title: String,
    folder: String,
    path: String,
    r#type: String,
    today: String,
    now: String,
}

/// How a run went: `ScriptOutcome` in `packages/client/src/types.ts`.
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "lowercase")]
pub enum Outcome {
    /// It printed this JSON object.
    Values { values: String },
    /// Nothing ran: the user has not approved this text yet.
    Ask {
        text: String,
        /// What [`TemplateScripts::approve`] takes.
        approval: String,
        /// What will run it.
        program: String,
    },
    /// It was stopped by the user.
    Cancelled,
}

/// A run of a script, which can be stopped from another thread.
#[derive(Default)]
struct Run {
    stopped: AtomicBool,
    /// The program, until it has ended.
    child: Mutex<Option<Child>>,
    /// What it asks the user.
    questions: Arc<Questions>,
}

impl Run {
    /// Ends the script and what it started, or keeps it from starting.
    fn stop(&self) {
        self.stopped.store(true, Ordering::SeqCst);
        if let Some(child) = lock(&self.child).as_mut() {
            kill_all(child);
        }
    }

    fn stopped(&self) -> bool {
        self.stopped.load(Ordering::SeqCst)
    }

    /// Starts `command`, unless the run was stopped before.
    fn start(&self, command: &mut Command) -> std::io::Result<Option<Pipes>> {
        let mut slot = lock(&self.child);
        if self.stopped() {
            return Ok(None);
        }
        let mut child = command.spawn()?;
        let pipes = Pipes {
            stdin: child.stdin.take(),
            stdout: child.stdout.take(),
            stderr: child.stderr.take(),
        };
        *slot = Some(child);
        Ok(Some(pipes))
    }

    /// Waits until the program ends, or ends it after `limit`: then `None`. The
    /// time that a question is open does not count.
    fn wait(&self, limit: Duration) -> std::io::Result<Option<ExitStatus>> {
        let mut ran = Duration::ZERO;
        let mut looked = Instant::now();
        loop {
            let now = Instant::now();
            if !self.questions.are_open() {
                ran += now - looked;
            }
            looked = now;
            {
                let mut slot = lock(&self.child);
                let Some(child) = slot.as_mut() else {
                    return Ok(None);
                };
                if let Some(status) = child.try_wait()? {
                    // Its number may now be another program's.
                    *slot = None;
                    return Ok(Some(status));
                }
                if ran >= limit {
                    kill_all(child);
                    child.wait()?;
                    *slot = None;
                    return Ok(None);
                }
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}

struct Pipes {
    stdin: Option<std::process::ChildStdin>,
    stdout: Option<std::process::ChildStdout>,
    stderr: Option<std::process::ChildStderr>,
}

/// Puts `command` in a group of its own, for [`kill_all`].
fn in_own_group(command: &mut Command) {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt as _;
        command.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt as _;
        // No console window: CREATE_NO_WINDOW.
        command.creation_flags(0x0800_0000);
    }
}

/// Ends `child`, which has not been waited for, and the programs it started.
fn kill_all(child: &mut Child) {
    #[cfg(unix)]
    {
        use rustix::process::{Pid, Signal, kill_process_group};
        // Already gone is fine.
        let _ = kill_process_group(Pid::from_child(child), Signal::KILL);
    }
    #[cfg(windows)]
    {
        let mut command = Command::new("taskkill");
        command.args(["/T", "/F", "/PID", &child.id().to_string()]);
        in_own_group(&mut command);
        let _ = command.output();
    }
    let _ = child.kill();
}

/// What a program prints, read on a thread of its own: at most `most` bytes.
struct Printed {
    bytes: Arc<Mutex<Vec<u8>>>,
    ended: Receiver<()>,
}

impl Printed {
    fn of(from: Option<impl Read + Send + 'static>, most: usize) -> Self {
        let bytes = Arc::new(Mutex::new(Vec::new()));
        let (end, ended) = channel();
        let kept = bytes.clone();
        std::thread::spawn(move || {
            let mut buffer = [0_u8; 8192];
            if let Some(mut from) = from {
                // One byte over `most` tells that there was more.
                while let Ok(read @ 1..) = from.read(&mut buffer) {
                    let mut kept = lock(&kept);
                    let room = (most + 1).saturating_sub(kept.len());
                    kept.extend_from_slice(&buffer[..read.min(room)]);
                }
            }
            let _ = end.send(());
        });
        Self { bytes, ended }
    }

    /// What came until the end, or for [`LAST_OUTPUT`].
    fn take(self) -> Vec<u8> {
        let _ = self.ended.recv_timeout(LAST_OUTPUT);
        std::mem::take(&mut *lock(&self.bytes))
    }
}

/// Which programs run the scripts, which scripts may run, and those running.
#[derive(Clone)]
pub struct TemplateScripts(Arc<Inner>);

struct Inner {
    /// Where the choices are saved; `None` keeps them in memory (launch tests).
    file: Option<PathBuf>,
    /// `None` until the file could be read.
    saved: Mutex<Option<Saved>>,
    /// By the window's label and its number for the run.
    running: Mutex<HashMap<(String, u64), Arc<Run>>>,
    /// Every run there was.
    begun: Mutex<HashSet<(String, u64)>>,
    /// Asks for the folders that programs are looked for in.
    ask_path: Box<dyn Fn() -> OsString + Send + Sync>,
    /// What it said last.
    search_path: Mutex<Option<OsString>>,
}

impl TemplateScripts {
    /// The choices saved in `file`. A missing file is the default, which approves
    /// nothing. One that cannot be read is an error of what needs it, and is not
    /// written over.
    pub fn new(file: Option<PathBuf>) -> Self {
        Self::with_path(file, login_path)
    }

    fn with_path(
        file: Option<PathBuf>,
        ask_path: impl Fn() -> OsString + Send + Sync + 'static,
    ) -> Self {
        Self(Arc::new(Inner {
            file,
            saved: Mutex::default(),
            running: Mutex::default(),
            begun: Mutex::default(),
            ask_path: Box::new(ask_path),
            search_path: Mutex::default(),
        }))
    }

    /// The choices in `slot`, read from the file when they were not yet.
    fn known<'a>(&self, slot: &'a mut Option<Saved>) -> Result<&'a mut Saved, String> {
        let saved = match (slot.take(), &self.0.file) {
            (Some(saved), _) => saved,
            (None, None) => Saved::default(),
            (None, Some(file)) => read_saved(file).map_err(|error| {
                format!(
                    "the commands and approvals of scripts in {} can't be read ({error}). Correct that file, or delete it to start anew",
                    file.display()
                )
            })?,
        };
        Ok(slot.insert(saved))
    }

    /// Saves the choices as `change` leaves them. What cannot be saved is not
    /// taken.
    fn save(&self, change: impl FnOnce(&mut Saved)) -> Result<(), String> {
        let mut slot = lock(&self.0.saved);
        let saved = self.known(&mut slot)?;
        let mut next = saved.clone();
        change(&mut next);
        if let Some(file) = &self.0.file {
            write_saved(file, &next).map_err(|error| error.to_string())?;
        }
        *saved = next;
        Ok(())
    }

    fn commands(&self) -> Result<BTreeMap<String, String>, String> {
        let mut slot = lock(&self.0.saved);
        Ok(self.known(&mut slot)?.commands.clone())
    }

    fn set_commands(&self, commands: BTreeMap<String, String>) -> Result<(), String> {
        for (extension, command) in &commands {
            let name = extension.strip_prefix('.').unwrap_or_default();
            let is_name = |char: char| char.is_alphanumeric() || "_-+".contains(char);
            if name.is_empty()
                || !name.chars().all(is_name)
                || *extension != extension.to_lowercase()
            {
                return Err(format!("\"{extension}\" is not an extension, such as .py"));
            }
            words(command).map_err(|error| format!("{extension}: {error}"))?;
        }
        self.save(|saved| saved.commands = commands)
    }

    /// Lets the script with this [`approval`] run on this device from now on.
    fn approve(&self, approval: String) -> Result<(), String> {
        self.save(|saved| {
            saved.approved.insert(approval);
        })
    }

    fn is_approved(&self, approval: &str) -> Result<bool, String> {
        let mut slot = lock(&self.0.saved);
        Ok(self.known(&mut slot)?.approved.contains(approval))
    }

    /// The program and arguments of `command`, and the PATH it was found in.
    fn find(&self, command: &str) -> Result<(PathBuf, Vec<String>, OsString), String> {
        let mut words = words(command)?.into_iter();
        let program = words.next().unwrap_or_default();
        let known = lock(&self.0.search_path).clone();
        if let Some(path) = known
            && let Some(found) = find_program(&program, &path)
        {
            return Ok((found, words.collect(), path));
        }
        // It may have been installed since.
        let path = (self.0.ask_path)();
        *lock(&self.0.search_path) = Some(path.clone());
        match find_program(&program, &path) {
            Some(found) => Ok((found, words.collect(), path)),
            None if is_path(&program) => Err(format!(
                "there is no program at \"{program}\" (it has to be a full path)"
            )),
            None => Err(format!(
                "the program \"{program}\" was not found on this device; install it, or give its full path in the settings"
            )),
        }
    }

    /// Runs the script at `script`, if the user approved the text it has now.
    fn run(
        &self,
        run: &Run,
        script: &Path,
        input: &ScriptInput,
        limit: Duration,
        host: &Arc<Host>,
    ) -> Result<Outcome, String> {
        let name = script.file_name().unwrap_or_default().to_string_lossy();
        let extension = extension_of(&name);
        let failed = |error: String| format!("{name} can't run: {error}.");
        let mut commands = self.commands().map_err(failed)?;
        let Some(command) = commands.remove(&extension) else {
            return Err(format!(
                "{name} can't run: no program is set for {extension} scripts on this device. Choose one in the settings."
            ));
        };
        let (program, args, path) = self.find(&command).map_err(failed)?;
        let folder = script
            .parent()
            .ok_or_else(|| failed("it is in no folder".into()))?;
        let mut command = Command::new(&program);
        command
            .args(args)
            .arg(script)
            .current_dir(folder)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        clean_env(&mut command);
        command.env("PATH", path);
        in_own_group(&mut command);
        let mut line = serde_json::to_string(input).map_err(|error| failed(error.to_string()))?;
        line.push('\n');

        // Nothing slow comes between this and the start: what is read here has
        // to be what the program reads.
        let text = read_script(script).map_err(failed)?;
        let approval = approval(&extension, &text);
        if !self.is_approved(&approval).map_err(failed)? {
            return Ok(Outcome::Ask {
                text,
                approval,
                program: program.to_string_lossy().into_owned(),
            });
        }
        // Only now: no port is open while nothing runs.
        let api = Opened::new()
            .map_err(|error| failed(format!("the API for scripts did not start ({error})")))?;
        api.tell(&mut command);
        let started = run.start(&mut command).map_err(|error| {
            failed(format!("\"{}\" did not start ({error})", program.display()))
        })?;
        let Some(pipes) = started else {
            return Ok(Outcome::Cancelled);
        };
        let api = match api.serve(run.questions.clone(), host.clone()) {
            Ok(api) => api,
            Err(error) => {
                run.stop();
                run.wait(limit).map_err(|error| error.to_string())?;
                return Err(failed(format!(
                    "the API for scripts did not start ({error})"
                )));
            }
        };
        // A script need not read it, nor before it prints.
        std::thread::spawn(move || {
            if let Some(mut stdin) = pipes.stdin {
                let _ = stdin.write_all(line.as_bytes());
            }
        });
        let printed = Printed::of(pipes.stdout, MOST_OUTPUT);
        let messages = Printed::of(pipes.stderr, MOST_OUTPUT);
        let ended = run.wait(limit);
        // What the script left running can use it no more.
        drop(api);
        let ended = ended.map_err(|error| error.to_string())?;
        if run.stopped() {
            return Ok(Outcome::Cancelled);
        }
        let Some(status) = ended else {
            return Err(format!(
                "{name} was stopped: it ran for more than {} seconds.",
                limit.as_secs()
            ));
        };
        let printed = printed.take();
        if !status.success() {
            let how = match status.code() {
                Some(code) => format!("exit code {code}"),
                None => "it was ended by the system".to_owned(),
            };
            let said = last_of(&String::from_utf8_lossy(&messages.take()));
            return Err(match said.as_str() {
                "" => format!("{name} failed ({how})."),
                said => format!("{name} failed ({how}): {said}"),
            });
        }
        if printed.len() > MOST_OUTPUT {
            return Err(format!("{name} printed too much."));
        }
        let values = String::from_utf8(printed)
            .map_err(|_| format!("What {name} printed is not UTF-8 text."))?;
        let values = values.trim_start_matches('\u{feff}').trim();
        if values.is_empty() {
            return Err(format!(
                "{name} printed nothing. It has to print a JSON object."
            ));
        }
        if serde_json::from_str::<serde_json::Map<_, _>>(values).is_err() {
            let shown: String = values.chars().take(200).collect();
            return Err(format!(
                "What {name} printed is not one JSON object: {shown}"
            ));
        }
        Ok(Outcome::Values {
            values: values.to_owned(),
        })
    }

    /// The run `id` of `window`, which [`stop`](Self::stop) can end; `None` when
    /// there was one already. A page that goes away while it waits for a run has
    /// Tauri send the call again, and that one would have no window.
    fn begin(&self, window: &str, id: u64) -> Option<Arc<Run>> {
        let key = (window.to_owned(), id);
        if !lock(&self.0.begun).insert(key.clone()) {
            return None;
        }
        let run = Arc::new(Run::default());
        lock(&self.0.running).insert(key, run.clone());
        Some(run)
    }

    fn end(&self, window: &str, id: u64) {
        lock(&self.0.running).remove(&(window.to_owned(), id));
    }

    fn stop_those(&self, which: impl Fn(&(String, u64)) -> bool) {
        let runs: Vec<_> = lock(&self.0.running)
            .iter()
            .filter(|(key, _)| which(key))
            .map(|(_, run)| run.clone())
            .collect();
        for run in runs {
            run.stop();
        }
    }

    fn stop(&self, window: &str, id: u64) {
        self.stop_those(|(of, run)| of == window && *run == id);
    }

    /// Gives the user's answer to a question of the run `id` of `window`.
    fn answer(&self, window: &str, id: u64, question: u64, text: String) {
        let run = lock(&self.0.running).get(&(window.to_owned(), id)).cloned();
        if let Some(run) = run {
            run.questions.answer(question, text);
        }
    }

    /// Ends the scripts of `window`, which is gone or loads its page anew.
    pub fn stop_of(&self, window: &str) {
        self.stop_those(|(of, _)| of == window);
    }

    /// Ends every script (the app is quitting).
    pub fn stop_all(&self) {
        self.stop_those(|_| true);
    }
}

/// The choices in `file`; the default when there is none.
fn read_saved(file: &Path) -> std::io::Result<Saved> {
    match fs::read(file) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Saved::default()),
        Err(error) => Err(error),
    }
}

/// Writes `saved` in `file` whole or not at all, whenever Rocky or the device
/// stops.
fn write_saved(file: &Path, saved: &Saved) -> std::io::Result<()> {
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut temporary = file.as_os_str().to_owned();
    temporary.push(".new");
    let temporary = PathBuf::from(temporary);
    let write = || {
        let mut new = fs::File::create(&temporary)?;
        new.write_all(&serde_json::to_vec_pretty(saved)?)?;
        new.sync_all()?;
        drop(new);
        fs::rename(&temporary, file)
    };
    write().inspect_err(|_| {
        let _ = fs::remove_file(&temporary);
    })
}

/// What stands for a script that the user approved: its text, and its extension
/// too, as another program could read the same text as something else.
fn approval(extension: &str, text: &str) -> String {
    let hash = Sha256::new()
        .chain_update(extension)
        .chain_update("\n")
        .chain_update(text)
        .finalize();
    hash.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn read_script(script: &Path) -> Result<String, String> {
    let read = || {
        let mut bytes = Vec::new();
        fs::File::open(script)?
            .take(LARGEST_SCRIPT + 1)
            .read_to_end(&mut bytes)?;
        std::io::Result::Ok(bytes)
    };
    let bytes = read().map_err(|error| format!("it can't be read ({error})"))?;
    if bytes.len() as u64 > LARGEST_SCRIPT {
        return Err("it is too large to be shown to you first".into());
    }
    String::from_utf8(bytes)
        .map_err(|_| "it is not UTF-8 text, so it can't be shown to you first".into())
}

/// The extension of the file called `name`, as `.js`; "" for none.
fn extension_of(name: &str) -> String {
    match name.rsplit_once('.') {
        Some((stem, extension)) if !stem.is_empty() => format!(".{}", extension.to_lowercase()),
        _ => String::new(),
    }
}

/// The end of `text`, where a program says what went wrong.
fn last_of(text: &str) -> String {
    let text = text.trim();
    let over = text.chars().count().saturating_sub(MOST_SHOWN);
    match over {
        0 => text.to_owned(),
        over => format!("…{}", text.chars().skip(over).collect::<String>()),
    }
}

/// The words of `command`: a program and its arguments, those with spaces in
/// quotes. No shell reads it, so nothing else in it means anything.
fn words(command: &str) -> Result<Vec<String>, String> {
    let command = command.trim();
    // A path with spaces is often pasted as it is.
    if is_path(command) && Path::new(command).is_file() {
        return Ok(vec![command.to_owned()]);
    }
    let mut words = Vec::new();
    let mut word: Option<String> = None;
    let mut quote = None;
    for char in command.chars() {
        match quote {
            Some(open) if char == open => quote = None,
            Some(_) => word.get_or_insert_default().push(char),
            None if char == '"' || char == '\'' => {
                quote = Some(char);
                word.get_or_insert_default();
            }
            None if char.is_whitespace() => words.extend(word.take()),
            None => word.get_or_insert_default().push(char),
        }
    }
    if quote.is_some() {
        return Err("the command has a quote that is not closed".into());
    }
    words.extend(word);
    match words.first() {
        Some(program) if !program.is_empty() => Ok(words),
        _ => Err("the command is empty".into()),
    }
}

fn is_path(program: &str) -> bool {
    program.contains(std::path::is_separator)
}

/// Where `program` is: at its full path, or in a folder of `path`. A relative
/// one never counts, as that would be a file of the vault.
fn find_program(program: &str, path: &OsStr) -> Option<PathBuf> {
    if is_path(program) {
        let full = match program.strip_prefix("~/") {
            Some(rest) => std::env::home_dir()?.join(rest),
            None => PathBuf::from(program),
        };
        return (full.is_absolute() && is_program(&full)).then_some(full);
    }
    std::env::split_paths(path)
        .filter(|folder| folder.is_absolute())
        .flat_map(|folder| {
            names(program)
                .into_iter()
                .map(move |name| folder.join(name))
        })
        .find(|full| is_program(full))
}

/// The file names that `program` can have.
fn names(program: &str) -> Vec<String> {
    if !cfg!(windows) {
        return vec![program.to_owned()];
    }
    let endings = std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".into());
    let endings = endings
        .split(';')
        .map(|ending| format!("{program}{ending}"));
    let own = Path::new(program).extension().map(|_| program.to_owned());
    own.into_iter().chain(endings).collect()
}

fn is_program(path: &Path) -> bool {
    let Ok(found) = path.metadata() else {
        return false;
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        found.is_file() && found.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    found.is_file()
}

/// Takes out of the environment of `command` what an AppImage put there for
/// Rocky: its folders of libraries would be used by the user's programs too.
fn clean_env(command: &mut Command) {
    let Some(app) = std::env::var_os("APPDIR").filter(|app| !app.is_empty()) else {
        return;
    };
    for (name, value) in std::env::vars_os() {
        if let Some(value) = without_folder(&value, Path::new(&app)) {
            if value.is_empty() {
                command.env_remove(name);
            } else {
                command.env(name, value);
            }
        }
    }
}

/// The list `value` without what is in `folder`; `None` when nothing is.
fn without_folder(value: &OsStr, folder: &Path) -> Option<OsString> {
    let parts: Vec<PathBuf> = std::env::split_paths(value).collect();
    let kept: Vec<_> = parts
        .iter()
        .filter(|part| !part.starts_with(folder))
        .collect();
    (kept.len() < parts.len()).then(|| std::env::join_paths(kept).unwrap_or_default())
}

/// The PATH the user has in a terminal. A desktop starts its apps without what
/// the profile and the shell's own settings add, such as nvm's folder.
fn login_path() -> OsString {
    let own = std::env::var_os("PATH").unwrap_or_default();
    #[cfg(unix)]
    {
        // Started from a terminal, Rocky has its PATH. A shell that was asked
        // for it would want that terminal, and be stopped by the system.
        if fs::File::open("/dev/tty").is_err()
            && let Some(shell) = std::env::var_os("SHELL").filter(|shell| !shell.is_empty())
            && let Some(path) = path_of_shell(Path::new(&shell), SHELL_LIMIT)
        {
            return path;
        }
        without_folder(
            &own,
            Path::new(&std::env::var_os("APPDIR").unwrap_or_else(|| "/nowhere".into())),
        )
        .unwrap_or(own)
    }
    #[cfg(not(unix))]
    own
}

/// The PATH that `shell` has as a login shell that a person uses.
#[cfg(unix)]
fn path_of_shell(shell: &Path, limit: Duration) -> Option<OsString> {
    use std::os::unix::ffi::{OsStrExt as _, OsStringExt as _};

    // What the user's settings print comes before it.
    const MARK: &str = "rocky-path-is-next";
    let mut command = Command::new(shell);
    command
        .args(["-i", "-l", "-c"])
        .arg(format!("echo {MARK}; printenv PATH; echo {MARK}"))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    clean_env(&mut command);
    in_own_group(&mut command);
    let run = Run::default();
    let pipes = run.start(&mut command).ok()??;
    let printed = Printed::of(pipes.stdout, MOST_OUTPUT);
    run.wait(limit).ok()??;
    let printed = printed.take();
    let lines: Vec<&[u8]> = printed.split(|byte| *byte == b'\n').collect();
    let at = lines
        .iter()
        .position(|line| line.ends_with(MARK.as_bytes()))?;
    let path = lines.get(at + 1)?;
    let is_path = !path.is_empty() && !OsStr::from_bytes(path).eq(MARK);
    is_path.then(|| OsString::from_vec(path.to_vec()))
}

/// Where the script at `script` of the open vault is on the device, and that
/// vault's folder. Fails while the vault has scripts turned off.
async fn script_at(open: &OpenVault, script: &str) -> Result<(PathBuf, PathBuf), String> {
    let said = |error: crate::vault::CommandError| error.to_string();
    let vault = open.turn("runTemplateScript").await.map_err(said)?;
    let on = &vault.settings().enabled_plugins;
    if !on.iter().any(|id| id == PLUGIN) {
        return Err("Template scripts are turned off in this vault.".into());
    }
    let path = VaultPath::new(script).map_err(|error| error.to_string())?;
    let full = crate::vault::on_device(&vault, &path).map_err(said)?;
    Ok((full, vault.storage().root().to_path_buf()))
}

/// Which program runs the scripts of each extension on this device.
#[tauri::command]
pub fn script_commands(
    scripts: tauri::State<'_, TemplateScripts>,
) -> Result<BTreeMap<String, String>, String> {
    scripts.commands()
}

#[tauri::command]
pub fn set_script_commands(
    scripts: tauri::State<'_, TemplateScripts>,
    commands: BTreeMap<String, String>,
) -> Result<(), String> {
    scripts.set_commands(commands)
}

/// Runs the script at `script` in the open vault, or gives its text to be shown
/// when the user has not approved that yet. `run` is the window's number for it,
/// and `events` hears what the script asks the user.
#[tauri::command]
pub async fn run_template_script(
    open: tauri::State<'_, OpenVault>,
    scripts: tauri::State<'_, TemplateScripts>,
    window: tauri::Window,
    run: u64,
    script: String,
    input: ScriptInput,
    events: tauri::ipc::Channel<Told>,
) -> Result<Outcome, String> {
    let label = window.label().to_owned();
    let scripts = scripts.inner().clone();
    // From here on, so that it can be cancelled while it waits.
    let Some(running) = scripts.begin(&label, run) else {
        return Err("This run of the script was already asked for.".into());
    };
    let result = async {
        let (full, root) = script_at(&open, &script).await?;
        let host = Arc::new(Host {
            vault: open.inner().clone(),
            root,
            tell: Box::new(move |told| {
                // A window that is gone ends the run too.
                let _ = events.send(told);
            }),
        });
        let scripts = scripts.clone();
        tauri::async_runtime::spawn_blocking(move || {
            scripts.run(&running, &full, &input, LIMIT, &host)
        })
        .await
        .map_err(|error| error.to_string())?
    }
    .await;
    scripts.end(&label, run);
    result
}

/// Ends the calling window's run `run` of a script.
#[tauri::command]
pub fn cancel_template_script(
    scripts: tauri::State<'_, TemplateScripts>,
    window: tauri::Window,
    run: u64,
) {
    scripts.stop(window.label(), run);
}

/// Answers `question` of the calling window's run `run` of a script.
#[tauri::command]
pub fn answer_template_script(
    scripts: tauri::State<'_, TemplateScripts>,
    window: tauri::Window,
    run: u64,
    question: u64,
    answer: String,
) {
    scripts.answer(window.label(), run, question, answer);
}

/// Lets the script that was shown with `approval` run on this device.
#[tauri::command]
pub fn approve_template_script(
    scripts: tauri::State<'_, TemplateScripts>,
    approval: String,
) -> Result<(), String> {
    scripts.approve(approval)
}

#[cfg(all(test, unix))]
mod tests;
