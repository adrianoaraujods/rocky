import type { EditorView } from "@codemirror/view"
import type { Client, TreeNode } from "@rocky/client"
import type {
  LinkDropHost,
  LinkPickerController,
  RockyCompletionSource,
  RockyLinks,
} from "@rocky/editor"
import type { Engine } from "@rocky/engine"
import { type RefObject, useCallback, useEffect } from "react"

import { noteNameOf } from "./layout.ts"
import { NoteEditor } from "./note-editor.tsx"
import type { Theme } from "./theme.ts"
import { describeSave, useAutosave } from "./use-autosave.ts"
import type { OpenedNote } from "./vault-sidebar.tsx"

export type VaultNoteProps = {
  client: Client
  engine: Engine
  note: OpenedNote
  theme: Theme
  /** Receives a function that saves pending edits now. */
  saveRef?: RefObject<(() => Promise<void>) | undefined>
  /**
   * Follows a vault link clicked in a frame of the note. `beside` is true
   * when the click held Ctrl (Cmd on macOS), asking for a panel beside this
   * one (#66).
   */
  onFollowLink?: (target: string, chip: Element, beside: boolean) => void
  /**
   * An `http(s)` link was clicked (issue #101). `system` is true for a click
   * that held Ctrl, Cmd or Shift. True when handled; false leaves the link
   * to the browser.
   */
  onOpenWebLink?: (url: string, system: boolean) => boolean
  /** Opens the link picker on Ctrl+K and `[[` (issue #62). */
  linkPicker?: LinkPickerController
  /** Builds the link a tree item dropped into the editor becomes (issue #64). */
  linkDropHost?: LinkDropHost
  /** Typing `[[` opens the picker, the workspace's setting (ADR-0021). */
  doubleBracket?: boolean
  /** Enabled snippet contents, changing when frame tokens need re-reading. */
  styleKey?: string
  /** Reports the note's editor view as it opens and closes. */
  onView?: (view: EditorView | null, path: string) => void
  /** Called with the note's path after a save landed (issue #68). */
  onSaved?: (path: string) => void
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
  onOpenWebLink,
  linkPicker,
  linkDropHost,
  doubleBracket,
  styleKey,
  onView,
  onSaved,
}: VaultNoteProps) {
  const links: RockyLinks = {
    resolve: async (target) =>
      (await client.resolveLink(note.path, target)).status,
    follow: (target, chip, beside) => onFollowLink?.(target, chip, beside),
    openWeb: (url, system) => onOpenWebLink?.(url, system) ?? false,
    preview: async (target) => {
      const r = await client.resolveLink(note.path, target)
      return r.status === "resolved" ? client.readNote(r.path) : null
    },
  }
  // Completions inside link destinations (issue #63): note names while a
  // name is typed, the note's headings once the target carries a `#`.
  const completions = useCallback<RockyCompletionSource>(
    async (target) => {
      const hash = target.indexOf("#")
      if (hash === -1) {
        const names = new Set<string>()
        collectNoteNames(await client.tree(), names)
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
  const writeNote = useCallback(
    (text: string) => client.writeNote(note.path, text),
    [client, note.path],
  )
  const save = useAutosave(writeNote, () => onSaved?.(note.path))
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
        {describeSave(save)}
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
        completions={completions}
        linkPicker={linkPicker}
        linkDropHost={linkDropHost}
        doubleBracket={doubleBracket}
        styleKey={styleKey}
        onView={onView}
      />
    </>
  )
}

/** Gathers every note's name in the vault tree, folder notes included, so the
 * completions inside link destinations can offer them (issue #63). */
function collectNoteNames(node: TreeNode, names: Set<string>): void {
  if (node.kind === "note" && node.path) names.add(noteNameOf(node.path))
  if (node.folderNote) names.add(noteNameOf(node.folderNote))
  for (const child of node.children) collectNoteNames(child, names)
}
