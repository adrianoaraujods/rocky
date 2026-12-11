// Modified by Rocky from Typbase (Apache-2.0), commit ddc758b.
//
// Typbase ran a second, diagnostics-only compile as a CodeMirror linter
// source. Rocky's live preview already gets the diagnostics with every
// compile, so they are handed to `@codemirror/lint` from there. Rocky adds
// host diagnostics (such as invalid properties), shown beside them.

import {
  forEachDiagnostic,
  type Diagnostic as LintDiagnostic,
  setDiagnostics,
} from "@codemirror/lint"
import {
  EditorState,
  type Extension,
  StateEffect,
  StateField,
  type TransactionSpec,
} from "@codemirror/state"
import type { Diagnostic } from "@rocky/engine"

import { parseBackticks } from "./highlight.ts"

export const TYPST_LINT_MARK = "cm-typst-lint"

/** The `source` of host diagnostics, telling them from the compile's. */
const HOST = "host"

/**
 * Dispatch this, on its own, to show diagnostics the host found, such as
 * invalid properties. They replace the host's earlier ones and stay beside
 * every compile's diagnostics, also in source mode.
 */
export const hostDiagnosticsEffect = StateEffect.define<readonly Diagnostic[]>()

const hostDiagnosticsField = StateField.define<readonly Diagnostic[]>({
  create: () => [],
  update(diagnostics, transaction) {
    if (transaction.docChanged)
      diagnostics = diagnostics.map((diagnostic) => ({
        ...diagnostic,
        from: transaction.changes.mapPos(diagnostic.from, 1),
        to: transaction.changes.mapPos(diagnostic.to, -1),
      }))
    for (const effect of transaction.effects)
      if (effect.is(hostDiagnosticsEffect)) diagnostics = effect.value
    return diagnostics
  },
})

function hostLintDiagnostics(
  diagnostics: readonly Diagnostic[],
  length: number,
): LintDiagnostic[] {
  return toLintDiagnostics(diagnostics, length).map((diagnostic) => ({
    ...diagnostic,
    source: HOST,
  }))
}

/** Host diagnostics, shown with the lint diagnostics already in place. */
export const hostDiagnostics: Extension = [
  hostDiagnosticsField,
  EditorState.transactionExtender.of((transaction) => {
    const host = transaction.effects.findLast((effect) =>
      effect.is(hostDiagnosticsEffect),
    )
    if (!host?.is(hostDiagnosticsEffect)) return null
    const { startState } = transaction
    const kept: LintDiagnostic[] = []
    forEachDiagnostic(startState, (diagnostic, from, to) => {
      if (diagnostic.source !== HOST) kept.push({ ...diagnostic, from, to })
    })
    const spec = setDiagnostics(startState, [
      ...kept,
      ...hostLintDiagnostics(host.value, startState.doc.length),
    ])
    return { effects: spec.effects }
  }),
]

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

/**
 * The transaction that shows a compile's diagnostics in the editor, beside
 * the host's.
 */
export function showDiagnostics(
  state: EditorState,
  diagnostics: readonly Diagnostic[],
): TransactionSpec {
  return setDiagnostics(state, [
    ...toLintDiagnostics(diagnostics, state.doc.length),
    ...hostLintDiagnostics(
      state.field(hostDiagnosticsField, false) ?? [],
      state.doc.length,
    ),
  ])
}
