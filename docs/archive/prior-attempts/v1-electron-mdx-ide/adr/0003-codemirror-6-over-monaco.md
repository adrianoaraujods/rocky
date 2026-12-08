# ADR 0003: CodeMirror 6 over Monaco

## Status

Accepted

## Context

Rocky needs a code editing surface. Two mature options exist for Electron + TypeScript IDEs:

1. **Monaco Editor** — what VS Code uses. Ships with a minimap, diff editor, integrated find/replace, bracket matching, autocomplete, multi-cursor, and an undo/redo stack out of the box. It is the default choice for Electron-based IDEs because VS Code proved it works at scale. However, its view layer is monolithically designed around a text-editing paradigm — inline rich rendering per line (Live Preview) requires fighting the decoration API, which was not designed for replacing entire line content with arbitrary DOM.

2. **CodeMirror 6** — a modular, extensible editor framework. Individual features are opt-in packages (syntax highlighting, autocomplete, search, etc.), not baked into the core. Its view layer is built around `ViewPlugin` and `DecorationSet`, which allow per-line DOM replacement — exactly the pattern needed for Live Preview. It is used by several next-generation editors (e.g., the Zed editor's web frontend, various note-taking apps).

Rocky's differentiator is Live Preview for markdown and MDX — inactive lines display compiled React output, not source text. This requires per-line DOM grafting where the editor viewport conditionally replaces a line's text presentation with arbitrary rendered HTML/React elements. Monaco's decoration API supports overlays and line widgets, but not the seamless toggling of entire line content between source and render. CM6's `Decoration.replace` does exactly this.

The risk is that CM6 requires more assembly — minimap, diff view, and other IDE chrome must be built as custom extensions rather than toggled on in config. This is acceptable because those features are not MVP requirements.

## Decision

Use CodeMirror 6 as the editor surface. The editor module will:
- Use `@codemirror/view` for the core view layer
- Install extensions for syntax highlighting (via Shiki), bracket matching, autocomplete, search, and multi-cursor as needed
- Build a custom `LivePreviewPlugin` (a `ViewPlugin`) that reads compiled MDX output from the MDX Compiler module and applies `Decoration.replace` to inactive lines
- Toggle decorations on cursor movement — active line gets no decoration (raw source), inactive lines get the render decoration

## Consequences

### Positive

- Per-line DOM replacement is a first-class feature of CM6's decoration system
- Modular architecture — only load the features Rocky needs, not the entire Monaco bundle
- CM6's extension API is cleaner than Monaco's for custom view behaviour
- Smaller bundle size than Monaco (CM6 core is ~60KB gzipped vs. Monaco's ~2MB)

### Negative

- No built-in minimap, diff editor, or integrated debugger chrome — must be built or sourced as separate packages
- Smaller community and fewer pre-built extensions compared to Monaco
- Team must learn CM6's extension model rather than Monaco's (which many developers already know from VS Code)
- No built-in `TextModel` API — CM6 uses `EditorState` and `Transaction` which are different paradigms

### Mitigations

- CM6's ecosystem provides third-party packages for most missing features (search, autocomplete, keybindings)
- The minimap and diff editor are not MVP requirements — can be added post-MVP as separate view modules

## Alternatives Considered

- **Monaco Editor**: rejected because Live Preview requires per-line DOM replacement that fights Monaco's design. The bundle size and architecture lock-in are not worth the built-in features Rocky doesn't need in MVP.
- **Ace Editor**: mature but maintenance has slowed. CM6 is the more active and modern choice.
- **ProseMirror / Slate**: structured rich-text engines designed for collaborative editing, not code editing. Wrong paradigm.
