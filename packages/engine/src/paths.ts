/** Whether the file at `path` is one of `paths`, or in a folder that is. */
export function isAtOrIn(path: string, paths: ReadonlySet<string>): boolean {
  let at = path
  while (at) {
    if (paths.has(at)) return true
    at = at.slice(0, at.lastIndexOf("/"))
  }
  return false
}
