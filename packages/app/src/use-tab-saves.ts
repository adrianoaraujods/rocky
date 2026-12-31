import { type RefObject, useCallback } from "react"

import type { OpenFrame } from "./file-frame.tsx"
import {
  layout,
  type LayoutAction,
  layoutPanels,
  type LayoutState,
  noteNameOf,
  openTabOf,
  type Tab,
  tabTitle,
} from "./layout.ts"
import {
  isDrawingPath,
  isFolderSettings,
  isSpreadsheetPath,
  mapRenamedPath,
} from "./paths.ts"
import type { FrameSaves } from "./plugin-frame.tsx"
import type { RegisteredTool } from "./registry.ts"
import {
  editorProblem,
  frameProblem,
  inTime,
  type KeptTab,
  keptText,
  never,
  notSaved,
  type NotSaved,
  stillSaving,
} from "./tab-problems.ts"
import { messageOf } from "./tab-state.tsx"
import type { OpenEditor } from "./use-autosave.ts"
import { tabIdAfter, type VaultMove } from "./vault-moves.ts"

/** Whether a page shows links in the file at `path` that a rename updates. */
const hasLinks = (path: string) =>
  isDrawingPath(path) || isSpreadsheetPath(path)

export type TabSaves = ReturnType<typeof useTabSaves>

/**
 * Saving what the tabs hold before they go away, and keeping those that cannot
 * be saved.
 *
 * Called on every render of the app: the functions it gives read what changes
 * while they wait from refs.
 */
