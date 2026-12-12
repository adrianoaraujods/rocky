// Rocky: completions inside link destinations (issue #63, scheme-less per
// ADR-0030). While a note name is typed inside a `link("…")` destination,
// the host offers note names; once the target carries a `#`, the offer
// switches to that note's headings, typed after the `#`.

import {
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from "@codemirror/autocomplete"
import { EditorState, type Extension } from "@codemirror/state"

import { hasUrlScheme } from "./links.ts"

/** One completion offered inside a link destination. */
export type RockyCompletion = {
  /** The text inserted into the string when this is chosen. */
  label: string
}

/**
 * The host's suggestions for the text typed inside a `link("…")`
 * destination: note names while a name is typed, the note's headings once
 * the target carries a `#` (issue #63).
 */
export type RockyCompletionSource = (
  target: string,
) => RockyCompletion[] | Promise<RockyCompletion[]>

/**
 * Completes inside `link("…")` destinations from the host's `source`. It
 * joins the engine's Typst completions as language data — CodeMirror's
 * `override` would replace, or clash with, the sources other extensions add
 * this way.
 */
export function rockyCompletions(source: RockyCompletionSource): Extension {
  const completions = rockyCompletionSource(source)
  return EditorState.languageData.of(() => [{ autocomplete: completions }])
}

function rockyCompletionSource(host: RockyCompletionSource) {
  return async (
    context: CompletionContext,
  ): Promise<CompletionResult | null> => {
    const found = linkTarget(context.state, context.pos)
    if (!found) return null
    const completions = await host(found.target)
    if (context.aborted) return null
    return {
      from: found.from,
      options: completions.map(({ label }): Completion => ({ label })),
      // A `#` starts the heading's fragment: the offer switches to the note's
      // headings rather than filtering the note names by it.
      validFor: (text: string) => !text.includes("#"),
    }
  }
}

/**
 * The vault-link target the caret at `pos` is typing inside a `link("…")`
 * destination, and where inserted text replaces what is typed: from the
 * start of the target for a note name, after the `#` for a heading. Null
 * when the caret is not inside a destination, or is typing a URL scheme —
 * those links leave the vault (ADR-0030).
 */
function linkTarget(
  state: EditorState,
  pos: number,
): { from: number; target: string } | null {
  const line = state.doc.lineAt(pos)
  const before = state.sliceDoc(line.from, pos)
  // The destination being typed: after `link("` or `dest: "`, unclosed.
  const open = /(?:link\(\s*|dest:\s*)"([^"]*)$/.exec(before)
  if (!open) return null
  const target = open[1]
  if (hasUrlScheme(target)) return null
  const targetStart = pos - target.length
  const hash = target.indexOf("#")
  return {
    from: hash === -1 ? targetStart : targetStart + hash + 1,
    target,
  }
}
