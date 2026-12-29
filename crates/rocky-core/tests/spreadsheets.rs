//! Links in spreadsheets (spec #108): cells that link to a note are listed with
//! its backlinks, and follow a rename or move without anything else in the file
//! changing. `support/workbook.xlsx` has a chart, a picture, comments, names,
//! links to `Notes/Ideas.md`, to the web and to a place in itself. Every test
//! runs natively and on wasm32.

mod support;

use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;
use std::rc::Rc;

use miniz_oxide::deflate::compress_to_vec;
use miniz_oxide::inflate::decompress_to_vec;
use rocky_core::{
    DirEntry, Error, FileVersion, LinkRewrite, MemoryStorage, NodeKind, Result, Stat, Storage,
    SweepStep, Vault, VaultPath,
};
use support::async_test;

const WORKBOOK: &[u8] = include_bytes!("support/workbook.xlsx");
const ON: &[u8] = br#"{ "enabledPlugins": ["markdown"] }"#;
const RELS: &str = "xl/worksheets/_rels/sheet1.xml.rels";
const RELS_2: &str = "xl/worksheets/_rels/sheet2.xml.rels";

fn path(path: &str) -> VaultPath {
    VaultPath::new(path).unwrap()
}

fn storage(files: &[(&str, &[u8])]) -> MemoryStorage {
    let settings = [(".rocky/settings.json", ON)];
    MemoryStorage::with_files(settings.iter().chain(files).copied())
}

async fn vault(files: &[(&str, &[u8])]) -> Vault<MemoryStorage> {
    Vault::open(storage(files)).await.unwrap()
}

/// The vault most tests use: the workbook, and the notes it links to.
async fn with_workbook(bytes: &[u8]) -> Vault<MemoryStorage> {
    vault(&[
        ("Costs.xlsx", bytes),
        ("Notes/Ideas.md", b"# Old plans\n"),
        ("Notes/R & D's note.md", b""),
    ])
    .await
}

async fn bytes<S: Storage>(vault: &Vault<S>, at: &str) -> Vec<u8> {
    vault.storage().read(&path(at)).await.unwrap().unwrap()
}

async fn text(vault: &Vault<MemoryStorage>, at: &str) -> String {
    String::from_utf8(bytes(vault, at).await).unwrap()
}

/// The cells that link to `target`, as `file!sheet!cell`.
fn cells<S: Storage>(vault: &Vault<S>, target: &str) -> Vec<String> {
    let found = vault.sheet_backlinks(&path(target)).into_iter();
    found
        .map(|one| match one.sheet {
            Some(sheet) => format!("{}!{sheet}!{}", one.path, one.cell),
            None => format!("{}!{}", one.path, one.cell),
        })
        .collect()
}

fn unread<S: Storage>(vault: &Vault<S>) -> Vec<String> {
    let found = vault.unread_links().into_iter();
    found
        .map(|one| format!("{} {}", one.path, one.reason))
        .collect()
}

fn shown(rewrites: &[LinkRewrite]) -> Vec<String> {
    let rewrites = rewrites.iter();
    rewrites
        .map(|one| format!("{}: {} -> {}", one.note, one.old_target, one.new_target))
        .collect()
}

/// Renames as the app does: the preview first, then the links.
async fn rename<S: Storage>(vault: &mut Vault<S>, from: &str, name: &str) -> Result<()> {
    let rewrites = vault.rename_rewrites(&path(from), name).await?;
    vault.rename(&path(from), name).await?;
    vault.apply_link_rewrites(&rewrites).await
}

async fn move_to(vault: &mut Vault<MemoryStorage>, from: &str, folder: &str) -> Vec<String> {
    let folder = path(folder);
    let rewrites = vault.move_rewrites(&path(from), &folder).await.unwrap();
    vault.move_to(&path(from), &folder).await.unwrap();
    vault.apply_link_rewrites(&rewrites).await.unwrap();
    shown(&rewrites)
}

fn number(bytes: &[u8], at: usize, size: usize) -> usize {
    let bytes = bytes[at..at + size].iter().rev();
    bytes.fold(0, |number, byte| number << 8 | usize::from(*byte))
}

/// A part of a zip archive, all of it still packed.
#[derive(PartialEq)]
struct Part {
    name: String,
    /// Its entry in the directory, but for the offset.
    entry: Vec<u8>,
    header: Vec<u8>,
    data: Vec<u8>,
}

fn parts(bytes: &[u8]) -> Vec<Part> {
    let end = bytes.len() - 22;
    assert_eq!(&bytes[end..end + 4], b"PK\x05\x06");
    let mut at = number(bytes, end + 16, 4);
    let mut parts = Vec::new();
    for _ in 0..number(bytes, end + 10, 2) {
        let name = number(bytes, at + 28, 2);
        let next = at + 46 + name + number(bytes, at + 30, 2) + number(bytes, at + 32, 2);
        let local = number(bytes, at + 42, 4);
        let data = local + 30 + number(bytes, local + 26, 2) + number(bytes, local + 28, 2);
        parts.push(Part {
            name: String::from_utf8(bytes[at + 46..at + 46 + name].to_vec()).unwrap(),
            entry: [&bytes[at..at + 42], &bytes[at + 46..next]].concat(),
            header: bytes[local..data].to_vec(),
            data: bytes[data..data + number(bytes, at + 20, 4)].to_vec(),
        });
        at = next;
    }
    assert_eq!(at, end);
    parts
}

