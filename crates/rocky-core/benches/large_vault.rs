//! What a large vault costs: opening it, the watcher's sweeps, and the calls
//! that look at every note. Run with `cargo bench -p rocky-core`.
//!
//! `ROCKY_BENCH_NOTES` (default 10,000) sets the number of notes; there are
//! half as many images, of `ROCKY_BENCH_IMAGE_KB` (default 50) each, and
//! `ROCKY_BENCH_WORKBOOKS` (default 1,000) spreadsheets. The vault is made in a
//! temporary folder and removed afterwards.
//!
//! `ROCKY_BENCH_VAULT` names a folder to open instead, such as one that
//! `tooling/perf/make-vault.mjs` made. It is only read.

#[cfg(target_arch = "wasm32")]
fn main() {}

#[cfg(not(target_arch = "wasm32"))]
fn main() {
    native::run();
}

#[cfg(not(target_arch = "wasm32"))]
mod native {
    use std::fmt::Write as _;
    use std::fs;
    use std::hint::black_box;
    use std::path::Path;
    use std::time::{Duration, Instant};

    use pollster::block_on;
    use rocky_core::{FileVersion, FolderStorage, SweepStep, Vault, VaultPath};

    /// Two sheets with links, a chart, a picture and comments.
    const WORKBOOK: &[u8] = include_bytes!("../tests/support/workbook.xlsx");

    /// Notes in one folder.
    const FOLDER: usize = 50;

    fn setting(name: &str, default: usize) -> usize {
        std::env::var(name)
            .ok()
            .and_then(|value| value.parse().ok())
            .unwrap_or(default)
    }

    /// Times `call`, best of `runs`.
    fn time<T>(name: &str, runs: usize, mut call: impl FnMut() -> T) -> T {
        let mut best = f64::INFINITY;
        let mut last = None;
        for _ in 0..runs {
            let start = Instant::now();
            let value = black_box(call());
            best = best.min(start.elapsed().as_secs_f64() * 1000.0);
            last = Some(value);
        }
        println!("{name:<34}{best:>12.2} ms");
        last.expect("at least one run")
    }

    fn note_path(note: usize) -> String {
        format!(
            "Area {}/Topic {}/Note {note}.typ",
            note / FOLDER / 20,
            note / FOLDER
        )
    }

    fn make(root: &Path, notes: usize, image: &[u8]) {
        fs::write(root.join("lib.typ"), "#let helper(body) = body\n").expect("write a note");
        for note in 0..notes {
            let mut text =
                format!("/*---\ntitle: Title of {note}\naliases: [alias-{note}]\ntags: [bench]\n");
            text.push_str("---*/\n#import \"../../lib.typ\"\n#lib.helper[x]\n");
            if note % 2 == 0 {
                let _ = writeln!(text, "#image(\"Note {note}.typ.png\")\n");
            }
            for section in 0..5 {
                let _ = writeln!(text, "= Section {section} <s{section}>\n");
                for _ in 0..4 {
                    text.push_str(
                        "Lorem ipsum dolor sit amet, _consectetur_ adipiscing elit, sed do \
                         *eiusmod* tempor incididunt ut labore et dolore magna aliqua. ",
                    );
                }
                let target = (note * 31 + section * 977) % notes;
                let _ = writeln!(text, "\n#link(\"Note {target}\")[a link]\n");
            }
            let path = root.join(note_path(note));
            fs::create_dir_all(path.parent().expect("a folder")).expect("make a folder");
            fs::write(&path, text).expect("write a note");
            // Each folder shows a note of another one.
            if note % FOLDER == 7 {
                let settings = format!("{{\"items\":[\"/{}\"]}}", note_path(note / 2));
                fs::write(path.with_file_name(".rocky.json"), settings).expect("write settings");
            }
            if note % 2 == 0 {
                let path = root.join(format!("{}.png", note_path(note)));
                fs::write(path, image).expect("write an image");
            }
        }
    }

    /// What opening and watching the vault in `folder` costs.
    fn existing(folder: &Path) {
        let open = || block_on(Vault::open(FolderStorage::new(folder).unwrap())).unwrap();
        time("open, listed only", 3, || {
            block_on(Vault::open_listed(FolderStorage::new(folder).unwrap())).unwrap()
        });
        let storage = FolderStorage::new(folder).unwrap().watched();
        let mut listed = block_on(Vault::open_listed(storage)).unwrap();
        let mut longest = Duration::ZERO;
        time("first sweep of one only listed", 1, || {
            loop {
                let start = Instant::now();
                let step = block_on(listed.sweep_step()).unwrap();
                longest = longest.max(start.elapsed());
                if step != SweepStep::More {
                    break;
                }
            }
        });
        println!("    its longest step took {} ms", longest.as_millis());
        let mut vault = time("open", 3, open);
        time("rescan", 3, || block_on(vault.rescan()).unwrap());
        let storage = FolderStorage::new(folder).unwrap().watched();
        let mut watched = block_on(Vault::open(storage)).unwrap();
        time("first sweep, to watch", 1, || {
            while block_on(watched.sweep_step()).unwrap() == SweepStep::More {}
        });
        time("sweep, watched", 3, || {
            block_on(watched.sweep_step()).unwrap()
        });
        let tree = time("tree", 3, || vault.tree());
        let json = time("tree as JSON", 3, || serde_json::to_string(&tree).unwrap());
        println!("    which is {} MB", json.len() / 1_000_000);
        time("list_notes", 3, || vault.list_notes());
        time("list_properties", 3, || vault.list_properties());
        time("search, no match", 3, || {
            block_on(vault.search("nothing like it")).unwrap()
        });
    }

