import type { Heading, TreeNode } from "@rocky/client"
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
  /**
   * Reads the headings of the note at `path`, so the user can link to one of
   * them (issue #63). Absent — or resolving to none — the pick links to the
   * file itself, with no heading step.
   */
  loadHeadings?: (path: string) => Promise<Heading[]>
  /** The user picked a file — and, when they picked a heading in it, that
   * heading (issue #63). The host builds and inserts the link. */
  onPick: (path: string, heading?: Heading) => void
}

/**
 * The link picker (issue #62): the vault's files, filtered by what is typed.
 * Arrow keys move through the matches, Enter picks the highlighted one; the
 * filter takes focus as the dialog opens, so typing filters right away.
 * Picking a file that is a note with headings shows a heading step (issue
 * #63): the same filter and keys, now over the note's headings. Its first
 * entry is the whole note, so Enter — the fast path — links to the note
 * itself, without a heading.
 */
export function LinkPickerDialog({
  open,
  onOpenChange,
  files,
  loadHeadings,
  onPick,
}: LinkPickerDialogProps) {
  const [query, setQuery] = useState("")
  const [active, setActive] = useState(0)
  const [headingStep, setHeadingStep] = useState<
    { file: LinkFile; headings: Heading[] } | undefined
  >(undefined)
  const input = useRef<HTMLInputElement>(null)

  // The dialog mounts fresh on every open (its host renders it only while
  // open), so taking focus here is all the reset this needs.
  useEffect(() => {
    input.current?.focus()
  }, [])

  // The heading step keeps the same input; it takes focus again when the
  // step opens, so typing filters the headings right away.
  useEffect(() => {
    if (headingStep) input.current?.focus()
  }, [headingStep])

  const q = query.trim().toLowerCase()
  const fileMatches =
    files?.filter(
      (file) =>
        q === "" ||
        file.name.toLowerCase().includes(q) ||
        file.path.toLowerCase().includes(q),
    ) ?? []
  const headingMatches = headingStep
    ? headingStep.headings.filter(
        (heading) =>
          q === "" ||
          heading.text.toLowerCase().includes(q) ||
          heading.label?.toLowerCase().includes(q),
      )
    : []
  // In the heading step, entry 0 is the whole note and entries 1.. are the
  // headings; in the file step, the entries are the files.
  const navBound = headingStep
    ? headingMatches.length
    : Math.max(fileMatches.length - 1, 0)
  const current = Math.min(active, navBound)

  /** Picks a file: its headings, when there are any, come next (issue #63). */
  function pick(file: LinkFile) {
    if (!loadHeadings) {
      onPick(file.path)
      return
    }
    loadHeadings(file.path).then(
      (headings) => {
        if (headings.length === 0) onPick(file.path)
        else {
          setQuery("")
          setActive(0)
          setHeadingStep({ file, headings })
        }
      },
      // The headings could not be read: link to the file without one.
      () => onPick(file.path),
    )
  }

  function backToFiles() {
    setHeadingStep(undefined)
    setQuery("")
    setActive(0)
    input.current?.focus()
  }

  return (
    <AppDialog
      open={open}
      onOpenChange={onOpenChange}
      title={
        headingStep
          ? `Link to a heading in ${fallbackLinkText(headingStep.file.name)}`
          : "Link to a file"
      }
    >
      <input
        ref={input}
        type="text"
        aria-label={headingStep ? "Filter headings" : "Filter files"}
        placeholder={headingStep ? "Filter headings…" : "Filter files…"}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value)
          setActive(0)
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault()
            setActive((was) => Math.min(was + 1, navBound))
          } else if (event.key === "ArrowUp") {
            event.preventDefault()
            setActive((was) => Math.max(was - 1, 0))
          } else if (event.key === "Enter") {
            event.preventDefault()
            if (headingStep) {
              // Entry 0 is the whole note; the headings follow it.
              if (current === 0) onPick(headingStep.file.path)
              else {
                const heading = headingMatches[current - 1]
                if (heading) onPick(headingStep.file.path, heading)
              }
            } else {
              const file = fileMatches[current]
              if (file) pick(file)
            }
          }
        }}
        className="border-input bg-background w-full rounded-md border px-2 py-1 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
      />
      {headingStep ? (
        <>
          <button
            type="button"
            aria-label="Back to files"
            onClick={backToFiles}
            className="text-muted-foreground hover:text-foreground w-fit text-sm"
          >
            ← {fallbackLinkText(headingStep.file.name)}
          </button>
          <ul
            aria-label="Headings"
            className="max-h-64 overflow-y-auto rounded-md border"
          >
            <li>
              <button
                type="button"
                // Out of the tab order: the filter takes the keys, and
                // arrows and Enter move through these (issue #62).
                tabIndex={-1}
                aria-current={current === 0 || undefined}
                onMouseEnter={() => setActive(0)}
                onClick={() => onPick(headingStep.file.path)}
                className={cn(
                  "w-full cursor-pointer px-2 py-1 text-left text-sm",
                  current === 0 && "bg-accent",
                )}
              >
                Whole note
              </button>
            </li>
            {headingMatches.map((heading, index) => (
              <li key={`${heading.text}-${heading.label ?? ""}`}>
                <button
                  type="button"
                  // Out of the tab order: the filter takes the keys, and
                  // arrows and Enter move through these (issue #62).
                  tabIndex={-1}
                  aria-current={index + 1 === current || undefined}
                  onMouseEnter={() => setActive(index + 1)}
                  onClick={() => onPick(headingStep.file.path, heading)}
                  className={cn(
                    "w-full cursor-pointer px-2 py-1 text-left text-sm",
                    index + 1 === current && "bg-accent",
                  )}
                >
                  <span>{heading.text}</span>
                  {heading.label && heading.label !== heading.text && (
                    <span className="text-muted-foreground text-xs">
                      {" "}
                      {"<"}
                      {heading.label}
                      {">"}
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
          {headingMatches.length === 0 && (
            <p className="text-muted-foreground text-sm">
              No headings match “{query}”.
            </p>
          )}
        </>
      ) : files === undefined ? (
        <p className="text-muted-foreground text-sm">Loading files…</p>
      ) : fileMatches.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          No files match “{query}”.
        </p>
      ) : (
        <ul
          aria-label="Files"
          className="max-h-64 overflow-y-auto rounded-md border"
        >
          {fileMatches.map((file, index) => {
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
                  onClick={() => pick(file)}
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
