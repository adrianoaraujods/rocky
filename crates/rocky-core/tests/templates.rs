//! New files from templates (issue #148): the marks in a file's text, its
//! properties and its cells are filled in, and nothing else in it changes. Runs
//! natively and on wasm32.

mod support;
#[path = "support/zip.rs"]
mod zip;

use rocky_core::{
    Error, MemoryStorage, NodeKind, NoteInEditor, Resolution, Storage as _, TemplateInsertion,
    TemplateValues, Value, Vault, VaultPath,
};
use support::async_test;
use zip::{Zip, changed_parts, part, zip};

const ON: &str =
    r#"{ "enabledPlugins": ["markdown", "excalidraw", "spreadsheet", "code", "templates"] }"#;

fn path(path: &str) -> VaultPath {
    VaultPath::new(path).unwrap()
}

fn values() -> TemplateValues {
    TemplateValues::at("2026-03-07T14:05:09").unwrap()
}

fn text(text: &str) -> Value {
    Value::String(text.to_owned())
}

fn list(items: &[&str]) -> Value {
    Value::List(items.iter().map(|item| text(item)).collect())
}

async fn vault(files: &[(&str, &[u8])]) -> Vault<MemoryStorage> {
    let settings = [(".rocky/settings.json", ON.as_bytes())];
    let files = settings.iter().chain(files).copied();
    Vault::open(MemoryStorage::with_files(files)).await.unwrap()
}

/// What `Plan` holds, made from the template `Templates/T.<extension>`.
async fn try_filled(
    extension: &str,
    template: &[u8],
    values: &TemplateValues,
) -> Result<Vec<u8>, String> {
    let at = format!("Templates/T.{extension}");
    let mut vault = vault(&[(&at, template)]).await;
    let made = vault
        .create_from_template(&path(&at), &VaultPath::ROOT, "Plan", values)
        .await;
    let plan = path(&format!("Plan.{extension}"));
    let stored = vault.storage().read(&plan).await.unwrap();
    match made {
        Ok(made) => {
            assert_eq!(made.path, plan);
            Ok(stored.unwrap())
        }
        Err(error) => {
            assert_eq!(stored, None, "a failure leaves no file");
            assert_eq!(vault.kind(&plan), None);
            assert!(matches!(error, Error::InvalidTemplate { .. }), "{error:?}");
            Err(error.to_string())
        }
    }
}

async fn filled_with(extension: &str, template: &str, values: &TemplateValues) -> String {
    let filled = try_filled(extension, template.as_bytes(), values).await;
    String::from_utf8(filled.unwrap()).unwrap()
}

async fn filled(extension: &str, template: &str) -> String {
    filled_with(extension, template, &values()).await
}

async fn refused(extension: &str, template: &str) -> String {
    try_filled(extension, template.as_bytes(), &values())
        .await
        .unwrap_err()
}

