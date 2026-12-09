//! Recently opened vaults (spec #38, story 29): folders on the device,
//! most recent first, kept in the app's data folder across launches.

use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

/// How many vaults the list remembers.
const KEEP: usize = 10;

pub struct RecentVaults {
    /// Where the list is saved; `None` keeps it in memory only (launch tests).
    file: Option<PathBuf>,
    folders: Mutex<Vec<PathBuf>>,
}

impl RecentVaults {
    /// The list saved in `file`. A missing or unreadable file starts it
    /// empty.
    pub fn new(file: Option<PathBuf>) -> Self {
        let folders = file
            .as_ref()
            .and_then(|file| fs::read(file).ok())
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        Self {
            file,
            folders: Mutex::new(folders),
        }
    }

    /// The vault folders, most recently opened first.
    pub fn list(&self) -> Vec<PathBuf> {
        self.lock().clone()
    }

    /// Puts `folder` at the top of the list and saves it.
    pub fn record(&self, folder: PathBuf) -> std::io::Result<()> {
        let mut folders = self.lock();
        folders.retain(|known| *known != folder);
        folders.insert(0, folder);
        folders.truncate(KEEP);
        let Some(file) = &self.file else {
            return Ok(());
        };
        if let Some(parent) = file.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(file, serde_json::to_vec_pretty(&*folders)?)
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Vec<PathBuf>> {
        self.folders
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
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
        let recent = RecentVaults::new(Some(dir.path().join("recent-vaults.json")));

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
        let recent = RecentVaults::new(Some(dir.path().join("recent-vaults.json")));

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
        let recent = RecentVaults::new(Some(dir.path().join("recent-vaults.json")));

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
        let file = dir.path().join("data/recent-vaults.json");
        RecentVaults::new(Some(file.clone()))
            .record(folder("/home/me/Notes"))
            .unwrap();

        assert_eq!(
            RecentVaults::new(Some(file)).list(),
            [folder("/home/me/Notes")]
        );
    }

    #[test]
    fn an_unreadable_list_starts_empty() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("recent-vaults.json");
        std::fs::write(&file, "not json").unwrap();

        assert!(RecentVaults::new(Some(file)).list().is_empty());
    }

    #[test]
    fn without_a_file_the_list_lives_in_memory() {
        let recent = RecentVaults::new(None);

        recent.record(folder("/home/me/Notes")).unwrap();

        assert_eq!(recent.list(), [folder("/home/me/Notes")]);
    }
}
