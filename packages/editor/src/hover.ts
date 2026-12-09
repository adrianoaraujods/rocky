// Modified by Rocky from Typbase (Apache-2.0), commit ddc758b.
//
// Rocky asks the asynchronous engine (ADR-0015), and shows nothing over a
// rendered frame, whose source is not on screen.

import type { EditorState } from "@codemirror/state"
import { hoverTooltip } from "@codemirror/view"
import type { Engine, HoverDoc } from "@rocky/engine"

import { parseBackticks } from "./highlight.ts"

function render(doc: HoverDoc): HTMLElement {
  const dom = document.createElement("div")
  dom.className = "typst-hover"
  if (doc.kind === "text") {
    parseBackticks(doc.text, dom)
    return dom
  }
  // The engine's highlighted value: `<code>` with `data-tag` spans, its text
  // already escaped. Tags become the same `typ-*` classes as the editor's.
  const pre = document.createElement("pre")
  pre.innerHTML = doc.html.replace(
    /span data-tag=(\w+)/g,
    (_match: string, tag: string) => `span class="typ-${tag}"`,
  )
  dom.append(pre)
  return dom
}

/** Documentation for the function or value under the pointer. */
export function typstHoverTooltip(
  engine: Engine,
  path: string,
  isRendered: (state: EditorState, pos: number) => boolean,
) {
  return hoverTooltip(
    async (view, pos, side) => {
      if (isRendered(view.state, pos)) return null
      const doc = await engine
        .hover({
          path,
          text: view.state.doc.toString(),
          pos,
          side: side < 0 ? -1 : 1,
        })
        .catch(() => null)
      if (!doc) return null
      return { pos, create: () => ({ dom: render(doc) }) }
    },
    { hideOnChange: true },
  )
}
