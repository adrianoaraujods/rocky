//! Converting an Obsidian drawing to an `.excalidraw` file (ADR-0038). Every
//! test runs natively and on wasm32.

mod support;

use std::cell::Cell;
use std::rc::Rc;

use rocky_core::{
    DirEntry, Error, MemoryStorage, Resolution, Result, Stat, Storage, Vault, VaultPath,
};
use support::async_test;

const ON: &str = r#"{ "enabledPlugins": ["markdown", "excalidraw"] }"#;

fn path(path: &str) -> VaultPath {
    VaultPath::new(path).unwrap()
}

const ORIGINAL: &str = "---\n\nexcalidraw-plugin: parsed\naliases: [Blueprint]\n\n---\n# Excalidraw Data\n## Text Elements\nRoof ^a1\n\n%%\n## Drawing\n```json\n{}\n```\n%%\n";

/// The new drawing, with an element for each of `links`.
fn drawing(links: &[&str]) -> String {
    let elements: Vec<String> = links
        .iter()
        .map(|link| format!(r#"{{"id":"a","type":"rectangle","link":"{link}"}}"#))
        .collect();
    format!(
        r#"{{"properties":{{"aliases":["Blueprint"]}},"type":"excalidraw","elements":[{}]}}"#,
        elements.join(",")
    )
}

/// A disk that can fail one change, or stop at one as when the app is closed.
#[derive(Clone, Default)]
struct Faulty {
    files: MemoryStorage,
    changes: Rc<Cell<usize>>,
    fails_at: Rc<Cell<Option<usize>>>,
    stops: Rc<Cell<bool>>,
    /// What another program saves as a change fails, and where.
    saved_then: Rc<Cell<Option<(&'static str, &'static str)>>>,
}

impl Faulty {
    fn new(files: &[(&str, &str)]) -> Self {
        let settings = [(".rocky/settings.json", ON)];
        let all = settings.iter().chain(files);
        Self {
            files: MemoryStorage::with_files(all.map(|(at, text)| (*at, text.as_bytes()))),
            ..Self::default()
        }
    }

    async fn change(&self) -> Result<()> {
        let at = self.changes.get();
        self.changes.set(at + 1);
        match self.fails_at.get() {
            Some(fails) if at == fails || (self.stops.get() && at > fails) => {
                if let Some((at, text)) = self.saved_then.take() {
                    self.files.write(&path(at), text.as_bytes()).await?;
                }
                Err(Error::Storage("the disk is full".into()))
            }
            _ => Ok(()),
        }
    }

    async fn text(&self, at: &str) -> Option<String> {
        let bytes = self.files.read(&path(at)).await.unwrap()?;
        Some(String::from_utf8(bytes).unwrap())
    }

    /// Every file but Rocky's own.
    async fn all(&self) -> Vec<(String, String)> {
        let mut found = Vec::new();
        let mut folders = vec![VaultPath::ROOT];
        while let Some(folder) = folders.pop() {
            for entry in self.files.list(&folder).await.unwrap() {
                let at = folder.join(&entry.name).unwrap();
                match self.files.read(&at).await.unwrap() {
                    Some(bytes) => found.push((at.to_string(), String::from_utf8(bytes).unwrap())),
                    None if entry.name != ".rocky" => folders.push(at),
                    None => {}
                }
            }
        }
        found.sort();
        found
    }
}

impl Storage for Faulty {
    async fn read(&self, path: &VaultPath) -> Result<Option<Vec<u8>>> {
        self.files.read(path).await
    }
    async fn write(&self, path: &VaultPath, bytes: &[u8]) -> Result<()> {
        self.change().await?;
        self.files.write(path, bytes).await
    }
    async fn create_folder(&self, path: &VaultPath) -> Result<()> {
        self.change().await?;
        self.files.create_folder(path).await
    }
    async fn delete(&self, path: &VaultPath) -> Result<()> {
        self.change().await?;
        self.files.delete(path).await
    }
    async fn list(&self, path: &VaultPath) -> Result<Vec<DirEntry>> {
        self.files.list(path).await
    }
    async fn stat(&self, path: &VaultPath) -> Result<Option<Stat>> {
        self.files.stat(path).await
    }
}

async fn convert<S: Storage>(vault: &mut Vault<S>, at: &str, new: &str) -> Result<VaultPath> {
    let hash = vault.content_hash(&path(at)).await?.unwrap();
    vault.convert_drawing(&path(at), &hash, new).await
}

fn leads<S: Storage>(vault: &Vault<S>, from: &str, target: &str) -> Option<String> {
    match vault.resolve_link(&path(from), target).resolution {
        Resolution::Resolved(found) => Some(found.to_string()),
        _ => None,
    }
}

/// The target of each link in the note at `at`, and where it leads.
async fn links<S: Storage>(vault: &Vault<S>, at: &str) -> Vec<(String, Option<String>)> {
    let found = vault.links(&path(at)).await.unwrap();
    let targets = found.into_iter().map(|link| link.target);
    targets
        .map(|target| (target.clone(), leads(vault, at, &target)))
        .collect()
}

const USES: &str = "![[Plan.excalidraw|300x200]] [[Blueprint]] [the plan](Work/Plan.excalidraw.md) [[Plan.excalidraw.md#^frame=f1|roof]] [[/Work/Plan.excalidraw.md]]\n";

async_test! {
    async fn the_new_file_takes_the_place_of_the_original_and_its_links() {
        let disk = Faulty::new(&[
            ("Work/Plan.excalidraw.md", ORIGINAL),
            ("Uses.md", USES),
            ("Costs.csv", "[[Work/Plan.excalidraw.md]],1\n"),
            ("Table.typ", "#link(\"/Work/Plan.excalidraw.md\")[x]\n"),
        ]);
        let mut vault = Vault::open(disk.clone()).await.unwrap();
        let own = drawing(&["[[Plan.excalidraw.md#^a1]]", "[[Uses]]"]);

        let plan = vault.drawing_conversion(&path("Work/Plan.excalidraw.md"), &own).await.unwrap();
        assert_eq!(plan.path, path("Work/Plan.excalidraw"));
        let parts: Vec<_> = plan.parts.iter().map(|one| (one.note.as_str(), one.target.as_str())).collect();
        assert_eq!(parts, [
            ("Uses.md", "Plan.excalidraw.md#^frame=f1"),
            ("Work/Plan.excalidraw.md", "Plan.excalidraw.md#^a1"),
        ]);
        let planned: Vec<_> = plan.rewrites.iter().map(|one| one.note.as_str()).collect();
        assert_eq!(planned, ["Table.typ", "Uses.md", "Uses.md", "Uses.md", "Costs.csv", "Work/Plan.excalidraw"]);
        // Nothing is written yet.
        assert_eq!(disk.changes.get(), 0);

        let to = convert(&mut vault, "Work/Plan.excalidraw.md", &own).await.unwrap();
        assert_eq!(to, path("Work/Plan.excalidraw"));
        assert_eq!(disk.text("Work/Plan.excalidraw").await.unwrap(), drawing(&["[[Plan.excalidraw#^a1]]", "[[Uses]]"]));
        assert_eq!(disk.text("Work/Plan.excalidraw.md").await, None);
        assert_eq!(
            disk.text("Uses.md").await.unwrap(),
            "![[Plan.excalidraw|300x200]] [[Blueprint]] [the plan](Plan.excalidraw) [[Plan.excalidraw#^frame=f1|roof]] [[Plan.excalidraw]]\n"
        );
        for (target, found) in links(&vault, "Uses.md").await {
            assert_eq!(found.as_deref(), Some("Work/Plan.excalidraw"), "{target}");
        }
        assert_eq!(vault.sheet_backlinks(&to).len(), 1);
        assert_eq!(vault.backlinks(&to).await.unwrap(), [path("Table.typ"), path("Uses.md")]);

        // Restored, the original takes no link from the new drawing.
        let trashed = vault.trashed().await.unwrap();
        assert_eq!(trashed.len(), 1);
        vault.restore(&trashed[0].path).await.unwrap();
        assert_eq!(disk.text("Work/Plan.excalidraw.md").await.unwrap(), ORIGINAL);
        assert_eq!(leads(&vault, "Uses.md", "Plan.excalidraw").as_deref(), Some("Work/Plan.excalidraw"));
        assert_eq!(leads(&vault, "Uses.md", "Blueprint").as_deref(), Some("Work/Plan.excalidraw"));
    }

    async fn both_names_of_an_original_give_the_same_file() {
        for (from, to) in [("Plan.md", "Plan.excalidraw"), ("Plan.excalidraw.md", "Plan.excalidraw"), ("Plan/Plan.md", "Plan/Plan.excalidraw")] {
            let disk = Faulty::new(&[(from, ORIGINAL), ("Uses.md", "[[Blueprint]] ![[Plan]]\n")]);
            let mut vault = Vault::open(disk.clone()).await.unwrap();
            assert_eq!(convert(&mut vault, from, &drawing(&[])).await.unwrap(), path(to));
            assert_eq!(leads(&vault, "Uses.md", "Plan").as_deref(), Some(to));
        }
    }

    async fn a_note_with_the_new_name_keeps_its_links() {
        let disk = Faulty::new(&[
            ("Plan.md", "Words\n"),
            ("Plan.excalidraw.md", ORIGINAL),
            ("Uses.md", "[[Plan]]\n"),
        ]);
        let mut vault = Vault::open(disk.clone()).await.unwrap();
        convert(&mut vault, "Plan.excalidraw.md", &drawing(&[])).await.unwrap();
        for (target, found) in links(&vault, "Uses.md").await {
            assert_eq!(found.as_deref(), Some("Plan.md"), "{target}");
        }
    }

    async fn what_cannot_be_converted_is_refused_with_nothing_written() {
        let taken = [("Plan.md", ORIGINAL), ("Plan.excalidraw", "{\"mine\": 1}"), ("Words.md", "Words\n")];
        let disk = Faulty::new(&taken);
        let mut vault = Vault::open(disk.clone()).await.unwrap();
        assert_eq!(
            convert(&mut vault, "Plan.md", &drawing(&[])).await,
            Err(Error::AlreadyExists(path("Plan.excalidraw")))
        );
        assert_eq!(
            vault.drawing_conversion(&path("Plan.md"), &drawing(&[])).await.unwrap_err(),
            Error::AlreadyExists(path("Plan.excalidraw"))
        );
        assert_eq!(
            convert(&mut vault, "Words.md", &drawing(&[])).await,
            Err(Error::NotANote(path("Words.md")))
        );
        for damaged in ["", "{", "{\"type\":\"excalidraw\"}"] {
            assert!(convert(&mut vault, "Plan.md", damaged).await.is_err());
        }
        assert_eq!(disk.changes.get(), 0);

        // The file there has no drawing in it, so links stay with the original.
        assert_eq!(leads(&vault, "Words.md", "Plan").as_deref(), Some("Plan.md"));
    }

    async fn a_new_file_that_the_vault_would_not_show_is_refused() {
        let settings = r#"{ "enabledPlugins": ["markdown", "excalidraw"], "ignore": ["*.excalidraw"] }"#;
        let disk = Faulty::new(&[("Plan.md", ORIGINAL)]);
        disk.files.write(&path(".rocky/settings.json"), settings.as_bytes()).await.unwrap();
        let mut vault = Vault::open(disk.clone()).await.unwrap();
        let error = convert(&mut vault, "Plan.md", &drawing(&[])).await.unwrap_err();
        assert!(error.to_string().contains("ignore"), "{error}");
        assert_eq!(disk.changes.get(), 0);
    }

    async fn a_stopped_conversion_tells_of_each_part_once() {
        let own = drawing(&["[[Plan#^a1]]"]);
        let disk = Faulty::new(&[("Plan.md", ORIGINAL)]);
        let vault = Vault::open(disk.clone()).await.unwrap();
        let first = vault.drawing_conversion(&path("Plan.md"), &own).await.unwrap();
        disk.files.write(&path("Plan.excalidraw"), own.as_bytes()).await.unwrap();
        let vault = Vault::open(disk.clone()).await.unwrap();
        let again = vault.drawing_conversion(&path("Plan.md"), &own).await.unwrap();
        assert_eq!(first.parts.len(), 1);
        assert_eq!(again.parts, first.parts);
    }

    async fn an_original_that_changed_since_it_was_read_stays() {
        let disk = Faulty::new(&[("Plan.md", ORIGINAL), ("Uses.md", "[x](Plan.md)\n")]);
        let mut vault = Vault::open(disk.clone()).await.unwrap();
        let hash = vault.content_hash(&path("Plan.md")).await.unwrap().unwrap();
        let edited = ORIGINAL.replace("Roof", "Garden");
        disk.files.write(&path("Plan.md"), edited.as_bytes()).await.unwrap();
        let before = disk.all().await;
        let error = vault.convert_drawing(&path("Plan.md"), &hash, &drawing(&[])).await.unwrap_err();
        assert!(error.to_string().contains("changed meanwhile"), "{error}");
        assert_eq!(disk.all().await, before);
    }

    async fn a_step_that_fails_leaves_all_as_it_was() {
        let files = [
            ("Plan.md", "Words\n"),
            ("Plan.excalidraw.md", ORIGINAL),
            ("A.md", "[x](Plan.excalidraw.md) [[Plan]]\n"),
            ("B.md", "[[Plan.excalidraw]] [[Plan.excalidraw.md]]\n"),
            ("C.csv", "[[Plan.excalidraw.md]]\n"),
            (".rocky.json", r#"{"templates":{"drawing":"/Plan.excalidraw.md"}}"#),
        ];
        let mut failed = 0;
        for at in 0.. {
            let disk = Faulty::new(&files);
            let before = disk.all().await;
            let mut vault = Vault::open(disk.clone()).await.unwrap();
            disk.fails_at.set(Some(at));
            let done = convert(&mut vault, "Plan.excalidraw.md", &drawing(&[])).await;
            if done.is_ok() {
                if disk.changes.get() <= at {
                    break;
                }
                // The original was in the trash by then.
                assert_eq!(disk.text("Plan.excalidraw.md").await, None);
                assert_eq!(disk.text(".rocky/trash/Plan.excalidraw.md").await.unwrap(), ORIGINAL);
                continue;
            }
            failed += 1;
            assert_eq!(disk.all().await, before, "change {at}");
            for (note, target, to) in [
                ("A.md", "Plan.excalidraw.md", "Plan.excalidraw.md"),
                ("A.md", "Plan", "Plan.md"),
                ("B.md", "Plan.excalidraw", "Plan.excalidraw.md"),
            ] {
                assert_eq!(leads(&vault, note, target).as_deref(), Some(to), "change {at}: {target}");
            }
            // Nothing is in the way of trying again.
            disk.fails_at.set(None);
            convert(&mut vault, "Plan.excalidraw.md", &drawing(&[])).await.unwrap();
        }
        assert!(failed >= 5, "{failed}");
    }

    async fn a_drawing_that_is_a_folder_note_still_is_that() {
        let files = [("Work/Plan.excalidraw.md", ORIGINAL), ("Work/.rocky.json", r#"{"index":"Plan.excalidraw.md"}"#)];
        let disk = Faulty::new(&files);
        let mut vault = Vault::open(disk.clone()).await.unwrap();
        convert(&mut vault, "Work/Plan.excalidraw.md", &drawing(&[])).await.unwrap();
        assert_eq!(vault.folder_note(&path("Work")), Some(path("Work/Plan.excalidraw")));
        assert_eq!(disk.text("Work/.rocky.json").await.unwrap(), r#"{"index":"Plan.excalidraw"}"#);
    }

    async fn a_new_drawing_that_another_program_changed_stays_when_a_step_fails() {
        const THEIRS: &str = r#"{"type":"excalidraw","elements":[{"id":"theirs","link":"[[Uses]]"}]}"#;
        let disk = Faulty::new(&[("Plan.md", ORIGINAL), ("Uses.md", "[x](Plan.md)\n")]);
        let mut vault = Vault::open(disk.clone()).await.unwrap();
        // The new file is the first change, and the link to it the second.
        disk.fails_at.set(Some(1));
        disk.saved_then.set(Some(("Plan.excalidraw", THEIRS)));
        let error = convert(&mut vault, "Plan.md", &drawing(&[])).await.unwrap_err().to_string();
        assert_eq!(disk.text("Plan.excalidraw").await.as_deref(), Some(THEIRS));
        assert_eq!(disk.text("Plan.md").await.as_deref(), Some(ORIGINAL));
        assert_eq!(disk.text("Uses.md").await.unwrap(), "[x](Plan.md)\n");
        assert!(error.contains("the disk is full"), "{error}");
        assert!(error.contains("\"Plan.excalidraw\" stays"), "{error}");
        // The vault knows what is in it now.
        assert_eq!(links(&vault, "Plan.excalidraw").await, [("Uses".into(), Some("Uses.md".into()))]);
    }

    async fn an_app_closed_at_any_step_leaves_the_original_and_links_that_work() {
        for original in ["Plan.md", "Plan.excalidraw.md"] {
            let a = format!("[x]({original}) [[Blueprint]]\n");
            let b = format!("[[{}]] ![[{original}|40]]\n", original.trim_end_matches(".md"));
            let files = [(original, ORIGINAL), ("A.md", a.as_str()), ("B.md", b.as_str())];
            let mut stopped = 0;
            for at in 0.. {
                let disk = Faulty::new(&files);
                let mut vault = Vault::open(disk.clone()).await.unwrap();
                disk.fails_at.set(Some(at));
                disk.stops.set(true);
                let done = convert(&mut vault, original, &drawing(&[])).await;
                if done.is_ok() && disk.changes.get() <= at {
                    break;
                }
                disk.fails_at.set(None);
                let mut vault = Vault::open(disk.clone()).await.unwrap();
                let there = disk.text(original).await;
                if done.is_err() {
                    stopped += 1;
                    assert_eq!(there.as_deref(), Some(ORIGINAL), "change {at}");
                }
                for note in ["A.md", "B.md"] {
                    for (target, found) in links(&vault, note).await {
                        assert!(
                            found.as_deref() == Some("Plan.excalidraw") || found.as_deref() == Some(original),
                            "change {at}: {target} leads to {found:?}"
                        );
                    }
                }
                // Converting again goes on from there.
                if there.is_some() {
                    convert(&mut vault, original, &drawing(&[])).await.unwrap();
                    assert_eq!(disk.text(original).await, None);
                    for note in ["A.md", "B.md"] {
                        for (target, found) in links(&vault, note).await {
                            assert_eq!(found.as_deref(), Some("Plan.excalidraw"), "{target}");
                        }
                    }
                }
            }
            assert!(stopped >= 4, "{stopped}");
        }
    }
}
