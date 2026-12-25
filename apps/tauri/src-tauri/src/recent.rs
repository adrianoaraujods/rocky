//! Recently opened vaults (spec #38, story 29): folders on the device,
//! most recent first, and which of them was open when Rocky was last closed.
//! Kept in the app's data folder across launches.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;
use serde::de::DeserializeOwned;

/// How many vaults the list remembers.
const KEEP: usize = 10;

/// The recent vaults' file.
const LIST: &str = "recent-vaults.json";

/// The last vault's file: its folder, or null once the user left it.
const LAST: &str = "last-vault.json";

pub struct RecentVaults {
    /// Where the files are; `None` keeps all in memory only (launch tests).
    dir: Option<PathBuf>,
    vaults: Mutex<Vaults>,
}

struct Vaults {
    folders: Vec<PathBuf>,
    last: Option<PathBuf>,
}

impl RecentVaults {
    /// What is saved in `dir`. A missing or unreadable file is as an empty one.
    pub fn new(dir: Option<PathBuf>) -> Self {
        let vaults = Vaults {
            folders: read(dir.as_ref(), LIST),
            last: read(dir.as_ref(), LAST),
        };
        Self {
            dir,
            vaults: Mutex::new(vaults),
        }
    }

    /// The vault folders, most recently opened first.
    pub fn list(&self) -> Vec<PathBuf> {
        self.lock().folders.clone()
    }

    /// The vault opened last, unless it was forgotten since.
    pub fn last(&self) -> Option<PathBuf> {
        self.lock().last.clone()
    }

    /// Puts `folder` at the top of the list, as the last vault too, and saves
    /// both.
    pub fn record(&self, folder: PathBuf) -> io::Result<()> {
        let mut vaults = self.lock();
        vaults.folders.retain(|known| *known != folder);
        vaults.folders.insert(0, folder.clone());
        vaults.folders.truncate(KEEP);
        vaults.last = Some(folder);
        let list = self.save(LIST, &vaults.folders);
        self.save(LAST, &vaults.last).and(list)
    }

    /// Forgets which vault was the last; it stays in the list, which is saved
    /// too, as it may not have been when that vault was opened.
    pub fn forget_last(&self) -> io::Result<()> {
        let mut vaults = self.lock();
        self.save(LAST, &None::<PathBuf>)?;
        vaults.last = None;
        self.save(LIST, &vaults.folders)
    }

    /// Takes `folder` off the list, and forgets it as the last vault. When that
    /// can't be saved it stays in the list.
    pub fn remove(&self, folder: &Path) -> io::Result<()> {
        let mut vaults = self.lock();
        // First, so that a vault off the list is never opened at the start.
        // Always saved: the file may still name a vault from before a failure.
        vaults.last.take_if(|last| last == folder);
        self.save(LAST, &vaults.last)?;
        let mut folders = vaults.folders.clone();
        folders.retain(|known| known != folder);
        self.save(LIST, &folders)?;
        vaults.folders = folders;
        Ok(())
    }

