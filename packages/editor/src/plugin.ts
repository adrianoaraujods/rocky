// Modified by Rocky from Typbase (Apache-2.0), commit ddc758b.

import { history, historyKeymap, defaultKeymap } from "@codemirror/commands"
import { type IndentContext, indentService } from "@codemirror/language"
import type { Extension } from "@codemirror/state"
import { EditorView, keymap } from "@codemirror/view"

import { typstSyntaxHighlighting } from "./highlight.ts"
import { typstHoverTooltip } from "./hover.ts"
import { typstAutocomplete } from "./language.ts"
import { typstLintGutter } from "./lint.ts"
import { typstTheme } from "./theme.ts"
import {
  isRendered,
  type LivePreviewOptions,
  livePreviewFrames,
} from "./widgets.ts"

const bracketPairs: Record<string, string> = {
  "(": ")",
  "[": "]",
  "{": "}",
  $: "$",
}

/**
 * Typing a space with the caret between `(` and `)`, `[` and `]`, `{` and `}`,
 * or two `$` pads the empty pair: two spaces go in before the closer and the
 * caret lands between them, so typing `x` gives `( x )`. Returning true stops
 * CodeMirror's default insertion, which would otherwise add a third space.
 */
const addSpaceBeforeClosingBracket = EditorView.inputHandler.of(
  (view, from, to, text) => {
    if (text !== " " || from !== to) return false

    const { state } = view
    const { main } = state.selection
    if (!main.empty) return false

    const pos = main.head
    const before = state.doc.sliceString(pos - 1, pos)
    const after = state.doc.sliceString(pos, pos + 1)

    if (!bracketPairs[before] || after !== bracketPairs[before]) return false

    view.dispatch({
      changes: { from: pos, to: pos, insert: "  " },
      selection: { anchor: pos + 1 },
    })

    return true
  },
)

export const typstEditingExtensions: Extension = [
  addSpaceBeforeClosingBracket,
  indentService.of((ctx: IndentContext, pos: number): number => {
    const last = Math.max(0, pos - 1)
    const prev = ctx.lineAt(last).text
    if (prev.endsWith("$") && prev !== "$") return 0

    const indent = /[{[($]\s*$/.test(prev)

    return ctx.lineIndent(last) + (indent ? ctx.unit : 0)
  }),
]

export type { LivePreviewOptions }

/**
 * Typst language help: syntax highlighting, autocomplete, hover
 * documentation, and compile diagnostics in the gutter (the diagnostics
 * themselves arrive with each live preview compile).
 */
export function typstLanguageHelp({
  engine,
  path,
  onError,
}: LivePreviewOptions): Extension {
  return [
    typstSyntaxHighlighting(engine, path, onError ?? console.error),
    typstAutocomplete(engine, path),
    typstHoverTooltip(engine, path, isRendered),
    typstLintGutter,
  ]
}

/**
 * Everything a note editor needs: live preview frames, Typst language help,
 * Typst editing behaviour, undo history, the default keymap and the editor
 * theme.
 */
export function livePreview(options: LivePreviewOptions): Extension {
  return [
    livePreviewFrames(options),
    typstLanguageHelp(options),
    typstEditingExtensions,
    history(),
    keymap.of([...defaultKeymap, ...historyKeymap]),
    EditorView.lineWrapping,
    typstTheme,
  ]
}
