import type { EditorView } from "@codemirror/view"
import type { Client } from "@rocky/client"
import type { LinkPickerController, RockyLinks } from "@rocky/editor"
import type { Engine } from "@rocky/engine"
import { type RefObject, useCallback, useEffect, useRef, useState } from "react"

import { NoteEditor } from "./note-editor.tsx"
import type { Theme } from "./theme.ts"
import type { OpenedNote } from "./vault-sidebar.tsx"

/** How long typing pauses before an edit is saved. */
const SAVE_DELAY_MS = 400

type SaveState =
  | { status: "idle" | "unsaved" | "saving" | "saved" }
  | { status: "failed"; error: string }

export type VaultNoteProps = {
  client: Client
  engine: Engine
  note: OpenedNote
  theme: Theme
  /** Receives a function that saves pending edits now. */
  saveRef?: RefObject<(() => Promise<void>) | undefined>
  /** Follows a `rocky:` link clicked in a frame of the note. */
  onFollowLink?: (target: string, chip: Element) => void
  /** Opens the link picker on Ctrl+K and `[[` (issue #62). */
  linkPicker?: LinkPickerController
  /** Typing `[[` opens the picker, the workspace's setting (ADR-0021). */
  doubleBracket?: boolean
  /** Reports the note's editor view as it opens and closes. */
  onView?: (view: EditorView | null) => void
}

/**
 * A note from the open vault in the editor. Edits are saved automatically
 * once typing pauses, and when the note is closed.
 */
export function VaultNote({
  client,
  engine,
  note,
  theme,
  saveRef,
  onFollowLink,
  linkPicker,
  doubleBracket,
  onView,
}: VaultNoteProps) {
  const links: RockyLinks = {
    resolve: async (target) =>
      (await client.resolveLink(note.path, target)).status,
    follow: (target, chip) => onFollowLink?.(target, chip),
  }
  const save = useAutosave(client, note.path)
  const { flush } = save
  useEffect(() => {
    if (!saveRef) return
    saveRef.current = flush
    return () => {
      if (saveRef.current === flush) saveRef.current = undefined
    }
  }, [saveRef, flush])

  return (
    <>
      <output className="text-muted-foreground mx-auto block w-full max-w-3xl px-6 pt-4 text-xs">
        {describe(save)}
      </output>
      <NoteEditor
        engine={engine}
        title={note.name}
        path={note.path}
        text={note.text}
        theme={theme}
        onChange={save.edit}
        properties={client}
        links={links}
        linkPicker={linkPicker}
        doubleBracket={doubleBracket}
        onView={onView}
      />
    </>
  )
}

function describe(state: SaveState): string {
  switch (state.status) {
    case "idle":
      return ""
    case "unsaved":
      return "Unsaved changes"
    case "saving":
      return "Saving…"
    case "saved":
      return "Saved"
    case "failed":
      return `Could not save: ${state.error}`
  }
}

/** Saves the latest text of the note at `path` once edits pause. */
function useAutosave(
  client: Client,
  path: string,
): SaveState & {
  edit: (text: string) => void
  flush: () => Promise<void>
} {
  const [state, setState] = useState<SaveState>({ status: "idle" })
  const pending = useRef<string | undefined>(undefined)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)

  const flush = useCallback(async () => {
    clearTimeout(timer.current)
    const text = pending.current
    if (text === undefined) return
    pending.current = undefined
    setState({ status: "saving" })
    try {
      // The client runs calls in order, so saves land in the order made.
      await client.writeNote(path, text)
      setState({
        status: pending.current === undefined ? "saved" : "unsaved",
      })
    } catch (cause) {
      setState({ status: "failed", error: String(cause) })
    }
  }, [client, path])

  const edit = useCallback(
    (text: string) => {
      pending.current = text
      setState({ status: "unsaved" })
      clearTimeout(timer.current)
      timer.current = setTimeout(() => void flush(), SAVE_DELAY_MS)
    },
    [flush],
  )

  // Closing the note saves what is left.
  useEffect(
    () => () => {
      void flush()
    },
    [flush],
  )

  return { ...state, edit, flush }
}
