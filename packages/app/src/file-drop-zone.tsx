import { useDraggedFiles } from "./use-tree-drag.ts"

/**
 * Takes the files dragged from the tree over what it covers, a plugin's page,
 * while one is dragged. The page would get the drag's events, and the app none.
 * What a drop does is said by `useTreeDrop`, which leaves it to this.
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
  return (
    <div
      data-file-drop-zone=""
      className="absolute inset-0 z-10"
      onDragOver={(event) => {
        event.preventDefault()
        event.dataTransfer.dropEffect = "link"
      }}
      onDrop={(event) => {
        event.preventDefault()
        const { left, top } = event.currentTarget.getBoundingClientRect()
        onDrop(files, { x: event.clientX - left, y: event.clientY - top })
      }}
    />
  )
}
