/** Stands for the whole vault among the paths that changed. */
export const VAULT_ROOT = "/"

/** Whether the file at `path` is one of `paths`, or in a folder that is. */
export function isAtOrIn(path: string, paths: ReadonlySet<string>): boolean {
  if (paths.has(VAULT_ROOT)) return true
  let at = path
  while (at) {
    if (paths.has(at)) return true
    at = at.slice(0, at.lastIndexOf("/"))
  }
  return false
}

/** The vault file the engine has the note at `path` in: always a `.typ` one. */
export function noteFile(path: string): string {
  return `/${path.replace(/^\//, "").replace(/(?<=[^/])\.[^./]*$/, "")}.typ`
}
