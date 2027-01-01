/** The name of a note's file: its path without the folder or extension. */
export function noteNameOf(path: string): string {
  const withoutExtension = path.replace(/\.[^.]*$/, "")
  return withoutExtension.slice(withoutExtension.lastIndexOf("/") + 1)
}

/** The name of a file, without the ending when that is a note's. */
export function noteName(fileName: string): string {
  return fileName.replace(/\.(typ|md|excalidraw)$/, "")
}

/** The name of a file without its extension; `.env` and `Makefile` have none. */
export function stemOf(fileName: string): string {
  return fileName.replace(/(?<=.)\.[^.]*$/, "")
}

/** The extension of the file at `path`, as `.md`; "" for none. */
export function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1)
  return name.slice(stemOf(name).length).toLowerCase()
}

/** How a path changes when `from` becomes `to`. */
export type RenamedPath = {
  path: string
  /** What is in `from` keeps its own name; the path's folder alone changes. */
  descendant: boolean
}

/**
 * The path after `from` becomes `to`, or null when the path is untouched:
 * the path itself, or anything nested beneath it. A folder note that takes the
 * folder's new name is a rename of its own, told after this one.
 */
export function mapRenamedPath(
  path: string,
  from: string,
  to: string,
): RenamedPath | null {
  if (path === from) return { path: to, descendant: false }
  if (path.startsWith(`${from}/`)) {
    return { path: `${to}/${path.slice(from.length + 1)}`, descendant: true }
  }
  return null
}

/** Whether `path` is a Markdown note's file (ADR-0031). */
export function isMarkdownPath(path: string): boolean {
  return path.endsWith(".md")
}

/** Whether `path` is a drawing's file (ADR-0038). */
export function isDrawingPath(path: string): boolean {
  return path.endsWith(".excalidraw")
}

/** Whether `path` is a spreadsheet's file. */
export function isSpreadsheetPath(path: string): boolean {
  return /\.(xlsx|csv)$/i.test(path)
}

/** Whether `path` is the file with the settings of a folder. */
export const isFolderSettings = (path: string) =>
  /(^|\/)\.rocky\.json$/.test(path)

/** `path` as seen from the folder of the file at `from`: `../Work/Ideas.md`. */
export function relativePath(from: string, path: string): string {
  const folder = from.split("/").slice(0, -1)
  const parts = path.split("/")
  let shared = 0
  while (
    shared < folder.length &&
    shared < parts.length - 1 &&
    folder[shared] === parts[shared]
  )
    shared++
  return [...folder.slice(shared).map(() => ".."), ...parts.slice(shared)].join(
    "/",
  )
}
