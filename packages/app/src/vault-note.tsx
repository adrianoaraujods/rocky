import type { EditorView } from "@codemirror/view"
import type { Client } from "@rocky/client"
import type {
  LinkDropHost,
  LinkPickerController,
  RockyCompletionSource,
  RockyLinks,
} from "@rocky/editor"
import type { Engine } from "@rocky/engine"
import { type RefObject, useCallback, useEffect, useRef } from "react"

import type { LinkPlace } from "./drawing-link.ts"
import { noteNameOf } from "./layout.ts"
import { NoteEditor } from "./note-editor.tsx"
import { isDrawingPath } from "./paths.ts"
import { usePropertyLinks } from "./property-links.ts"
import type { Theme } from "./theme.ts"
import { mergeFileText, takeFileText } from "./text-change.ts"
import type { ChangeOf } from "./text-merge.ts"
import {
  type AutosaveOptions,
  type OpenEditor,
  useAutosave,
  useOpenEditor,
} from "./use-autosave.ts"
import type { PickerRequest } from "./use-link-picker.ts"
import type { OpenedNote } from "./vault-sidebar.tsx"
import type { VaultWrites } from "./vault-writes.ts"

export type VaultNoteProps = {
  client: Client
  engine: Engine
  /** The note, its text as last read or saved. */
  note: OpenedNote
  /** Edits made in an editor of the note before this one, yet to be saved. */
  unsaved?: string
  /** Changes when `note` has a text the open editor should take. */
  revision?: number
  theme: Theme
  /** Receives what the app can ask of the open editor. */
  saveRef?: RefObject<OpenEditor | undefined>
  /**
   * Follows a vault link clicked in a frame of the note. `newTab` is true for a
   * Ctrl+click (Cmd on macOS) or a middle-click, which ask for a tab that stays.
   */
  onFollowLink?: (target: string, chip: LinkPlace, newTab: boolean) => void
  /**
   * An `http(s)` link was clicked (issue #101). `system` is true for a click
   * that held Ctrl, Cmd or Shift. True when handled; false leaves the link
   * to the browser.
   */
  onOpenWebLink?: (url: string, system: boolean) => boolean
  /** Opens the link picker on Ctrl+K and `[[` (issue #62). */
  linkPicker?: LinkPickerController
  /** Opens the link picker for a link in the properties. */
  onPickLink?: (request: PickerRequest) => void
  /** What Rocky does to the files of the vault, which links may lead to. */
  writes?: Pick<VaultWrites, "subscribe">
  /** Builds the link a tree item dropped into the editor becomes (issue #64). */
  linkDropHost?: LinkDropHost
  /** Typing `[[` opens the picker, the workspace's setting (ADR-0021). */
  doubleBracket?: boolean
  /** Enabled snippet contents, changing when frame tokens need re-reading. */
  styleKey?: string
  /** Reports the note's editor view as it opens and closes. */
  onView?: (view: EditorView | null, path: string) => void
  /** Called with every edit. */
  onEdit?: () => void
  /** Called with the note's path and text after a save landed (issue #68). */
  onSaved?: (path: string, text: string) => void
  /** Called with what is still to be saved as the note leaves the screen. */
  onLeave?: AutosaveOptions["onLeave"]
}

/**
 * A note from the open vault in the editor. Edits are saved automatically
 * once typing pauses, and when the note is closed.
 */
