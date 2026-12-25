import type { OpenedNote } from "./vault-sidebar.tsx"

/** The notes that were visited, and which of them shows: -1 for none. */
export type Trail = { notes: OpenedNote[]; at: number }

/** The history without the notes at or under the trashed `path`. */
export function withoutTrashed(trail: Trail, path: string): Trail {
  const gone = (n: OpenedNote) =>
    n.path === path || n.path.startsWith(`${path}/`)
  const notes = trail.notes.filter((n) => !gone(n))
  const removedBefore = trail.notes.slice(0, trail.at + 1).filter(gone).length
  const at = Math.min(trail.at - removedBefore, notes.length - 1)
  return { notes, at: notes.length ? Math.max(at, 0) : -1 }
}
