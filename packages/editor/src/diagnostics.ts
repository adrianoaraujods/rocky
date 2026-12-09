// Modified by Rocky from Typbase (Apache-2.0), commit ddc758b.
//
// Typbase ran a second, diagnostics-only compile as a CodeMirror linter
// source. Rocky's live preview already gets the diagnostics with every
// compile, so they are handed to `@codemirror/lint` from there.

import {
  type Diagnostic as LintDiagnostic,
  setDiagnostics,
} from "@codemirror/lint"
import type { EditorState, TransactionSpec } from "@codemirror/state"
import type { Diagnostic } from "@rocky/engine"

import { parseBackticks } from "./highlight.ts"

export const TYPST_LINT_MARK = "cm-typst-lint"

/** Converts engine diagnostics into CodeMirror lint diagnostics. */
export function toLintDiagnostics(
  diagnostics: readonly Diagnostic[],
  length: number,
): LintDiagnostic[] {
  return diagnostics.map((diagnostic) => {
    const from = Math.min(diagnostic.from, length)
    return {
      from,
      to: Math.max(from, Math.min(diagnostic.to, length)),
      severity: diagnostic.severity,
      message: diagnostic.message,
      markClass: TYPST_LINT_MARK,
      renderMessage() {
        const fragment = document.createDocumentFragment()
        const paragraph = document.createElement("p")
        parseBackticks(diagnostic.message, paragraph)
        fragment.append(paragraph)

        if (diagnostic.hints.length) {
          const list = document.createElement("ul")
          list.className = "typst-hints"
          for (const hint of diagnostic.hints) {
            const item = document.createElement("li")
            parseBackticks(hint, item)
            list.append(item)
          }
          fragment.append(list)
        }

        return fragment
      },
    }
  })
}

/** The transaction that shows a compile's diagnostics in the editor. */
export function showDiagnostics(
  state: EditorState,
  diagnostics: readonly Diagnostic[],
): TransactionSpec {
  return setDiagnostics(state, toLintDiagnostics(diagnostics, state.doc.length))
}
