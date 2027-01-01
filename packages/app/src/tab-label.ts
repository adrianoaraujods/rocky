import { type Tab, tabTitle, type ToolDefault } from "./layout.ts"

/** The file a tab shows, by its path; undefined for the rest. */
function filePathOf({ content }: Tab): string | undefined {
  if (content.type === "note") return content.note.path || undefined
  if (content.type === "plugin-file") return content.file.path
  return undefined
}

/** The folders a file is in, from the outermost. */
function foldersOf(path: string): string[] {
  return path
    .split(/[\\/]/)
    .slice(0, -1)
    .filter((folder) => folder !== "")
}

/** The innermost `depth` of `folders`, as a path. */
function ending(folders: string[], depth: number): string {
  return folders.slice(-depth).join("/")
}

/**
 * What tells apart the tabs of files with the same title: the end of each
 * file's folder path, as short as it can be. Tabs that share their title with
 * no other file are not in the map: two tabs of one file are not told apart.
 */
export function tabDetails(
  tabs: readonly Tab[],
  tools: readonly ToolDefault[] = [],
): ReadonlyMap<string, string> {
  type Same = { id: string; path: string; folders: string[] }
  const byTitle = new Map<string, Same[]>()
  for (const tab of tabs) {
    const path = filePathOf(tab)
    if (path === undefined) continue
    const title = tabTitle(tab, tools)
    const same = byTitle.get(title) ?? []
    same.push({ id: tab.id, path, folders: foldersOf(path) })
    byTitle.set(title, same)
  }
  const details = new Map<string, string>()
  for (const same of byTitle.values()) {
    if (new Set(same.map(({ path }) => path)).size < 2) continue
    for (const { id, path, folders } of same) {
      let depth = 1
      while (
        depth < folders.length &&
        same.some(
          (other) =>
            other.path !== path &&
            ending(other.folders, depth) === ending(folders, depth),
        )
      ) {
        depth++
      }
      details.set(id, ending(folders, depth) || "vault root")
    }
  }
  return details
}

/**
 * What a tab's title leaves out: a file's whole path, a page's address, or
 * what an extra tool instance is set to.
 */
export function tabHint(tab: Tab): string | undefined {
  const { content } = tab
  switch (content.type) {
    case "terminal":
      return content.cwd || undefined
    case "web-page":
      return content.url || undefined
    case "tool":
      return content.permanent
        ? undefined
        : content.query || content.root || undefined
    default:
      return filePathOf(tab)
  }
}
