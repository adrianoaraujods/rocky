import type { Client } from "@rocky/client"
import { recompileEffect } from "@rocky/editor"
import type { Engine } from "@rocky/engine"
import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useEffect,
  useRef,
} from "react"
import { flushSync } from "react-dom"

import type { OpenFrame } from "./file-frame.tsx"
import {
  type LayoutAction,
  layoutPanels,
  type LayoutState,
  renamedTabId,
  SAMPLE_TAB_ID,
} from "./layout.ts"
import { vaultPaths } from "./layout-persist.ts"
import type { missedChanges } from "./missed-changes.ts"
import type { OpenViews } from "./open-views.ts"
import { isFolderSettings, isSpreadsheetPath, mapRenamedPath } from "./paths.ts"
import type { KeptTab } from "./tab-problems.ts"
import { messageOf } from "./tab-state.tsx"
import type { ChangeOf } from "./text-merge.ts"
import { type Trail, withoutTrashed } from "./trail.ts"
import type { OpenEditor } from "./use-autosave.ts"
import type { TabSaves } from "./use-tab-saves.ts"
import { moveOpenings, type Opening, type VaultMove } from "./vault-moves.ts"
import type { SidebarActions } from "./vault-sidebar.tsx"
import { editableText, readVaultText } from "./vault-text.ts"
import type { vaultWrites } from "./vault-writes.ts"

/** The wait before reading again what could not be; it grows with each try. */
export const CATCH_UP_WAIT_MS = 2000

/**
 * Has the open tabs follow the files of the vault: as they are renamed, moved
 * and have their links updated, and after a time in which changes were missed.
 *
 * Called on every render of the app: the functions it gives see that render's
 * `client` and `trail`, and the newest of what is in a ref.
 */
