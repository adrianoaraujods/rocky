//! The system's other programs: a file's default app, and the file manager.
//! Both take a path on the device that a command has checked, wait for what the
//! system answers, and so run off the main thread.

use std::path::Path;

type Result = std::result::Result<(), String>;

const NO_APP: &str = "the system has no app for it, or the app did not start";

/// Opens the file at `path` in the app the system has for it.
#[cfg(target_os = "linux")]
pub fn open(path: &Path) -> Result {
    use std::time::Duration;

    path.metadata().map_err(|error| error.to_string())?;
    // `xdg-open` tells that there is no app only by how it ends, which can take
    // longer than the 250 ms the opener plugin looks. It may also run the app
    // itself and end with it, so this does not wait for ever.
    open::that_detached_with_timeout(path, Duration::from_secs(5)).map_err(|error| {
        // Only the command and its exit code, which say nothing to the user.
        eprintln!("rocky: {error}");
        NO_APP.into()
    })
}

/// Opens the file at `path` in the app the system has for it.
#[cfg(not(target_os = "linux"))]
pub fn open(path: &Path) -> Result {
    tauri_plugin_opener::open_path(path, None::<&str>)
        .map_err(|error| format!("{NO_APP} ({error})"))
}

/// Shows the file or folder at `path` in the system's file manager, selected in
/// the folder that holds it.
#[cfg(target_os = "linux")]
pub fn show(path: &Path) -> Result {
    show_with(path, select, open)
}

/// Shows the file or folder at `path` in the system's file manager, selected in
/// the folder that holds it.
#[cfg(not(target_os = "linux"))]
pub fn show(path: &Path) -> Result {
    tauri_plugin_opener::reveal_item_in_dir(path).map_err(|error| error.to_string())
}

/// Has the file manager `select` what is at `path`, or opens its folder with
/// `open_folder` where none can.
#[cfg(target_os = "linux")]
fn show_with(
    path: &Path,
    select: impl FnOnce(&Path) -> Result,
    open_folder: impl FnOnce(&Path) -> Result,
) -> Result {
    // Of a link, not of what it leads to. A file manager would not say.
    path.symlink_metadata().map_err(|error| error.to_string())?;
    select(path).or_else(|error| match path.parent() {
        Some(folder) => open_folder(folder),
        None => Err(error),
    })
}

/// Asks the desktop's file manager over D-Bus. The opener plugin does too, but it
/// shows what a link leads to instead of the link.
#[cfg(target_os = "linux")]
fn select(path: &Path) -> Result {
    use gtk::gio::{self, prelude::FileExt as _};
    use gtk::glib::ToVariant as _;

    let uri = gio::File::for_path(path).uri().to_string();
    gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE)
        .and_then(|bus| {
            bus.call_sync(
                Some("org.freedesktop.FileManager1"),
                "/org/freedesktop/FileManager1",
                "org.freedesktop.FileManager1",
                "ShowItems",
                Some(&(vec![uri], "").to_variant()),
                None,
                gio::DBusCallFlags::NONE,
                // The bus's own limit: the file manager may have to start.
                -1,
                gio::Cancellable::NONE,
            )
        })
        .map(drop)
        .map_err(|error| error.to_string())
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use std::cell::RefCell;

    use super::*;

    #[test]
    fn what_no_file_manager_can_select_has_its_folder_opened() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("Work");
        std::fs::create_dir(&folder).unwrap();
        let opened = RefCell::new(Vec::new());
        let open = |folder: &Path| {
            opened.borrow_mut().push(folder.to_path_buf());
            Ok(())
        };

        show_with(&folder, |_| Ok(()), open).unwrap();
        assert!(opened.borrow().is_empty());
        show_with(&folder, |_| Err("no file manager".into()), open).unwrap();
        assert_eq!(*opened.borrow(), [dir.path()]);
        let failed = show_with(&folder, |_| Err("no".into()), |_| Err("no app".into()));
        assert_eq!(failed, Err("no app".into()));
    }

    #[test]
    fn what_is_gone_from_the_disk_is_neither_opened_nor_shown() {
        let dir = tempfile::tempdir().unwrap();
        let gone = dir.path().join("Gone.pdf");
        assert!(open(&gone).unwrap_err().contains("No such file"));
        let shown = show_with(&gone, |_| panic!("asked"), |_| panic!("opened"));
        assert!(shown.unwrap_err().contains("No such file"));
    }

    #[test]
    fn a_link_that_leads_nowhere_can_still_be_shown() {
        let dir = tempfile::tempdir().unwrap();
        let link = dir.path().join("Link.pdf");
        std::os::unix::fs::symlink(dir.path().join("Gone.pdf"), &link).unwrap();
        show_with(
            &link,
            |asked| {
                assert_eq!(asked, link);
                Ok(())
            },
            |_| panic!("opened"),
        )
        .unwrap();
    }
}
