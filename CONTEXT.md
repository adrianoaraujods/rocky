# Rocky

Rocky is an open-source app (Tauri: desktop and mobile) for a personal knowledge base: Trilium Notes' structure (a free-form tree, clones, attributes) stored as plain **Typst** files that stay yours even if the app goes away. Editing is live preview in the style of Typbase: every block is rendered except the one under the cursor. See [ADR-0013](docs/adr/0013-restart-tauri-and-typst-notes.md).

The glossary as it stood in the Markdown era is in [docs/archive/CONTEXT-markdown-era.md](docs/archive/CONTEXT-markdown-era.md).

## Language

**Vault**:
A root directory opened in Rocky. The folder tree on disk IS the hierarchy. A vault can be a broad folder (projects, documents, media, code), so notes can link to almost anything on the filesystem. A symbolic link to a folder is followed only when it leads out of the vault: one to a folder that is in the vault already is left out, as everything in it would be listed twice.
_Avoid_: Workspace, project, database

**Note**:
A single piece of authored content: one file of a note document type inside the vault, such as a Typst file (`.typ`). Its identity is its name. Notes of different document types can live in the same vault and link to each other.
_Avoid_: Node, document, entry

**Note name**:
The identifier of a note, equal to its filename minus its extension. Notes of different document types share one name space, so `Ideas.typ` and `Ideas.md` have the same name. Uniqueness across the vault is a workspace setting (default: warn on collision). A note name may not contain `#` (it separates a heading in a link target) or the characters Windows forbids (`\ : * ? " < > |`). Rocky refuses to create or rename a note with them and warns about existing files that have them.
_Avoid_: Title (a title is display text), slug

**Home**:
The one physical location of a note's file inside the vault. Every note has exactly one home (the vault root is a legal one); clone positions are extra. Moving the file re-homes the note; deleting the home deletes the file.
_Avoid_: Canonical position, original location, first clone

**Drawing**:
An Excalidraw drawing, kept as an `.excalidraw` file. It is a note: it has a note name, properties and links. A picture dropped in it from the vault is a copy that knows the image it came from: it shows that as it is now, and counts as a link to it. A Markdown note that Obsidian's Excalidraw plugin wrote is an Obsidian drawing, which Rocky shows and can convert to a drawing, but never writes. While both are there, a link that fits both leads to the drawing ([ADR-0038](docs/adr/0038-drawings-are-notes-in-excalidraw-files.md)).
_Avoid_: Sketch, canvas, whiteboard

**Clone**:
A file or folder that appears in more than one place in the tree: its home plus one or more clone positions. A clone is not a copy: one identity, one file. Clone positions exist only in the tree overlay, and are recorded in the settings of the folder that shows them, where they follow a rename or move as links do. A folder is never shown inside itself. Any note can hold clones: a plain one becomes a folder note first ([ADR-0043](docs/adr/0043-folder-settings-in-the-folder.md)).
_Avoid_: Symlink, copy, duplicate

**Tree overlay**:
The app's view of the vault: the real folder tree with clone edges injected as extra parents, while the disk keeps a single file.
_Avoid_: Virtual tree

**Vault index**:
A derived, rebuildable catalog in `.rocky/`: every file keyed by vault-relative path with its document type, plus what Rocky reads from inside notes (names, properties, links, dependencies). Of a spreadsheet (`.xlsx`, `.csv`) it reads only which cells link into the vault, again when the file changes, so that they are listed with a note's backlinks and follow renames and moves; a spreadsheet is no note for that. Other files are listed but not read, unless their plugin opts in to make them searchable: it extracts the file's text (the PDF plugin does, page by page) and the index keeps it in `.rocky/search-text.json`, keyed by the file's content so an edit makes it stale. In memory it also holds the text of the notes (up to 64 MB of it; the rest is read when searched), so full-text search does not read the vault again. On the web and in the desktop and Android app a vault opens as soon as its files are listed: its notes are read right after, on every opening, and what needs to know what they say (search, links, backlinks, the titles and aliases in quick open, clone positions, the notes' own icons in the tree and the properties suggested) waits for that. Until then quick open lists the notes by name and path, a note shows its document type's icon, and only reserved properties are suggested. The filesystem stays the source of truth; the index can be regenerated at any time.
_Avoid_: Database, store, cache

**Kind**:
The index's classification of a file by what it is on disk: `note` (any file of a note document type, including Typst templates and libraries other notes import) or `file` (everything else).
_Avoid_: Type, document type (a document type is what a file is and how it is shown; kind only says whether it is a note)