export function useTabSaves({
  layoutRef,
  dispatch,
  saveSlots,
  frameSaves,
  openFrames,
  lastSaves,
  moving,
  leavings,
  keptNow,
  setKept,
  shownTools,
  pluginOnRef,
  allowedNow,
  setNotice,
}: {
  layoutRef: RefObject<LayoutState>
  dispatch: (action: LayoutAction) => void
  /** The editor each panel shows, by panel id. */
  saveSlots: Map<string, { current: OpenEditor | undefined }>
  /** The pages of plugins that can save, by tab id. */
  frameSaves: RefObject<Map<string, FrameSaves>>
  /** The pages that show a file, by tab id. */
  openFrames: RefObject<Map<string, OpenFrame>>
  /** The last saves of editors that went away, while they are under way. */
  lastSaves: RefObject<
    Set<{ path: string; saved: Promise<string | undefined> }>
  >
  moving: RefObject<VaultMove | undefined>
  /** The tabs about to close or be covered; false for one that stayed. */
  leavings: RefObject<Map<string, Promise<boolean>>>
  keptNow: RefObject<readonly KeptTab[]>
  setKept: (change: (tabs: readonly KeptTab[]) => readonly KeptTab[]) => void
  shownTools: readonly RegisteredTool[]
  pluginOnRef: RefObject<(id: string) => boolean>
  allowedNow: RefObject<(id: string) => boolean>
  setNotice: (notice: string) => void
}) {
  function saveSlot(panelId: string): { current: OpenEditor | undefined } {
    let slot = saveSlots.get(panelId)
    if (!slot) {
      slot = { current: undefined }
      saveSlots.set(panelId, slot)
    }
    return slot
  }

  function openEditors(): OpenEditor[] {
    return [...saveSlots.values()].flatMap(({ current }) => current ?? [])
  }

  /** What each tab on screen shows, by tab id. */
  function shownTabs(): Map<string, { tab: Tab; editor?: OpenEditor }> {
    return new Map(
      layoutPanels(layoutRef.current).flatMap(({ id, tabs, activeTabId }) => {
        const tab = tabs.find((one) => one.id === activeTabId)
        return tab
          ? [[tab.id, { tab, editor: saveSlots.get(id)?.current }] as const]
          : []
      }),
    )
  }

  /**
   * The editors and pages that renaming, moving or deleting `path` ("" for the
   * whole vault) may change something for: those with a file there, and every
   * open note, drawing and spreadsheet, since the links in it may be updated, as
   * may what the settings of a folder name.
   * `linked` are the pages with one of those that is elsewhere. No other file of
   * the vault is touched.
   */
  function affectedBy(path: string) {
    const there = (at: string) =>
      path === "" || mapRenamedPath(at, path, path) !== null
    const editors = [...shownTabs().values()].flatMap(({ tab, editor }) => {
      if (!editor) return []
      const { content } = tab
      if (content.type === "plugin-file" && content.file.outside) return []
      const at = editor.path()
      return /\.(typ|md)$/.test(at) ||
        isSpreadsheetPath(at) ||
        isFolderSettings(at) ||
        there(at)
        ? [editor]
        : []
    })
    const frames = [...openFrames.current].filter(([, frame]) =>
      there(frame.path()),
    )
    const linked = [...openFrames.current].filter(
      ([, frame]) => hasLinks(frame.path()) && !there(frame.path()),
    )
    return { editors, frames, linked }
  }

  /** The editors on screen in the tabs `tabIds`. */
  function editorsOf(tabIds: readonly string[]): OpenEditor[] {
    const shown = shownTabs()
    return tabIds.flatMap((id) => shown.get(id)?.editor ?? [])
  }

  /** Makes edits of what is typed in the fields on screen, before all go. */
  function enterFields() {
    for (const editor of openEditors()) editor.enterField()
    for (const frame of frameSaves.current.values()) frame.enterField?.()
  }

  /** Saves every panel's pending edits now, in panel order. */
  async function flushEditors() {
    while (moving.current) await moving.current.done
    enterFields()
    for (const slot of saveSlots.values()) await slot.current?.flush()
  }

  /**
   * Has what is at `path` saved, before it is renamed, moved or deleted, and
   * the notes that may link to it. Fails when a page there cannot save, or not
   * yet; pages with other files are neither asked nor waited for. A tool's page
   * may write to any file, so those are.
   */
  async function flushFor(path: string) {
    while (moving.current) await moving.current.done
    const { editors, frames, linked } = affectedBy(path)
    for (const [, frame] of frames) frame.enterField?.()
    for (const editor of editors) {
      editor.enterField()
      await editor.flush()
      // Only its panel has that edit, and the tab gets a new one.
      const refused = editor.outsideText() && editor.saveError()
      if (refused && mapRenamedPath(editor.path(), path, path) !== null)
        throw new Error(notSaved(editor.name, refused))
    }
    const tools = layoutPanels(layoutRef.current).flatMap((panel) =>
      panel.tabs.flatMap(({ id, content }) =>
        content.type === "tool" ? [id] : [],
      ),
    )
    const stuck = await flushFrames([
      ...frames.map(([tabId]) => tabId),
      ...tools,
    ])
    if (stuck.length > 0)
      throw new Error(stuck.map((tab) => keptText(tab)).join("\n"))
    // Links just made in the others count, but they need not hold this up.
    const unsaved = await flushFrames(
      linked.flatMap(([tabId, frame]) => (frame.unsaved() ? [tabId] : [])),
    )
    if (unsaved.length > 0)
      setNotice(
        `${unsaved.map((tab) => keptText(tab)).join("\n")}\nLinks just made there are not updated.`,
      )
  }

  /**
   * Has what is at `path` saved before the file is copied. Fails when an edit is
   * still only here: unlike a move, a copy does not take that along.
   */
  async function flushToCopy(path: string) {
    await flushFor(path)
    const leaving = await Promise.all(
      [...lastSaves.current].map((last) =>
        last.path === path ? last.saved : undefined,
      ),
    )
    const open = openEditors().map((editor) =>
      editor.path() === path ? editor.saveError() : undefined,
    )
    const covered = layoutPanels(layoutRef.current).flatMap((panel) =>
      panel.tabs.map(({ id, content }) =>
        content.type === "note" &&
        content.note.path === path &&
        id !== panel.activeTabId
          ? content.unsaved?.error
          : undefined,
      ),
    )
    const error = [...leaving, ...open, ...covered].find(
      (each) => each !== undefined,
    )
    if (error !== undefined) throw new Error(notSaved(noteNameOf(path), error))
  }

  /**
   * The tabs on screen that show the file of the tab `tabId`, that one included:
   * what is typed in one of them may be another's to save.
   */
  function withSameFile(tabId: string): string[] {
    const fileOf = (id: string) =>
      shownTabs().get(id)?.editor?.path() ?? openFrames.current.get(id)?.path()
    const file = fileOf(tabId)
    return file === undefined
      ? [tabId]
      : [...shownTabs().keys()].filter((id) => fileOf(id) === file)
  }

  /**
   * Saves all that the tab `tabId` has, before it goes to another window or is
   * split. Fails when an edit is still only here.
   */
  async function settleTab(tabId: string) {
    while (moving.current) await moving.current.done
    const same = withSameFile(tabId)
    const editors = editorsOf(same)
    for (const editor of editors) editor.enterField()
    for (const id of same) frameSaves.current.get(id)?.enterField?.()
    await Promise.all(editors.map(flushLeaving))
    const stuck = [...stuckEditors(same), ...(await flushFrames(same))].map(
      (tab) => keptText(tab),
    )
    const find = () =>
      layoutPanels(layoutRef.current)
        .flatMap((panel) => panel.tabs)
        .find(({ id }) => id === tabId)?.content
    const content = find()
    if (content?.type === "note") {
      const { path, name } = content.note
      await Promise.all(
        [...lastSaves.current].map((last) =>
          last.path === path ? last.saved : undefined,
        ),
      )
      // Left behind another tab with an edit that did not save.
      const now = shownTabs().has(tabId) ? undefined : find()
      if (now?.type === "note" && now.unsaved?.error !== undefined)
        stuck.push(notSaved(name, now.unsaved.error))
    }
    if (stuck.length > 0) throw new Error(stuck.join("\n"))
  }

  /**
   * The text in the tab of a text file, with the edits that are not saved: from
   * its editor, from what that left behind, or as `read` from the file.
   */
  async function textOf(
    tab: Tab,
    read: (path: string, name: string) => Promise<string>,
  ): Promise<string> {
    const editing = () => shownTabs().get(tab.id)?.editor?.text()
    const typed = editing()
    if (typed !== undefined) return typed
    const { content } = tab
    if (content.type !== "note" && content.type !== "plugin-file")
      throw new Error("it has no text")
    const { path, name } = content.type === "note" ? content.note : content.file
    await Promise.all(
      [...lastSaves.current].map((last) =>
        last.path === path ? last.saved : undefined,
      ),
    )
    const now = layoutPanels(layoutRef.current)
      .flatMap((panel) => panel.tabs)
      .find(({ id }) => id === tab.id)?.content
    const left = now?.type === "note" ? now.unsaved?.text : undefined
    return editing() ?? left ?? read(path, name)
  }

  /**
   * Has the open drawings and spreadsheets among `paths`, or all of them, saved
   * before their links are updated: a page then reads its file anew. Fails when
   * one cannot save, or not yet.
   */
  async function flushPages(paths?: readonly string[]) {
    const stuck = await flushFrames(
      [...openFrames.current].flatMap(([tabId, frame]) =>
        hasLinks(frame.path()) && (paths?.includes(frame.path()) ?? true)
          ? [tabId]
          : [],
      ),
    )
    if (stuck.length > 0)
      throw new Error(stuck.map((tab) => keptText(tab)).join("\n"))
  }

  /**
   * Saves the edits of an editor about to go away, what is typed meanwhile
   * included, for as long as one may wait for it. None is saved while files
   * move.
   */
  async function flushLeaving(editor: OpenEditor) {
    const limit = new AbortController()
    const saved = async () => {
      for (;;) {
        await editor.flush()
        if (limit.signal.aborted || moving.current) return
        editor.enterField()
        if (!editor.unsaved() || editor.saveError() !== undefined) return
      }
    }
    await inTime(saved(), undefined)
    limit.abort()
  }

  /** Why each of the tabs `tabIds` whose editor has edits left has them. */
  function stuckEditors(tabIds: Iterable<string>): KeptTab[] {
    const shown = shownTabs()
    return [...tabIds].flatMap((tabId) => {
      const editor = shown.get(tabId)?.editor
      const problem = editor && editorProblem(editor)
      return problem ? [{ tabId, problem }] : []
    })
  }

  /** Tells of the tabs `stuck`, for as long as each has something to save. */
  function keep(stuck: readonly KeptTab[]) {
    if (stuck.length === 0) return
    const ids = new Set(stuck.map(({ tabId }) => tabId))
    setKept((tabs) => [
      ...tabs.filter(({ tabId }) => !ids.has(tabId)),
      ...stuck,
    ])
    const watch = async (problem: NotSaved) => {
      const next = await problem.next
      const tab = keptNow.current.find((one) => one.problem === problem)
      if (!tab) return
      setKept((tabs) =>
        tabs.flatMap((one) =>
          one !== tab ? [one] : next ? [{ ...tab, problem: next }] : [],
        ),
      )
      if (next) return watch(next)
      if (tab.outlived !== undefined && !pluginOnRef.current(tab.outlived))
        await layoutDispatch({
          type: "closeTab",
          tabId: tab.tabId,
          pluginOff: tab.outlived,
        })
    }
    for (const { problem } of stuck) void watch(problem)
  }

  /**
   * Saves the edits on screen for what moves on to something else once it is
   * done: false, with the reason shown, when the page the focused panel shows
   * (the one a new tab replaces) could not save and must stay put. A text that
   * could not is `layoutDispatch`'s to keep.
   */
  async function settleSaves(): Promise<boolean> {
    await flushEditors()
    const layoutNow = layoutRef.current
    const shown = layoutPanels(layoutNow).find(
      (panel) => panel.id === layoutNow.focusedPanelId,
    )?.activeTabId
    const stuck = shown === undefined ? [] : await flushFrames([shown])
    keep(stuck)
    return stuck.length === 0
  }

  /**
   * Saves what every tab holds, before all of them go. Gives those that could
   * not be, or not in the time a tab that closes has.
   */
  async function saveAll(): Promise<KeptTab[]> {
    if (moving.current) await inTime(moving.current.done, undefined)
    enterFields()
    const [frames, last] = await Promise.all([
      flushFrames([...frameSaves.current.keys()]),
      Promise.all(
        [...lastSaves.current].map(async ({ path, saved }) => {
          const name = noteNameOf(path)
          const outcome = saved.then((error): NotSaved | undefined =>
            error === undefined
              ? undefined
              : { reason: notSaved(name, error), next: never },
          )
          const late = { reason: stillSaving(name), next: outcome }
          return { path, problem: await inTime(outcome, late) }
        }),
      ),
      ...openEditors().map(flushLeaving),
    ])
    const covered = new Map(
      last.flatMap(({ path, problem }) => (problem ? [[path, problem]] : [])),
    )
    // Notes behind another tab, left with an edit that did not save.
    for (const panel of layoutPanels(layoutRef.current))
      for (const { id, content } of panel.tabs)
        if (
          content.type === "note" &&
          content.unsaved?.error !== undefined &&
          id !== panel.activeTabId
        )
          covered.set(content.note.path, {
            reason: notSaved(content.note.name, content.unsaved.error),
            next: never,
          })
    const editors = stuckEditors(shownTabs().keys())
    for (const { tabId } of editors)
      covered.delete(shownTabs().get(tabId)?.editor?.path() ?? tabId)
    return [
      ...editors,
      ...frames,
      ...[...covered].map(([path, problem]) => ({
        tabId: openTabOf(layoutRef.current, path)?.id ?? path,
        problem,
        covered: true,
      })),
    ]
  }

  /** The `register` of a page with a file of the vault. */
  const registerFrame = useCallback(
    (tabId: string, frame: OpenFrame | undefined) => {
      if (frame) {
        openFrames.current.set(tabId, frame)
        frameSaves.current.set(tabId, frame)
      } else {
        openFrames.current.delete(tabId)
        frameSaves.current.delete(tabId)
      }
    },
    [openFrames, frameSaves],
  )

  /** That of a page with a file outside it, which has only saves to give. */
  const registerSelectedFrame = useCallback(
    (tabId: string, frame: OpenFrame | undefined) => {
      if (frame) frameSaves.current.set(tabId, frame)
      else frameSaves.current.delete(tabId)
    },
    [frameSaves],
  )

  /** The `registerSaves` of the frame in tab `tabId`. */
  function registerFrameSaves(tabId: string) {
    return (saves: FrameSaves | undefined) => {
      if (saves) frameSaves.current.set(tabId, saves)
      else frameSaves.current.delete(tabId)
    }
  }

  /**
   * Has the frames of `tabIds` save what they hold, and waits for them. Gives
   * those that could not save, or not in time; their frames stay mounted, so
   * that their pages still hold the edits.
   */
  async function flushFrames(tabIds: readonly string[]): Promise<KeptTab[]> {
    const stuck: KeptTab[] = []
    await Promise.all(
      tabIds.map(async (tabId) => {
        try {
          await frameSaves.current.get(tabId)?.flush()
        } catch (cause) {
          const tab = layoutPanels(layoutRef.current)
            .flatMap((panel) => panel.tabs)
            .find((candidate) => candidate.id === tabId)
          const title = tab ? tabTitle(tab, shownTools) : tabId
          stuck.push({ tabId, problem: frameProblem(title, cause) })
        }
      }),
    )
    return stuck
  }

  /** Whether anything is known not to be in its file yet. */
  function anyUnsaved(): boolean {
    return (
      lastSaves.current.size > 0 ||
      openEditors().some((editor) => editor.unsaved()) ||
      [...frameSaves.current.values()].some((frame) => frame.unsaved()) ||
      layoutPanels(layoutRef.current).some((panel) =>
        panel.tabs.some(
          ({ content }) =>
            content.type === "note" && content.unsaved?.error !== undefined,
        ),
      )
    )
  }

  /**
   * The tabs that `action` closes, moves to another panel or covers with
   * another tab, whose frames and editors go away. A Typst note that moves is
   * not one, as the layout takes the edits in its text along; nor is a tool that is
   * covered, which stays mounted.
   */
  function tabsLeavingFor(action: LayoutAction): string[] {
    const after = layoutPanels(layout(layoutRef.current, action))
    const stays = new Set(
      after.flatMap((panel) =>
        panel.tabs.flatMap(({ id, content }) =>
          content.type === "note" ? [id] : [],
        ),
      ),
    )
    return layoutPanels(layoutRef.current).flatMap((panel) => {
      const next = after.find(({ id }) => id === panel.id)
      return panel.tabs.flatMap(({ id, content }) => {
        if (!next?.tabs.some((tab) => tab.id === id))
          return stays.has(id) &&
            !editorsOf([id]).some((editor) => editor.outsideText())
            ? []
            : [id]
        return id === panel.activeTabId &&
          id !== next.activeTabId &&
          content.type !== "tool"
          ? [id]
          : []
      })
    })
  }

  /** Whether `action` closes what a plugin had that is on again by now. */
  function onAgain(action: LayoutAction): boolean {
    const off =
      action.type === "closePluginTabs"
        ? action.pluginId
        : action.type === "closeTab"
          ? action.pluginOff
          : undefined
    return off !== undefined && allowedNow.current(off)
  }

  /**
   * `dispatch` for an action that may take a tab off the screen: what the tab
   * has yet to save is saved first, and the tab kept (with its frame and vault
   * bridge, or its editor) until it is, so that closing one within its save
   * delay loses nothing. One that cannot save keeps its tab, and the reason is
   * shown; a plugin turned off closes its other tabs all the same. True once
   * `action` is done, at once when nothing has to be saved; false when a tab was
   * kept, or its plugin was turned on again. An action that depends on what is
   * saved meanwhile is given as a function, asked again as it is done. `done` is
   * called with it, before anything else can happen.
   */
  function layoutDispatch(
    action: LayoutAction | (() => LayoutAction),
    done: () => void = () => {},
  ): true | Promise<boolean> {
    const actionNow = () => (typeof action === "function" ? action() : action)
    const move = moving.current
    if (move) {
      return move.done.then(() =>
        layoutDispatch(
          "tabId" in action && action.tabId !== undefined
            ? { ...action, tabId: tabIdAfter(move, action.tabId) }
            : action,
          done,
        ),
      )
    }
    const leaving = tabsLeavingFor(actionNow())
    const frames = leaving.filter((id) => frameSaves.current.has(id))
    for (const editor of editorsOf(leaving)) editor.enterField()
    for (const id of frames) frameSaves.current.get(id)?.enterField?.()
    const editors = editorsOf(leaving).filter((editor) => editor.unsaved())
    const leave = (): true => {
      // The reason a tab was kept before goes away with it.
      setKept((tabs) => tabs.filter(({ tabId }) => !leaving.includes(tabId)))
      dispatch(actionNow())
      done()
      return true
    }
    if (onAgain(actionNow())) return true
    if (frames.length === 0 && editors.length === 0) return leave()
    const settled = async () => {
      const asked = actionNow()
      const turnedOff = asked.type === "closePluginTabs"
      await Promise.all(editors.map(flushLeaving))
      // Files began to move meanwhile, perhaps with edits not saved yet.
      if (moving.current) return layoutDispatch(action, done)
      const stuck = stuckEditors(leaving)
      if (stuck.length === 0 || turnedOff) {
        stuck.push(...(await flushFrames(frames)))
        if (moving.current) return layoutDispatch(action, done)
      }
      if (onAgain(actionNow())) return false
      if (stuck.length === 0) return leave()
      keep(
        asked.type === "closePluginTabs"
          ? stuck.map((tab) => ({ ...tab, outlived: asked.pluginId }))
          : stuck,
      )
      if (turnedOff)
        dispatch({ ...asked, except: stuck.map(({ tabId }) => tabId) })
      return false
    }
    const left = settled().catch((cause: unknown) => {
      setNotice(messageOf(cause))
      return false
    })
    for (const id of leaving) leavings.current.set(id, left)
    return left.finally(() => {
      for (const id of leaving)
        if (leavings.current.get(id) === left) leavings.current.delete(id)
    })
  }

  return {
    textOf,
    affectedBy,
    anyUnsaved,
    editorsOf,
    enterFields,
    flushPages,
    flushFor,
    flushToCopy,
    flushLeaving,
    keep,
    layoutDispatch,
    openEditors,
    registerFrame,
    registerFrameSaves,
    registerSelectedFrame,
    saveAll,
    saveSlot,
    settleSaves,
    settleTab,
  }
}
