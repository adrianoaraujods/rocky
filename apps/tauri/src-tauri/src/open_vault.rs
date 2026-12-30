//! The vault the webview has open, and who gets it when. A vault is opened by
//! listing it; its notes are read behind that, in the first sweep, and the calls
//! that need them wait (`rocky_core::Turn`, which the Web Worker goes by too).

use std::ops::{Deref, DerefMut};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use rocky_core::{FolderStorage, IndexDelta, SweepStep, Turn, Vault};
use tauri::async_runtime::JoinHandle;
use tokio::sync::{
    Mutex, OwnedMutexGuard, OwnedRwLockReadGuard, OwnedRwLockWriteGuard, RwLock, watch,
};

use crate::vault::{CommandError, Result, no_vault};

/// The vault the webview has open, if any. Clones share it, so that the watcher
/// (issue #60) can hold it too. Calls run one at a time, in the order they
/// arrive, but for those that wait for the notes.
#[derive(Clone)]
pub struct OpenVault(Arc<Shared>);

struct Shared {
    vault: Arc<Mutex<Option<Vault<FolderStorage>>>>,
    /// Held by each call until it is done: shared, or alone by one that changes
    /// files and has to wait for the notes first.
    order: Arc<RwLock<()>>,
    notes: watch::Sender<Notes>,
    /// Counts the vaults opened: a watcher of an earlier one stops itself.
    generation: AtomicU64,
    /// Counts the openings and the removals from the recent vaults asked for: a
    /// folder that is slow to answer opens nothing, and is not listed again,
    /// once another was asked for.
    asked: AtomicU64,
    /// The open vault's folder, which a terminal starts in (issue #99).
    root: std::sync::Mutex<Option<PathBuf>>,
    /// The vault that opened before the webview asked for it.
    started: std::sync::Mutex<Option<Started>>,
    /// The tree of that vault, which the webview asks for next.
    tree: std::sync::Mutex<Option<ReadyTree>>,
}

/// Whether the open vault knows what its notes say.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Notes {
    Reading,
    Read,
    /// They could not be read, and will be tried again.
    Failed(String),
}

struct Started {
    path: PathBuf,
    ticket: u64,
    opening: JoinHandle<Result<PathBuf>>,
}

/// All of the tree, as the webview gets it.
struct ReadyTree {
    revision: String,
    json: String,
}

impl Default for OpenVault {
    fn default() -> Self {
        Self(Arc::new(Shared {
            vault: Arc::default(),
            order: Arc::default(),
            notes: watch::Sender::new(Notes::Read),
            generation: AtomicU64::new(0),
            asked: AtomicU64::new(0),
            root: std::sync::Mutex::default(),
            started: std::sync::Mutex::default(),
            tree: std::sync::Mutex::default(),
        }))
    }
}

/// The open vault, for as long as a call has its turn.
pub struct TurnGuard {
    vault: OwnedMutexGuard<Option<Vault<FolderStorage>>>,
    _order: Order,
}

/// Only held, for the calls that come after.
#[allow(dead_code)]
enum Order {
    Shared(OwnedRwLockReadGuard<()>),
    Alone(OwnedRwLockWriteGuard<()>),
    None,
}

impl Deref for TurnGuard {
    type Target = Vault<FolderStorage>;

    fn deref(&self) -> &Self::Target {
        self.vault.as_ref().expect("a turn is given in a vault")
    }
}

impl DerefMut for TurnGuard {
    fn deref_mut(&mut self) -> &mut Self::Target {
        self.vault.as_mut().expect("a turn is given in a vault")
    }
}

impl OpenVault {
    /// The open vault's folder on the device, if a vault is open.
    pub fn root(&self) -> Option<PathBuf> {
        locked(&self.0.root).clone()
    }