export function VaultNote({
  client,
  engine,
  note,
  unsaved,
  revision = 0,
  theme,
  saveRef,
  onFollowLink,
  onOpenWebLink,
  linkPicker,
  onPickLink,
  writes,
  linkDropHost,
  doubleBracket,
  styleKey,
  onView,
  onEdit,
  onSaved,
  onLeave,
}: VaultNoteProps) {
  const links: RockyLinks = {
    resolve: async (target) =>
      (await client.resolveLink(note.path, target)).status,
    follow: (target, chip, newTab) => onFollowLink?.(target, chip, newTab),
    openWeb: (url, system) => onOpenWebLink?.(url, system) ?? false,
    preview: async (target) => {
      const r = await client.resolveLink(note.path, target)
      // A drawing's text is not Typst.
      return r.status === "resolved" && !isDrawingPath(r.path)
        ? client.readNote(r.path)
        : null
    },
  }
  const propertyLinks = usePropertyLinks({
    client,
    path: note.path,
    writes,
    onFollowLink,
    onOpenWebLink,
    onPickLink,
  })
  // Completions inside link destinations (issue #63): note names while a
  // name is typed, the note's headings once the target carries a `#`.
  const completions = useCallback<RockyCompletionSource>(
    async (target) => {
      const hash = target.indexOf("#")
      if (hash === -1) {
        const notes = await client.listNotes()
        const names = new Set(notes.map(({ path }) => noteNameOf(path)))
        return [...names].map((label) => ({ label }))
      }
      // A `#` starts the heading's fragment: resolve the note named before it
      // and offer that note's headings. An empty name points into this note.
      const name = target.slice(0, hash)
      try {
        const resolved =
          name === ""
            ? { status: "resolved" as const, path: note.path }
            : await client.resolveLink(note.path, name)
        if (resolved.status !== "resolved") return []
        const headings = await client.noteHeadings(resolved.path)
        return headings.map((heading) => ({
          label: heading.label ?? heading.text,
        }))
      } catch {
        return []
      }
    },
    [client, note.path],
  )
  const save = useAutosave({
    path: note.path,
    write: (path, text, base) => client.writeNote(path, text, base),
    onEdit,
    onSaved,
    onLeave,
  })
  const {
    opened,
    rebased,
    resume,
    landed,
    fileText,
    unsaved: unsavedNow,
  } = save
  const view = useRef<EditorView | null>(null)
  const reportView = useCallback(
    (next: EditorView | null, path: string) => {
      view.current = next
      onView?.(next, path)
    },
    [onView],
  )

  // Without an editor yet, it opens with the text the note then has.
  const text = useRef(note.text)
  useEffect(() => {
    text.current = note.text
  }, [note.text])
  const takeRewrite = useCallback(
    (next: string, of: ChangeOf) => {
      landed(next)
      const before = fileText()
      if (before === next) return
      if (view.current && before !== undefined)
        rebased(next, of, mergeFileText(view.current, before, next, of))
      else rebased(next, of)
    },
    [fileText, landed, rebased],
  )
  const taken = useRef<{ path: string; revision: number }>(undefined)
  useEffect(() => {
    const { current: last } = taken
    if (last?.path === note.path && last.revision === revision) return
    taken.current = { path: note.path, revision }
    // The text may be the one this editor read or saved itself.
    if (fileText() === text.current) return
    // Read as it was opened again: what was typed since is kept.
    if (last?.path === note.path && unsavedNow())
      return takeRewrite(text.current, "edits")
    opened(text.current)
    if (view.current) takeFileText(view.current, text.current)
  }, [note.path, revision, fileText, opened, unsavedNow, takeRewrite])
  // An editor that is there has text of its own, perhaps with later edits.
  useEffect(() => {
    if (unsaved !== undefined && !view.current) resume(unsaved)
  }, [unsaved, resume])
  useEffect(() => landed(note.text), [note.text, landed])
  const takeFile = useCallback((next: string) => {
    if (view.current) takeFileText(view.current, next)
  }, [])
  useOpenEditor(saveRef, note.name, save, takeRewrite, takeFile)

  return (
    <NoteEditor
      engine={engine}
      title={note.name}
      path={note.path}
      text={unsaved ?? note.text}
      theme={theme}
      onChange={save.edit}
      save={save}
      // What opens the note next must not bring them back.
      onDiscard={(kept) => onSaved?.(note.path, kept)}
      file={note}
      properties={client}
      links={links}
      propertyLinks={propertyLinks}
      completions={completions}
      linkPicker={linkPicker}
      linkDropHost={linkDropHost}
      doubleBracket={doubleBracket}
      styleKey={styleKey}
      onView={reportView}
    />
  )
}
