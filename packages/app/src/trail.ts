import { mapRenamedPath } from "./paths.ts"

/** The files that were visited, and which of them shows: -1 for none. */
export type Trail = { paths: string[]; at: number }

/** The history with the file at `path` after the one that showed. */
export function withVisit({ paths, at }: Trail, path: string): Trail {
  return { paths: [...paths.slice(0, at + 1), path], at: at + 1 }
}

/**
 * The history once its entry `at`, which was `path`, shows again, at `now`. What
 * changed the history meanwhile stays: the file then comes after it.
 */
export function withReturn(
  trail: Trail,
  at: number,
  path: string,
  now: string,
): Trail {
  if (trail.paths[at] !== path && trail.paths[at] !== now)
    return withVisit(trail, now)
  return { paths: trail.paths.with(at, now), at }
}

/** The history once what is at or under `from` is at `to`. */
export function withRename(trail: Trail, from: string, to: string): Trail {
  const paths = trail.paths.map(
    (path) => mapRenamedPath(path, from, to)?.path ?? path,
  )
  return { ...trail, paths }
}

/** The history without the files at or under the trashed `path`. */
export function withoutTrashed(trail: Trail, path: string): Trail {
  const gone = (file: string) => file === path || file.startsWith(`${path}/`)
  const paths = trail.paths.filter((file) => !gone(file))
  const removedBefore = trail.paths.slice(0, trail.at + 1).filter(gone).length
  const at = Math.min(trail.at - removedBefore, paths.length - 1)
  return { paths, at: paths.length ? Math.max(at, 0) : -1 }
}