    /// The vault, once it is the turn of `call` (its name in `@rocky/client`).
    /// Fails when none is open, when the notes that it needs cannot be read, and
    /// when another vault was opened while it waited.
    pub async fn turn(&self, call: &str) -> Result<TurnGuard> {
        let shared = &self.0;
        // Of the vault that it was asked of.
        let generation = shared.generation.load(Ordering::SeqCst);
        let order = match Turn::of(call) {
            Turn::Changes => Order::Alone(shared.order.clone().write_owned().await),
            Turn::Files | Turn::Notes => Order::Shared(shared.order.clone().read_owned().await),
        };
        let order = match Turn::of(call) {
            Turn::Files => order,
            Turn::Changes => {
                self.notes_read(generation).await?;
                order
            }
            Turn::Notes => {
                // Whatever changes files may go ahead of it from here on.
                drop(order);
                self.notes_read(generation).await?;
                Order::None
            }
        };
        let vault = shared.vault.clone().lock_owned().await;
        if vault.is_none() {
            return Err(no_vault());
        }
        if generation != 0 && generation != shared.generation.load(Ordering::SeqCst) {
            return Err(left());
        }
        Ok(TurnGuard {
            vault,
            _order: order,
        })
    }

    /// Waits until the notes of the vault opened as `generation` are read.
    async fn notes_read(&self, generation: u64) -> Result<()> {
        let mut notes = self.0.notes.subscribe();
        let settled = notes.wait_for(|notes| {
            *notes != Notes::Reading || self.0.generation.load(Ordering::SeqCst) != generation
        });
        // The sender lives as long as this.
        match settled.await.map(|notes| notes.clone()) {
            Ok(Notes::Failed(message)) => Err(CommandError::new("Storage", message)),
            _ => Ok(()),
        }
    }

    /// Opens the vault in `path` before the webview asks for it, as Rocky
    /// starts: the webview takes longer to start than most vaults to be listed.
    pub fn start(&self, path: PathBuf, tell: impl Tell) {
        let ticket = self.ask();
        let open = self.clone();
        let folder = path.clone();
        let opening = tauri::async_runtime::spawn(async move {
            let (folder, generation) = open.list(ticket, &folder).await?;
            open.make_tree().await;
            tauri::async_runtime::spawn(open.watch(generation, tell));
            Ok(folder)
        });
        *locked(&self.0.started) = Some(Started {
            path,
            ticket,
            opening,
        });
    }

    /// Opens the vault in `path`, replacing the open one, and gives the folder
    /// as it is really called. `tell` hears what changes in it.
    pub async fn open(&self, path: &Path, tell: impl Tell) -> Result<PathBuf> {
        let asked = || self.0.asked.load(Ordering::SeqCst);
        let started = locked(&self.0.started)
            .take()
            .filter(|started| started.path == path && started.ticket == asked());
        // Never one from after a wait: another vault may be asked for by then,
        // and would be replaced by this one.
        let ticket = started
            .as_ref()
            .map_or_else(|| self.ask(), |started| started.ticket);
        if let Some(started) = started
            // One that failed is tried again, and says why itself.
            && let Ok(Ok(opened)) = started.opening.await
            && ticket == asked()
        {
            return Ok(opened);
        }
        self.open_as(ticket, path, tell).await
    }

    /// Has the tree ready for when it is asked for.
    async fn make_tree(&self) {
        let Ok(mut vault) = self.turn("tree").await else {
            return;
        };
        let changes = vault.tree_since(None);
        drop(vault);
        // Whoever asks for it makes it again, and hears of the error.
        if let Ok(json) = serde_json::to_string(&changes) {
            let revision = changes.revision;
            *locked(&self.0.tree) = Some(ReadyTree { revision, json });
        }
    }

    /// What changed in the tree since the revision `since`, or all of it, as
    /// JSON.
    pub async fn tree(&self, since: Option<&str>) -> Result<String> {
        let mut vault = self.turn("tree").await?;
        // Kept for one answer only: it is large.
        let ready = locked(&self.0.tree).take();
        if let Some(ready) = ready
            && since.is_none()
            && ready.revision == vault.tree_revision()
        {
            return Ok(ready.json);
        }
        let changes = vault.tree_since(since);
        drop(vault);
        serde_json::to_string(&changes)
            .map_err(|error| CommandError::new("Unknown", error.to_string()))
    }

