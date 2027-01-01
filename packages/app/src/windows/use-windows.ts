import type {
  Client,
  VaultRef,
  WindowPlace,
  WorkspaceSettings,
} from "@rocky/client"
import {
  type RefObject,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react"

import {
  fileWindow,
  renamedPath,
  type SavedWindow,
  windowLayout,
} from "../layout-persist.ts"
import { type LayoutState, layoutPanels, onlyNewTab } from "../layout.ts"
import type { RegisteredDocumentType } from "../plugins.ts"
import { messageOf } from "../tab-state.tsx"
import type { Theme } from "../theme.ts"
import { parentFolder } from "../tree-rows.ts"
import type { TabSaves } from "../use-tab-saves.ts"
import type { VaultMove } from "../vault-moves.ts"
import type { SidebarActions } from "../vault-sidebar.tsx"
import type { VaultWrites } from "../vault-writes.ts"
import {
  type AppWindows,
  type Joined,
  MAIN,
  type Moved,
  type SaveRequest,
  type SidebarAction,
  type TabElsewhere,
  type WindowMessage,
} from "./messages.ts"
import { type Peers, windowPeers } from "./peers.ts"
import type { TabAcross } from "./use-tab-across.ts"
import type { TabMoveAnswers } from "./use-tab-moves.tsx"
import type { WindowRecord, WindowRecords } from "./window-records.ts"

/** The other windows of the app; undefined where there can be none. */
export function usePeers(windows: AppWindows | undefined): Peers | undefined {
  const [peers] = useState(() => windows && windowPeers(windows.host))
  return peers
}

/** The sidebar actions that say nothing in the main window by themselves. */
const QUIET: ReadonlySet<SidebarAction> = new Set(["showMoved", "trashEntry"])

/** Those that show in no tool. */
const NO_TOOL: ReadonlySet<SidebarAction> = new Set([
  "showSettings",
  "showTrash",
  "switchVault",
  "showMoved",
  "renameEntry",
  "trashEntry",
])

/**
 * What the sidebar does for a window without one: the main window does it.
 * What is made goes in the folder of the file at `openPath`, open in this one.
 */
export function sidebarElsewhere(
  peers: Peers,
  openPath: RefObject<string | undefined>,
): SidebarActions {
  const folder = () => parentFolder(openPath.current ?? "")
  const ask = (action: SidebarAction, ...args: string[]) =>
    peers.tell({ type: "sidebar", action, args }, MAIN)
  return {
    newNote: () => ask("newNote", folder()),
    newFile: (key) => ask("newFile", key, folder()),
    newFolder: () => ask("newFolder", folder()),
    newFromTemplate: () => ask("newFromTemplate", folder()),
    showEntry: (path) => ask("showEntry", path),
    makeCopy: (path) => ask("makeCopy", path),
    moveEntry: (path) => ask("moveEntry", path),
    renameEntry: (path) => ask("renameEntry", path),
    trashEntry: async (path) => {
      ask("trashEntry", path)
      return true
    },
    showAlsoIn: (path) => ask("showAlsoIn", path),
    showFolderSettings: () => ask("showFolderSettings", folder()),
    reorderItems: () => ask("reorderItems", folder()),
    makeFolderNote: (path) => ask("makeFolderNote", path),
    // It hears of what this window writes.
    refreshTree: async () => {},
    showMoved: async () => ask("showMoved"),
    showSettings: () => ask("showSettings"),
    showTrash: () => ask("showTrash"),
    switchVault: () => ask("switchVault"),
  }
}

/**
 * The window's part in the app's windows (ADR-0046): it tells the others what
 * happens to the vault and the app, and does what they ask of it.
 *
 * Called on every render of the app: the functions it gives see that render's.
 */
export function useWindows({
  peers,
  joined,
  client,
  writes,
  records,
  vault,
  settings,
  theme,
  moving,
  saves,
  whileMoving,
  sidebarActions,
  setTheme,
  onSettings,
  onScriptCommands,
  typeOf,
  showTool,
  newTool,
  toggleHiddenFiles,
  saveForLeaving,
  onTabMove,
  onTabDrag,
  setNotice,
}: {
  peers: Peers | undefined
  joined: Joined | undefined
  client: Client | undefined
  writes: VaultWrites
  records: WindowRecords
  vault: VaultRef | undefined
  settings: WorkspaceSettings | undefined
  theme: Theme
  moving: RefObject<VaultMove | undefined>
  saves: TabSaves
  /** Has the tabs of this window follow the files that `run` moves. */
  whileMoving: <T>(path: string, run: () => Promise<T>) => Promise<T>
  sidebarActions: RefObject<SidebarActions | undefined>
  setTheme: (theme: Theme) => void
  /** The settings are these now, as the main window has them. */
  onSettings: (settings: WorkspaceSettings) => void
  /** Another window changed the commands of template scripts. */
  onScriptCommands: () => void
  /** What the plugins that are on open the file at `path` as. */
  typeOf: (path: string) => RegisteredDocumentType | undefined
  showTool: (toolId: string, then?: () => void) => void
  newTool: (toolId: string) => void
  toggleHiddenFiles: () => void
  /** Saves all that this window has; gives why for what it could not. */
  saveForLeaving: () => Promise<string[]>
  /** Answers another window about a tab that moves. */
  onTabMove: TabMoveAnswers
  /** Follows a tab that is dragged from another one. */
  onTabDrag: TabAcross["hear"]
  setNotice: (notice: string) => void
}) {
  const isMain = joined === undefined

  async function save(request: SaveRequest) {
    if (request.how === "pages") await saves.flushPages(request.paths)
    else if (request.how === "copy") await saves.flushToCopy(request.path)
    else await saves.flushFor(request.path)
  }
  async function saveEverywhere(request: SaveRequest) {
    await save(request)
    await peers?.askAll({ type: "save", ...request })
  }

  function runSidebar(action: SidebarAction, args: string[]) {
    const run = () => {
      const act = sidebarActions.current?.[action] as
        | ((...args: string[]) => unknown)
        | undefined
      // What a quiet one could not do is told in this window.
      void Promise.resolve(act?.(...args)).then(
        (done) => done === false && focus(),
      )
    }
    if (NO_TOOL.has(action)) run()
    else showTool("files", run)
  }

  async function open(record: WindowRecord) {
    if (!peers) return
    records.opened(record.name)
    await peers.host.open(record.name, record.window.place)
  }
  async function openNew(window: SavedWindow, takes?: TabElsewhere) {
    const record = records.add(window, takes)
    try {
      await open(record)
    } catch (cause) {
      records.remove(record.name)
      throw cause
    }
  }

  function focus() {
    peers?.host
      .focus()
      .catch((cause: unknown) =>
        console.warn(`The window did not come forward: ${String(cause)}`),
      )
  }

  /** What the window `name` shows, as it is by now. */
  const joinedNow = useEffectEvent((name: string): Joined | undefined => {
    const record = records.now().find((one) => one.name === name)
    if (!vault || !record) return undefined
    const { window, takes } = record
    return { vault, settings, theme, layout: windowLayout(window), takes }
  })

  const answer = useEffectEvent(
    (message: WindowMessage, from: string): unknown => {
      if (!peers) return undefined
      switch (message.type) {
        case "join":
          // It follows no files before it shows its tabs.
          return peers.joinTurn(from).then(() => {
            const joins = joinedNow(from)
            if (!joins) peers.joined(from)
            return joins
          })
        case "changed":
          return peers.changed(message.delta, async () => {
            while (moving.current) await moving.current.done
          })
        case "settings":
          return onSettings(message.settings)
        case "theme":
          return setTheme(message.theme)
        case "script-commands":
          return onScriptCommands()
        case "save":
          return save(message)
        case "turn":
          return peers.turn(message.id, from)
        case "turn-over":
          return peers.endTurn(message.id)
        case "moving": {
          const moved = peers.moved(message.id, from)
          return new Promise<void>((held, failed) => {
            whileMoving(message.path, async () => {
              held()
              const { renames, rewritten } = await moved
              const move = moving.current
              move?.renames.push(...renames)
              for (const [path, of] of rewritten) move?.rewritten.set(path, of)
            }).catch(failed)
          })
        }
        case "moved":
          records.renamed(message.renames)
          return peers.endMove(message.id, message)
        case "leave":
          return saveForLeaving()
        case "layout":
          records.update(from, message.text, message.place)
          return peers.joined(from)
        case "open":
          return openNew(message.window, message.takes)
        case "give-tab":
        case "tab-taken":
        case "tab-kept":
        case "take-tab":
          return onTabMove(message, from)
        case "tab-over":
        case "tab-out":
        case "tab-drop":
        case "tab-drag":
          return onTabDrag(message, from)
        case "sidebar":
          if (!QUIET.has(message.action)) focus()
          return runSidebar(message.action, message.args)
        case "tool":
          focus()
          return message.extra
            ? newTool(message.toolId)
            : showTool(message.toolId)
        case "toggle-hidden-files":
          return toggleHiddenFiles()
      }
    },
  )
  useEffect(
    () =>
      peers?.host.listen((message, from) =>
        answer(message as WindowMessage, from),
      ),
    [peers],
  )
  useEffect(() => peers?.share(writes), [peers, writes])
  // One closed by the user is not to come back.
  const { remove } = records
  useEffect(
    () => (isMain ? peers?.host.watchClosed(remove) : undefined),
    [isMain, peers, remove],
  )
  useEffect(() => {
    if (isMain && settings) peers?.tell({ type: "settings", settings })
  }, [isMain, peers, settings])

  // The windows of the vault that was just opened.
  const openWaiting = useEffectEvent(() => {
    for (const record of records.now()) {
      if (!record.waiting) continue
      // One that does not open is still the vault's, for the next time.
      open(record).catch((cause: unknown) =>
        setNotice(`A window could not be opened again: ${messageOf(cause)}`),
      )
    }
  })
  useEffect(() => {
    if (isMain && client && vault) openWaiting()
  }, [isMain, client, vault])

  return {
    /** Opens a window: the main one does, for whichever asks. */
    openWindow: async (message: WindowMessage & { type: "open" }) => {
      if (isMain) await openNew(message.window, message.takes)
      else await peers?.ask(message, MAIN)
    },
    /** Opens the file at `path` in a window of its own. */
    openInWindow:
      peers &&
      vault &&
      ((path: string) => {
        const opening = async () => {
          // It is where a move under way takes it.
          let at = path
          for (let move = moving.current; move; move = moving.current) {
            await move.done
            at = renamedPath(at, move.renames)
          }
          await saves.flushToCopy(at)
          const type = typeOf(at)
          const as = type && { pluginId: type.pluginId, documentType: type.id }
          const window = fileWindow(at, as)
          if (isMain) await openNew(window)
          else await peers.ask({ type: "open", window }, MAIN)
        }
        opening().catch((cause: unknown) =>
          setNotice(
            `${path} could not be opened in a new window: ${messageOf(cause)}`,
          ),
        )
      }),
    /** Those of `saves` that a file needs before it changes, in every window. */
    everywhere: {
      flushFor: (path: string) => saveEverywhere({ how: "move", path }),
      flushToCopy: (path: string) => saveEverywhere({ how: "copy", path }),
      flushPages: (paths?: readonly string[]) =>
        saveEverywhere({ how: "pages", paths }),
    },
    /** `whileMoving` for the tabs of every window. */
    whileAllMove: <T>(path: string, run: () => Promise<T>): Promise<T> =>
      peers
        ? peers.whileAllMove(path, (report: (moved: Moved) => void) =>
            whileMoving(path, async () => {
              const move = moving.current
              try {
                return await run()
              } finally {
                if (move) {
                  records.renamed(move.renames)
                  report({
                    renames: move.renames,
                    rewritten: [...move.rewritten],
                  })
                }
              }
            }),
          )
        : whileMoving(path, run),
    /** Closes the windows of the vault that closes, which have saved. */
    async closeOthers() {
      const windows = records.now()
      if (peers)
        await Promise.all(
          windows.map(({ name }) => peers.host.closeWindow(name)),
        )
      records.restored([])
    },
  }
}

/**
 * Has the main window keep the layout of this one, beside it, as it changes.
 * `send` gives it now. `text` is undefined until the layout is restored.
 */
export function useLayoutElsewhere(peers: Peers | undefined, isMain: boolean) {
  const place = useRef<WindowPlace>(undefined)
  const layout = useRef<string>(undefined)
  const tell = useCallback(() => {
    if (layout.current === undefined) return
    const { current: text } = layout
    peers?.tell({ type: "layout", text, place: place.current }, MAIN)
  }, [peers])
  useEffect(
    () =>
      isMain
        ? undefined
        : peers?.host.watchPlace((next) => {
            place.current = next
            tell()
          }),
    [isMain, peers, tell],
  )
  return useCallback(
    (text: string) => {
      layout.current = text
      tell()
    },
    [tell],
  )
}

/**
 * Calls `onEmpty` as the last tab of a window beside the main one goes, which
 * leaves the lone New tab there always is. One the user opened stays.
 */
export function useLastTab(
  state: LayoutState,
  /** Whether the layout is the window's own by now. */
  ready: () => boolean,
  onEmpty: (() => void) | undefined,
) {
  const before = useRef<ReadonlySet<string>>(undefined)
  const empty = useEffectEvent(() => onEmpty?.())
  const isReady = useEffectEvent(ready)
  useEffect(() => {
    if (!isReady()) return
    const tabs = layoutPanels(state).flatMap((panel) => panel.tabs)
    const { current: last } = before
    before.current = new Set(tabs.map(({ id }) => id))
    if (last && onlyNewTab(state.main.panels) && !last.has(tabs[0].id)) empty()
  }, [state])
}