/// The text of the part `name`, unpacked, with its checksum looked at.
fn part(bytes: &[u8], name: &str) -> String {
    let parts = parts(bytes);
    let part = parts.iter().find(|part| part.name == name).unwrap();
    let whole = match number(&part.entry, 10, 2) {
        0 => part.data.clone(),
        _ => decompress_to_vec(&part.data).unwrap(),
    };
    assert_eq!(number(&part.entry, 16, 4), crc32fast::hash(&whole) as usize);
    assert_eq!(number(&part.entry, 24, 4), whole.len());
    String::from_utf8(whole).unwrap()
}

/// The parts that are not the very same bytes in `after`, which has the same
/// ones in the same order.
fn changed_parts(before: &[u8], after: &[u8]) -> Vec<String> {
    let (before, after) = (parts(before), parts(after));
    assert_eq!(before.len(), after.len());
    let mut changed = Vec::new();
    for (before, after) in before.into_iter().zip(after) {
        assert_eq!(before.name, after.name);
        if before != after {
            changed.push(before.name);
        }
    }
    changed
}

/// How the parts of a made-up package are written.
#[derive(Clone, Copy, PartialEq)]
enum Zip {
    Stored,
    /// Packed, with the sizes after the data, as programs that stream do.
    Streamed,
    Encrypted,
}

fn zip(files: &[(&str, &str)], how: Zip) -> Vec<u8> {
    let (mut all, mut directory) = (b"before".to_vec(), Vec::new());
    for (name, text) in files {
        let packed = match how {
            Zip::Streamed => compress_to_vec(text.as_bytes(), 1),
            _ => text.as_bytes().to_vec(),
        };
        let local = all.len() as u32;
        let (flags, method) = match how {
            Zip::Stored => (0u16, 0u16),
            Zip::Streamed => (8, 8),
            Zip::Encrypted => (1, 0),
        };
        let mut sizes = Vec::new();
        for size in [
            crc32fast::hash(text.as_bytes()),
            packed.len() as u32,
            text.len() as u32,
        ] {
            sizes.extend(size.to_le_bytes());
        }
        let mut common = [flags.to_le_bytes(), method.to_le_bytes()].concat();
        common.extend([1, 2, 3, 4]);
        let name_length = (name.len() as u16).to_le_bytes();
        all.extend(b"PK\x03\x04\x14\0");
        all.extend(&common);
        all.extend(if how == Zip::Streamed {
            vec![0; 12]
        } else {
            sizes.clone()
        });
        all.extend(name_length);
        all.extend([4, 0]);
        all.extend(name.as_bytes());
        all.extend(b"\x99\x99\0\0");
        all.extend(&packed);
        if how == Zip::Streamed {
            all.extend(b"PK\x07\x08");
            all.extend(&sizes);
        }
        directory.extend(b"PK\x01\x02\x14\0\x14\0");
        directory.extend(&common);
        directory.extend(&sizes);
        directory.extend(name_length);
        directory.extend([0; 12]);
        directory.extend(local.to_le_bytes());
        directory.extend(name.as_bytes());
    }
    let start = all.len() as u32;
    all.extend(&directory);
    all.extend(b"PK\x05\x06\0\0\0\0");
    all.extend(
        [files.len() as u16, files.len() as u16]
            .map(u16::to_le_bytes)
            .concat(),
    );
    all.extend((directory.len() as u32).to_le_bytes());
    all.extend(start.to_le_bytes());
    all.extend([0, 0]);
    all
}

const OFFICE: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

fn link(id: &str, target: &str) -> String {
    format!(
        "<Relationship Id=\"{id}\" Type=\"{OFFICE}/hyperlink\" Target=\"{target}\" TargetMode=\"External\"/>"
    )
}

fn relationships(inner: &str) -> String {
    format!("<?xml version=\"1.0\"?>\n<Relationships>{inner}</Relationships>")
}

/// A workbook with one sheet, whose XML and relationships are given.
fn workbook(sheet: &str, rels: &str, how: Zip) -> Vec<u8> {
    with_last(sheet, rels, "last.bin", how)
}

/// The same, with `last` as the name of its last part.
fn with_last(sheet: &str, rels: &str, last: &str, how: Zip) -> Vec<u8> {
    let root = relationships(&format!(
        "<Relationship Id=\"a\" Type=\"{OFFICE}/officeDocument\" Target=\"/xl/workbook.xml\"/>"
    ));
    let of_workbook = relationships(&format!(
        "<Relationship Id=\"s\" Type=\"{OFFICE}/worksheet\" Target=\"worksheets/sheet1.xml\"/>"
    ));
    zip(
        &[
            ("_rels/.rels", &root),
            (
                "xl/workbook.xml",
                "<x:workbook><x:sheets><x:sheet name=\"R &amp; D\" sheetId=\"1\" r:id=\"s\"/></x:sheets></x:workbook>",
            ),
            ("xl/_rels/workbook.xml.rels", &of_workbook),
            ("xl/worksheets/sheet1.xml", sheet),
            (RELS, rels),
            (last, "the end"),
        ],
        how,
    )
}

/// What another program saves, and where.
type Save = (VaultPath, Vec<u8>);