    pub fn run() {
        if let Some(folder) = std::env::var_os("ROCKY_BENCH_VAULT") {
            return existing(Path::new(&folder));
        }
        let notes = setting("ROCKY_BENCH_NOTES", 10_000);
        let image = vec![7u8; setting("ROCKY_BENCH_IMAGE_KB", 50) * 1024];
        let folder = tempfile::tempdir().expect("a temporary folder");
        make(folder.path(), notes, &image);
        let workbooks = setting("ROCKY_BENCH_WORKBOOKS", 1_000);
        for workbook in 0..workbooks {
            let path = folder
                .path()
                .join(format!("Sheets {}/{workbook}.xlsx", workbook / FOLDER));
            fs::create_dir_all(path.parent().expect("a folder")).expect("make a folder");
            fs::write(path, WORKBOOK).expect("write a workbook");
        }
        // Files that just changed are read on every sweep until they settle.
        let settled = Duration::from_millis(FileVersion::SETTLED_AFTER_MS + 100);
        std::thread::sleep(settled);
        println!(
            "{notes} notes, {} images of {} KB, {workbooks} workbooks",
            notes / 2,
            image.len() / 1024
        );

        let open = || block_on(Vault::open(FolderStorage::new(folder.path()).unwrap())).unwrap();
        let mut vault = time("open", 3, open);
        let middle = VaultPath::new(&note_path(notes / 2)).unwrap();

        time("rescan, nothing changed", 3, || {
            assert_eq!(block_on(vault.rescan()).unwrap(), None);
        });
        let mut edit = 0;
        time("rescan, one note changed", 3, || {
            edit += 1;
            fs::write(
                folder.path().join(middle.as_str()),
                format!("= Edit {edit}"),
            )
            .unwrap();
            assert_eq!(block_on(vault.rescan()).unwrap().unwrap().changed.len(), 1);
        });
        time("tree", 3, || vault.tree());
        let mut revision = vault.tree_since(None).revision;
        time("tree, one note added", 3, || {
            edit += 1;
            let added = VaultPath::new("Area 0").unwrap();
            block_on(vault.create_note(&added, &format!("Added {edit}"))).unwrap();
            let changes = vault.tree_since(Some(&revision));
            assert!(changes.whole.is_none());
            revision = changes.revision;
        });
        time("resolve_link", 3, || vault.resolve_link(&middle, "Note 42"));
        time("list_notes", 3, || vault.list_notes());
        time("list_properties", 3, || vault.list_properties());
        let every_line = time("search, one letter", 3, || {
            block_on(vault.search("e")).unwrap()
        });
        let lines = every_line.iter().flat_map(|result| &result.matches);
        let size: usize = lines.map(|found| found.context.len()).sum();
        println!("    which finds {} MB of text", size / 1024 / 1024);
        time("search, no match", 3, || {
            block_on(vault.search("nothing like it")).unwrap()
        });
        time("search, rare", 3, || {
            block_on(vault.search("title of 4242")).unwrap()
        });
        time("backlinks", 1, || {
            block_on(vault.backlinks(&middle)).unwrap()
        });
        time("rename preview", 1, || {
            block_on(vault.rename_rewrites(&middle, "Renamed")).unwrap()
        });
        let child = time("first child of a note", 1, || {
            block_on(vault.create_child_note(&middle, "Child")).unwrap()
        });
        println!("    which moves {} links", child.rewrites.len());

        let area = VaultPath::new("Area 0").unwrap();
        let into = VaultPath::new("Area 1").unwrap();
        let lib = VaultPath::new("lib.typ").unwrap();
        let moved = time("move preview, a shared module", 1, || {
            block_on(vault.move_rewrites(&lib, &into)).unwrap()
        });
        println!("    which moves {} links", moved.len());
        let moved = time("move preview, 1,000 notes", 1, || {
            block_on(vault.move_rewrites(&area, &into)).unwrap()
        });
        println!("    which moves {} links", moved.len());
        time("move 1,000 notes", 1, || {
            block_on(vault.move_to(&area, &into)).unwrap()
        });
        time("update those links", 1, || {
            block_on(vault.apply_link_rewrites(&moved)).unwrap()
        });
        let renamed = time("rename preview, a shared module", 1, || {
            block_on(vault.rename_rewrites(&lib, "tools")).unwrap()
        });
        block_on(vault.rename(&lib, "tools")).unwrap();
        time("update the links to it", 1, || {
            block_on(vault.apply_link_rewrites(&renamed)).unwrap()
        });
    }
}
