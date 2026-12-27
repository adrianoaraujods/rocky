import { useState } from "react"

import { useDraggedFiles } from "./use-tree-drag.ts"

/**
 * Takes the files dragged from the tree over what it covers, a plugin's page,
 * while one is dragged. The page would get the drag's events, and the app none.
 */
export function FileDropZone({
  onDrop,
}: {
  /** `at` is from the top left corner of what it covers. */
  onDrop: (files: readonly string[], at: { x: number; y: number }) => void
}) {
  const files = useDraggedFiles()
  return files.length > 0 ? <Zone files={files} onDrop={onDrop} /> : null
}

function Zone({
  files,
  onDrop,
}: {
  files: readonly string[]
  onDrop: (files: readonly string[], at: { x: number; y: number }) => void
}) {
  const [over, setOver] = useState(false)
  return (
    <div
      data-file-drop-zone=""
      data-over={over || undefined}
      className="data-over:border-info data-over:bg-info/10 absolute inset-0 z-10 border-2 border-transparent"
      onDragOver={(event) => {
        event.preventDefault()
        event.dataTransfer.dropEffect = "link"
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        event.preventDefault()
        setOver(false)
        const { left, top } = event.currentTarget.getBoundingClientRect()
        onDrop(files, { x: event.clientX - left, y: event.clientY - top })
      }}
    />
  )
}
