import type { Heading, TreeNode } from "@rocky/client"
import { useEffect, useMemo, useRef, useState } from "react"
import { flushSync } from "react-dom"

import {
  type CommandDialogEntry,
  CommandDialogFrame,
  CommandList,
} from "./command-dialog.tsx"

/** A file the link picker offers: any file of the vault, notes and others. */
export type LinkFile = { path: string; name: string }

/**
 * Flattens the vault's tree into the files the picker lists: every note and
 * every other file. The sidebar leaves out files that nothing can show, but they
 * can be linked to, so the picker lists them (issue #62).
 */
export function flattenFiles(tree: TreeNode): LinkFile[] {
  const files: LinkFile[] = []
  function walk(node: TreeNode): void {
    if (node.clone) return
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
  /** What the dialog is for, when that is not a link. */
  title?: string
  /** The user picked a file — and, when they picked a heading in it, that
   * heading (issue #63). The host builds and inserts the link. */
  onPick: (path: string, heading?: Heading) => void
  /** Takes a web address, which can then be typed in the filter. */
  onPickAddress?: (address: string) => void
  /** The filter has the keyboard; it may be said more than once. */
  onReady?: () => void
}

/** The heading step's first entry; heading entries are numbered. */
const WHOLE_NOTE = "whole-note"

/**
 * The link picker (issue #62): the vault's files in the same filtered list as
 * quick open and the command palette. Picking a file that is a note with
 * headings shows a heading step (issue #63), the same list over the note's
 * headings. Its first entry is the whole note, so Enter — the fast path —
 * links to the note itself, without a heading.
 */
export function LinkPickerDialog({
  open,
  onOpenChange,
  files,
  loadHeadings,
  title = "Link to a file",
  onPick,
  onPickAddress,
  onReady,
}: LinkPickerDialogProps) {
  const [step, setStep] = useState<{ file: LinkFile; headings: Heading[] }>()
  const input = useRef<HTMLInputElement>(null)
  // The pick whose headings are being read: a second Enter meanwhile, or the
  // answer arriving after the dialog closed, must not link again.
  const picking = useRef<string>(undefined)

  useEffect(
    () => () => {
      picking.current = undefined
    },
    [],
  )

  const fileEntries = useMemo(() => files?.map(fileEntry), [files])
  const headingEntries = useMemo(
    () => step && [wholeNote, ...step.headings.map(headingEntry)],
    [step],
  )

  /** Changes step and moves on to its filter, so typing goes right there. */
  function goTo(next: typeof step) {
    flushSync(() => setStep(next))
    input.current?.focus()
  }

  /** Picks a file: its headings, when there are any, come next (issue #63). */
  function pickFile(path: string) {
    const file = files?.find((candidate) => candidate.path === path)
    if (!file || picking.current !== undefined) return
    if (!loadHeadings) {
      onPick(path)
      return
    }
    picking.current = path
    const answered = (headings: Heading[]) => {
      if (picking.current !== path) return
      picking.current = undefined
      if (headings.length === 0) onPick(path)
      else goTo({ file, headings })
    }
    // Headings that could not be read: link to the file without one.
    loadHeadings(path).then(answered, () => answered([]))
  }

  return (
    <CommandDialogFrame
      open={open}
      onOpenChange={onOpenChange}
      input={input}
      onReady={onReady}
      title={
        step
          ? `Link to a heading in ${fallbackLinkText(step.file.name)}`
          : title
      }
    >
      {step ? (
        <CommandList
          key={step.file.path}
          inputRef={input}
          inputLabel="Filter headings"
          listLabel="Headings"
          entries={headingEntries}
          emptyMessage="No headings match"
          onPick={(entry) =>
            entry.id === WHOLE_NOTE
              ? onPick(step.file.path)
              : onPick(step.file.path, step.headings[Number(entry.id)])
          }
        >
          <button
            type="button"
            aria-label="Back to files"
            onClick={() => goTo(undefined)}
            className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 w-fit max-w-full truncate rounded-sm px-1 py-0.5 text-sm outline-none focus-visible:ring-3"
          >
            ← {fallbackLinkText(step.file.name)}
          </button>
        </CommandList>
      ) : (
        <CommandList
          key="files"
          inputRef={input}
          inputLabel="Filter files"
          listLabel="Files"
          entries={fileEntries}
          loadingMessage="Loading files…"
          emptyMessage="No files match"
          emptyHint="Files are found by name or path."
          {...(onPickAddress && {
            placeholder: "Filter files, or type a web address…",
            entryFor: addressEntry,
          })}
          onPick={(entry) => {
            if (entry.id.startsWith(ADDRESS)) {
              if (picking.current === undefined)
                onPickAddress?.(entry.id.slice(ADDRESS.length))
            } else pickFile(entry.id)
          }}
        />
      )}
    </CommandDialogFrame>
  )
}

const wholeNote: CommandDialogEntry = {
  id: WHOLE_NOTE,
  label: "Whole note",
  always: true,
}

/** Starts the id of an address's entry. No path in the vault does. */
const ADDRESS = "/address/"

/** The entry for a web address, when that is what was typed. */
function addressEntry(typed: string): CommandDialogEntry | undefined {
  const text = typed.trim()
  if (/\s/.test(text)) return undefined
  const address = /^www\../i.test(text) ? `https://${text}` : text
  if (!/^(https?:\/\/|mailto:|tel:)./i.test(address)) return undefined
  return { id: ADDRESS + address, label: address, detail: "Web address" }
}

function fileEntry(file: LinkFile): CommandDialogEntry {
  return {
    id: file.path,
    label: fallbackLinkText(file.name),
    detail: folderOf(file.path) || undefined,
    keywords: [file.path],
  }
}

function headingEntry(heading: Heading, index: number): CommandDialogEntry {
  return {
    id: String(index),
    label: heading.text,
    detail:
      heading.label && heading.label !== heading.text
        ? `<${heading.label}>`
        : undefined,
  }
}
