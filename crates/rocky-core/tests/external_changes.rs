//! External changes (issue #60): the watcher's sweep reconciles the index
//! with storage and reports what changed as index deltas — paths, never file
//! bytes. Every test runs natively and on wasm32.

mod support;

use rocky_core::{
    IndexDelta, MemoryStorage, Resolution, Storage as _, SweepStep, Vault, VaultPath,
};
use support::async_test;

fn path(path: &str) -> VaultPath {
    VaultPath::new(path).unwrap()
}

fn storage(files: &[(&str, &str)]) -> MemoryStorage {
    MemoryStorage::with_files(files.iter().map(|(path, text)| (*path, text.as_bytes())))
}

fn resolve(vault: &Vault<MemoryStorage>, from: &str, target: &str) -> Resolution {
    vault.resolve_link(&path(from), target).resolution
}

async_test! {
    // Editing a file outside Rocky reports the changed path, as an index
    // delta: the path, not the note's new bytes.
    async fn an_external_edit_reports_the_changed_path() {
        let storage = storage(&[("Notes.typ", "= First")]);
        let mut vault = Vault::open(storage.clone()).await.unwrap();

        // Another tool writes the note.
        storage.write(&path("Notes.typ"), b"= Second").await.unwrap();

        assert_eq!(
            vault.rescan().await.unwrap(),
            Some(IndexDelta {
                changed: vec![path("Notes.typ")],
                ..Default::default()
            })
        );
        // The next sweep has nothing left to report.
        assert_eq!(vault.rescan().await.unwrap(), None);
    }

    // An external edit re-indexes the note: its new aliases resolve and its
    // old ones do not, which only a rebuilt index can do.
    async fn an_external_edit_reindexes_the_notes_aliases() {
        let storage = storage(&[(
            "Tips.typ",
            "/*---\naliases: [csharp]\n---*/\n= Tips\n",
        )]);
        let mut vault = Vault::open(storage.clone()).await.unwrap();
        assert_eq!(resolve(&vault, "Tips.typ", "csharp"), Resolution::Resolved(path("Tips.typ")));

        storage
            .write(
                &path("Tips.typ"),
                b"/*---\naliases: [sharpness]\n---*/\n= Tips\n",
            )
            .await
            .unwrap();

        assert_eq!(
            vault.rescan().await.unwrap(),
            Some(IndexDelta {
                changed: vec![path("Tips.typ")],
                ..Default::default()
            })
        );
        assert_eq!(resolve(&vault, "Tips.typ", "csharp"), Resolution::Missing);
        assert_eq!(
            resolve(&vault, "Tips.typ", "sharpness"),
            Resolution::Resolved(path("Tips.typ"))
        );
    }

    // A file or folder created outside Rocky appears in the index and the
    // tree, reported as added paths.
    async fn an_external_add_appears_in_the_index() {
        let storage = storage(&[]);
        let mut vault = Vault::open(storage.clone()).await.unwrap();

        storage.write(&path("New.typ"), b"= New").await.unwrap();
        storage.write(&path("Docs/guide.pdf"), b"%PDF").await.unwrap();

        assert_eq!(
            vault.rescan().await.unwrap(),
            Some(IndexDelta {
                added: vec![
                    path("Docs"),
                    path("Docs/guide.pdf"),
                    path("New.typ")
                ],
                ..Default::default()
            })
        );
        let tree = vault.tree();
        let names: Vec<_> = tree.children.iter().map(|child| child.name.as_str()).collect();
        assert_eq!(names, ["Docs", "New.typ"]);
    }

    // A file or folder deleted outside Rocky leaves the index, reported as
    // removed paths: the folder and everything inside it.
    async fn an_external_delete_leaves_the_index() {
        let storage = storage(&[
            ("Keep.typ", ""),
            ("Gone/Inside.typ", ""),
            ("Gone/Notes.typ", ""),
        ]);
        let mut vault = Vault::open(storage.clone()).await.unwrap();

        storage.delete(&path("Gone")).await.unwrap();

        assert_eq!(
            vault.rescan().await.unwrap(),
            Some(IndexDelta {
                removed: vec![path("Gone"), path("Gone/Inside.typ"), path("Gone/Notes.typ")],
                ..Default::default()
            })
        );
        let tree = vault.tree();
        let names: Vec<_> = tree.children.iter().map(|child| child.name.as_str()).collect();
        assert_eq!(names, ["Keep.typ"]);
    }

    // A missing or stale index is rebuilt automatically: changes that piled
    // up behind Rocky's back are reconciled in one sweep, and the tree
    // matches storage afterwards.
    async fn a_stale_index_is_rebuilt_from_storage() {
        let storage = storage(&[("Old.typ", "")]);
        let mut vault = Vault::open(storage.clone()).await.unwrap();

        // Files change behind Rocky's back, in several steps.
        storage.delete(&path("Old.typ")).await.unwrap();
        storage.write(&path("Fresh.typ"), b"").await.unwrap();
        storage.write(&path("More/Deep.typ"), b"").await.unwrap();

        assert_eq!(
            vault.rescan().await.unwrap(),
            Some(IndexDelta {
                added: vec![path("Fresh.typ"), path("More"), path("More/Deep.typ")],
                removed: vec![path("Old.typ")],
                ..Default::default()
            })
        );
        let tree = vault.tree();
        let names: Vec<_> = tree.children.iter().map(|child| child.name.as_str()).collect();
        assert_eq!(names, ["More", "Fresh.typ"]);
    }

    // Rocky's own writes keep the index in step, so the watcher never
    // reports them as external changes.
    async fn rockys_own_writes_are_not_external_changes() {
        let storage = storage(&[("Ideas.typ", "")]);
        let mut vault = Vault::open(storage.clone()).await.unwrap();

        let created = vault.create_note(&VaultPath::ROOT, "New").await.unwrap();
        vault.write_note(&created, "= New\n").await.unwrap();
        let folder = vault.create_folder(&VaultPath::ROOT, "Docs").await.unwrap();
        vault
            .write_note(&folder.join("Inside.typ").unwrap(), "")
            .await
            .unwrap();
        vault.rename(&created, "Renamed").await.unwrap();
        vault.trash(&path("Ideas.typ")).await.unwrap();

        assert_eq!(vault.rescan().await.unwrap(), None);
    }

    // An external edit to a note Rocky has open in the index is seen even
    // when its size does not change: the content, not the size, decides.
    async fn an_external_edit_of_the_same_size_is_still_changed() {
        let storage = storage(&[("Notes.typ", "= One")]);
        let mut vault = Vault::open(storage.clone()).await.unwrap();

        storage.write(&path("Notes.typ"), b"= Two").await.unwrap();

        assert_eq!(
            vault.rescan().await.unwrap(),
            Some(IndexDelta {
                changed: vec![path("Notes.typ")],
                ..Default::default()
            })
        );
    }

    // Images are dependencies too (issue #68): fingerprint every indexed file,
    // not only notes, so an external image edit reaches its open dependents.
    async fn an_external_image_edit_reports_the_changed_path() {
        let storage = storage(&[
            ("Home.typ", "#image(\"logo.png\")"),
            ("logo.png", "first"),
        ]);
        let mut vault = Vault::open(storage.clone()).await.unwrap();

        storage.write(&path("logo.png"), b"other").await.unwrap();

        assert_eq!(
            vault.rescan().await.unwrap(),
            Some(IndexDelta {
                changed: vec![path("logo.png")],
                ..Default::default()
            })
        );
        assert_eq!(vault.dependents(&path("logo.png")), [path("Home.typ")]);
    }

    // The watcher's sweep goes in steps, with Rocky's own calls in between:
    // whatever the step it falls between, a sweep never undoes or reports
    // them, and still reports what changed outside.
    async fn calls_between_the_steps_of_a_sweep_are_kept() {
        for call_after in 0.. {
            let storage = storage(&[
                ("Area/Edited.typ", "= Before"),
                ("Area/Moved.typ", "= Moved"),
                ("Area/Trashed.typ", "= Trashed"),
                ("Folder/Inside.typ", "= Inside"),
                ("Outside.typ", "= Before"),
            ]);
            let mut vault = Vault::open(storage.clone()).await.unwrap();
            storage.write(&path("Outside.typ"), b"= After").await.unwrap();
            storage.write(&path("Folder/New.typ"), b"= New").await.unwrap();

            let mut steps = 0;
            let delta = loop {
                if steps == call_after {
                    vault.write_note(&path("Area/Edited.typ"), "= After <a>").await.unwrap();
                    vault.rename(&path("Area/Moved.typ"), "There").await.unwrap();
                    vault.trash(&path("Area/Trashed.typ")).await.unwrap();
                    vault.rename(&path("Folder"), "Renamed").await.unwrap();
                    vault.create_note(&VaultPath::ROOT, "Made").await.unwrap();
                }
                steps += 1;
                match vault.sweep_step().await.unwrap() {
                    SweepStep::More => {}
                    SweepStep::Done(delta) => break delta.unwrap(),
                }
            };
            assert!(delta.changed.contains(&path("Outside.typ")));
            assert!(delta.removed.is_empty(), "{:?}", delta.removed);
            if steps <= call_after {
                // The call would have come after the whole sweep.
                assert!(steps > 3);
                break;
            }
            // What moved with the folder is found by the next sweep, if not
            // by this one.
            vault.rescan().await.unwrap();
            assert_eq!(vault.rescan().await.unwrap(), None);
            let notes: Vec<_> = vault.list_notes().into_iter().map(|note| note.path).collect();
            assert_eq!(
                notes,
                [
                    path("Area/Edited.typ"),
                    path("Area/There.typ"),
                    path("Made.typ"),
                    path("Outside.typ"),
                    path("Renamed/Inside.typ"),
                    path("Renamed/New.typ"),
                ]
            );
            assert_eq!(vault.note_headings(&path("Area/Edited.typ")).len(), 1);
            assert_eq!(vault.search("After").await.unwrap().len(), 2);
        }
    }

    // A note saved while another program deletes its folder brings the folder
    // back, so neither is reported as gone.
    async fn a_folder_brought_back_by_a_save_during_a_sweep_stays() {
        let storage = storage(&[("Folder/Open.typ", "= Open"), ("Folder/Gone.typ", "")]);
        let mut vault = Vault::open(storage.clone()).await.unwrap();
        storage.delete(&path("Folder")).await.unwrap();

        // The root is listed, without the folder.
        assert_eq!(vault.sweep_step().await.unwrap(), SweepStep::More);
        vault.write_note(&path("Folder/Open.typ"), "= Saved").await.unwrap();
        let delta = loop {
            if let SweepStep::Done(delta) = vault.sweep_step().await.unwrap() {
                break delta;
            }
        };

        assert_eq!(
            delta,
            Some(IndexDelta {
                removed: vec![path("Folder/Gone.typ")],
                ..Default::default()
            })
        );
        assert_eq!(vault.rescan().await.unwrap(), None);
    }

    async fn a_folder_made_again_during_a_sweep_stays() {
        let storage = storage(&[("Folder/Gone.typ", "")]);
        let mut vault = Vault::open(storage.clone()).await.unwrap();
        storage.delete(&path("Folder")).await.unwrap();

        assert_eq!(vault.sweep_step().await.unwrap(), SweepStep::More);
        vault.create_folder(&VaultPath::ROOT, "Folder").await.unwrap();
        while vault.sweep_step().await.unwrap() == SweepStep::More {}

        vault.create_note(&path("Folder"), "New").await.unwrap();
    }

    async fn a_folder_that_comes_and_goes_during_a_sweep_is_not_added() {
        let storage = storage(&[("Notes.typ", "")]);
        let mut vault = Vault::open(storage.clone()).await.unwrap();
        storage.create_folder(&path("Passing")).await.unwrap();

        assert_eq!(vault.sweep_step().await.unwrap(), SweepStep::More);
        storage.delete(&path("Passing")).await.unwrap();
        loop {
            if let SweepStep::Done(delta) = vault.sweep_step().await.unwrap() {
                assert_eq!(delta, None);
                break;
            }
        }
    }
}