async_test! {
    async fn a_note_has_the_name_and_the_day_it_was_made() {
        assert_eq!(
            filled("typ", "= {{ title }}\nOn {{today}}, at {{ now }}.\n").await,
            "= Plan\nOn 2026-03-07, at 2026-03-07T14:05:09.\n"
        );
        assert_eq!(filled("md", "# {{ title }}\n").await, "# Plan\n");
    }

    async fn the_new_file_is_a_note_of_the_vault_in_the_folder_asked_for() {
        let mut vault = vault(&[
            ("Templates/Meeting.md", b"---\naliases: {{ title }} notes\n---\n[[Ideas]]"),
            ("Work/Ideas.md", b""),
        ])
        .await;

        let made = vault
            .create_from_template(&path("Templates/Meeting.md"), &path("Work"), "Monday", &values())
            .await
            .unwrap()
            .path;

        assert_eq!(made, path("Work/Monday.md"));
        assert_eq!(vault.kind(&made), Some(NodeKind::Note));
        assert!(vault.backlinks(&path("Work/Ideas.md")).await.unwrap().contains(&made));
        let found = vault.resolve_link(&made, "Monday notes");
        assert_eq!(found.resolution, Resolution::Resolved(made));
        assert_eq!(vault.rescan().await.unwrap(), None);
    }

    async fn a_name_that_is_taken_or_not_allowed_is_refused() {
        let mut vault = vault(&[("Templates/T.typ", b""), ("Plan.typ", b"mine")]).await;
        let mut make = async |name: &str| {
            let (template, root) = (path("Templates/T.typ"), VaultPath::ROOT);
            vault.create_from_template(&template, &root, name, &values()).await.unwrap_err()
        };

        assert_eq!(make("Plan").await, Error::AlreadyExists(path("Plan.typ")));
        assert!(matches!(make("a/b").await, Error::InvalidName { .. }));
    }

    async fn a_name_can_be_checked_before_the_file_is_made() {
        let vault = vault(&[
            ("Templates/T.typ", b""),
            ("Plan.typ", b"mine"),
            ("Trip.typ", b"plain"),
            ("Work/Work.typ", b""),
            ("Work/Day.typ", b""),
        ])
        .await;
        let check = async |place: &str, name: &str| {
            let place = if place.is_empty() { VaultPath::ROOT } else { path(place) };
            vault.check_from_template(&path("Templates/T.typ"), &place, name).await
        };

        assert_eq!(check("", "Plan").await, Err(Error::AlreadyExists(path("Plan.typ"))));
        assert!(matches!(check("", "a/b").await, Err(Error::InvalidName { .. })));
        assert_eq!(check("", "Plan 1").await, Ok(()));
        // Inside a note that is alone, and one that has its folder.
        assert_eq!(check("Trip.typ", "Plan 1").await, Ok(()));
        assert_eq!(check("Trip.typ", "Trip").await, Err(Error::AlreadyExists(path("Trip/Trip.typ"))));
        assert!(matches!(check("Trip.typ", "a/b").await, Err(Error::InvalidName { .. })));
        assert_eq!(
            check("Work/Work.typ", "Day").await,
            Err(Error::AlreadyExists(path("Work/Day.typ")))
        );
        assert_eq!(vault.kind(&path("Plan 1.typ")), None);
    }

    async fn a_format_says_how_a_date_is_written() {
        assert_eq!(
            filled("typ", r#"{{ today("DD/MM/YYYY") }} {{ now("D.M.YY [at] H[h]mm, hh:mm:ss A") }} {{ now("YYYY-MM-DDTHH:mm") }}"#).await,
            "07/03/2026 7.3.26 at 14h05, 02:05:09 PM 2026-03-07T14:05"
        );
        assert!(refused("typ", r#"{{ today("MMMM") }}"#).await.contains("line 1: \"MMMM\" is not known"));
    }

    async fn escaped_braces_and_code_are_the_files_own() {
        assert_eq!(
            filled("typ", "\\{{ title }} #{{ let x = 1; x }} {{{ title }}} {{1}} {{\n}}").await,
            "{{ title }} #{{ let x = 1; x }} {Plan} {{1}} {{\n}}"
        );
    }

    async fn a_name_that_is_not_known_makes_nothing_and_is_named_with_its_line() {
        for (extension, template, line) in [
            ("typ", "= {{ title }}\n\n{{ author }}", "line 3"),
            ("md", "---\ntags: [a]\nby: {{ author }}\n---\n", "line 3"),
            ("typ", "/*---\nby: \"x {{ author }}\"\n---*/\n", "line 2"),
            ("csv", "a,b\r\nc,{{ author }}\r\n", "line 2, cell B2"),
            (
                "excalidraw",
                "{\n\"type\":\"excalidraw\",\n\"elements\":[\n{\"type\":\"text\",\"text\":\"{{ author }}\"}]}",
                "line 4",
            ),
        ] {
            let message = refused(extension, template).await;
            assert!(message.contains(&format!("{line}: \"{{{{ author }}}}\" is not known")), "{message}");
            assert!(message.contains(&format!("Templates/T.{extension}")), "{message}");
        }
        let message = refused("typ", "\n{{ today(\"DD }} {{ title }}").await;
        assert!(message.contains("line 2: what follows \"today\" can't be read"), "{message}");
    }

    async fn what_is_not_text_is_not_a_note() {
        let refused = try_filled("typ", b"caf\xE9 {{ title }}", &values()).await;
        assert!(refused.unwrap_err().contains("not UTF-8"));
    }

    async fn a_byte_order_mark_and_line_breaks_stay() {
        assert_eq!(
            filled("md", "\u{feff}---\r\non: {{ today }}\r\n---\r\n{{ title }}\r\n").await,
            "\u{feff}---\r\non: 2026-03-07\r\n---\r\nPlan\r\n"
        );
    }
}

async_test! {
    async fn a_property_is_filled_in_and_the_others_stay_as_written() {
        let filled = filled("typ", "/*---\n# About {{ title }}\ntitle:   {{ title }}   # its name\n\"quoted\": \"On {{ today }}\"\nsingle: 'It''s {{ title }}'\nlist: [ {{ title }},  other ]\nitems:\n  - {{ title }} 2\n  - 'b'\ntext: |\n  One {{ title }}\n  two\nkey {{ title }}: 1\nescaped: \\{{ title }}\nquoted escape: \"\\{{\"\n---*/\n").await;
        assert_eq!(
            filled,
            "/*---\n# About {{ title }}\ntitle:   Plan   # its name\n\"quoted\": \"On 2026-03-07\"\nsingle: 'It''s Plan'\nlist: [ Plan,  other ]\nitems:\n  - Plan 2\n  - 'b'\ntext: |\n  One Plan\n  two\nkey Plan: 1\nescaped: \"{{ title }}\"\nquoted escape: \"{{\"\n---*/\n"
        );
    }

    async fn a_title_reads_the_same_whatever_is_in_it() {
        for title in [
            "a \"b\" 'c'", "a: b", "a #b", "# b", ": b", "- b", "5", "2026", "true", "null", "~",
            "[a]", "{a}", "&a", "*a", "!a", "@a", "%a", "|", ">", "a, b", "a\\b", "é ü", " a ", "yes", "?",
            "one\ntwo",
        ] {
            let values = values().with("title", text(title));
            for template in ["{{ title }}", "\"{{ title }}\"", "'{{ title }}'"] {
                let template = format!("---\none: {template}\nmore: [{template}, b]\nmixed: x {{{{ title }}}} y\n---\n");
                let filled = filled_with("md", &template, &values).await;
                let header = rocky_core::NoteHeader::parse_as(&filled, rocky_core::HeaderFormat::Markdown);
                assert_eq!(header.error(), None, "{filled}");
                let properties = header.properties();
                assert_eq!(properties.get("one"), Some(&text(title)), "{filled}");
                assert_eq!(properties.get("more"), Some(&list(&[title, "b"])), "{filled}");
                assert_eq!(properties.get("mixed"), Some(&text(&format!("x {title} y"))), "{filled}");
            }
        }
    }

    async fn a_value_alone_in_a_property_keeps_its_type() {
        let values = values()
            .with("people", list(&["Ana", "Bo: 2"]))
            .with("count", Value::Integer(5))
            .with("done", Value::Bool(false))
            .with("none", Value::Null);
        assert_eq!(
            filled_with("md", "---\npeople: {{ people }}\nquoted: \"{{ people }}\"\nand: with {{ people }}\ncount: {{ count }}\ndone: {{ done }}\nnone: {{ none }} # later\nlast: {{ none }}\nflow: [{{ none }}, {{ count }}]\nnow: {{ now }}\nday: '{{ today }}'\nformat: \"{{ today(\\\"DD/MM/YYYY\\\") }}\"\nbare: {{ today(\"YYYY\") }}\n---\n{{ people }} {{ none }}", &values).await,
            "---\npeople: [Ana, \"Bo: 2\"]\nquoted: [Ana, \"Bo: 2\"]\nand: with Ana, Bo: 2\ncount: 5\ndone: false\nnone: # later\nlast:\nflow: [null, 5]\nnow: 2026-03-07T14:05:09\nday: '2026-03-07'\nformat: \"07/03/2026\"\nbare: \"2026\"\n---\nAna, Bo: 2 ".replace("and: with Ana, Bo: 2", "and: \"with Ana, Bo: 2\"")
        );
    }

    async fn properties_that_would_not_be_read_make_nothing() {
        let message = refused("md", "---\na: 1\nb: [{{ title }}\n---\n").await;
        assert!(message.contains("the properties can't be read"), "{message}");
        let values = values().with("title", text("a */ b"));
        let refused = try_filled("typ", b"/*---\na: {{ title }}\n---*/\n", &values).await;
        assert!(refused.unwrap_err().contains("`*/`"));
        // Without a mark it is the user's own.
        assert_eq!(filled("md", "---\nb: [\n---\n{{ title }}").await, "---\nb: [\n---\nPlan");
    }
}

async_test! {
    async fn a_drawing_is_filled_in_where_it_has_text() {
        let template = r#"{
  "type": "excalidraw",
  "elements": [
    {"id":"a","type":"text","x":1.50,"text":"The plan of\n{{ title\n}}","originalText":"The plan of {{ title }}","width":9},
    {"id":"b","type":"text","customData":{"mine":1},"text":"{{ today }}"},
    {"id":"c","type":"rectangle","link":"[[{{ title }}]]","customData":{"note":"{{ title }}"}},
    {"id":"d","type":"frame","name":"{{ title }}"},
    {"id":"e","type":"text","text":"{{ gone }}","isDeleted":true},
    {"id":"f","type":"text","text":"as it is","originalText":"as it is"}
  ],
  "files": {"{{ title }}": {}},
  "properties": {"title": "{{ title }}", "people": "{{ people }}", "all": ["{{ people }}", "with {{ people }}"], "{{ title }}": 1.0}
}
"#;
        let values = values().with("people", list(&["Ana", "Bo"]));
        assert_eq!(
            filled_with("excalidraw", template, &values).await,
            r#"{
  "type": "excalidraw",
  "elements": [
    {"customData":{"rocky":{"unmeasured":true}},"id":"a","type":"text","x":1.50,"text":"The plan of Plan","originalText":"The plan of Plan","width":9},
    {"id":"b","type":"text","customData":{"rocky":{"unmeasured":true},"mine":1},"text":"2026-03-07"},
    {"id":"c","type":"rectangle","link":"[[Plan]]","customData":{"note":"{{ title }}"}},
    {"id":"d","type":"frame","name":"Plan"},
    {"id":"e","type":"text","text":"{{ gone }}","isDeleted":true},
    {"id":"f","type":"text","text":"as it is","originalText":"as it is"}
  ],
  "files": {"{{ title }}": {}},
  "properties": {"title": "Plan", "people": ["Ana","Bo"], "all": [["Ana","Bo"], "with Ana, Bo"], "Plan": 1.0}
}
"#
        );
    }

    async fn a_drawing_with_any_title_is_still_a_drawing() {
        let title = "a \"b\" \\ c: #d\n\u{1}";
        let filled = filled_with(
            "excalidraw",
            r#"{"type":"excalidraw","elements":[{"type":"text","text":"{{ title }}"}],"properties":{"title":"{{ title }}"}}"#,
            &values().with("title", text(title)),
        )
        .await;
        let json: serde_json::Value = serde_json::from_str(&filled).unwrap();
        assert_eq!(json["elements"][0]["text"], title);
        assert_eq!(json["properties"]["title"], title);
    }

    async fn an_empty_drawing_is_copied_and_one_that_is_damaged_is_refused() {
        assert_eq!(filled("excalidraw", "").await, "");
        assert!(refused("excalidraw", "{ {{ title }}").await.contains("not an Excalidraw drawing"));
    }

    async fn an_obsidian_drawing_is_copied_as_it_is() {
        let drawing = "---\nexcalidraw-plugin: parsed\n---\n# Text\n{{ title }} ^a\n";
        assert_eq!(filled("md", drawing).await, drawing);
    }

    async fn the_cells_of_a_csv_file_are_filled_in() {
        assert_eq!(filled("csv", "a, {{ title }},\"q {{ title }}\"\r\n1,\"2\",\"{{ today(\"\"DD\"\") }}\"").await, "a, Plan,\"q Plan\"\r\n1,\"2\",\"07\"");
        let values = values().with("title", text("a \"b\", c"));
        assert_eq!(filled_with("csv", "\u{feff}x;{{ title }}\ny;z\n", &values).await, "\u{feff}x;\"a \"\"b\"\", c\"\ny;z\n");
        assert_eq!(filled_with("csv", "x,{{ title }}\ny,z\n", &values).await, "x,\"a \"\"b\"\", c\"\ny,z\n");
        let utf16: Vec<u8> = "a,{{ title }}".encode_utf16().flat_map(u16::to_le_bytes).collect();
        assert!(try_filled("csv", &utf16, &values).await.unwrap_err().contains("not in UTF-8"));
        assert_eq!(try_filled("csv", b"caf\xE9,1", &values).await.unwrap(), b"caf\xE9,1");
    }
}

const RELS: &str =
    r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">"#;
const KIND: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/// A workbook with the sheet `Costs`, of these cells, and these shared texts.
fn workbook(shared: &str, cells: &str, more: &[(&str, &str)]) -> Vec<u8> {
    let root = format!(
        r#"{RELS}<Relationship Id="rId1" Type="{KIND}/officeDocument" Target="xl/workbook.xml"/></Relationships>"#
    );
    let book = format!(
        r#"<workbook xmlns:r="{KIND}"><sheets><sheet name="Costs" sheetId="1" r:id="rId1"/></sheets><calcPr calcId="1"/></workbook>"#
    );
    let own = format!(
        r#"{RELS}<Relationship Id="rId1" Type="{KIND}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="{KIND}/sharedStrings" Target="sharedStrings.xml"/></Relationships>"#
    );
    let of_sheet = format!(
        r#"{RELS}<Relationship Id="rId1" Type="{KIND}/table" Target="../tables/table1.xml"/></Relationships>"#
    );
    let shared = format!("<sst>{shared}</sst>");
    let sheet = format!("<worksheet><sheetData><row>{cells}</row></sheetData></worksheet>");
    let mut files = vec![
        ("_rels/.rels", root.as_str()),
        ("xl/workbook.xml", &book),
        ("xl/_rels/workbook.xml.rels", &own),
        ("xl/sharedStrings.xml", &shared),
        ("xl/worksheets/sheet1.xml", &sheet),
        ("xl/worksheets/_rels/sheet1.xml.rels", &of_sheet),
    ];
    files.extend(more);
    zip(&files, Zip::Streamed)
}

async_test! {
    async fn the_cells_of_a_workbook_are_filled_in() {
        let table = r#"<table><tableColumns><tableColumn id="1" name="{{ title }} total"/></tableColumns></table>"#;
        let template = workbook(
            "<si><t>Same</t></si><si><t>{{ title }}</t></si><si/><si><r><rPr><b/></rPr><t>For {{ ti</t></r><r><t>tle }} now</t></r><rPh><t>{{ x }}</t></rPh></si><si><t>{{ title }} total</t></si>",
            r#"<c r="A1" t="s"><v>1</v></c><c r="B1" t="s"><v>3</v></c><c r="C1" t="s"><v>4</v></c><c r="D1" t="inlineStr"><is><t>&lt;{{ today }}&gt;</t></is></c><c r="E1" t="str"><f>A1&amp;"{{ title }}"</f><v>{{ title }}x</v></c><c r="F1"><v>1</v></c>"#,
            &[("xl/tables/table1.xml", table)],
        );
        let values = values().with("title", text("R&D \"5\" <1> _x000D_ "));

        let filled = try_filled("xlsx", &template, &values).await.unwrap();

        assert_eq!(
            changed_parts(&template, &filled),
            ["xl/workbook.xml", "xl/sharedStrings.xml", "xl/worksheets/sheet1.xml", "xl/tables/table1.xml"]
        );
        let title = "R&amp;D &quot;5&quot; &lt;1&gt; _x005F_x000D_ ";
        assert_eq!(
            part(&filled, "xl/sharedStrings.xml"),
            format!(r#"<sst><si><t>Same</t></si><si><t xml:space="preserve">{title}</t></si><si/><si><r><rPr><b/></rPr><t xml:space="preserve">For {title}</t></r><r><t xml:space="preserve"> now</t></r><rPh><t>{{{{ x }}}}</t></rPh></si><si><t>{title} total</t></si></sst>"#)
        );
        assert_eq!(
            part(&filled, "xl/worksheets/sheet1.xml"),
            format!(r#"<worksheet><sheetData><row><c r="A1" t="s"><v>1</v></c><c r="B1" t="s"><v>3</v></c><c r="C1" t="s"><v>4</v></c><c r="D1" t="inlineStr"><is><t>&lt;2026-03-07&gt;</t></is></c><c r="E1" t="str"><f>A1&amp;"{{{{ title }}}}"</f><v>{title}x</v></c><c r="F1"><v>1</v></c></row></sheetData></worksheet>"#)
        );
        assert!(part(&filled, "xl/tables/table1.xml").contains(&format!("name=\"{title} total\"")));
        assert!(part(&filled, "xl/workbook.xml").contains(r#"<calcPr fullCalcOnLoad="1" calcId="1"/>"#));
    }

    async fn a_mark_in_a_workbook_that_is_not_known_is_named_with_its_cell() {
        let shared = "<si><t>{{ author }}</t></si><si><t>{{ title }}</t></si>";
        let template = workbook(shared, r#"<c r="A1" t="s"><v>1</v></c><c r="B7" t="s"><v>0</v></c>"#, &[]);
        let message = try_filled("xlsx", &template, &values()).await.unwrap_err();
        assert!(message.contains("cell B7 of “Costs”: \"{{ author }}\" is not known"), "{message}");

        // Excel keeps texts that no cell has any more.
        let template = workbook(shared, r#"<c r="A1" t="s"><v>1</v></c>"#, &[]);
        let filled = try_filled("xlsx", &template, &values()).await.unwrap();
        assert!(part(&filled, "xl/sharedStrings.xml").contains("<t>Plan</t>"));

        let inline = r#"<c r="C2" t="inlineStr"><is><t>{{ author }}</t></is></c>"#;
        let message = try_filled("xlsx", &workbook("", inline, &[]), &values()).await.unwrap_err();
        assert!(message.contains("cell C2 of “Costs”"), "{message}");
    }

    async fn a_workbook_that_cannot_change_is_refused_and_one_without_marks_is_copied() {
        let signature = [("_xmlsignatures/origin.sigs", "")];
        let cell = r#"<c r="A1" t="s"><v>0</v></c>"#;
        let signed = workbook("<si><t>{{ title }}</t></si>", cell, &signature);
        let message = try_filled("xlsx", &signed, &values()).await.unwrap_err();
        assert!(message.contains("it is signed"), "{message}");
        let signed = workbook("<si><t>Costs</t></si>", cell, &signature);
        assert_eq!(try_filled("xlsx", &signed, &values()).await.unwrap(), signed);
        let real = include_bytes!("support/workbook.xlsx");
        assert_eq!(try_filled("xlsx", real, &values()).await.unwrap(), real);
        assert_eq!(try_filled("xlsx", b"", &values()).await.unwrap(), b"");
        assert!(try_filled("xlsx", b"{{ title }}", &values()).await.unwrap_err().contains("damaged"));
    }

    async fn any_other_file_is_copied_as_it_is() {
        for (extension, bytes) in [("png", b"\x89PNG {{ title }}\xFF".as_slice()), ("txt", b"{{ title }}"), ("pdf", b"")] {
            assert_eq!(try_filled(extension, bytes, &values()).await.unwrap(), bytes);
        }
    }
}

async_test! {
    async fn a_template_is_a_note_whose_marks_are_no_names_or_properties() {
        let template: (&str, &[u8]) = (
            "Templates/Day.md",
            b"---\ntitle: \"{{ title }}\"\naliases: [\"{{ title }}\", \"Daily\"]\nkind: day\n---\n[[Ideas]] findme",
        );
        let mut vault = vault(&[template, ("Ideas.md", b"---\nstatus: new\n---\n")]).await;

        let listed = vault.list_notes();
        let day = listed.iter().find(|note| note.path.as_str() == template.0).unwrap();
        assert_eq!((day.title.as_deref(), day.aliases.as_slice()), (None, ["Daily".to_owned()].as_slice()));
        assert_eq!(vault.search("findme").await.unwrap().len(), 1);
        assert_eq!(vault.backlinks(&path("Ideas.md")).await.unwrap(), [path(template.0)]);
        let resolves = |vault: &Vault<MemoryStorage>, name: &str| {
            vault.resolve_link(&path("Ideas.md"), name).resolution
        };
        assert_eq!(resolves(&vault, "Daily"), Resolution::Resolved(path(template.0)));
        assert!(!matches!(resolves(&vault, "{{ title }}"), Resolution::Resolved(_)));
        let keys = |vault: &Vault<MemoryStorage>| {
            vault.list_properties().into_iter().map(|one| one.key).collect::<Vec<_>>()
        };
        assert_eq!(keys(&vault), ["status"]);

        // The setting counts at once, and so does the plugin.
        let mut settings = vault.settings().clone();
        settings.templates_folder = " /Other/ ".into();
        vault.write_settings(settings.clone()).await.unwrap();
        assert!(keys(&vault).contains(&"kind".to_owned()));
        settings.templates_folder = "Templates".into();
        vault.write_settings(settings.clone()).await.unwrap();
        assert_eq!(keys(&vault), ["status"]);
        settings.enabled_plugins.retain(|id| id != "templates");
        vault.write_settings(settings).await.unwrap();
        assert!(keys(&vault).contains(&"kind".to_owned()));
    }
}

async_test! {
    async fn a_script_is_told_what_each_note_is_called_and_its_tags() {
        let vault = vault(&[
            ("Work/Plan.md", b"---\ntitle: The plan\ntags: [work, 2026, work]\n---\n"),
            ("Bare.typ", b"= Bare"),
            ("One.md", b"---\ntags: home\n---\n"),
            ("Templates/Day.md", b"---\ntitle: \"{{ title }}\"\ntags: [\"{{ tag }}\", day]\n---\n"),
            (".hidden/Secret.md", b"---\ntags: secret\n---\n"),
            (".rocky/Own.md", b""),
            ("Data.csv", b"a,b"),
        ]).await;
        let listed = serde_json::to_value(vault.notes_for_script()).unwrap();
        assert_eq!(listed, serde_json::json!([
            { "path": "Bare.typ", "name": "Bare", "title": "Bare", "tags": [] },
            { "path": "One.md", "name": "One", "title": "One", "tags": ["home"] },
            { "path": "Templates/Day.md", "name": "Day", "title": "Day", "tags": ["day"] },
            { "path": "Work/Plan.md", "name": "Plan", "title": "The plan", "tags": ["2026", "work"] },
        ]));
    }
}

/// `text` with `insertion` made in it and `|` where the cursor then is.
fn made(text: &str, insertion: &TemplateInsertion) -> String {
    let old: Vec<u16> = text.encode_utf16().collect();
    let (mut new, mut from) = (Vec::new(), 0);
    for change in &insertion.changes {
        new.extend_from_slice(&old[from..change.from]);
        new.extend(change.insert.encode_utf16());
        from = change.to;
    }
    new.extend_from_slice(&old[from..]);
    new.insert(insertion.cursor, u16::from(b'|'));
    String::from_utf16(&new).unwrap()
}

/// The note `Plan` with the template in place of what is between the first and
/// the last `|` of `note`, then with `|` at the cursor.
async fn try_inserted(extension: &str, template: &str, note: &str) -> Result<String, Error> {
    let at = format!("Templates/T.{extension}");
    let vault = vault(&[(&at, template.as_bytes())]).await;
    let units = |text: &str| text.replace('|', "").encode_utf16().count();
    let editing = NoteInEditor {
        name: "Plan".into(),
        text: note.replace('|', ""),
        from: units(&note[..note.find('|').unwrap()]),
        to: units(&note[..note.rfind('|').unwrap()]),
    };
    let insertion = vault
        .insert_template(&path(&at), &editing, &values())
        .await?;
    Ok(made(&editing.text, &insertion))
}

async fn inserted(extension: &str, template: &str, note: &str) -> String {
    try_inserted(extension, template, note).await.unwrap()
}

async_test! {
    async fn the_cursor_of_a_new_note_goes_where_the_template_says() {
        let template = "---\r\nfor: {{ cursor }}\r\n---\r\n\u{1F600} {{ title }} {{ cursor }}a{{ cursor }}b";
        let mut vault = vault(&[
            ("Templates/T.md", template.as_bytes()),
            ("Templates/None.md", b"{{ title }}"),
            ("Templates/T.csv", b"a{{ cursor }},b"),
            ("Mine.md", b""),
        ])
        .await;
        let mut make = async |template: &str| {
            let made = vault.create_from_template(&path(template), &VaultPath::ROOT, "Plan", &values()).await;
            let made = made.unwrap();
            let bytes = vault.storage().read(&made.path).await.unwrap().unwrap();
            vault.trash(&made.path).await.unwrap();
            (String::from_utf8(bytes).unwrap(), made.cursor)
        };

        let text = "---\r\nfor:\r\n---\r\n\u{1F600} Plan ab";
        let before = text.strip_suffix("ab").unwrap().encode_utf16().count();
        assert_eq!(make("Templates/T.md").await, (text.to_owned(), Some(before)));
        assert_eq!(make("Templates/None.md").await, ("Plan".to_owned(), None));
        assert_eq!(make("Templates/T.csv").await, ("a,b".to_owned(), None));

        let (template, values) = (path("Templates/T.md"), values());
        let child = vault.create_child_note_from(&path("Mine.md"), "Plan", Some((&template, &values))).await;
        assert_eq!(child.unwrap().cursor, Some(before));
    }

    async fn a_template_goes_in_at_the_cursor() {
        for extension in ["typ", "md"] {
            assert_eq!(inserted(extension, "[{{ title }}]", "a é\u{1F600} | b\n").await, "a é\u{1F600} [Plan]| b\n");
            assert_eq!(inserted(extension, "x{{ cursor }}y{{ cursor }}z", "a |gone| b").await, "a x|yz b");
        }
        assert_eq!(inserted("md", "a\r\n{{ cursor }}b\r\n", "|").await, "a\n|b\n");
    }

    async fn the_title_is_that_of_the_note_being_edited() {
        assert_eq!(
            inserted("md", "{{ title }}", "---\ntitle: The plan\n---\n|").await,
            "---\ntitle: The plan\n---\nThe plan|"
        );
    }

    async fn properties_are_merged_and_the_notes_own_win() {
        let template = "---\nstatus: new\ntags: [b, c, b]\naliases: Plans\npeople:\n  - Ana\nday: {{ today }}\nempty: 1\nsizes: [1, 2]\nkind: [x]\n---\nBody";
        let note = "---\n# mine\nstatus:   'old' # keep\ntags: [a,  b]\naliases:\n  - 'P'\nempty:\nsizes: [1.0]\nkind: y\n---\n\nText |";
        let once = inserted("md", template, note).await;
        assert_eq!(
            once,
            "---\n# mine\nstatus:   'old' # keep\ntags: [a,  b,  c]\naliases:\n  - 'P'\n  - Plans\nempty: 1\nsizes: [1.0, 2]\nkind: y\npeople:\n- Ana\nday: 2026-03-07\n---\n\nText Body|"
        );
        assert_eq!(inserted("md", template, &once).await, once.replace("Body|", "BodyBody|"));
    }

    async fn a_note_without_properties_gets_those_of_the_template() {
        assert_eq!(
            inserted("typ", "/*---\ntags: [a]\n---*/\n= {{ title }}\n", "|Text").await,
            "/*---\ntags:\n- a\n---*/\n= Plan\n|Text"
        );
        assert_eq!(
            inserted("typ", "/*---\ntags: [a]\n---*/\n", "One |two| three").await,
            "/*---\ntags:\n- a\n---*/\nOne two| three",
            "with no text to insert, the selected text stays"
        );
    }

    async fn the_text_never_goes_in_the_properties() {
        assert_eq!(inserted("md", "x", "---\na|: 1\n---\nText").await, "---\na: 1\n---\nx|Text");
        assert_eq!(inserted("md", "x", "|---\na: 1\n---\nText|").await, "---\na: 1\n---\nx|");
        assert_eq!(inserted("md", "x", "---\na: 1\n---|").await, "---\na: 1\n---\nx|");
        assert_eq!(inserted("md", "---\nb: 2\n---\nx", "---\na: 1\n---|").await, "---\na: 1\nb: 2\n---\nx|");
    }

    async fn a_template_that_fails_says_why() {
        for (extension, template, note, says) in [
            ("md", "a\n{{ author }}", "|", "line 2: \"{{ author }}\" is not known"),
            ("md", "---\na: [\n---\nx", "|", "line"),
            ("md", "---\nexcalidraw-plugin: parsed\n---\nx", "|", "drawing"),
            ("csv", "a,b", "|", "only a note"),
            ("typ", "/*---\na: 1\n---*/\n", "/*---\nb: [\n---*/\n|", ""),
            ("typ", "/*---\na: 1\n---*/\n", "/*---\nb: 1\n|", "never closed"),
        ] {
            let error = try_inserted(extension, template, note).await.unwrap_err();
            assert!(error.to_string().contains(says), "{error}");
        }
        // Properties that cannot be read are no reason to refuse mere text.
        assert_eq!(inserted("md", "x", "---\nb: [\n---\n|").await, "---\nb: [\n---\nx|");
    }
}

async_test! {
    async fn a_scripts_values_keep_their_type_where_a_mark_is_all_there_is() {
        let values = values()
            .with_json(
                r#"{"people": ["Ana", "Zé: 2"], "id": 9007199254740993, "ratio": 1.0, "done": false, "title": "Mine", "none": null, "code": "{{ today }}"}"#,
            )
            .unwrap();
        let template = "---\npeople: {{ people }}\nid: {{ id }}\nratio: {{ ratio }}\ndone: {{ done }}\n---\n# {{ title }}: {{ people }} {{ id }} {{ code }}{{ none }}\n";
        assert_eq!(
            filled_with("md", template, &values).await,
            "---\npeople: [Ana, \"Zé: 2\"]\nid: 9007199254740993\nratio: 1.0\ndone: false\n---\n# Mine: Ana, Zé: 2 9007199254740993 {{ today }}\n"
        );
    }
}

#[test]
fn only_a_json_object_gives_values() {
    for json in ["", "[1]", "3", "{} {}", "{"] {
        assert!(values().with_json(json).is_err(), "{json}");
    }
}