    /// Asks for an opening: any other asked for before opens nothing any more.
    pub fn ask(&self) -> u64 {
        self.0.asked.fetch_add(1, Ordering::SeqCst) + 1
    }

    async fn open_as(&self, ticket: u64, path: &Path, tell: impl Tell) -> Result<PathBuf> {
        let (path, generation) = self.list(ticket, path).await?;
        tauri::async_runtime::spawn(self.clone().watch(generation, tell));
        Ok(path)
    }

    /// Has the vault in `path` be the open one, with its notes yet to be read,
    /// and gives which it is.
    async fn list(&self, ticket: u64, path: &Path) -> Result<(PathBuf, u64)> {
        let shared = &self.0;
        // One spelling per folder, so the recent list never repeats it.
        let path = std::fs::canonicalize(path).map_err(|error| {
            CommandError::new("Storage", format!("\"{}\": {error}", path.display()))
        })?;
        let opened = Vault::open_listed(storage(&path)?).await?;
        // After the calls that change files in the vault open until now.
        let _order = shared.order.write().await;
        let mut vault = shared.vault.lock().await;
        if shared.asked.load(Ordering::SeqCst) != ticket {
            return Err(CommandError::new(
                "Storage",
                format!("\"{}\" was left before it opened", path.display()),
            ));
        }
        *locked(&shared.root) = Some(path.clone());
        *vault = Some(opened);
        let generation = shared.generation.fetch_add(1, Ordering::SeqCst) + 1;
        shared.notes.send_replace(Notes::Reading);
        Ok((path, generation))
    }

    /// The watcher (issue #60): every so often ([`Vault::pause_after`]) it
    /// reconciles the index with the folder (`Vault::sweep_step`) and has `tell`
    /// send what changed outside Rocky, as index deltas: paths, never file
    /// bytes. The first sweep reads the notes, and starts at once. It ends once
    /// another vault is open, so watchers never pile up.
    async fn watch(self, generation: u64, tell: impl Tell) {
        let shared = &self.0;
        let current = || shared.generation.load(Ordering::SeqCst) == generation;
        let mut failed = false;
        loop {
            // Calls that wait for the vault get it between two steps.
            let mut busy = Duration::ZERO;
            let (swept, pause) = loop {
                let mut vault = shared.vault.lock().await;
                // Replaced since the last step.
                let Some(vault) = vault.as_mut().filter(|_| current()) else {
                    return;
                };
                if failed {
                    shared.notes.send_replace(Notes::Reading);
                }
                let first = !vault.is_indexed();
                let started = Instant::now();
                let step = vault.sweep_step().await;
                busy += started.elapsed();
                let found = matches!(step, Ok(SweepStep::Done(Some(_))));
                // Reading the notes says nothing of how long a sweep takes.
                let pause = vault.pause_after(if first { Duration::ZERO } else { busy }, found);
                let swept = match step {
                    Ok(SweepStep::More) => continue,
                    Ok(SweepStep::Done(delta)) => Ok(delta),
                    Err(error) => Err(error),
                };
                // Before another vault can be there to be told of.
                match &swept {
                    Ok(_) if first => {
                        shared.notes.send_replace(Notes::Read);
                    }
                    Err(error) if first => {
                        shared.notes.send_replace(Notes::Failed(error.to_string()));
                    }
                    _ => {}
                }
                break (swept.map(|delta| (delta, first)), pause);
            };
            match swept {
                Ok((delta, first)) => {
                    // Whoever was told that the notes could not be read asks again.
                    let again = (first && failed).then(IndexDelta::default);
                    failed = false;
                    // A window that is gone takes this sweep with it.
                    if delta.or(again).is_some_and(|delta| !tell.tell(&delta)) {
                        return;
                    }
                }
                // Busy or a storage hiccup: the next sweep reconciles.
                Err(_) => failed = *shared.notes.borrow() != Notes::Read,
            }
            tokio::time::sleep(pause).await;
            if !current() {
                return;
            }
        }
    }
}

