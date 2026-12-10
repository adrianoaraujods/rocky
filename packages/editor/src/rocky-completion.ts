// Rocky: completions inside `rocky:` strings (issue #63). While a note name is
// typed, the host offers note names; once the target carries a `#`, the offer
// switches to that note's headings, typed after the `#`.

import {
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from "@codemirror/autocomplete"
import { EditorState, type Extension } from "@codemirror/state"

const SCHEME = "rocky:"

/** One completion offered inside a `rocky:` string. */
export type RockyCompletion = {
  /** The text inserted into the string when this is chosen. */
  label: string
}

/**
 * The host's suggestions for the text typed inside a `rocky:` string: note
 * names while a name is typed, the note's headings once the target carries a
 * `#` (issue #63).
 */
export type RockyCompletionSource = (
  target: string,
) => RockyCompletion[] | Promise<RockyCompletion[]>

/**
 * Completes inside `rocky:` strings from the host's `source`. It joins the
 * engine's Typst completions as language data — CodeMirror's `override` would
 * replace, or clash with, the sources other extensions add this way.
 */
export function rockyCompletions(source: RockyCompletionSource): Extension {
  const completions = rockyCompletionSource(source)
  return EditorState.languageData.of(() => [{ autocomplete: completions }])
}

function rockyCompletionSource(host: RockyCompletionSource) {
  return async (
    context: CompletionContext,
  ): Promise<CompletionResult | null> => {
    const found = rockyTarget(context.state, context.pos)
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
 * The `rocky:` target the caret at `pos` is typing, and where inserted text
 * replaces what is typed: after `rocky:` for a note name, after the `#` for a
 * heading. Null when the caret is not inside a `rocky:` string.
 */
function rockyTarget(
  state: EditorState,
  pos: number,
): { from: number; target: string } | null {
  const line = state.doc.lineAt(pos)
  const before = state.sliceDoc(line.from, pos)
  const quote = before.lastIndexOf('"')
  if (quote === -1) return null
  const rest = before.slice(quote + 1)
  if (!rest.startsWith(SCHEME)) return null
  const targetStart = pos - (rest.length - SCHEME.length)
  const target = rest.slice(SCHEME.length)
  const hash = target.indexOf("#")
  return {
    from: hash === -1 ? targetStart : targetStart + hash + 1,
    target,
  }
}
