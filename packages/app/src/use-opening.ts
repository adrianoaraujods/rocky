import type { Client } from "@rocky/client"
import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useRef,
} from "react"

import {
  firstTabId,
  type LayoutAction,
  type LayoutState,
  layoutPanels,
  type NoteContent,
  noteNameOf,
  type OpenedPluginFile,
  openTabOf,
  type PluginFileContent,
  pluginFileTabId,
  SAMPLE_TAB_ID,
  selectedFileTabId,
  type TabPlace,
} from "./layout.ts"
import type { NewTab } from "./new-tab-click.ts"
import type { RegisteredDocumentType } from "./plugins.ts"
import { messageOf } from "./tab-state.tsx"
import { type Trail, withReturn, withVisit } from "./trail.ts"
import type { TabSaves } from "./use-tab-saves.ts"
import { type Opening, tabIdAfter, type VaultMove } from "./vault-moves.ts"
import type { NoteToOpen, OpenedNote } from "./vault-sidebar.tsx"

/** Changes nothing: for an opening that something newer has replaced. */
const NOTHING: LayoutAction = { type: "keepTab", tabId: "" }

/** The place in line of a file that was asked for: see `turn`. */
export type Turn = {
  /** Whether nothing asked for later shows already. */
  wanted: () => boolean
  /** Tells that it shows. */
  shown: () => void
}

/** `newTab`, as the layout's actions have it. */
const inTab = (newTab: NewTab) => ({
  keep: newTab !== false,
  beside: newTab === "beside",
  at: placeIn(newTab),
})

/** The place `newTab` names, if it does. */
export const placeIn = (newTab: NewTab): TabPlace | undefined =>
  typeof newTab === "object" || newTab === "next" ? newTab : undefined

