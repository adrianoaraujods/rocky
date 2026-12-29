//! Hearing from Linux (inotify) which folders something changed in, so that a
//! sweep does not have to list the others.
//!
//! What it says is only good if it hears of everything, so a vault is watched
//! whole or not at all: one with a folder on a network drive, or with more
//! folders than Rocky's share of what Linux watches for a user, is not.
//!
//! What still gets past it, such as a write through a memory map, is found by
//! looking everywhere once in a while ([`LOOK_EVERYWHERE`]).

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::ops::Bound;
use std::os::fd::OwnedFd;
use std::os::unix::fs::MetadataExt as _;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use rustix::fs::inotify::{self, CreateFlags, ReadFlags, WatchFlags};
use rustix::io::Errno;

use crate::VaultPath;
use crate::storage::{Changed, Changes};

/// How often a vault is looked at everywhere, whatever Linux says of it.
const LOOK_EVERYWHERE: Duration = Duration::from_secs(120);

/// Room for a few hundred events at a time.
const EVENTS: usize = 32 * 1024;

/// The watches of one vault.
#[derive(Debug)]
pub(super) struct Watches {
    /// How many Rocky takes, and leaves the rest to other programs.
    most: usize,
    /// Whether they were asked for yet.
    begun: AtomicBool,
    /// `None` before that, and once the vault cannot be watched.
    watching: Mutex<Option<Watching>>,
}

#[derive(Debug)]
struct Watching {
    queue: Arc<OwnedFd>,
    /// Where events are read into, kept as this is done all the time.
    room: Vec<u8>,
    /// Where in the vault each watched folder or file is: at more than one
    /// place when links lead to it.
    watched: HashMap<i32, Vec<Place>>,
    places: BTreeMap<VaultPath, i32>,
    /// The links that lead nowhere yet, and where they are on the device. There
    /// is nothing to watch, so they are tried each time.
    broken: BTreeMap<VaultPath, PathBuf>,
    /// The filesystems known to tell of every change.
    devices: HashSet<u64>,
    looked_everywhere: Instant,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Place {
    path: VaultPath,
    /// Whether it is a file that a link in the vault leads to. What changes in
    /// it is not told of the folder that the link is in.
    linked_file: bool,
}

impl Watches {
    pub(super) fn new() -> Self {
        let share = fs::read_to_string("/proc/sys/fs/inotify/max_user_watches")
            .ok()
            .and_then(|most| most.trim().parse::<usize>().ok())
            .map_or(0, |most| most / 2);
        Self::of_at_most(share)
    }