export function useVaultMoves({
  client,
  engine,
  layoutRef,
  dispatch,
  moving: movingRef,
  openings,
  openFrames,
  views,
  writes,
  missed,
  connected,
  nextTry: nextTryRef,
  catchUpRef,
  sidebarActions,
  trail,
  setTrail,
  setKept,
  setNotice,
  setContentRevision,
  followRename,
  syncPdfText,
  saves: { affectedBy, openEditors },
}: {
  client: Client | undefined
  engine: Engine | undefined
  layoutRef: RefObject<LayoutState>
  dispatch: (action: LayoutAction) => void
  moving: RefObject<VaultMove | undefined>
  openings: RefObject<Set<Opening>>
  openFrames: RefObject<Map<string, OpenFrame>>
  views: RefObject<OpenViews>
  writes: ReturnType<typeof vaultWrites>
  missed: ReturnType<typeof missedChanges>
  /** Whether the vault's server is there. */
  connected: RefObject<boolean>
  nextTry: RefObject<{ tries: number; timer?: number }>
  /** Holds the newest `catchUp`. */
  catchUpRef: RefObject<() => Promise<void>>
  sidebarActions: RefObject<SidebarActions | undefined>
  trail: Trail
  setTrail: Dispatch<SetStateAction<Trail>>
  setKept: (change: (tabs: readonly KeptTab[]) => readonly KeptTab[]) => void
  setNotice: (notice: string) => void
  setContentRevision: Dispatch<SetStateAction<number>>
  /** Has the history and the tabs follow a rename. */
  followRename: (from: string, to: string) => void
  /** Indexes the text of the PDFs again, as the settings have it now. */
  syncPdfText: () => void
  saves: TabSaves
}) {
  /**
   * Runs `run`, which moves or changes what is at `path`, or the links to it.
   * The saves of the open tabs that this affects are held back: one made
   * meanwhile would go to the old path, or put the old text back. The tabs then follow
   * their files and take the new links, with their unsaved edits kept.
   */
  async function whileMoving<T>(
    path: string,
    run: () => Promise<T>,
  ): Promise<T> {
    while (movingRef.current) await movingRef.current.done
    let finish: (() => void) | undefined
    const move = {
      done: new Promise<void>((resolve) => {
        finish = resolve
      }),
      renames: [],
      rewritten: new Map<string, ChangeOf>(),
      unread: new Set<string>(),
    }
    movingRef.current = move
    // What shows the files looks at them again once the tabs have followed.
    writes.hold()
    const { editors, frames, linked } = affectedBy(path)
    const pages = [...frames, ...linked].map(([, frame]) => frame)
    const tabs = [...editors, ...pages]
    // A page cannot merge a new link into what is drawn or typed meanwhile, nor
    // can a spreadsheet that moves, whose links are relative. When all is read
    // again no link changes, and one goes on.
    const moved = frames.filter(([, frame]) => isSpreadsheetPath(frame.path()))
    const blocked =
      path === "" ? [] : [...linked, ...moved].map(([, frame]) => frame)
    for (const page of blocked) page.block(true)
    try {
      await Promise.all(tabs.map((tab) => tab.hold()))
      return await run()
    } finally {
      try {
        await followMove(move, tabs)
      } finally {
        for (const tab of tabs) tab.release()
        for (const page of blocked) page.block(false)
        movingRef.current = undefined
        writes.release()
        finish?.()
      }
    }
  }

  /** Has the open tabs follow the renames and take the links of a move. */
  async function followMove(
    { renames, rewritten, unread }: VaultMove,
    held: readonly (OpenEditor | OpenFrame)[],
  ) {
    if (!client) return
    const now = (path: string) =>
      renames.reduce(
        (at, { from, to }) => mapRenamedPath(at, from, to)?.path ?? at,
        path,
      )
    // One that left the screen meanwhile still has an edit to save.
    const tabs = new Set<OpenEditor | OpenFrame>([
      ...held,
      ...openEditors(),
      ...openFrames.current.values(),
    ])
    const shown = new Set([
      ...[...tabs].map((tab) => now(tab.path())),
      ...[...openings.current].map(({ path }) => now(path)),
      ...layoutPanels(layoutRef.current).flatMap((panel) =>
        panel.tabs.flatMap((tab) =>
          tab.content.type === "note" ? [now(tab.content.note.path)] : [],
        ),
      ),
    ])
    const texts = new Map<string, string>()
    await Promise.all(
      [...rewritten.keys()]
        // A workbook is no text, and only a page shows it.
        .filter((path) => shown.has(path) && !/\.xlsx$/i.test(path))
        .map(async (path) => {
          try {
            texts.set(
              path,
              /\.(typ|md)$/.test(path)
                ? await client.readNote(path)
                : await readVaultText(client, path),
            )
          } catch (cause) {
            unread.add(path)
            setNotice(`${path} could not be read again: ${String(cause)}`)
          }
        }),
    )
    // The core has the settings of any folder follow what they name, and does
    // not say which it wrote. One that names nothing any more is gone.
    await Promise.all(
      [...shown]
        .filter((path) => isFolderSettings(path) && !rewritten.has(path))
        .map(async (path) => {
          try {
            const bytes = await client.readFile(path)
            if (!bytes) return
            texts.set(path, editableText(bytes, path))
            rewritten.set(path, "edits")
          } catch (cause) {
            unread.add(path)
            setNotice(`${path} could not be read again: ${messageOf(cause)}`)
          }
        }),
    )
    const changeOf = (path: string) => rewritten.get(path) ?? "links"
    for (const tab of tabs) {
      tab.moveTo(now(tab.path()))
      const text = texts.get(tab.path())
      if (text === undefined || !("takeRewrite" in tab)) continue
      // Another tab with the file may be the one that saved it.
      const own = missed.ownSave(tab.path(), text) && tab.saveLanded(text)
      if (!own) tab.takeRewrite(text, changeOf(tab.path()))
    }
    moveOpenings(openings.current, now, texts)
    // What opens a tab anew reads its file: the edits go there before that.
    for (const tab of held) tab.release()
    // A page cannot take a link in place: it is opened anew with it.
    const reopened = [...tabs].map(async (tab) => {
      if (!("readAgain" in tab) || !rewritten.has(tab.path())) return
      try {
        await tab.readAgain()
      } catch (cause) {
        setNotice(`${tab.path()} could not be read again: ${String(cause)}`)
      }
    })
    // At once: nothing may be typed or closed between the old tabs and the new.
    flushSync(() => {
      for (const { from, to } of renames) followRename(from, to)
      setKept((stuck) =>
        stuck.map((tab) => ({
          ...tab,
          tabId: renames.reduce(
            (id, { from, to }) => renamedTabId(id, from, to),
            tab.tabId,
          ),
        })),
      )
      for (const [path, text] of texts)
        dispatch(
          missed.ownSave(path, text)
            ? { type: "noteSaveLanded", path, text }
            : { type: "noteRewritten", path, text, of: changeOf(path) },
        )
    })
    if (rewritten.size > 0 || renames.length > 0)
      setContentRevision((revision) => revision + 1)
    await Promise.all(reopened)
  }

  /**
   * Reads all that shows again, after a time in which changes were missed. The
   * edits not saved yet are merged into what their files hold now. One whose
   * file is gone closes, unless it has such edits. Gives the files that could
   * not be read.
   */
  async function readAgain(): Promise<Set<string>> {
    let unread = new Set<string>()
    if (!client) return unread
    const visited = trail.paths
    const gone = new Set<string>()
    const others = new Set<string>()
    const pages = [...openFrames.current.values()]
    await whileMoving("", async () => {
      const { notes, files } = vaultPaths(await client.tree())
      // The trees read theirs as they heard of it, which may have failed.
      if (nextTryRef.current.tries > 0)
        sidebarActions.current?.refreshTree().catch(() => {})
      const there = (path: string) => notes.has(path) || files.has(path)
      const texts = new Set([...openings.current].map(({ path }) => path))
      for (const { tabs } of layoutPanels(layoutRef.current))
        for (const { id, content } of tabs) {
          if (id === SAMPLE_TAB_ID) continue
          if (content.type === "note") texts.add(content.note.path)
          else if (content.type === "plugin-file" && !content.file.outside)
            others.add(content.file.path)
        }
      for (const editor of openEditors())
        if (others.delete(editor.path())) texts.add(editor.path())
      for (const path of [...texts, ...others, ...visited])
        if (!there(path)) gone.add(path)
      if (!movingRef.current) return
      unread = movingRef.current.unread
      for (const path of texts)
        if (there(path)) movingRef.current.rewritten.set(path, "edits")
    })
    // One that a page shows is compared with what the page has.
    await Promise.all(
      pages.map(async (page) => {
        others.delete(page.path())
        await page.readAgain().catch(() => unread.add(page.path()))
      }),
    )
    // Asked only now: one may have been edited meanwhile.
    const unsaved = unsavedPaths()
    flushSync(() => {
      // Pictures read their files themselves.
      for (const path of others) dispatch({ type: "reloadPluginFile", path })
      for (const path of gone) {
        if (unsaved.has(path)) continue
        dispatch({ type: "closePath", path })
        setTrail((current) => withoutTrashed(current, path))
      }
      setContentRevision((revision) => revision + 1)
    })
    syncPdfText()
    void renderAgain()
    return unread
  }

  /** The files with edits not saved yet, on screen or behind another tab. */
  function unsavedPaths(): Set<string> {
    return new Set([
      ...[...openEditors(), ...openFrames.current.values()]
        .filter((tab) => tab.unsaved())
        .map((tab) => tab.path()),
      ...layoutPanels(layoutRef.current).flatMap(({ tabs }) =>
        tabs.flatMap(({ content }) =>
          content.type === "note" && content.unsaved ? [content.note.path] : [],
        ),
      ),
    ])
  }

  /** Renders every open note anew, whatever it uses. */
  async function renderAgain() {
    try {
      await engine?.invalidate(["/"])
      for (const view of views.current.all())
        view.dispatch({ effects: recompileEffect.of(null) })
    } catch (cause) {
      console.warn(`The notes could not be rendered again: ${String(cause)}`)
    }
  }

  /** Reads what was missed, and then saves the edits that had to wait. */
  const catchingUp = useRef<{ again: boolean }>(undefined)
  async function catchUp() {
    if (catchingUp.current) {
      catchingUp.current.again = true
      return
    }
    window.clearTimeout(nextTryRef.current.timer)
    const run = { again: true }
    catchingUp.current = run
    let unread: ReadonlySet<string> = new Set()
    let failure: unknown
    while (run.again) {
      run.again = false
      failure = undefined
      try {
        unread = await readAgain()
      } catch (cause) {
        failure = cause
      }
    }
    catchingUp.current = undefined
    // Lost again, or closed: it is all read once more when the server is back.
    if (!connected.current) return
    if (failure !== undefined)
      setNotice(`The vault could not be read again: ${messageOf(failure)}`)
    // A file that can never be read is not asked for without end.
    const { tries } = nextTryRef.current
    if (failure !== undefined || (unread.size > 0 && tries < 5)) {
      const wait = Math.min(CATCH_UP_WAIT_MS * 2 ** tries, 30_000)
      const timer = window.setTimeout(() => void catchUpRef.current(), wait)
      nextTryRef.current = { tries: tries + 1, timer }
    } else nextTryRef.current = { tries: 0 }
    if (failure !== undefined) return
    missed.caughtUp(unread)
    for (const editor of openEditors())
      if (editor.unsaved()) void editor.flush()
    // A page tells of its own failures.
    for (const page of openFrames.current.values())
      if (page.unsaved()) page.flush().catch(() => {})
  }
  useEffect(() => {
    catchUpRef.current = catchUp
  })

  return { whileMoving }
}
