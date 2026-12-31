import { type EditorView, WidgetType } from "@codemirror/view"

import type { Construct } from "codemirror-obsidian-md/editor"

import { framePictures } from "./frame-pictures.ts"

// Mermaid diagrams in a Markdown note's live preview. Mermaid is large and
// reads text from anywhere, so it is loaded for the first diagram, and runs in
// a sandboxed frame without network that hands back pictures.

/** What the frame's page does: plain script text, since it runs there. */
const PAGE_SCRIPT = `(() => {
  const draw = async (id, text, theme) => {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      suppressErrorRendering: true,
      htmlLabels: false,
      flowchart: { htmlLabels: false },
      fontFamily: "sans-serif",
      theme,
    })
    const box = document.createElement("div")
    document.body.append(box)
    try {
      box.innerHTML = (await mermaid.render(id, text, box)).svg
      const svg = box.querySelector("svg")
      // An image takes its size from here, not from the page around it.
      const [, , width, height] = (svg.getAttribute("viewBox") || "").split(/[ ,]+/)
      if (width && height) {
        svg.setAttribute("width", width)
        svg.setAttribute("height", height)
      }
      svg.style.maxWidth = ""
      return new XMLSerializer().serializeToString(svg)
    } finally {
      box.remove()
    }
  }
  let last = Promise.resolve()
  addEventListener("message", ({ source, data }) => {
    if (source !== parent || !data || data.event !== "picture.export") return
    const { requestId, text } = data
    const answer = (result) =>
      parent.postMessage(
        { rocky: 1, event: "picture.exported", requestId, ...result },
        "*",
      )
    // One at a time: the theme is Mermaid's, not the diagram's.
    last = last.then(async () => {
      try {
        const light = await draw("light" + requestId, text, "default")
        const dark = await draw("dark" + requestId, text, "dark")
        answer({ light, dark })
      } catch (cause) {
        answer({ error: String((cause && cause.message) || cause) })
      }
    })
  })
  parent.postMessage({ rocky: 1, event: "picture.exports" }, "*")
})()`

const PAGE = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Diagram</title>
  </head>
  <body>
    <script src="mermaid.js"></script>
    <script src="page.js"></script>
  </body>
</html>
`

export const diagramPicture = framePictures(async () => ({
  "index.html": PAGE,
  "mermaid.js": (await import("mermaid/dist/mermaid.min.js?raw")).default,
  "page.js": PAGE_SCRIPT,
}))

export const isDiagram = (node: Construct["node"]) =>
  node.type === "code" && node.lang?.toLowerCase() === "mermaid"

/** A diagram, or its source until it is drawn and when it cannot be. */
export class DiagramWidget extends WidgetType {
  private readonly source: string

  constructor(source: string) {
    super()
    this.source = source
  }

  eq(other: DiagramWidget) {
    return this.source === other.source
  }

  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument
    const box = doc.createElement("span")
    box.className = "rocky-diagram"
    const code = doc.createElement("span")
    code.className = "rocky-diagram-source"
    code.textContent = this.source
    box.append(code)
    diagramPicture({ text: this.source }).then(
      (picture) => {
        if (picture === "empty") return
        const images = (["light", "dark"] as const).map((theme) => {
          const image = doc.createElement("img")
          image.className = `rocky-diagram-${theme}`
          image.alt = "Mermaid diagram"
          image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(picture[theme])}`
          image.addEventListener("load", () => view.requestMeasure(), {
            once: true,
          })
          return image
        })
        box.dataset.drawn = ""
        box.replaceChildren(...images)
        view.requestMeasure()
      },
      (cause: unknown) => {
        const reason = doc.createElement("span")
        reason.className = "rocky-diagram-error"
        const [first] = (
          cause instanceof Error ? cause.message : String(cause)
        ).split("\n")
        reason.textContent = `This diagram could not be drawn: ${first}`
        box.append(reason)
        view.requestMeasure()
      },
    )
    return box
  }

  ignoreEvent() {
    return false
  }
}
