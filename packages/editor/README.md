# @rocky/editor

CodeMirror 6 live preview for Typst notes. It is a fork of
[Typbase](https://github.com/lemueldls/typbase)'s `@typbase/codemirror` at
commit `ddc758b`, see ADR-0017, driven by `@rocky/engine`.

- Every top-level block of the note is shown as its rendered Typst frame,
  except the block under the cursor, which shows its source.
- The open block keeps its frame's height, so the page does not jump.
- The engine runs in a Web Worker (ADR-0015): compiles are asynchronous, one at
  a time, and a result for text that changed meanwhile is dropped.
- Frames whose content did not change keep their DOM; the engine is told which
  frames the editor already holds and does not send their SVG again.

Typbase's notebook cells, HTML renderer, spaces and `typbase://` links are
removed. Highlighting, autocomplete, hover and diagnostics (Typbase's
`highlight.ts`, `language.ts`, `hover.ts`, `lint.ts` and friends) are not wired
to the asynchronous engine yet; they were part of the verbatim import commit and
come back with #43.

## Setup

```ts
import { EditorView } from "@codemirror/view"
import { livePreview, TYPST_EDITOR_LINE_HEIGHT } from "@rocky/editor"
import "@rocky/editor/theme.css"

await engine.configure({ lineHeightRatio: TYPST_EDITOR_LINE_HEIGHT })
const view = new EditorView({
  parent,
  doc: text,
  extensions: livePreview({ engine, path: "Welcome.typ" }),
})
```

After changing the engine's theme, dispatch `recompileEffect` so the frames are
typeset again.

## Theming

`theme.css` reads every value from a `--typst-*` custom property on `:root`.
Set the properties to restyle the editor without copying rules.

## Licence

Apache-2.0, like the Typbase code it comes from: see `LICENSE` and `NOTICE`.
Files Rocky changed start with a `Modified by Rocky from Typbase` comment.