const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1)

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
  closeVault,
  clearMessages,
  typeOf,
  setNotice,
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
  /** Leaves the vault, once every tab is saved; false when it stays open. */
  closeVault: () => Promise<boolean>
  /** Takes away the notice and the link candidates on screen. */
  clearMessages: () => void
  /** What the plugins that are on open the file at `path` as. */
  typeOf: (path: string) => RegisteredDocumentType | undefined
  setNotice: (notice: string) => void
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

  // Counts what is asked to show, and which of that showed last.
  const asked = useRef(0)
  const shownLast = useRef(0)

  /**
   * The turn of a file asked for now, before anything is waited for. Each takes
   * the place of the one before, so one that is slower must not undo what was
   * asked for later and shows already. `newTab` opens a tab that stays, which is
   * in no other's way.
   */
  function turn(newTab: NewTab = false): Turn {
    asked.current += 1
    const own = asked.current
    return {
      wanted: () => newTab !== false || own >= shownLast.current,
      shown: () => {
        if (!newTab) shownLast.current = Math.max(shownLast.current, own)
      },
    }
  }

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

  /** The id of the tab that shows the file whose first tab has the id `id`. */
  const openTabId = (id: string) => openTabOf(layoutRef.current, id)?.id ?? id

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
   * saved kept it from showing, or `wanted` says that it is no longer; throws
   * when the note cannot be read. `shown` runs as it shows.
   */
  function showNote(
    { path: from, name, text }: NoteToOpen,
    {
      newTab = false,
      tabId: tabIdOf = openTabId,
      ready = () => {},
      wanted,
      shown = () => {},
    }: {
      newTab?: NewTab
      /** The tab to show it in when it is at `path`; the best open one by default. */
      tabId?: (path: string) => string
      ready?: () => void
      wanted: (path: string) => boolean
      shown?: (tabId: string) => void
    },
  ): Promise<OpenedNote | undefined> {
    return whileOpening({ path: from, text }, tabIdOf, async (opening) => {
      // An editor with edits of its own has the newest text already.
      if (!editing(tabIdOf(opening.path))) await readOpening(opening)
      if (!wanted(opening.path)) return undefined
      ready()
      const note = (): OpenedNote => ({
        path: opening.path,
        name: opening.path === from ? name : noteNameOf(opening.path),
        text: opening.text ?? "",
      })
      let dropped = false
      const action = (): LayoutAction => {
        const tabId = tabIdOf(opening.path)
        dropped = !wanted(opening.path)
        if (dropped) return NOTHING
        const panel = layoutPanels(layoutRef.current).find(({ tabs }) =>
          tabs.some((tab) => tab.id === tabId),
        )
        // Never opened without its text, which the next save would lose: a tab
        // that was closed meanwhile stays closed.
        const at = placeIn(newTab)
        if (opening.text === undefined || editing(tabId))
          return at && panel
            ? { type: "placeTab", tabId, at }
            : newTab === "beside"
              ? { type: "showBeside", tabId }
              : { type: "activateTab", panelId: panel?.id ?? "", tabId }
        return {
          type: "openNote",
          note: note(),
          tabId: panel && tabId,
          ...inTab(newTab),
        }
      }
      const done = await layoutDispatch(action, () => {
        if (!dropped) shown(tabIdOf(opening.path))
      })
      return done && !dropped ? note() : undefined
    })
  }

  /**
   * Opens `next` as a tab in the focused panel, or closes them all
   * (undefined). `newTab` opens it in a tab of its own, which stays. False when
   * an edit that cannot be saved kept it from doing so, or something else was
   * asked for later shows already. `own` is its turn, when it was asked for
   * before this call.
   */
  async function open(
    next: NoteToOpen | undefined,
    newTab: NewTab = false,
    own = turn(newTab),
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
      return closeVault()
    }
    const shown = await showNote(next, {
      newTab,
      ready,
      ...own,
    })
    if (!shown) return false
    setTrail((current) => withVisit(current, shown.path))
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
    newTab: NewTab = false,
    own = turn(newTab),
  ): Promise<boolean> {
    const shown = await showPluginFile(
      file,
      { pluginId, documentType, ...inTab(newTab) },
      own,
    )
    if (shown && !shown.outside)
      setTrail((current) => withVisit(current, shown.path))
    return shown !== undefined
  }

  /** Opens the text of a note in a tab of its own, beside the note's. */
  async function openSource(file: OpenedPluginFile) {
    const as = { pluginId: "code", documentType: "code" }
    await showPluginFile(file, { ...as, keep: true, source: true }, turn(true))
  }

  /** Gives the file as it was shown, wherever it is by then. */
  async function showPluginFile(
    file: OpenedPluginFile,
    as: {
      pluginId: string
      documentType: string
      keep?: boolean
      beside?: boolean
      at?: TabPlace
      source?: boolean
    },
    own: Pick<Turn, "wanted"> & { shown: (tabId: string) => void },
  ): Promise<OpenedPluginFile | undefined> {
    closeCover()
    clearMessages()
    if (file.outside) {
      const action: LayoutAction = { type: "openPluginFile", file, ...as }
      const shown = () => own.shown(openTabId(selectedFileTabId(file.path)))
      return (await layoutDispatch(action, shown)) ? file : undefined
    }
    return whileOpening(
      { path: file.path },
      (path) => openTabId(pluginFileTabId(path, as.source)),
      async (opening) => {
        const now = (): OpenedPluginFile => {
          const { path } = opening
          return path === file.path ? file : { path, name: fileName(path) }
        }
        let dropped = false
        const action = (): LayoutAction => {
          dropped = !own.wanted()
          return dropped
            ? NOTHING
            : { type: "openPluginFile", file: now(), ...as }
        }
        const done = await layoutDispatch(action, () => {
          if (!dropped)
            own.shown(openTabId(pluginFileTabId(opening.path, as.source)))
        })
        return done && !dropped ? now() : undefined
      },
    )
  }

  /**
   * Opens at `at` what a tab of another window had, for good, or moves the tab
   * that has it here. `shown` gets the tab's id, before it is drawn. Gives that,
   * or undefined when an edit that cannot be saved kept it from showing.
   */
  async function openMoved(
    content: NoteContent | PluginFileContent,
    at: TabPlace,
    shown: (tabId: string) => void,
  ): Promise<string | undefined> {
    const own = turn(at)
    let tabId: string | undefined
    const place = {
      ...own,
      shown(id: string) {
        own.shown()
        tabId = id
        shown(id)
      },
    }
    if (content.type === "note")
      await showNote(content.note, { newTab: at, ...place })
    else {
      const { pluginId, documentType, source, file } = content
      const as = { pluginId, documentType, source, keep: true, at }
      await showPluginFile(file, as, place)
    }
    return tabId
  }

  /** Shows `tabId` in the panel, re-reading its note so its text is current. */
  async function activateTab(panelId: string, clicked: string) {
    // A file still on its way from before takes no place in the main zone once
    // this tab shows there. It opens in none of the sidebars.
    const own = layoutRef.current.main.panels.some(({ id }) => id === panelId)
      ? turn()
      : undefined
    const move = moving.current
    if (move) await move.done
    const tabId = move ? tabIdAfter(move, clicked) : clicked
    const tab = layoutPanels(layoutRef.current)
      .find((panel) => panel.id === panelId)
      ?.tabs.find((candidate) => candidate.id === tabId)
    // Only a note of the vault is read again; the rest hold no vault text.
    if (tabId === SAMPLE_TAB_ID || (tab && tab.content.type !== "note")) {
      layoutDispatch({ type: "activateTab", panelId, tabId }, own?.shown)
      return
    }
    if (!client) return
    if (!(await settleSaves())) return
    const { path } =
      tab?.content.type === "note" ? tab.content.note : { path: tabId }
    const copy = tabId.slice(0, tabId.length - firstTabId(tabId).length)
    await showNote(
      { path, name: noteNameOf(path) },
      {
        tabId: (at) => copy + at,
        shown: own?.shown,
        // Not when another file has taken the tab's place meanwhile, or shows
        // since it was asked for.
        wanted: (at) =>
          (own?.wanted() ?? true) &&
          layoutPanels(layoutRef.current).some(({ tabs }) =>
            tabs.some(({ id }) => id === copy + at),
          ),
      },
    )
  }

  /**
   * Goes to the next file of the history that can be opened, back or forward by
   * `step`, re-reading it. One whose plugin was turned off since is passed over.
   */
  async function go(step: -1 | 1) {
    if (!client) return
    let at = trail.at + step
    while (at in trail.paths && !opens(trail.paths[at])) at += step
    const target = trail.paths[at]
    if (target === undefined) {
      const next = trail.paths[trail.at + step]
      if (next) setNotice(`${next} is not a note; it cannot be opened here`)
      return
    }
    const own = turn()
    try {
      if (!(await settleSaves())) return
      clearMessages()
      const shown = await showVisited(target, own)
      if (shown)
        setTrail((current) => withReturn(current, at, target, shown.path))
    } catch (cause) {
      setNotice(`${target} could not be opened: ${messageOf(cause)}`)
    }
  }

  const opens = (path: string) => path.endsWith(".typ") || !!typeOf(path)

  function showVisited(
    path: string,
    own: Turn,
  ): Promise<{ path: string } | undefined> {
    const type = typeOf(path)
    if (!type) return showNote({ path, name: noteNameOf(path) }, own)
    const as = { pluginId: type.pluginId, documentType: type.id }
    return showPluginFile({ path, name: fileName(path) }, as, own)
  }

  return {
    activateTab,
    go,
    open,
    openMoved,
    openPluginFile,
    openSource,
    turn,
  }
}
