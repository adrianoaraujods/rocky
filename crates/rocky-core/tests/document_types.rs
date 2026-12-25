//! Seam 1 (spec #38, Testing Decisions): document types decide which files
//! are notes (ADR-0027), through the `rocky-core` public API against the
//! in-memory storage backend. Every test runs natively and on wasm32.

mod support;

use rocky_core::{
    DocumentType, DocumentTypes, MemoryStorage, NameProblem, NodeKind, TreeNode, Vault, VaultPath,
};
use support::async_test;

fn path(path: &str) -> VaultPath {
    VaultPath::new(path).unwrap()
}

fn storage(files: &[(&str, &str)]) -> MemoryStorage {
    MemoryStorage::with_files(files.iter().map(|(path, text)| (*path, text.as_bytes())))
}

fn find<'a>(node: &'a TreeNode, path: &VaultPath) -> &'a TreeNode {
    fn maybe<'a>(node: &'a TreeNode, path: &VaultPath) -> Option<&'a TreeNode> {
        if node.path == *path {
            return Some(node);
        }
        node.children.iter().find_map(|child| maybe(child, path))
    }

    maybe(node, path).unwrap_or_else(|| panic!("missing tree node {path}"))
}

async_test! {
    async fn every_indexed_file_records_its_document_type() {
        let typst = DocumentType::typst();
        let image = DocumentType::new("image");
        let vault = Vault::open(storage(&[
            ("Ideas.typ", "= Ideas"),
            ("photo.png", "not really a png"),
            ("scan.JPEG", "not really a jpeg"),
            ("animation.gif", "not really a gif"),
            ("photo.webp", "not really a webp image"),
            ("icon.svg", "<svg />"),
            ("unknown.xyz", "no registered document type"),
            (".typ", "a file named only by an extension"),
        ]))
        .await
        .unwrap();

        assert_eq!(vault.document_type(&path("Ideas.typ")), Some(&typst));
        for image_path in ["photo.png", "scan.JPEG", "animation.gif", "photo.webp", "icon.svg"] {
            assert_eq!(vault.document_type(&path(image_path)), Some(&image));
            assert_eq!(vault.tree().children.iter().find(|node| node.path == path(image_path)).unwrap().kind, rocky_core::NodeKind::File);
        }
        assert_eq!(vault.document_type(&path("unknown.xyz")), None);
        assert_eq!(vault.document_type(&path(".typ")), None);
        assert_eq!(vault.document_type(&path("Missing.typ")), None);
    }

    async fn code_and_plain_text_files_have_the_code_document_type_but_are_not_notes() {
        let code = DocumentType::new("code");
        let vault = Vault::open(storage(&[
            ("main.rs", "fn main() {}"),
            ("script.PY", "print(1)"),
            ("Notes/todo.txt", "buy milk"),
            ("config.yaml", "a: 1"),
            ("Ideas.typ", "= Ideas"),
            ("Ideas.md", "# not code yet"),
        ]))
        .await
        .unwrap();

        for code_path in ["main.rs", "script.PY", "Notes/todo.txt", "config.yaml"] {
            assert_eq!(vault.document_type(&path(code_path)), Some(&code));
            assert!(!path(code_path).is_note());
        }
        assert_eq!(vault.document_type(&path("Ideas.typ")), Some(&DocumentType::typst()));
        // Markdown is a note type of its own plugin later (#96).
        assert_eq!(vault.document_type(&path("Ideas.md")), None);
    }

    async fn pdf_files_have_the_pdf_document_type_but_are_not_notes() {
        let pdf = DocumentType::new("pdf");
        let vault = Vault::open(storage(&[
            ("report.pdf", "not really a pdf"),
            ("Papers/Attention.PDF", "not really a pdf"),
            (".pdf", "a file named only by an extension"),
            ("Ideas.typ", "= Ideas"),
        ]))
        .await
        .unwrap();

        for pdf_path in ["report.pdf", "Papers/Attention.PDF"] {
            assert_eq!(vault.document_type(&path(pdf_path)), Some(&pdf));
            assert!(!path(pdf_path).is_note());
        }
        assert_eq!(vault.document_type(&path(".pdf")), None);
    }

    async fn image_document_types_never_turn_files_into_notes() {
        let image_path = path("photo.png");
        let mut vault = Vault::open(storage(&[("photo.png", "not really a png")]))
            .await
            .unwrap();

        assert!(!image_path.is_note());
        assert!(matches!(
            vault.write_note(&image_path, "not an image edit").await,
            Err(rocky_core::Error::NotANote(path)) if path == image_path
        ));

        vault.trash(&image_path).await.unwrap();
        let trashed = vault.trashed().await.unwrap();
        assert_eq!(trashed.len(), 1);
        assert_eq!(trashed[0].kind, NodeKind::File);

        vault.restore(&trashed[0].path).await.unwrap();
        assert_eq!(vault.tree().children[0].kind, NodeKind::File);
        assert_eq!(vault.document_type(&image_path), Some(&DocumentType::new("image")));
    }

    async fn a_registered_note_type_drives_name_rules_creation_folder_notes_and_the_tree() {
        let fake = DocumentType::new("fake");
        let typst = DocumentType::typst();
        let mut document_types = DocumentTypes::default();
        document_types.register_note_type(fake.clone(), ".fake");
        assert!(document_types.set_default_note_type(&fake));
        let vault = Vault::open_with_document_types(
            storage(&[
                ("Projects/Projects.fake", "= Projects"),
                ("Projects/Rocky.typ", "= Rocky"),
                ("Other/Rocky.fake", "= The other Rocky"),
                ("Plan#2.fake", "= Invalid name"),
                ("Plain.fake", "= Plain"),
            ]),
            document_types,
        );
        let mut vault = vault.await.unwrap();

        let tree = vault.tree();
        let projects = find(&tree, &path("Projects"));
        assert_eq!(projects.folder_note, Some(path("Projects/Projects.fake")));
        assert_eq!(projects.kind, NodeKind::Folder);
        assert_eq!(
            find(&tree, &path("Plan#2.fake")).name_problem,
            Some(NameProblem::Forbidden('#'))
        );
        assert_eq!(
            find(&tree, &path("Projects/Rocky.typ")).same_name,
            [path("Other/Rocky.fake")]
        );
        assert_eq!(vault.document_type(&path("Projects/Projects.fake")), Some(&fake));
        assert_eq!(vault.document_type(&path("Projects/Rocky.typ")), Some(&typst));

        let created = vault.create_note(&path("Projects"), "Garden").await.unwrap();
        assert_eq!(created, path("Projects/Garden.fake"));
        assert_eq!(vault.document_type(&created), Some(&fake));

        let renamed = vault.rename(&path("Projects/Rocky.typ"), "Stone").await.unwrap();
        assert_eq!(renamed, path("Projects/Stone.typ"));
        assert_eq!(vault.document_type(&renamed), Some(&typst));

        let child = vault
            .create_child_note(&path("Plain.fake"), "Child")
            .await
            .unwrap();
        assert_eq!(child.parent, path("Plain/Plain.fake"));
        assert_eq!(child.path, path("Plain/Child.fake"));
        let tree = vault.tree();
        assert_eq!(
            find(&tree, &path("Plain")).folder_note,
            Some(path("Plain/Plain.fake"))
        );
        assert_eq!(vault.title(&child.parent).await.unwrap(), "Plain");
    }

    async fn a_folder_note_can_use_a_nondefault_note_type() {
        let mut document_types = DocumentTypes::default();
        document_types.register_note_type(DocumentType::new("fake"), ".fake");
        let vault = Vault::open_with_document_types(
            storage(&[("Projects/Projects.fake", "= Projects")]),
            document_types,
        )
        .await
        .unwrap();

        assert_eq!(
            find(&vault.tree(), &path("Projects")).folder_note,
            Some(path("Projects/Projects.fake"))
        );
    }
}
