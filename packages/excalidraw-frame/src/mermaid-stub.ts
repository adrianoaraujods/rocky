/**
 * Stands in for `@excalidraw/mermaid-to-excalidraw`, which Excalidraw loads
 * only for its "Mermaid to Excalidraw" dialog and which alone would add
 * megabytes to the page. The dialog reports this error.
 */
const unavailable = () => {
  throw new Error("Mermaid diagrams are not available in Rocky.")
}

export const parseMermaidToExcalidraw = unavailable
export const graphToExcalidraw = unavailable
