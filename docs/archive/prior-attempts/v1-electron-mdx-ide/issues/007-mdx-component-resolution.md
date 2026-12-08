# MDX Component Resolution

## What to build

Extends the Markdown Live Preview (issue 6) to support MDX files. When the user opens a `.mdx` file, the Web Worker compiles it with `@mdx-js/mdx` configured to treat component imports as references to `.tsx` files within the vault. The Web Worker resolves imports by reading the target files from the file system and bundling them into the compiled output. Each imported component is wrapped in a try/catch proxy so that a single broken component renders as a red dashed box instead of crashing the entire preview. If any import fails to resolve, a warning toast lists the unresolved imports. Re-compilation is triggered automatically when a referenced component file is saved in the vault (detected via chokidar).

Tests cover: import resolution from vault paths, component-level crash isolation via proxy, re-compilation on dependency save, and unresolved import warnings.

## Acceptance criteria

- [ ] Opening a `.mdx` file activates Live Preview (same as `.md` but with component resolution)
- [ ] The Web Worker parses `import` statements in MDX source and resolves them to `.tsx` files in the vault
- [ ] Resolved component modules are bundled into the compiled output so the preview can render them
- [ ] Each resolved component is wrapped in a try/catch proxy at render time
- [ ] If a component throws during render, its output area shows a red dashed border and a "Component error" label; the rest of the preview continues
- [ ] If an import path does not match any file in the vault, a warning toast lists all unresolved imports
- [ ] Saving a `.tsx` file that is imported by any open MDX file triggers re-compilation of that MDX file automatically
- [ ] Re-compilation on dependency save updates the preview in-place (no flash, no cursor jump)
- [ ] A component that previously crashed and was fixed by a save re-renders successfully on re-compilation
- [ ] Circular imports between MDX and component files are detected and surfaced as a specific error toast
- [ ] Non-React named exports from component files (pure functions, constants) are resolved and available in the compiled output

## Blocked by

- docs/issues/006-markdown-live-preview.md