/// Sends the webview what changed; false when it is gone.
pub trait Tell: Send + Sync + 'static {
    fn tell(&self, delta: &IndexDelta) -> bool;
}

impl<T: Fn(&IndexDelta) -> bool + Send + Sync + 'static> Tell for T {
    fn tell(&self, delta: &IndexDelta) -> bool {
        self(delta)
    }
}

fn left() -> CommandError {
    CommandError::new("NoVault", "The vault was closed meanwhile")
}

/// A device folder's storage. Desktop deletes go to the operating system's
/// trash; Android has none, so they go to the vault's fallback trash.
fn storage(path: &Path) -> Result<FolderStorage> {
    let storage = FolderStorage::new(path)?.watched();
    #[cfg(desktop)]
    let storage = storage.with_system_trash();
    Ok(storage)
}

fn locked<T>(mutex: &std::sync::Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::sync::Mutex;

    use rocky_core::VaultPath;
    use tauri::async_runtime::{block_on, spawn};

    use super::*;

    fn path(path: &str) -> VaultPath {
        VaultPath::new(path).unwrap()
    }

    /// A vault whose notes are not read yet.
    async fn listed() -> (tempfile::TempDir, OpenVault, u64) {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("Home.typ"), "#link(\"Ideas\")[i]").unwrap();
        fs::write(dir.path().join("Ideas.typ"), "ideas").unwrap();
        let open = OpenVault::default();
        let (_, generation) = open.list(open.ask(), dir.path()).await.unwrap();
        (dir, open, generation)
    }

    /// Lets everything else that can go on do so.
    async fn settle() {
        tokio::time::sleep(Duration::from_millis(50)).await;
    }

    #[test]
    fn what_needs_the_notes_waits_until_they_are_read() {
        block_on(async {
            let (_dir, open, generation) = listed().await;
            let waiting = spawn({
                let open = open.clone();
                async move {
                    let vault = open.turn("backlinks").await?;
                    Ok::<_, CommandError>(vault.backlinks(&path("Ideas.typ")).await?)
                }
            });
            settle().await;

            let vault = open.turn("readNote").await.unwrap();
            assert_eq!(vault.read_note(&path("Ideas.typ")).await.unwrap(), "ideas");
            drop(vault);
            assert!(!waiting.inner().is_finished());

            spawn(open.watch(generation, |_: &IndexDelta| true));
            assert_eq!(waiting.await.unwrap().unwrap(), [path("Home.typ")]);
        });
    }

    #[test]
    fn a_save_after_a_rename_that_waits_comes_after_it() {
        block_on(async {
            let (dir, open, generation) = listed().await;
            let done = Arc::new(Mutex::new(Vec::new()));
            let call = |name: &'static str| {
                let (open, done) = (open.clone(), done.clone());
                spawn(async move {
                    let _vault = open.turn(name).await.unwrap();
                    done.lock().unwrap().push(name);
                })
            };
            call("writeNote").await.unwrap();
            let rename = call("rename");
            settle().await;
            let save = call("writeFile");
            settle().await;
            assert_eq!(*done.lock().unwrap(), ["writeNote"]);

            spawn(open.clone().watch(generation, |_: &IndexDelta| true));
            rename.await.unwrap();
            save.await.unwrap();
            assert_eq!(*done.lock().unwrap(), ["writeNote", "rename", "writeFile"]);
            drop(dir);
        });
    }

    #[test]
    fn a_call_for_a_vault_that_was_left_does_nothing_in_the_next() {
        block_on(async {
            let (_dir, open, _) = listed().await;
            let waiting = spawn({
                let open = open.clone();
                async move {
                    open.turn("search")
                        .await
                        .err()
                        .map(|error| error.to_string())
                }
            });
            settle().await;

            let next = tempfile::tempdir().unwrap();
            open.open(next.path(), |_: &IndexDelta| true).await.unwrap();

            assert!(waiting.await.unwrap().unwrap().contains("closed"));
            assert!(open.turn("search").await.is_ok());
        });
    }

    #[test]
    fn the_vault_opened_at_the_start_is_the_one_the_webview_asks_for() {
        block_on(async {
            let dir = tempfile::tempdir().unwrap();
            let other = tempfile::tempdir().unwrap();
            let opened = || |_: &IndexDelta| true;
            let open = OpenVault::default();
            let count = || open.0.generation.load(Ordering::SeqCst);

            open.start(dir.path().to_owned(), opened());
            open.open(dir.path(), opened()).await.unwrap();
            assert_eq!(count(), 1);
            // Asked for again, as by a page that was loaded anew.
            open.open(dir.path(), opened()).await.unwrap();
            assert_eq!(count(), 2);

            open.start(dir.path().to_owned(), opened());
            open.open(other.path(), opened()).await.unwrap();
            assert_eq!(open.root(), Some(fs::canonicalize(other.path()).unwrap()));
            settle().await;
            assert_eq!(open.root(), Some(fs::canonicalize(other.path()).unwrap()));
        });
    }

    #[test]
    fn a_vault_slow_to_open_at_the_start_does_not_replace_the_one_opened_since() {
        block_on(async {
            let (slow, next) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
            let open = OpenVault::default();
            let answers = open.0.order.clone().read_owned().await;
            open.start(slow.path().to_owned(), |_: &IndexDelta| true);
            let asked = |path: &Path| {
                let (open, path) = (open.clone(), path.to_owned());
                spawn(async move { open.open(&path, |_: &IndexDelta| true).await })
            };
            let first = asked(slow.path());
            settle().await;
            let second = asked(next.path());
            settle().await;
            drop(answers);

            assert!(first.await.unwrap().is_err());
            assert!(second.await.unwrap().is_ok());
            assert_eq!(open.root(), Some(fs::canonicalize(next.path()).unwrap()));
        });
    }

    #[test]
    fn the_tree_made_at_the_start_is_not_given_once_it_changed() {
        block_on(async {
            let (_dir, open, _) = listed().await;
            open.make_tree().await;
            let made = open.0.tree.lock().unwrap().as_ref().unwrap().json.clone();
            assert_eq!(open.tree(None).await.unwrap(), made);

            open.make_tree().await;
            let mut vault = open.turn("createNote").await.unwrap();
            vault.create_note(&VaultPath::ROOT, "New").await.unwrap();
            drop(vault);
            assert!(open.tree(None).await.unwrap().contains("New.typ"));
        });
    }

    #[cfg(unix)]
    #[test]
    fn notes_that_cannot_be_read_fail_what_waits_for_them_until_they_can() {
        use std::os::unix::fs::PermissionsExt as _;

        block_on(async {
            let (dir, open, generation) = listed().await;
            let allow = |mode| {
                fs::set_permissions(dir.path(), fs::Permissions::from_mode(mode)).unwrap();
            };
            allow(0o000);
            if fs::read_dir(dir.path()).is_ok() {
                return; // Run by root, whom nothing is refused.
            }
            let told = Arc::new(Mutex::new(Vec::new()));
            let telling = told.clone();
            spawn(open.clone().watch(generation, move |delta: &IndexDelta| {
                telling.lock().unwrap().push(delta.clone());
                true
            }));

            assert!(open.turn("search").await.is_err());
            assert!(open.turn("readSettings").await.is_ok());

            allow(0o755);
            while open.turn("search").await.is_err() {
                settle().await;
            }
            settle().await;
            assert_eq!(*told.lock().unwrap(), [IndexDelta::default()]);
        });
    }
}