/// Memory storage with versions, that notes what is read, and can have
/// something happen to a file just after it is read, or refuse to write.
#[derive(Clone)]
struct Watched {
    files: MemoryStorage,
    clock: Rc<Cell<u64>>,
    modified: Rc<RefCell<BTreeMap<VaultPath, u64>>>,
    reads: Rc<RefCell<Vec<String>>>,
    replace_after_read: Rc<RefCell<Vec<Save>>>,
    refuses: Rc<Cell<bool>>,
    /// The size every file is said to have.
    size: Rc<Cell<Option<u64>>>,
    unreadable: Rc<Cell<bool>>,
}

impl Watched {
    fn new(files: &[(&str, &[u8])]) -> Self {
        Self {
            files: storage(files),
            clock: Rc::default(),
            modified: Rc::default(),
            reads: Rc::default(),
            replace_after_read: Rc::default(),
            refuses: Rc::default(),
            size: Rc::default(),
            unreadable: Rc::default(),
        }
    }

    fn sheets_read(&self) -> usize {
        let reads = self.reads.take();
        reads.iter().filter(|path| path.ends_with(".xlsx")).count()
    }

    async fn put(&self, path: &VaultPath, bytes: &[u8]) {
        self.clock.set(self.clock.get() + 1);
        let now = self.clock.get();
        self.modified.borrow_mut().insert(path.clone(), now);
        self.files.write(path, bytes).await.unwrap();
    }
}

impl Storage for Watched {
    async fn read(&self, path: &VaultPath) -> Result<Option<Vec<u8>>> {
        self.reads.borrow_mut().push(path.to_string());
        if self.unreadable.get() && path.as_str().ends_with(".xlsx") {
            return Err(Error::Storage("in use".into()));
        }
        let found = self.files.read(path).await;
        let next = {
            let mut waiting = self.replace_after_read.borrow_mut();
            let at = waiting.iter().position(|(one, _)| one == path);
            at.map(|at| waiting.remove(at))
        };
        if let Some((path, bytes)) = next {
            self.put(&path, &bytes).await;
        }
        found
    }

    async fn write(&self, path: &VaultPath, bytes: &[u8]) -> Result<()> {
        if self.refuses.get() {
            return Err(Error::Storage("the disk is full".into()));
        }
        self.put(path, bytes).await;
        Ok(())
    }

    async fn create_folder(&self, path: &VaultPath) -> Result<()> {
        self.files.create_folder(path).await
    }

    async fn delete(&self, path: &VaultPath) -> Result<()> {
        self.files.delete(path).await
    }

    async fn rename(&self, from: &VaultPath, to: &VaultPath) -> Result<()> {
        self.files.rename(from, to).await
    }

    async fn list(&self, folder: &VaultPath) -> Result<Vec<DirEntry>> {
        let mut entries = self.files.list(folder).await?;
        for entry in &mut entries {
            let path = folder.join(&entry.name)?;
            let size = self.files.stat(&path).await?.map_or(0, |stat| stat.size);
            entry.version = Some(FileVersion {
                size: self.size.get().unwrap_or(size),
                modified: self.modified.borrow().get(&path).copied().unwrap_or(0),
                changed: 0,
                settled: true,
            });
        }
        Ok(entries)
    }

    async fn stat(&self, path: &VaultPath) -> Result<Option<Stat>> {
        self.files.stat(path).await
    }
}

const NOTES: (&str, &[u8]) = ("Notes/Ideas.md", b"");

