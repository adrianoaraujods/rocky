import type { TreeNode } from "@rocky/client"
import { AppDialog } from "@rocky/ui/components/dialog"
import { cn } from "@rocky/ui/lib/utils"
import { useEffect, useRef, useState } from "react"

/** A file the link picker offers: any file of the vault, notes and others. */
export type LinkFile = { path: string; name: string }

/**
 * Flattens the vault's tree into the files the picker lists: every note and
 * every other file. The sidebar hides files that are not notes, but they can
 * be linked to, so the picker lists them all (issue #62).
 */
export function flattenFiles(tree: TreeNode): LinkFile[] {
  const files: LinkFile[] = []
  function walk(node: TreeNode): void {
    // A folder's folder note is a note like any other: listed, linkable.
    if (node.folderNote) {
      files.push({ path: node.folderNote, name: fileName(node.folderNote) })
    }
    if (node.kind !== "folder" && node.path) {
      files.push({ path: node.path, name: node.name })
    }
    for (const child of node.children) walk(child)
  }
  walk(tree)
  return files
}

/** The text a new link carries when nothing was selected: a note's name
 * without its extension, anything else its file name. */
export function fallbackLinkText(name: string): string {
  return name.endsWith(".typ") ? name.slice(0, -".typ".length) : name
}

/** A file name's last path segment. */
function fileName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1)
}

/** A file's folder, for showing where it lives; "" for the vault root. */
function folderOf(path: string): string {
  const folder = path.slice(0, path.lastIndexOf("/"))
  return folder === path ? "" : folder
}

export type LinkPickerDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The vault's files; `undefined` while they are being read. */
  files: LinkFile[] | undefined
  /** The user picked a file; the host builds and inserts the link. */
  onPick: (path: string) => void
}

/**
 * The link picker (issue #62): the vault's files, filtered by what is typed.
 * Arrow keys move through the matches, Enter picks the highlighted one; the
 * filter takes focus as the dialog opens, so typing filters right away.
 */
export function LinkPickerDialog({
  open,
  onOpenChange,
  files,
  onPick,
}: LinkPickerDialogProps) {
  const [query, setQuery] = useState("")
  const [active, setActive] = useState(0)
  const input = useRef<HTMLInputElement>(null)

  // The dialog mounts fresh on every open (its host renders it only while
  // open), so taking focus here is all the reset this needs.
  useEffect(() => {
    input.current?.focus()
  }, [])

  const matches =
    files?.filter((file) => {
      const q = query.trim().toLowerCase()
      return (
        q === "" ||
        file.name.toLowerCase().includes(q) ||
        file.path.toLowerCase().includes(q)
      )
    }) ?? []
  const current =
    matches.length === 0 ? 0 : Math.min(active, matches.length - 1)

  return (
    <AppDialog open={open} onOpenChange={onOpenChange} title="Link to a file">
      <input
        ref={input}
        type="text"
        aria-label="Filter files"
        placeholder="Filter files…"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value)
          setActive(0)
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault()
            setActive((was) => Math.min(was + 1, matches.length - 1))
          } else if (event.key === "ArrowUp") {
            event.preventDefault()
            setActive((was) => Math.max(was - 1, 0))
          } else if (event.key === "Enter") {
            event.preventDefault()
            const file = matches[current]
            if (file) onPick(file.path)
          }
        }}
        className="border-input bg-background w-full rounded-md border px-2 py-1 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
      />
      {files === undefined ? (
        <p className="text-muted-foreground text-sm">Loading files…</p>
      ) : matches.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          No files match “{query}”.
        </p>
      ) : (
        <ul
          aria-label="Files"
          className="max-h-64 overflow-y-auto rounded-md border"
        >
          {matches.map((file, index) => {
            const folder = folderOf(file.path)
            return (
              <li key={file.path}>
                <button
                  type="button"
                  // Out of the tab order: the filter takes the keys, and
                  // arrows and Enter move through these (issue #62).
                  tabIndex={-1}
                  aria-current={index === current || undefined}
                  onMouseEnter={() => setActive(index)}
                  onClick={() => onPick(file.path)}
                  className={cn(
                    "w-full cursor-pointer px-2 py-1 text-left text-sm",
                    index === current && "bg-accent",
                  )}
                >
                  <span>{fallbackLinkText(file.name)}</span>
                  {folder && (
                    <span className="text-muted-foreground text-xs">
                      {" "}
                      {folder}
                    </span>
                  )}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </AppDialog>
  )
}