    fn save(&self, name: &str, value: &impl Serialize) -> io::Result<()> {
        let Some(dir) = &self.dir else {
            return Ok(());
        };
        fs::create_dir_all(dir)?;
        fs::write(dir.join(name), serde_json::to_vec_pretty(value)?)
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Vaults> {
        self.vaults
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

fn read<T: DeserializeOwned + Default>(dir: Option<&PathBuf>, name: &str) -> T {
    dir.and_then(|dir| fs::read(dir.join(name)).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(path: &str) -> PathBuf {
        PathBuf::from(path)
    }

    #[test]
    fn opened_vaults_are_listed_most_recent_first() {
        let dir = tempfile::tempdir().unwrap();
        let recent = RecentVaults::new(Some(dir.path().to_owned()));

        recent.record(folder("/home/me/Notes")).unwrap();
        recent.record(folder("/home/me/Work")).unwrap();

        assert_eq!(
            recent.list(),
            [folder("/home/me/Work"), folder("/home/me/Notes")]
        );
    }

    #[test]
    fn reopening_a_vault_moves_it_to_the_top_without_repeating_it() {
        let dir = tempfile::tempdir().unwrap();
        let recent = RecentVaults::new(Some(dir.path().to_owned()));

        recent.record(folder("/home/me/Notes")).unwrap();
        recent.record(folder("/home/me/Work")).unwrap();
        recent.record(folder("/home/me/Notes")).unwrap();

        assert_eq!(
            recent.list(),
            [folder("/home/me/Notes"), folder("/home/me/Work")]
        );
    }

    #[test]
    fn only_the_latest_ten_are_kept() {
        let dir = tempfile::tempdir().unwrap();
        let recent = RecentVaults::new(Some(dir.path().to_owned()));

        for n in 1..=12 {
            recent.record(folder(&format!("/vaults/{n}"))).unwrap();
        }

        let listed = recent.list();
        assert_eq!(listed.len(), 10);
        assert_eq!(listed.first(), Some(&folder("/vaults/12")));
        assert_eq!(listed.last(), Some(&folder("/vaults/3")));
    }

    #[test]
    fn the_list_survives_a_restart() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path().join("data");
        RecentVaults::new(Some(data.clone()))
            .record(folder("/home/me/Notes"))
            .unwrap();

        assert_eq!(
            RecentVaults::new(Some(data)).list(),
            [folder("/home/me/Notes")]
        );
    }

    #[test]
    fn an_unreadable_list_starts_empty() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("recent-vaults.json"), "not json").unwrap();
        std::fs::write(dir.path().join("last-vault.json"), "not json").unwrap();

        let recent = RecentVaults::new(Some(dir.path().to_owned()));
        assert!(recent.list().is_empty());
        assert_eq!(recent.last(), None);
    }

    #[test]
    fn without_a_file_the_list_lives_in_memory() {
        let recent = RecentVaults::new(None);

        recent.record(folder("/home/me/Notes")).unwrap();

        assert_eq!(recent.list(), [folder("/home/me/Notes")]);
    }

    #[test]
    fn the_vault_opened_last_is_known_after_a_restart() {
        let dir = tempfile::tempdir().unwrap();
        let recent = RecentVaults::new(Some(dir.path().to_owned()));
        assert_eq!(recent.last(), None);

        recent.record(folder("/home/me/Notes")).unwrap();
        recent.record(folder("/home/me/Work")).unwrap();

        let restarted = RecentVaults::new(Some(dir.path().to_owned()));
        assert_eq!(restarted.last(), Some(folder("/home/me/Work")));
    }

    #[test]
    fn a_forgotten_last_vault_stays_in_the_list() {
        let dir = tempfile::tempdir().unwrap();
        let recent = RecentVaults::new(Some(dir.path().to_owned()));
        recent.record(folder("/home/me/Notes")).unwrap();

        recent.forget_last().unwrap();

        let restarted = RecentVaults::new(Some(dir.path().to_owned()));
        assert_eq!(restarted.last(), None);
        assert_eq!(restarted.list(), [folder("/home/me/Notes")]);
    }

    #[test]
    fn a_removed_vault_is_gone_after_a_restart_and_listed_when_opened_again() {
        let dir = tempfile::tempdir().unwrap();
        let start = || RecentVaults::new(Some(dir.path().to_owned()));
        let recent = start();
        recent.record(folder("/home/me/Notes")).unwrap();
        recent.record(folder("/home/me/Work")).unwrap();

        recent.remove(&folder("/home/me/Work")).unwrap();

        assert_eq!(recent.list(), [folder("/home/me/Notes")]);
        let restarted = start();
        assert_eq!(restarted.list(), [folder("/home/me/Notes")]);
        assert_eq!(restarted.last(), None);

        restarted.record(folder("/home/me/Work")).unwrap();
        assert_eq!(start().list().first(), Some(&folder("/home/me/Work")));
    }

    #[test]
    fn removing_another_vault_keeps_the_last_one() {
        let recent = RecentVaults::new(None);
        recent.record(folder("/home/me/Notes")).unwrap();
        recent.record(folder("/home/me/Work")).unwrap();

        recent.remove(&folder("/home/me/Notes")).unwrap();

        assert_eq!(recent.last(), Some(folder("/home/me/Work")));
    }

    #[test]
    fn a_vault_that_could_not_be_forgotten_is_once_it_is_removed() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path().join("data");
        let recent = RecentVaults::new(Some(data.clone()));
        recent.record(folder("/home/me/Notes")).unwrap();
        // While the folder is away, nothing can be saved in it.
        let away = dir.path().join("away");
        fs::rename(&data, &away).unwrap();
        fs::write(&data, "").unwrap();
        assert!(recent.forget_last().is_err());
        fs::remove_file(&data).unwrap();
        fs::rename(&away, &data).unwrap();

        recent.remove(&folder("/home/me/Notes")).unwrap();

        assert_eq!(RecentVaults::new(Some(data)).last(), None);
    }

    #[test]
    fn a_vault_not_listed_when_it_opened_is_once_the_user_leaves_it() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path().join("data");
        fs::write(&data, "").unwrap();
        let recent = RecentVaults::new(Some(data.clone()));
        assert!(recent.record(folder("/home/me/Notes")).is_err());
        fs::remove_file(&data).unwrap();

        recent.forget_last().unwrap();

        let restarted = RecentVaults::new(Some(data));
        assert_eq!(restarted.list(), [folder("/home/me/Notes")]);
        assert_eq!(restarted.last(), None);
    }

    #[test]
    fn a_vault_whose_removal_is_not_saved_stays_in_the_list() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path().join("data");
        let recent = RecentVaults::new(Some(data.clone()));
        recent.record(folder("/home/me/Notes")).unwrap();
        // A file where the folder was: nothing can be saved in it.
        fs::remove_dir_all(&data).unwrap();
        fs::write(&data, "").unwrap();

        assert!(recent.remove(&folder("/home/me/Notes")).is_err());

        assert_eq!(recent.list(), [folder("/home/me/Notes")]);
    }
}
