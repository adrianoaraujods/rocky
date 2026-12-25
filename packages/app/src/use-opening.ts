import type { Client } from "@rocky/client"
import type { Dispatch, RefObject, SetStateAction } from "react"

import {
  type LayoutAction,
  type LayoutState,
  layoutPanels,
  noteNameOf,
  type OpenedPluginFile,
  pluginFileTabId,
  SAMPLE_TAB_ID,
} from "./layout.ts"
import type { Trail } from "./trail.ts"
import type { TabSaves } from "./use-tab-saves.ts"
import { type Opening, tabIdAfter, type VaultMove } from "./vault-moves.ts"
import type { NoteToOpen, OpenedNote } from "./vault-sidebar.tsx"

/**
 * Opening files in tabs, and going back and forth between them. The edits of
 * what a file replaces are saved first, and the file is followed as it is moved
 * or saved on its way to the tab.
 *
 * Called on every render of the app: the functions it gives see that render's
 * `client` and `trail`, and the newest of what is in a ref.
 */
export function useOpening({
  client,
  layoutRef,
  moving,
  openings,
  leavings,
  trail,
  setTrail,
  saves,
  closeCover,
  forgetVault,
  clearMessages,
}: {
  client: Client | undefined
  layoutRef: RefObject<LayoutState>
  moving: RefObject<VaultMove | undefined>
  openings: RefObject<Set<Opening>>
  leavings: RefObject<Map<string, Promise<boolean>>>
  trail: Trail
  setTrail: Dispatch<SetStateAction<Trail>>
  saves: TabSaves
  /** Closes what covers a phone's screen. */
  closeCover: () => void
  /** Leaves the vault, once every tab is saved. */
  forgetVault: () => Promise<void>
  /** Takes away the notice and the link candidates on screen. */
  clearMessages: () => void
}) {
  const {
    editorsOf,
    flushLeaving,
    keep,
    layoutDispatch,
    openEditors,
    saveAll,
    settleSaves,
  } = saves

  /**
   * Runs `show`, which opens the file at `path` in the tab `tabId(path)`, with
   * that file followed as it is moved or saved meanwhile. The edits another tab
   * has yet to save in it are saved first.
   */
  async function whileOpening<T>(
    file: Opening,
    tabId: (path: string) => string,
    show: (opening: Opening) => T | Promise<T>,
  ): Promise<T> {
    const move = moving.current
    if (move) await move.done
    const opening = {
      ...file,
      path: move ? tabIdAfter(move, file.path) : file.path,
    }
    openings.current.add(opening)
    try {
      // Asked for after what takes its tab away, it comes after that too.
      const leaving = leavings.current.get(tabId(opening.path))
      if (leaving) await leaving
      const own = editorsOf([tabId(opening.path)])
      const others = openEditors().filter(
        (editor) =>
          editor.path() === opening.path &&
          !own.includes(editor) &&
          editor.unsaved(),
      )
      if (others.length > 0) await Promise.all(others.map(flushLeaving))
      return await show(opening)
    } finally {
      openings.current.delete(opening)
    }
  }

  /** The text of the note `opening`, wherever it is by the time it is read. */
  async function readOpening(opening: Opening) {
    if (!client) return
    while (opening.text === undefined) {
      const { path } = opening
      try {
        const text = await client.readNote(path)
        // A save or a move that ended meanwhile gave a newer one.
        if (path === opening.path) opening.text ??= text
      } catch (cause) {
        await moving.current?.done
        if (path === opening.path) throw cause
      }
    }
  }

  /** Whether the tab `tabId` is on screen with edits not in its file yet. */
  function editing(tabId: string): boolean {
    return editorsOf([tabId]).some((editor) => editor.unsaved())
  }

  /**
   * Shows a note in its tab, or in a new one, with the newest text there is;
   * `ready` runs once that is known. Undefined when an edit that cannot be
   * saved kept it from showing; throws when the note cannot be read.
   */
  function showNote(
    { path: asked, name, text }: NoteToOpen,
    { beside = false, ready = () => {} } = {},
  ): Promise<OpenedNote | undefined> {
    return whileOpening(
      { path: asked, text },
      (path) => path,
      async (opening) => {
        // An editor with edits of its own has the newest text already.
        if (!editing(opening.path)) await readOpening(opening)
        ready()
        const note = (): OpenedNote => ({
          path: opening.path,
          name: opening.path === asked ? name : noteNameOf(opening.path),
          text: opening.text ?? "",
        })
        const shown = await layoutDispatch(() => {
          const { path: tabId } = opening
          const panel = layoutPanels(layoutRef.current).find(({ tabs }) =>
            tabs.some((tab) => tab.id === tabId),
          )
          // Never opened without its text, which the next save would lose: a tab
          // that was closed meanwhile stays closed.
          return opening.text === undefined || editing(tabId)
            ? { type: "activateTab", panelId: panel?.id ?? "", tabId }
            : { type: "openNote", note: note(), beside }
        })
        return shown ? note() : undefined
      },
    )
  }

  /**
   * Opens `next` as a tab in the focused panel, or closes them all
   * (undefined). With `beside`, the tab opens in a fresh panel beside the
   * focused one (#66). False when an edit that cannot be saved kept it from
   * doing so.
   */
  async function open(
    next: NoteToOpen | undefined,
    beside = false,
  ): Promise<boolean> {
    const ready = () => {
      if (next) closeCover()
      clearMessages()
    }
    if (!next) {
      ready()
      const stuck = await saveAll()
      keep(stuck)
      if (stuck.length > 0) return false
      await forgetVault()
      return true
    }
    const shown = await showNote(next, { beside, ready })
    if (!shown) return false
    setTrail((current) => {
      const kept = current.notes.slice(0, current.at + 1)
      return { notes: [...kept, shown], at: kept.length }
    })
    return true
  }

  /**
   * Opens a file through its enabled plugin's document-type contribution.
   * False as for `open`.
   */
  async function openPluginFile(
    file: OpenedPluginFile,
    pluginId: string,
    documentType: string,
    beside = false,
    source = false,
  ): Promise<boolean> {
    closeCover()
    clearMessages()
    const action = (shown: OpenedPluginFile): LayoutAction => ({
      type: "openPluginFile",
      file: shown,
      pluginId,
      documentType,
      beside,
      source,
    })
    if (file.outside) return layoutDispatch(action(file))
    return whileOpening(
      { path: file.path },
      (path) => pluginFileTabId(path, source),
      (opening) =>
        layoutDispatch(() => {
          const { path } = opening
          const name = path.slice(path.lastIndexOf("/") + 1)
          return action(path === file.path ? file : { path, name })
        }),
    )
  }

  /** Shows `tabId` in the panel, re-reading its note so its text is current. */
  async function activateTab(panelId: string, asked: string) {
    const move = moving.current
    if (move) await move.done
    const tabId = move ? tabIdAfter(move, asked) : asked
    if (tabId === SAMPLE_TAB_ID) {
      layoutDispatch({ type: "activateTab", panelId, tabId })
      return
    }
    if (!client) return
    const tab = layoutPanels(layoutRef.current)
      .find((panel) => panel.id === panelId)
      ?.tabs.find((candidate) => candidate.id === tabId)
    // Only a note tab is read again; the rest hold no vault text.
    if (tab && tab.content.type !== "note") {
      layoutDispatch({ type: "activateTab", panelId, tabId })
      return
    }
    if (!(await settleSaves())) return
    await showNote({ path: tabId, name: noteNameOf(tabId) })
  }

  /** Goes `step` entries through the history, re-reading the note. */
  async function go(step: number) {
    if (!client) return
    const target = trail.notes[trail.at + step]
    if (!target) return
    if (!(await settleSaves())) return
    clearMessages()
    const note = await showNote({ path: target.path, name: target.name })
    if (!note) return
    setTrail((current) => {
      const notes = [...current.notes]
      notes[current.at + step] = note
      return { notes, at: current.at + step }
    })
  }

  return { activateTab, go, open, openPluginFile }
}