    pub(super) fn of_at_most(most: usize) -> Self {
        Self {
            most,
            begun: AtomicBool::new(false),
            watching: Mutex::new(None),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Option<Watching>> {
        self.watching.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Watches the folder at `path`, which is about to be listed: what changes
    /// in it from now on is told, and the listing shows what did before.
    pub(super) fn folder(&self, path: &VaultPath, full: &Path) {
        self.add(path, full, false);
    }

    /// Watches the file that the link at `path` leads to, if any, before it is
    /// looked at.
    pub(super) fn linked_file(&self, path: &VaultPath, full: &Path) {
        self.add(path, full, true);
    }

    /// Many folders are listed at once, so Linux is asked without the lock. No
    /// one asks for [`changes`](Self::changes) meanwhile: a vault lists between
    /// two of these.
    fn add(&self, path: &VaultPath, full: &Path, linked_file: bool) {
        let Some(queue) = self.lock().as_ref().map(|all| all.queue.clone()) else {
            return;
        };
        let place = Place {
            path: path.clone(),
            linked_file,
        };
        let device = fs::metadata(full).map(|found| found.dev());
        let known = |device| {
            let watching = self.lock();
            watching
                .as_ref()
                .is_some_and(|all| all.devices.contains(&device))
        };
        let watch = match device {
            Ok(device) if !known(device) && !tells_all(full) => Err(Errno::NOTSUP),
            Ok(_) => watch(&queue, full, linked_file),
            Err(_) => Err(Errno::NOENT),
        };
        let mut watching = self.lock();
        let Some(all) = watching.as_mut() else {
            return;
        };
        all.devices.extend(device);
        match watch {
            Ok(watch) => all.add(place, watch),
            // If it was a folder, the one it was in tells that it is gone.
            Err(Errno::NOENT | Errno::NOTDIR) if linked_file => {
                all.broken.insert(place.path, full.to_owned());
            }
            // Gone, or not to be read: the folder it is in tells when that ends.
            Err(Errno::NOENT | Errno::NOTDIR | Errno::ACCESS) => {}
            // Gives back every watch.
            Err(_) => *watching = None,
        }
        if watching
            .as_ref()
            .is_some_and(|all| all.watched.len() > self.most)
        {
            *watching = None;
        }
    }

    /// What changed since the last call. The first one begins to watch: opening a
    /// vault does not wait for that, and the sweep after it looks everywhere.
    pub(super) fn changes(&self) -> Changes {
        let mut watching = self.lock();
        if !self.begun.swap(true, Ordering::Relaxed) {
            *watching = Watching::new();
            return match *watching {
                Some(_) => Changes::Anywhere,
                None => Changes::Unwatched,
            };
        }
        let changes = watching.as_mut().and_then(Watching::changes);
        if changes.is_none() {
            *watching = None;
        }
        changes.unwrap_or(Changes::Unwatched)
    }

    #[cfg(test)]
    fn count(&self) -> Option<usize> {
        self.lock().as_ref().map(|all| all.watched.len())
    }
}

impl Watching {
    fn new() -> Option<Self> {
        let queue = inotify::init(CreateFlags::NONBLOCK | CreateFlags::CLOEXEC).ok()?;
        Some(Self {
            queue: Arc::new(queue),
            room: Vec::with_capacity(EVENTS),
            watched: HashMap::new(),
            places: BTreeMap::new(),
            broken: BTreeMap::new(),
            devices: HashSet::new(),
            looked_everywhere: Instant::now(),
        })
    }

    fn add(&mut self, place: Place, watch: i32) {
        self.broken.remove(&place.path);
        let before = self.places.insert(place.path.clone(), watch);
        if let Some(before) = before.filter(|before| *before != watch)
            && let Some(places) = self.watched.get_mut(&before)
        {
            // The watch itself is left: what it is for may be somewhere else by
            // now, and just have been given the same one there.
            places.retain(|other| other.path != place.path);
        }
        let places = self.watched.entry(watch).or_default();
        if !places.contains(&place) {
            places.push(place);
        }
    }

    /// Takes `path` off what `watch` is for, and ends it with the last one.
    fn leave(&mut self, watch: i32, path: &VaultPath) {
        let Some(places) = self.watched.get_mut(&watch) else {
            return;
        };
        places.retain(|place| place.path != *path);
        if places.is_empty() {
            self.watched.remove(&watch);
            // It may have ended by itself, with its folder.
            let _ = inotify::remove_watch(&self.queue, watch);
        }
    }

    /// Forgets `path` and what is inside it: something else is there now, or
    /// nothing.
    fn forget(&mut self, path: &VaultPath) {
        for link in inside(&self.broken, path) {
            self.broken.remove(&link);
        }
        for place in inside(&self.places, path) {
            if let Some(watch) = self.places.remove(&place) {
                self.leave(watch, &place);
            }
        }
    }

    /// `None` when Linux does not say.
    fn changes(&mut self) -> Option<Changes> {
        let mut events = Vec::new();
        {
            let mut queue = inotify::Reader::new(&self.queue, self.room.spare_capacity_mut());
            loop {
                match queue.next() {
                    Ok(event) => {
                        let name = event
                            .file_name()
                            .and_then(|name| name.to_str().ok())
                            .map(str::to_owned);
                        let event = (event.wd(), event.events(), name);
                        // A log being written says the same over and over.
                        if events.last() != Some(&event) {
                            events.push(event);
                        }
                    }
                    Err(Errno::AGAIN) => break,
                    Err(Errno::INTR) => {}
                    Err(_) => return None,
                }
            }
        }
        let mut everywhere = self.looked_everywhere.elapsed() >= LOOK_EVERYWHERE;
        let mut changed = BTreeMap::new();
        for (watch, what, name) in events {
            // Linux had no room to keep all of them.
            everywhere |= what.intersects(ReadFlags::QUEUE_OVERFLOW | ReadFlags::UNMOUNT);
            for place in self.watched.get(&watch).cloned().unwrap_or_default() {
                everywhere |= self
                    .heard(&place, what, name.as_deref(), &mut changed)
                    .is_err();
            }
            if what.contains(ReadFlags::IGNORED) {
                for place in self.watched.remove(&watch).unwrap_or_default() {
                    if self.places.get(&place.path) == Some(&watch) {
                        self.places.remove(&place.path);
                    }
                }
            }
        }
        self.broken.retain(|path, full| {
            let broken = fs::metadata(full).is_err();
            if !broken {
                changed
                    .entry(path.parent().unwrap_or(VaultPath::ROOT))
                    .or_default();
            }
            broken
        });
        if everywhere {
            self.looked_everywhere = Instant::now();
            return Some(Changes::Anywhere);
        }
        let changed = changed.into_iter();
        Some(Changes::In(
            changed.map(|(path, anew)| Changed { path, anew }).collect(),
        ))
    }

    /// Adds to `changed` what `what` means for `place`. Fails when it cannot be
    /// told where to look.
    fn heard(
        &mut self,
        place: &Place,
        what: ReadFlags,
        name: Option<&str>,
        changed: &mut BTreeMap<VaultPath, bool>,
    ) -> crate::Result<()> {
        let mut look = |path: VaultPath, anew: bool| *changed.entry(path).or_default() |= anew;
        let path = &place.path;
        if what.intersects(ReadFlags::DELETE_SELF | ReadFlags::MOVE_SELF) || place.linked_file {
            // Another may be there by now, which the link to it does not tell.
            let Some(folder) = path.parent() else {
                return Err(crate::Error::NotFound(path.clone()));
            };
            look(folder, false);
            if !place.linked_file {
                look(path.clone(), true);
            }
            return Ok(());
        }
        if what.contains(ReadFlags::IGNORED) {
            return Ok(());
        }
        look(path.clone(), false);
        let Some(name) = name else {
            return Ok(());
        };
        // Of another name, it is not in the vault.
        let Ok(inside) = path.join(name) else {
            return Ok(());
        };
        let came = what.intersects(ReadFlags::CREATE | ReadFlags::MOVED_TO);
        if came || what.intersects(ReadFlags::DELETE | ReadFlags::MOVED_FROM) {
            self.forget(&inside);
        }
        // Another folder, or link to one, may have had this name until now. And
        // one that could not be read may have become one that can.
        if came || what.contains(ReadFlags::ATTRIB | ReadFlags::ISDIR) {
            look(inside, came);
        }
        Ok(())
    }
}

/// Has `queue` tell of the folder, or the file that a link leads to, at `full`.
fn watch(queue: &OwnedFd, full: &Path, linked_file: bool) -> Result<i32, Errno> {
    let mut flags = WatchFlags::ATTRIB
        | WatchFlags::MODIFY
        | WatchFlags::CLOSE_WRITE
        | WatchFlags::DELETE_SELF
        | WatchFlags::MOVE_SELF;
    if !linked_file {
        flags |= WatchFlags::CREATE
            | WatchFlags::DELETE
            | WatchFlags::MOVED_FROM
            | WatchFlags::MOVED_TO
            | WatchFlags::EXCL_UNLINK
            | WatchFlags::ONLYDIR;
    }
    inotify::add_watch(queue, full, flags)
}

/// The keys of `all` that are `path` or inside it.
fn inside<T>(all: &BTreeMap<VaultPath, T>, path: &VaultPath) -> Vec<VaultPath> {
    all.range::<str, _>((Bound::Included(path.as_str()), Bound::Unbounded))
        .map(|(place, _)| place)
        .take_while(|place| place.as_str().starts_with(path.as_str()))
        .filter(|place| place.starts_with(path))
        .cloned()
        .collect()
}

/// Whether Linux tells of everything that changes in the filesystem of `full`.
/// It does of those on the device's own disks, and not of those that other
/// devices or programs write to without it, such as a network drive.
fn tells_all(full: &Path) -> bool {
    /// As in `linux/magic.h` and `statfs(2)`.
    const LOCAL: [u32; 13] = [
        0x0000_ef53, // ext2, ext3 and ext4
        0x9123_683e, // Btrfs
        0x5846_5342, // XFS
        0xf2f5_2010, // F2FS
        0xca45_1a4e, // bcachefs
        0x2fc1_2fc1, // ZFS
        0x0102_1994, // tmpfs
        0x8584_58f6, // ramfs
        0x794c_7630, // overlayfs, of containers
        0x0000_4d44, // FAT
        0x2011_bab0, // exFAT
        0x7366_746e, // NTFS
        0x5265_4973, // ReiserFS
    ];
    rustix::fs::statfs(full).is_ok_and(|found| {
        #[allow(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            clippy::unnecessary_cast
        )]
        let kind = found.f_type as u32;
        LOCAL.contains(&kind)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{FolderStorage, Storage as _};

    fn watched(root: &Path, most: usize) -> FolderStorage {
        let mut storage = FolderStorage::new(root).unwrap();
        storage.watches = Some(Arc::new(Watches::of_at_most(most)));
        assert_eq!(storage.changes(), Changes::Anywhere);
        storage
    }

    fn list(storage: &FolderStorage, paths: &[&str]) {
        for path in paths {
            pollster::block_on(storage.list(&VaultPath::new(path).unwrap())).unwrap();
        }
    }

    #[test]
    fn a_vault_with_more_folders_than_its_share_is_not_watched_at_all() {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir_all(root.path().join("a/b")).unwrap();
        let storage = watched(root.path(), 2);

        list(&storage, &["", "a"]);
        assert_eq!(storage.changes(), Changes::In(Vec::new()));
        list(&storage, &["a/b"]);

        assert_eq!(storage.changes(), Changes::Unwatched);
        list(&storage, &[""]);
        assert_eq!(storage.changes(), Changes::Unwatched);
    }

    #[test]
    fn folders_that_are_gone_or_moved_give_their_watch_back() {
        let root = tempfile::tempdir().unwrap();
        let elsewhere = tempfile::tempdir().unwrap();
        for folder in ["a/b", "c/d", "e"] {
            fs::create_dir_all(root.path().join(folder)).unwrap();
        }
        let storage = watched(root.path(), 100);
        list(&storage, &["", "a", "a/b", "c", "c/d", "e"]);
        let watches = storage.watches.as_ref().unwrap();
        assert_eq!(watches.count(), Some(6));

        fs::remove_dir_all(root.path().join("a")).unwrap();
        fs::rename(root.path().join("c"), elsewhere.path().join("c")).unwrap();
        storage.changes();

        assert_eq!(watches.count(), Some(2));
    }

    #[test]
    fn more_changes_than_linux_keeps_mean_anywhere() {
        let most: usize = fs::read_to_string("/proc/sys/fs/inotify/max_queued_events")
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        // Set high here, it would take long.
        if most > 100_000 {
            return;
        }
        let root = tempfile::tempdir().unwrap();
        let storage = watched(root.path(), 100);
        list(&storage, &[""]);
        let (one, two) = (root.path().join("one"), root.path().join("two"));
        fs::write(&one, "").unwrap();
        for _ in 0..=most / 4 {
            fs::rename(&one, &two).unwrap();
            fs::rename(&two, &one).unwrap();
        }
        assert_eq!(storage.changes(), Changes::Anywhere);
        assert_eq!(storage.changes(), Changes::In(Vec::new()));
    }
}
