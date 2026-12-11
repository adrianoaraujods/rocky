// Modified by Rocky from Typbase (Apache-2.0), commit ddc758b.
//
// Rocky asks the asynchronous engine for completions (ADR-0015) and maps its
// completion kinds onto CodeMirror's icon types.

import {
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
  closeBrackets,
  closeBracketsKeymap,
  snippet,
  startCompletion,
} from "@codemirror/autocomplete"
import { EditorState, type Extension } from "@codemirror/state"
import { type EditorView, keymap } from "@codemirror/view"
import type { CompletionKind, CompletionOption, Engine } from "@rocky/engine"

/** CodeMirror's completion icon for each kind of Typst completion. */
const completionTypes: Record<CompletionKind, string> = {
  syntax: "keyword",
  func: "function",
  type: "type",
  param: "property",
  constant: "constant",
  path: "text",
  package: "namespace",
  label: "variable",
  font: "text",
  symbol: "constant",
}

function toCompletion(option: CompletionOption): Completion {
  const completion: Completion = {
    label: option.label,
    type: completionTypes[option.kind],
    ...(option.detail ? { info: option.detail } : {}),
  }
  const { apply } = option
  if (!apply) return completion

  if (!apply.includes("${")) return { ...completion, apply }

  // A snippet: `${}` and `${name}` are fields the user tabs through. An empty
  // first field (such as the argument list of `text(${})`) opens completion
  // again, which offers the function's parameters.
  const applySnippet = snippet(apply)
  const reopen =
    apply.match(/\$\{\w*\}/)?.[0] === "${}" &&
    !(option.kind === "syntax" && option.label === "linebreak")
  return {
    ...completion,
    apply(view: EditorView, chosen: Completion, from: number, to: number) {
      applySnippet(view, chosen, from, to)
      if (reopen) startCompletion(view)
    },
  }
}

function completionSource(engine: Engine, path: string) {
  return async (
    context: CompletionContext,
  ): Promise<CompletionResult | null> => {
    const result = await engine.complete({
      path,
      text: context.state.doc.toString(),
      pos: context.pos,
      explicit: context.explicit,
    })
    if (!result || context.aborted) return null
    return { from: result.from, options: result.options.map(toCompletion) }
  }
}

export const typstLanguageData = EditorState.languageData.of(() => [
  {
    closeBrackets: {
      brackets: ["(", "[", "{", '"', "`", "$"],
      before: ')]}"`$,;',
    },
    commentTokens: { line: "//", block: { open: "/*", close: "*/" } },
    wordChars: "-_",
    indentOnInput: /^\s*[[\]{}()$]$/,
  },
])

/**
 * Autocomplete for Typst functions, parameters, variables and more, from the
 * engine. Brackets close as they are typed, which is also what lets the
 * engine see a function's argument list and offer its parameters.
 *
 * The source joins as language data rather than an `override`: `override` has
 * no merge rule, so another extension adding its own source would clash.
 */
export function typstAutocomplete(engine: Engine, path: string): Extension {
  // One stable source: the completion state matches sources by identity, so
  // a fresh closure per read would lose the result on every update.
  const completions = completionSource(engine, path)
  return [
    typstLanguageData,
    closeBrackets(),
    EditorState.languageData.of(() => [{ autocomplete: completions }]),
    autocompletion(),
    keymap.of(closeBracketsKeymap),
  ]
}