async_test! {
    async fn the_cells_that_link_to_a_note_are_named_by_sheet() {
        let vault = with_workbook(WORKBOOK).await;
        assert_eq!(
            cells(&vault, "Notes/Ideas.md"),
            ["Costs.xlsx!Budget!B2", "Costs.xlsx!Budget!B5", "Costs.xlsx!My sheet!A1"]
        );
        assert_eq!(cells(&vault, "Notes/R & D's note.md"), ["Costs.xlsx!My sheet!D7"]);
        assert!(unread(&vault).is_empty());
        // A spreadsheet does not become a note.
        assert!(vault.backlinks(&path("Notes/Ideas.md")).await.unwrap().is_empty());
        assert_eq!(vault.list_notes().len(), 2);
        let tree = vault.tree();
        let node = tree.children.iter().find(|node| node.name == "Costs.xlsx").unwrap();
        assert_eq!(node.kind, NodeKind::File);
    }

    async fn a_rename_changes_only_the_links_in_a_workbook() {
        let mut vault = with_workbook(WORKBOOK).await;
        let ideas = path("Notes/Ideas.md");
        let rewrites = vault.rename_rewrites(&ideas, "Plans & more").await.unwrap();
        let expected = "./Notes/Ideas.md -> ./Notes/Plans & more.md";
        assert_eq!(shown(&rewrites), vec![format!("Costs.xlsx: {expected}"); 3]);

        rename(&mut vault, "Notes/Ideas.md", "Plans & more").await.unwrap();

        let after = bytes(&vault, "Costs.xlsx").await;
        assert_eq!(changed_parts(WORKBOOK, &after), [RELS, RELS_2]);
        for name in [RELS, RELS_2] {
            let expected =
                part(WORKBOOK, name).replace("Notes\\Ideas.md", "Notes/Plans%20&amp;%20more.md");
            assert_eq!(part(&after, name), expected);
        }
        assert_eq!(cells(&vault, "Notes/Plans & more.md").len(), 3);
        // The index has what the file says.
        let reopened = Vault::open(vault.storage().clone()).await.unwrap();
        assert_eq!(cells(&reopened, "Notes/Plans & more.md").len(), 3);
    }

    async fn moving_a_note_or_its_folder_updates_the_links() {
        let mut vault = with_workbook(WORKBOOK).await;
        vault.create_folder(&VaultPath::ROOT, "Old").await.unwrap();
        assert_eq!(
            move_to(&mut vault, "Notes", "Old").await,
            [
                "Costs.xlsx: ./Notes/Ideas.md -> ./Old/Notes/Ideas.md",
                "Costs.xlsx: ./Notes/Ideas.md -> ./Old/Notes/Ideas.md",
                "Costs.xlsx: ./Notes/Ideas.md -> ./Old/Notes/Ideas.md",
                "Costs.xlsx: ./Notes/R & D's note.md -> ./Old/Notes/R & D's note.md",
            ]
        );
        move_to(&mut vault, "Old/Notes/Ideas.md", "").await;
        assert_eq!(cells(&vault, "Ideas.md").len(), 3);
        assert_eq!(cells(&vault, "Old/Notes/R & D's note.md").len(), 1);
    }

    async fn moving_a_workbook_updates_its_links() {
        let mut vault = with_workbook(WORKBOOK).await;
        vault.create_folder(&VaultPath::ROOT, "Money").await.unwrap();
        let moved = move_to(&mut vault, "Costs.xlsx", "Money").await;
        assert_eq!(moved.len(), 4);
        assert_eq!(moved[0], "Money/Costs.xlsx: ./Notes/Ideas.md -> ../Notes/Ideas.md");
        let after = bytes(&vault, "Money/Costs.xlsx").await;
        assert_eq!(changed_parts(WORKBOOK, &after), [RELS, RELS_2]);
        assert_eq!(cells(&vault, "Notes/Ideas.md")[0], "Money/Costs.xlsx!Budget!B2");
        // Together with what they lead to, they still do.
        vault.create_folder(&VaultPath::ROOT, "All").await.unwrap();
        move_to(&mut vault, "Money", "All").await;
        assert!(move_to(&mut vault, "Notes", "All").await.len() == 4);
        vault.create_folder(&VaultPath::ROOT, "Top").await.unwrap();
        assert!(move_to(&mut vault, "All", "Top").await.is_empty());
        assert_eq!(cells(&vault, "Top/All/Notes/Ideas.md").len(), 3);
    }

    async fn a_note_that_gets_a_child_takes_its_links_along() {
        let mut vault = with_workbook(WORKBOOK).await;
        let child = vault.create_child_note(&path("Notes/Ideas.md"), "More").await.unwrap();
        vault.apply_link_rewrites(&child.rewrites).await.unwrap();
        assert_eq!(cells(&vault, "Notes/Ideas/Ideas.md").len(), 3);
    }

    // As other programs write them: escaped or not, with a prefix on every
    // element, in one part for several cells, or sizes after the data.
    async fn links_of_other_programs_are_read_and_updated() {
        let sheet = "<x:worksheet><x:sheetData><x:c><x:is><x:t>hyperlinks</x:t></x:is></x:c></x:sheetData>\
            <x:hyperlinks><x:hyperlink ref=\"A1:B2\" r:id=\"1\"/><x:hyperlink ref=\"C3\" r:id=\"1\"/>\
            <x:hyperlink ref=\"C4\" r:id=\"2\" location=\"Place\"/><x:hyperlink ref=\"C5\" r:id=\"3\"/>\
            <x:hyperlink ref=\"C6\" r:id=\"4\"/><x:hyperlink ref=\"C7\" r:id=\"5\"/>\
            <x:hyperlink ref=\"C8\" location=\"'R &amp; D'!A1\"/><x:hyperlink ref=\"C9\" r:id=\"6\"/>\
            <x:hyperlink ref=\"C10\" r:id=\"7\"/><x:hyperlink ref=\"C11\" r:id=\"8\"/>\
            </x:hyperlinks></x:worksheet>";
        let rels = relationships(&[
            link("1", "Caf%C3%A9%20100%25.md"),
            link("2", "Café 100%.md"),
            link("3", "./Caf%c3%a9%20100%25.md#A%20place"),
            link("4", "/Caf&#xE9;%20100%25.md"),
            link("5", "file:///C:/Caf%C3%A9.md"),
            link("6", "#Place"),
            link("7", "mailto:a@b.c"),
            link("8", "Gone.md"),
            // In no cell any more.
            link("9", "Caf%C3%A9%20100%25.md"),
        ].concat());
        for how in [Zip::Stored, Zip::Streamed] {
            let before = workbook(sheet, &rels, how);
            let mut vault = vault(&[("A.xlsx", &before), ("Café 100%.md", b"")]).await;
            assert_eq!(unread(&vault), Vec::<String>::new());
            assert_eq!(
                cells(&vault, "Café 100%.md"),
                ["A1:B2", "C3", "C4", "C5", "C6"].map(|cell| format!("A.xlsx!R & D!{cell}"))
            );
            rename(&mut vault, "Café 100%.md", "Tea #1").await.unwrap_err();
            rename(&mut vault, "Café 100%.md", "Tea [1]").await.unwrap();
            let after = bytes(&vault, "A.xlsx").await;
            assert_eq!(changed_parts(&before, &after), [RELS]);
            assert_eq!(
                part(&after, RELS),
                relationships(&[
                    link("1", "Tea%20%5B1%5D.md"),
                    link("2", "Tea%20%5B1%5D.md"),
                    link("3", "Tea%20%5B1%5D.md#A%20place"),
                    link("4", "Tea%20%5B1%5D.md"),
                    link("5", "file:///C:/Caf%C3%A9.md"),
                    link("6", "#Place"),
                    link("7", "mailto:a@b.c"),
                    link("8", "Gone.md"),
                    link("9", "Caf%C3%A9%20100%25.md"),
                ].concat())
            );
            // A second rename has the first one's file to work on.
            rename(&mut vault, "Tea [1].md", "Tea").await.unwrap();
            assert_eq!(cells(&vault, "Tea.md").len(), 5);
        }
    }

    // The list of links comes after the cells, here a piece at a time and with
    // its start at every place of one.
    async fn links_after_many_cells_are_found() {
        for more in (0..40).chain([200, 70_000]) {
            let sheet = format!(
                "<worksheet><sheetData>{}{}</sheetData><hyperlinks><hyperlink ref=\"B2\" r:id=\"1\"/></hyperlinks></worksheet>",
                "<c r=\"A1\"/>".repeat(65_490 / 11),
                " ".repeat(more),
            );
            let bytes = workbook(&sheet, &relationships(&link("1", "Ideas.md")), Zip::Streamed);
            let vault = vault(&[("A.xlsx", &bytes), ("Ideas.md", b"")]).await;
            assert_eq!(cells(&vault, "Ideas.md"), ["A.xlsx!R & D!B2"], "{more}");
        }
    }

    async fn a_workbook_that_cannot_be_read_does_not_stop_a_rename() {
        let sheet = "<worksheet><hyperlinks><hyperlink ref=\"A1\" r:id=\"1\"/></hyperlinks></worksheet>";
        let rels = relationships(&link("1", "Ideas.md"));
        let entity = "<!DOCTYPE a [<!ENTITY a \"aaaaaaaaaa\"><!ENTITY b \"&a;&a;&a;&a;\">]>";
        let bomb = format!("<worksheet>{}", "<c/>".repeat(140 * 1024 * 1024));
        let bomb = workbook(&bomb, &rels, Zip::Streamed);
        assert!(bomb.len() < 8 * 1024 * 1024);
        let locked = [b"\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1", [0u8; 600].as_slice()].concat();
        let files: Vec<(&str, Vec<u8>)> = vec![
            ("Bomb.xlsx", bomb),
            ("Cut.xlsx", WORKBOOK[..9000].to_vec()),
            ("Doctype.xlsx", workbook(sheet, &format!("{entity}{rels}"), Zip::Stored)),
            ("Empty.xlsx", Vec::new()),
            ("Entity.xlsx", workbook(sheet, &rels.replace("Ideas", "&b;"), Zip::Stored)),
            ("Latin.csv", b"caf\xE9,[[Ideas]]\n".to_vec()),
            ("Latin plain.csv", b"caf\xE9,b\n".to_vec()),
            ("Locked.xlsx", locked),
            ("Text.xlsx", b"not a workbook".to_vec()),
            ("Wide.csv", "a,[[Ideas]]\n".encode_utf16().flat_map(u16::to_le_bytes).collect()),
            ("Zipped.xlsx", workbook(sheet, &rels, Zip::Encrypted)),
            ("~$Costs.xlsx", b"who has it open".to_vec()),
        ];
        let mut all: Vec<(&str, &[u8])> = vec![
            ("Ideas.md", b""),
            ("Home.md", b"[[Ideas]]"),
            ("Good.csv", b"[[Ideas]]"),
        ];
        all.extend(files.iter().map(|(name, bytes)| (*name, bytes.as_slice())));
        let mut vault = vault(&all).await;
        assert_eq!(
            unread(&vault),
            [
                "Bomb.xlsx is too large",
                "Cut.xlsx is damaged, or is not a workbook",
                "Doctype.xlsx is damaged, or is not a workbook",
                "Entity.xlsx is damaged, or is not a workbook",
                "Latin.csv is not in UTF-8",
                "Locked.xlsx is protected by a password, or in the format of an older Excel",
                "Text.xlsx is damaged, or is not a workbook",
                "Wide.csv is not in UTF-8",
                "Zipped.xlsx is protected by a password",
            ]
        );
        rename(&mut vault, "Ideas.md", "Plans").await.unwrap();
        assert_eq!(text(&vault, "Home.md").await, "[[Plans]]");
        assert_eq!(text(&vault, "Good.csv").await, "[[Plans]]");
        for (name, before) in files {
            assert!(bytes(&vault, name).await == before, "{name}");
        }
    }

    async fn a_signed_workbook_is_read_and_left_alone() {
        let sheet = "<worksheet><hyperlinks><hyperlink ref=\"A1\" r:id=\"1\"/></hyperlinks></worksheet>";
        let rels = relationships(&link("1", "Ideas.md"));
        let signed = with_last(sheet, &rels, "_xmlsignatures/origin.sigs", Zip::Stored);
        let mut vault = vault(&[("A.xlsx", &signed), ("Ideas.md", b"")]).await;
        assert_eq!(cells(&vault, "Ideas.md").len(), 1);
        let error = rename(&mut vault, "Ideas.md", "Plans").await.unwrap_err();
        assert!(error.to_string().contains("is signed"), "{error}");
        assert_eq!(bytes(&vault, "A.xlsx").await, signed);
    }

    // Whatever a file has in it, it is read or refused, and changed as it
    // should be or not at all.
    async fn no_damage_stops_the_index() {
        let small = workbook(
            "<worksheet><hyperlinks><hyperlink ref=\"A1\" r:id=\"1\"/></hyperlinks></worksheet>",
            &relationships(&link("1", "Notes/Ideas.md")),
            Zip::Streamed,
        );
        let mut damaged: Vec<Vec<u8>> = Vec::new();
        for at in 0..small.len() {
            damaged.push(small[..at].to_vec());
            for value in [0, 0xFF, small[at] ^ 1, small[at] ^ 0x80] {
                let mut bytes = small.clone();
                bytes[at] = value;
                damaged.push(bytes);
            }
        }
        for at in (0..WORKBOOK.len()).step_by(37) {
            let mut bytes = WORKBOOK.to_vec();
            bytes[at] ^= 0x55;
            damaged.push(bytes);
        }
        for bytes in damaged {
            let storage = storage(&[NOTES, ("A.xlsx", &bytes)]);
            let mut vault = Vault::open(storage).await.unwrap();
            let before = cells(&vault, "Notes/Ideas.md");
            let renamed = rename(&mut vault, "Notes/Ideas.md", "Plans").await;
            match renamed {
                Ok(()) => assert_eq!(cells(&vault, "Notes/Plans.md"), before),
                Err(error) => assert!(matches!(error, Error::LinksNotUpdated { .. }), "{error}"),
            }
        }
    }

    async fn links_in_csv_files_are_the_ones_the_editor_shows() {
        let cases: Vec<(String, Vec<String>)> =
            serde_json::from_str(include_str!("support/csv-links.json")).unwrap();
        for (csv, expected) in cases {
            let vault = vault(&[("A.csv", csv.as_bytes()), ("Ideas.typ", b"")]).await;
            let expected: Vec<String> =
                expected.iter().map(|cell| format!("A.csv!{cell}")).collect();
            assert_eq!(cells(&vault, "Ideas.typ"), expected, "{csv:?}");
        }
    }

    async fn a_csv_file_keeps_its_delimiter_quoting_and_line_endings() {
        let before = "\u{feff}Name;\"Quoted\";Price\r\n\"[[Ideas#Old|a \"\"b\"\"]]\"; [[Ideas]] ;1,5\n\
                      see [[Ideas]];[[Other]];\"x;y\"\r[[Ideas|I]];;\r\n";
        let mut vault = vault(&[
            ("A.csv", before.as_bytes()),
            ("Ideas.md", b""),
            ("Other.md", b""),
        ])
        .await;
        rename(&mut vault, "Ideas.md", "Plans").await.unwrap();
        assert_eq!(
            text(&vault, "A.csv").await,
            before
                .replace("[[Ideas#", "[[Plans#")
                .replace("; [[Ideas]]", "; [[Plans]]")
                .replace("[[Ideas|I", "[[Plans|I")
        );
        // Only a name with the delimiter in it makes a cell get quotes.
        rename(&mut vault, "Plans.md", "Plans; a").await.unwrap();
        assert_eq!(
            text(&vault, "A.csv").await,
            before
                .replace("[[Ideas#", "[[Plans; a#")
                .replace("; [[Ideas]] ;", ";\" [[Plans; a]] \";")
                .replace("[[Ideas|I]]", "\"[[Plans; a|I]]\"")
        );
        // A name that no such link can have: the rest is as it was.
        let kept = text(&vault, "A.csv").await;
        let error = rename(&mut vault, "Plans; a.md", "Plans [1]").await.unwrap_err();
        assert_eq!(
            error.to_string(),
            "3 links still point at the old name or place, in \"A.csv\": storage error: \"A.csv\" cannot have the new name in a link"
        );
        assert_eq!(text(&vault, "A.csv").await, kept);
        rename(&mut vault, "Other.md", "Another").await.unwrap();
        assert_eq!(text(&vault, "A.csv").await, kept.replace("[[Other]]", "[[Another]]"));
    }

    // The new target of one link is the old one of the next, and one cannot be
    // written at all.
    async fn links_that_take_each_others_place_go_where_they_went() {
        let targets = ["../../../x.md", "../../x.md", "./y.md", "/z.md"];
        let links = targets.map(|target| link(target, target));
        let refs = targets.map(|target| format!("<hyperlink ref=\"A1\" r:id=\"{target}\"/>"));
        let sheet = format!("<worksheet><hyperlinks>{}</hyperlinks></worksheet>", refs.concat());
        let book = workbook(&sheet, &relationships(&links.concat()), Zip::Stored);
        let csv = targets.map(|target| format!("[[{target}]]")).join(",");
        let mut vault = vault(&[
            ("B/C#/D/A.xlsx", &book),
            ("B/C#/D/A.csv", csv.as_bytes()),
            ("B/C#/D/y.md", b""),
            ("B/x.md", b""),
            ("Q/R/Home.md", b""),
            ("x.md", b""),
            ("z.md", b""),
        ])
        .await;
        for name in ["A.xlsx", "A.csv"] {
            let (from, to) = (path(&format!("B/C#/D/{name}")), path("Q/R"));
            let rewrites = vault.move_rewrites(&from, &to).await.unwrap();
            assert_eq!(rewrites.len(), 3);
            vault.move_to(&from, &to).await.unwrap();
            let applied = vault.apply_link_rewrites(&rewrites).await;
            // One without a path to write there finds the note by its name.
            let left = applied.err().map(|error| error.to_string());
            let is_left = left.is_some_and(|error| error.starts_with("1 link still"));
            assert_eq!(is_left, name == "A.xlsx");
        }
        let linked = |target: &str| cells(&vault, target).len();
        assert_eq!(["x.md", "B/x.md", "z.md"].map(linked), [2, 2, 2]);
        assert_eq!(
            text(&vault, "Q/R/A.csv").await,
            "[[/x.md]],[[B/x]],[[y]],[[/z.md]]"
        );
    }

    async fn a_name_with_another_separator_does_not_change_the_columns() {
        let before = "a,[[Ideas]]\nb,c d\n";
        let mut vault = vault(&[("A.csv", before.as_bytes()), ("Ideas.md", b"")]).await;
        rename(&mut vault, "Ideas.md", "x, y").await.unwrap();
        assert_eq!(text(&vault, "A.csv").await, before.replace("[[Ideas]]", "\"[[x, y]]\""));
        assert_eq!(cells(&vault, "x, y.md"), ["A.csv!B1"]);
    }

    async fn a_link_to_a_spreadsheet_follows_it() {
        let mut vault = vault(&[("Work/A.csv", b"[[B.csv]]\n"), ("B.csv", b"[[A.csv]]\n")]).await;
        assert_eq!(cells(&vault, "B.csv"), ["Work/A.csv!A1"]);
        rename(&mut vault, "B.csv", "C").await.unwrap();
        assert_eq!(text(&vault, "Work/A.csv").await, "[[C.csv]]\n");
    }

    async fn a_workbook_saved_meanwhile_is_not_written_over() {
        let storage = Watched::new(&[NOTES, ("Costs.xlsx", WORKBOOK)]);
        let mut vault = Vault::open(storage.clone()).await.unwrap();
        let ideas = path("Notes/Ideas.md");
        let rewrites = vault.rename_rewrites(&ideas, "Plans").await.unwrap();
        vault.rename(&ideas, "Plans").await.unwrap();
        // Another program saves it just as the links are being updated.
        let newer = workbook(
            "<worksheet><hyperlinks><hyperlink ref=\"Z9\" r:id=\"1\"/></hyperlinks></worksheet>",
            &relationships(&(link("0", "https://a.b") + &link("1", "Notes/Ideas.md"))),
            Zip::Stored,
        );
        let costs = path("Costs.xlsx");
        storage.replace_after_read.borrow_mut().push((costs.clone(), newer.clone()));
        vault.apply_link_rewrites(&rewrites).await.unwrap();
        let after = bytes(&vault, "Costs.xlsx").await;
        assert_eq!(changed_parts(&newer, &after), [RELS]);
        assert_eq!(cells(&vault, "Notes/Plans.md"), ["Costs.xlsx!R & D!Z9"]);

        // One that never stops changing is left as it is.
        let rewrites = vault.rename_rewrites(&path("Notes/Plans.md"), "Ideas").await.unwrap();
        vault.rename(&path("Notes/Plans.md"), "Ideas").await.unwrap();
        for turn in 0..9u8 {
            let mut other = after.clone();
            other[0] = turn;
            storage.replace_after_read.borrow_mut().push((costs.clone(), other));
        }
        let error = vault.apply_link_rewrites(&rewrites).await.unwrap_err();
        assert!(error.to_string().contains("keeps changing"), "{error}");
        storage.replace_after_read.borrow_mut().clear();
        assert_eq!(bytes(&vault, "Costs.xlsx").await[1..], after[1..]);
    }

    async fn a_failed_write_leaves_the_workbook_and_is_told() {
        let storage = Watched::new(&[NOTES, ("Costs.xlsx", WORKBOOK)]);
        let mut vault = Vault::open(storage.clone()).await.unwrap();
        storage.refuses.set(true);
        let error = rename(&mut vault, "Notes/Ideas.md", "Plans").await.unwrap_err();
        assert!(error.to_string().starts_with("3 links still point"), "{error}");
        assert!(error.to_string().ends_with("the disk is full"), "{error}");
        assert_eq!(bytes(&vault, "Costs.xlsx").await, WORKBOOK);
    }

    async fn a_workbook_is_read_again_only_when_it_changes() {
        let storage = Watched::new(&[NOTES, ("Costs.xlsx", WORKBOOK), ("B.xlsx", WORKBOOK)]);
        let mut vault = Vault::open(storage.clone()).await.unwrap();
        assert_eq!(storage.sheets_read(), 2);
        assert_eq!(vault.rescan().await.unwrap(), None);
        cells(&vault, "Notes/Ideas.md");
        assert_eq!(storage.sheets_read(), 0);
        storage.put(&path("B.xlsx"), b"").await;
        let delta = vault.rescan().await.unwrap().unwrap();
        assert_eq!(delta.changed, [path("B.xlsx")]);
        assert_eq!(storage.sheets_read(), 1);
        assert_eq!(cells(&vault, "Notes/Ideas.md").len(), 3);
        vault.trash(&path("Costs.xlsx")).await.unwrap();
        assert!(cells(&vault, "Notes/Ideas.md").is_empty());
    }

    async fn a_vault_that_is_only_listed_reads_its_workbooks_in_the_first_sweep() {
        let storage = Watched::new(&[NOTES, ("Costs.xlsx", WORKBOOK)]);
        let mut vault = Vault::open_listed(storage.clone()).await.unwrap();
        assert_eq!(storage.sheets_read(), 0);
        assert_eq!(vault.rescan().await.unwrap(), None);
        assert_eq!(cells(&vault, "Notes/Ideas.md").len(), 3);
    }

    async fn a_huge_or_locked_file_does_not_stop_the_vault_from_opening() {
        let storage = Watched::new(&[NOTES, ("Costs.xlsx", WORKBOOK)]);
        storage.size.set(Some(1 << 32));
        let vault = Vault::open(storage.clone()).await.unwrap();
        assert_eq!(storage.sheets_read(), 0);
        let too_large = ["Costs.xlsx is too large", "Notes/Ideas.md is too large"];
        assert_eq!(unread(&vault), too_large);

        let storage = Watched::new(&[NOTES, ("Costs.xlsx", WORKBOOK)]);
        storage.unreadable.set(true);
        let mut vault = Vault::open(storage.clone()).await.unwrap();
        assert_eq!(unread(&vault), ["Costs.xlsx could not be opened"]);
        // Read as soon as it can be, which a tab that shows it is told.
        storage.unreadable.set(false);
        let delta = vault.rescan().await.unwrap().unwrap();
        assert_eq!(delta.changed, [path("Costs.xlsx")]);
        assert_eq!(cells(&vault, "Notes/Ideas.md").len(), 3);
    }

    async fn a_change_is_told_of_once_the_file_can_be_read() {
        let storage = Watched::new(&[NOTES, ("Costs.xlsx", WORKBOOK)]);
        let mut vault = Vault::open(storage.clone()).await.unwrap();
        // Another program saves it, and still has it to itself.
        let sheet = "<worksheet><hyperlinks><hyperlink ref=\"Z9\" r:id=\"1\"/></hyperlinks></worksheet>";
        let newer = workbook(sheet, &relationships(&link("1", "Notes/Ideas.md")), Zip::Stored);
        storage.put(&path("Costs.xlsx"), &newer).await;
        storage.unreadable.set(true);
        assert_eq!(vault.rescan().await.unwrap(), None);
        assert_eq!(cells(&vault, "Notes/Ideas.md").len(), 3);
        storage.unreadable.set(false);
        let delta = vault.rescan().await.unwrap().unwrap();
        assert_eq!(delta.changed, [path("Costs.xlsx")]);
        assert_eq!(cells(&vault, "Notes/Ideas.md"), ["Costs.xlsx!R & D!Z9"]);
    }

    // Calls wait for a step of a sweep, so one never reads many large files.
    async fn a_step_of_a_sweep_reads_few_large_workbooks() {
        let names: Vec<String> = (0..10).map(|name| format!("{name}.xlsx")).collect();
        let files: Vec<(&str, &[u8])> = names.iter().map(|name| (name.as_str(), WORKBOOK)).collect();
        let storage = Watched::new(&files);
        storage.size.set(Some(12 << 20));
        let mut vault = Vault::open_listed(storage.clone()).await.unwrap();
        let mut read = Vec::new();
        while vault.sweep_step().await.unwrap() == SweepStep::More {
            read.push(storage.sheets_read());
        }
        read.retain(|files| *files > 0);
        assert_eq!(read, [2, 2, 2, 2, 2]);
    }
}

/// The time to open a vault whose workbook has `part` over and over in its sheet.
#[cfg(not(target_arch = "wasm32"))]
fn time_to_open(part: &str, how: Zip) -> std::time::Duration {
    let sheet = format!("<worksheet>{}", part.repeat(256 * 1024 / part.len()));
    let bytes = workbook(&sheet, &relationships(&link("1", "Ideas.md")), how);
    let time = || {
        let start = std::time::Instant::now();
        pollster::block_on(vault(&[("A.xlsx", &bytes), ("Ideas.md", b"")]));
        start.elapsed()
    };
    (0..3).map(|_| time()).min().unwrap()
}

// Whoever made the file could stop the vault from opening, on a server too. It
// took thousands of times as long as other text.
#[cfg(not(target_arch = "wasm32"))]
#[test]
fn a_sheet_made_of_the_name_of_its_link_list_is_read_as_fast_as_others() {
    for how in [Zip::Stored, Zip::Streamed] {
        let plain = time_to_open("some words ", how);
        for crafted in ["hyperlinks ", ":hyperlinks ", "a:hyperlinks>"] {
            let time = time_to_open(crafted, how);
            assert!(time < plain * 100, "{crafted}: {time:?}, not {plain:?}");
        }
    }
}
