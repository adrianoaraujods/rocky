# Rocky.md - Markdown IDE Specification

## Project Overview

- **Name**: Rocky.md
- **Type**: Cross-platform Markdown IDE (Desktop, Mobile, Web)
- **Core Philosophy**: Obsidian-compatible with VS Code extensibility
- **License**: MIT/Apache Open Source
- **Target Users**: Developers/technical users

---

## Architecture

```
packages/
├── vault/        # File operations (read, write, watch)
├── parser/       # Markdown parsing (frontmatter, wikilinks, headings)
├── plugin/       # Plugin system + Obsidian API
├── editor/       # CodeMirror 6 Editor
├── ui/           # React components
├── desktop/      # Electron (Desktop)
├── mobile/       # Capacitor (Mobile)
└── web/          # Next.js (Web - Read-only)

Platform dependencies:
- Desktop: vault + parser + plugin + editor + ui + desktop
- Mobile:  vault + parser + plugin + editor + ui + mobile
- Web:     vault + parser + web (read-only)
```

---

## Editor Features

### View Modes

| Mode         | Description                              |
| ------------ | ---------------------------------------- |
| Source       | CodeMirror 6 editor, syntax highlighting |
| Live Preview | WYSIWYG-style editing                    |
| Reading      | Read-only view                           |

### Markdown Support

- [x] Bidirectional links (`[[wikilinks]]`, backlinks, forward links)
- [x] Heading links & embeds
- [x] Any file type linking & embedding
- [x] Math (LaTeX/KaTeX)
- [x] Embedded content (Mermaid, code blocks)
- [x] YAML frontmatter
- [x] Callouts
- [ ] Tags (removed - create .md files instead)

---

## Plugin Ecosystem

### Obsidian Plugins

- **Approach**: Full API compatibility with single React 19 instance
- **Module Aliasing**: Plugins use app's shared React instead of bundling their own
- **Runtime**: Full access (user trust-based)
- **Default Plugins** (built-in, can be disabled in settings):
  - Dataview
  - Calendar
  - Templater
  - Excalidraw

### VS Code Extensions

- Language extensions only (linters, formatters, language servers)
- Tool integrations (Git, terminals)
- **Not supported**: UI/UX themes and extensions (interface not compatible)

---

## MDX/TSX Support

```
.vault/
├── .rocky/              # App config (hidden)
│   ├── config.json
│   ├── workspaces.json
│   ├── plugins/         # Enabled plugin settings
│   ├── themes/
│   └── snippets/        # Custom CSS
├── components/         # User MDX/TSX components
│   ├── MyChart.tsx
│   └── MyComponent.tsx
└── notes/
    └── document.mdx     # Uses <MyChart />
```

**Pipeline**: Vault watcher → esbuild/MDX bundler → Component registry → MDXProvider

---

## UI Features

### Core UI

- File Explorer (sidebar)
- Search
  - Quick switcher (Ctrl+O)
  - Global search
- Command Palette (Ctrl+P)
- Settings menu
- Theme (Dark / Light / System)
- Custom CSS snippets

### Backlinks & Forward Links

- Collapsible section below each note
- Shows inbound and outbound links
- Not displayed in a separate panel

### Workspaces

- Per-vault workspace configuration in `.rocky/workspaces.json`
- Each workspace defines:
  - Enabled/disabled plugins
  - Enabled/disabled extensions
  - Custom settings overrides

---

## Data Storage

| Data            | Location                      |
| --------------- | ----------------------------- |
| Vault files     | Local filesystem              |
| App config      | `.rocky/` folder inside vault |
| Workspaces      | `.rocky/workspaces.json`      |
| Plugin settings | `.rocky/plugins/`             |
| Themes          | `.rocky/themes/`              |
| CSS snippets    | `.rocky/snippets/`            |

---

## Platforms

| Platform | Framework              | Notes                         |
| -------- | ---------------------- | ----------------------------- |
| Desktop  | Electron               | Primary - Windows, Mac, Linux |
| Mobile   | Capacitor + CodeMirror | Same editor experience        |
| Web      | Next.js + CodeMirror   | Read-only viewer              |

---

## MVP Scope

**Full-featured IDE**:

- [ ] CodeMirror 6 with 3 modes (Source/Live/Reading)
- [ ] Vault management (open, create, switch)
- [ ] File explorer
- [ ] Search (Ctrl+P + global)
- [ ] Backlinks/Forward links (collapsible below note)
- [ ] Command palette
- [ ] Settings menu
- [ ] Theme system (Dark/Light/System + custom CSS)
- [ ] Workspaces
- [ ] Built-in plugins (Dataview, Calendar, Templater, Excalidraw) - can be disabled
- [ ] Plugin system with Obsidian API shim
- [ ] MDX/TSX component loading
- [ ] Git integration (optional, built-in)