**Document type**:
What a piece of content is, such as a Typst note, an image, a PDF, code or a web page, which decides how Rocky shows it. A document type is built in or comes from a plugin, and it says whether its files are notes.
_Avoid_: View type, file type, kind

**Plugin**:
A package that adds document types, tools, commands, keybindings or settings, described by a `rocky-plugin.json` manifest with a tier (`data`, `declarative`, `sandboxed-ui`, `trusted-worker`) and permissions (ADR-0029). Built-in plugins ship with Rocky; Rocky's own tools, commands, keybindings and settings come from one of them, `core`, which is always on. Third-party plugins live in `.rocky/plugins/` and run only once the vault allows them (the `allowThirdPartyPlugins` workspace setting, off by default); each is then off until it is turned on. Which plugins are on is a workspace setting.
_Avoid_: Extension, add-on

**Plugin frame**:
The page of a `sandboxed-ui` plugin, shown in an iframe on its own origin (`sandbox="allow-scripts"`, no access to the app's page or to Tauri). It talks to Rocky only through a message API (`window.rocky` inside the frame) that checks every call against the plugin's manifest permissions, and its Content-Security-Policy allows network access only to the `network:` hosts it declares. It never shows another page: one that takes the plugin's place is removed and can't use the message API (ADR-0029).
_Avoid_: Frame on its own (a frame is the rendered output of a note block), widget, webview

**Tab**:
One open item in a panel: a file (in the vault), a web page, a terminal or a tool. A file has one tab in a window, until "Split right" or "Split down" gives it another; what is typed in one shows in both. A tab never holds an app screen; settings and the Trash are dialogs.
_Avoid_: Document

**New tab**:
A tab that holds nothing yet and offers what to open. The next thing opened in its panel takes its place. The last tab of the main window gives way to one.
_Avoid_: Empty panel, empty page, welcome tab

**Temporary tab**:
A tab whose file has not been edited since it opened: the next file opened in its panel takes its place. Its title is in italics. Editing the file or double-clicking the tab keeps it, for good. Only tabs of files can be temporary.
_Avoid_: Preview tab (a preview is a rendered note), unpinned tab

**Web page**:
A page from the web open in a tab, reached from an `https://` link or a `.url` file in the vault. Always written in full, because a page alone is a Typst or PDF page.
_Avoid_: Page, site, bookmark (a bookmark is a `.url` file)

**Terminal**:
A shell session open in a tab, starting in the vault root. One terminal per tab; to see two side by side, open them in two panels.
_Avoid_: Shell (the shell is the program running inside the terminal), console

**Panel**:
A region of a zone with its own tabs. Every panel works the same way: any tab can go in any panel. Panels can be split, resized and dragged.
_Avoid_: Pane, split (a split is the act of dividing a panel), tool panel, sidebar panel

**Zone**:
A tiled area of the window where panels are split, resized and dragged. The window has one main zone in the middle and up to four sidebars around it; an extra window has only the main zone.
_Avoid_: Workspace, layout, canvas

**Main zone**:
The zone in the middle of the window, between the sidebars.
_Avoid_: Editor area, centre

**Sidebar**:
A zone on one edge of the window: left, right, top or bottom. Dragging a tab to the edge of the window creates the sidebar there; a sidebar with no tabs left disappears. Each edge has one keybind that collapses and expands its sidebar, and a toggle: the left one's in the ribbon, the others' in the window's top right corner.
_Avoid_: Sidebar panel, pinned panel, dock, drawer (a drawer is how a sidebar shows on a phone)

**Ribbon**:
The strip of icons down the window's left side: the left sidebar's toggle, the tabs of its panels, and the actions on the whole app (command palette, Trash, theme, workspace settings, Switch vault). It stays when the sidebar collapses; on a phone it is in the left sidebar's drawer (ADR-0032).
_Avoid_: Activity bar, toolbar, rail

**Main window**:
The window with the ribbon and the sidebars, which opens the vault. Closing it closes Rocky.
_Avoid_: Parent window, first window

**Extra window**:
A desktop window beside the main one, on the same vault, with only a main zone. "Open in new window" makes one, and so does dragging a tab out of every window or its "Move to new window". It is kept in the vault's layout and closes with its last tab, or with the main window (ADR-0046).
_Avoid_: Pop-out, popup, child window, secondary window

**Window frame**:
Who draws the desktop window's title bar and its minimise, maximise and close buttons: hidden (the buttons are at the end of the row of tabs), Rocky's own title bar, or the desktop's. Each device has its own choice, which takes effect when Rocky restarts (ADR-0033).
_Avoid_: Frame on its own (a frame is the rendered output of a note block), chrome, decorations

**Zoom**:
The scale of the whole desktop app, web pages included, from 50% to 300%. Each device has its own, the same in every vault. A browser and Android have a zoom of their own, so there is none there (ADR-0033). A PDF or a drawing also has a zoom, of what it shows only.
_Avoid_: UI scale, font size

**Tool**:
An app feature that works on the vault or on the open content, such as the file tree, backlinks, the outline or search. A tool opens in a tab like content does.
_Avoid_: Widget, view

**Ignore pattern**:
A user-configured glob in `.rocky/settings.json` (beyond the built-in `.rocky/` and `.git/` excludes) that removes matching paths from watching, the index and the tree.
_Avoid_: Exclude

**Profile**:
A preset chosen when a vault is created or first opened, such as writing or developing with agents. It writes the vault's workspace settings (the default note type and which plugins are on) and keeps no link to them afterwards.
_Avoid_: Template, mode

**Workspace setting**:
A preference scoped to the opened vault, stored in `.rocky/settings.json` (authoritative user config, not derived).
_Avoid_: Global setting

**Frame**:
The rendered output of one top-level block of a note, with the source byte range it came from. Live preview shows frames for every block except the one the cursor is in, which shows source (Typbase's model).
_Avoid_: Widget (a widget is the editor's container for a frame)

**Mode**:
How a note is shown in its tab: live preview, source, side-by-side (source next to the rendered note) or read.
_Avoid_: View (a view is what a tab shows), split (a split divides panels, not a note)

**Dependency**:
A file that a Typst note imports, includes or reads: another note (`#import`, `#include`), a picture, data (`csv`, `json`…) or a bibliography. When a dependency changes, appears or goes, the open notes that use it re-render, and a note shows which notes use it. The paths follow a rename or move as links do (ADR-0024).
_Avoid_: Embed (an embed is an `#include` shown in place; a dependency is the relationship), transclusion

**Snippet**:
A user-written CSS file stored in the vault and switched on or off per vault. An enabled snippet styles the whole app: chrome, editor and the box around each frame, but not the typesetting inside a frame, which Typst controls.
_Avoid_: Theme (a theme is a packaged look; a snippet is the user's own CSS), stylesheet

**Note class**:
A CSS class a note declares in its own properties. It is applied only while that note is shown, so snippets can style individual notes.
_Avoid_: cssclass (the Obsidian key name), tag

**Properties**:
A note's YAML header, written at the very top of the file between `/*---` and `---*/` so the file stays valid Typst. The app shows it as a properties panel, or as text where the source shows, never both. In the panel an icon before each key says its property type, or that the property is a reserved one. A click on that icon opens the property's menu; dragging it, or Alt+Up and Alt+Down on it, moves the property in the panel and in the file. That menu can also hide the property in every note's panel, always or only while it is empty (no value, an empty text or an empty list); it is kept in `.rocky/properties.json` and changes no note. A line at the panel's end, as "2 hidden", shows the hidden ones dimmed until the note is left. One that is being edited or has an error is not hidden. While a key or value is typed there, those that other notes have are suggested, the most used first; hidden notes do not count.
_Avoid_: Frontmatter (implies bare `---`, which is not valid Typst), metadata

**Reserved property**:
A property key Rocky gives meaning to: `title`, `aliases`, `icon`, `cssclasses`, `tags`. Every other key is a free-form attribute.
_Avoid_: System property

**Title**:
Display text for a note, from its `title` property; the note name when absent. A folder can have one too, in its folder settings: the file tree and the location above an open file show it, and everything else goes by the folder's real name.
_Avoid_: Name (the name is the identity)

**Icon**:
What stands for a note wherever Rocky lists it (file tree, tabs, quick open, search, backlinks), from its `icon` property; its document type's icon when that is absent, empty or not text. One or two characters or one emoji show as they are. Else it is the name of a [Lucide](https://lucide.dev/icons) icon, in any case, as `book-open` or `BookOpen`; `lucide:x` is always the icon. Else the first letters of two words, or the first character. Only what is shown is shortened, never the value. A folder shows the icon of its folder settings, or else that of its folder note. **Change icon**, in the menu of a file or folder, asks for one of the Lucide icons and writes its name in the property, or in the folder settings; a file that is not a note has no icon of its own.

**Alias**:
An extra name, from the `aliases` property, that note links also resolve to when no note or file has it as its name.

**Attribute**:
Any non-reserved property: a free-form key and value on a note.
_Avoid_: Field, label (a label is Typst's `<name>` syntax)

**Tag**:
A plain string listed in a note's `tags` property.
_Avoid_: Category, label

**Link target**:
Where a link points: any link destination without a URL scheme (ADR-0030). Four forms: a note name, found anywhere in the vault, with or without its extension (`Ideas`, `My Note`), where a name wins over an alias and case only tells two names apart; a shortest unique path when the name alone is ambiguous (`Work/Ideas`); a vault-root path with a leading slash (`/Work/Ideas.typ`); or a path relative to the linking note, starting with `./` or `../` (`../Work/Ideas.typ`). A heading may follow after `#`. In Typst notes it matches a heading's label first (`#intro`), then its text (`#Introduction`); in Markdown notes a `{#id}` first, then the text, then the text without case and punctuation, as in Obsidian, then the GitHub slug. Which form new links get is a workspace setting, defaulting to the shortest form, as in Obsidian. In a spreadsheet, what follows `#` is a sheet range instead. A link in an `.xlsx` cell is a hyperlink with a path relative to the workbook, as Excel has it; in a `.csv` cell it is `[[Ideas]]`, alone in the cell. An update of links changes only the address in the workbook's file and leaves the rest of it byte for byte; a workbook that cannot be read (a password, damage, its size) is left alone, and the user is told.

**Sheet range**:
The part of a spreadsheet that a link target names after `#`, written as in Excel: a sheet and its cells (`Costs.xlsx#Budget!A1:C3`), a whole sheet (`#Budget`), or cells of the first sheet (`#A1:C3`). Without one, the target is the first sheet.
_Avoid_: Selection, area, table

**Note link**:
A link to a note. In a Typst note it is a real Typst link, `#link("Ideas")`, so it survives export and plain Typst compiles. In a Markdown note it is a Markdown link (`[text](Ideas.md)`) or a wikilink (`[[Ideas]]`). A link whose target matches more than one note is shown as ambiguous, never resolved silently.
_Avoid_: `rocky:` link (the scheme was dropped)

**Wikilink**:
`[[Ideas]]`, Obsidian's link syntax. Stored as a note link in Markdown notes; in the body of a Typst note only a typing shortcut that opens the link picker, never stored. A cell of a `.csv` file whose whole text is one is a link too. The properties of any note can hold it, Typst notes too; that is provisional ([ADR-0037](docs/adr/0037-wikilinks-in-typst-note-properties.md)).

**Path link**:
A link to any file in the vault that is not a note (a PDF, an image), using the path forms of a link target.

**Embed**:
Another note or file shown inside a note: in a Typst note, Typst's own `#include` or `#image` with a vault-root or relative path; in a Markdown note, `![[…]]`. An embedded spreadsheet or drawing is only looked at there. Embeds across the two formats come later.
_Avoid_: Transclusion

**Trash**:
Where deleted files go: the operating system's trash where one exists, otherwise `.rocky/trash/` in the vault. Rocky never destroys files.

**Folder note**:
A note that belongs to a folder and shares its name, stored inside it: `Projects/Projects.typ`. In the tree, the folder's name is underlined and opens this note; the rest of its row opens and closes the folder. A folder can name another note in it as its folder note, in its folder settings or with **Use as folder note** in that note's menu; that note keeps its own name when the folder is renamed, and moves without it.
_Avoid_: Index note, main file

**Folder settings**:
What the user chose for one folder, such as its display title, its icon, its folder note, whether it starts open, the templates of new notes, and the order of what is in it with its clones, kept in the folder as `.rocky.json`. A template there, by type of note, is what every new note in the folder starts from, and in the folders inside it that do not choose their own; None is a choice too. The vault itself has only templates and an order. It goes where the folder goes, and exists only once something was chosen.
_Avoid_: Metadata file, meta file, workspace setting (that is the whole vault's)

**Item**:
One of the things a folder lists in its settings, in their order: a file or folder, a separator (a line, with or without a label) or a web link. What the settings do not list comes after, folders first, then by name. A note can be shown as its title or an alias, for as long as it has that, and a folder can show its contents in its own place, without its row. **Reorder items…** changes them; dragging in the tree only ever moves files. An item follows its file when that is renamed in Rocky, and goes when that is moved away or deleted.
_Avoid_: Entry (in the interface), child

**Outline**:
The tool that lists the headings of the focused note, or a PDF's own table of contents.
_Avoid_: Contents, summary, table of contents (as the tool's name)

**Hidden file**:
A file or folder whose name starts with a dot or that the user chose to hide, or that is inside such a folder. The choice is kept in the settings of the folder it is in, and made there or in its own folder settings. It is in the vault index, but the tree and search leave it out unless the user asks for it, with one choice for the tree (and the folders a file can be moved to) and another for search, quick open and the link picker.
_Avoid_: Ignored file (an ignore pattern takes a file out of the index)

**Writing menu**:
The menu of a note's text, from a right click, a long press or the keyboard's menu key: links, formats, kinds of paragraph, things to insert and the clipboard. It writes the note's own syntax, and leaves out what that syntax lacks: a Typst note has no external link, task list or callout there, and all that is written in it compiles in plain Typst (ADR-0024). Each item is also a command. In a table's cell its items come after those of the row and column.
_Avoid_: Context menu (every menu from a right click is one), formatting toolbar

**Template**:
Any file in the vault's templates folder (`Templates`, unless the workspace settings name another), used to start a new file or to fill in part of a note. Its marks, `{{ title }}`, `{{ today }}` and `{{ now }}`, are filled in for the new file or the note it is inserted in, and the first `{{ cursor }}` in a note's text is where the cursor goes; `{{ today("DD/MM/YYYY") }}` gives a date another form, and `\{{` is a plain `{{`. **Insert template…** puts one in the open note, of the same type: its text at the cursor, and its properties merged, where the note's own values win and lists are combined. It stays what it is: a template that is a note is still a note, opened, searched and linked to, but its properties are not suggested for other notes, and an alias with a mark is no name. Templates are a built-in plugin, on by default.
_Avoid_: Profile, Typst template (a Typst file that notes import)

**Template script**:
Code next to a template, with its name (`Meeting.js` for `Meeting.md`), that works out values for it: it gets the new file's details and gives back an object, whose keys are more names for the template's marks, and whose `rocky` key can set the file's name, places, text and properties. While it runs, it can ask the user questions and read notes ([docs/template-scripts.md](docs/template-scripts.md)); cancelling a question stops it. It is an **isolated script** or a **program**, by its extension. An isolated script, in `.js` or `.ts`, runs inside Rocky on every platform, without access to the app or the device ([ADR-0047](docs/adr/0047-javascript-scripts-run-isolated-in-rocky.md)). A program, in any other language, runs on the desktop only, once the user has approved its text on that device, and is asked about again whenever that changes; the device's settings say which program runs each extension. A template has one script at most, and one with a script makes nothing where that cannot run. A script is not listed as a template. Template scripts are a built-in plugin, off by default ([ADR-0042](docs/adr/0042-template-scripts-are-programs-of-the-device.md)).
_Avoid_: Macro, plugin

**Custom command**:
A command that the user made in the workspace settings, with a name, an action and, if wanted, a destination and a shortcut. Its action is a template to use, a script of the vault to run, or a command line for the system's shell. It is in the command palette and among the shortcuts as every other command, and is disabled, with the reason, where it cannot run. It is kept in the vault, but each device approves a command line before running it ([ADR-0042](docs/adr/0042-template-scripts-are-programs-of-the-device.md)).
_Avoid_: Macro (several actions in a row, which Rocky does not have), script

**Spelling language**:
A language the vault's notes are checked in, chosen in its workspace settings; none at first. A word is misspelled when no chosen language has it, in the prose of a note only. Each device downloads the language's dictionary once and keeps it in its own data, never in the vault ([ADR-0044](docs/adr/0044-spelling-with-hunspell-dictionaries-in-a-worker.md)).
_Avoid_: Dictionary (the downloaded files, or the user's own words)

**Own words**:
The words the user added to the vault's spelling, with **Add to dictionary** in a note's menu or in the workspace settings. They are right in every spelling language: one in lower case with a capital too, one with capitals only as it is written. They are kept in `.rocky/dictionary.txt`, one per line and sorted, so that they follow the vault; another program may edit it.
_Avoid_: Custom dictionary

**Property type**:
What a property key holds in the whole vault: checkbox, date, date and time, list, number or text. It is worked out from the notes unless the user chose it, and it never changes what is in a note. The user chooses it in the menu of a property's icon, and it is kept in `.rocky/properties.json`. Without that it is the key's type in Obsidian (`.obsidian/types.json`, which Rocky only reads), else the one most notes use; hidden notes do not count. A value that does not fit is edited as text, with a warning. A reserved property has none.
_Avoid_: Kind, format

## Architecture

**Local file store**: notes and their hierarchy live as real files and folders; `.rocky/` holds the derived vault index, user config (settings, snippets) and the fallback trash.
