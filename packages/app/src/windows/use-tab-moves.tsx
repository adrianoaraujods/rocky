import type { WindowPlace } from "@rocky/client"
import { ContextMenuItem } from "@rocky/ui/components/context-menu"
import { AppWindowMacIcon, PanelTopIcon } from "lucide-react"
import { createContext, type RefObject, use, useEffect, useRef } from "react"

import {
  layoutPanels,
  type LayoutAction,
  type LayoutState,
  type NewTabContent,
  newTerminalTabId,
  renamedTabId,
  SAMPLE_TAB_ID,
  type Tab,
  type TabPlace,
  tabTitle,
  type ToolContent,
  type ToolDefault,
} from "../layout.ts"
import { emptyWindow } from "../layout-persist.ts"
import type { PdfPlaces } from "../pdf-places.ts"
import { messageOf } from "../tab-state.tsx"
import type { MovedTerminal } from "../terminal-controller.ts"
import type { useOpening } from "../use-opening.ts"
import type { TabSaves } from "../use-tab-saves.ts"
import type { Terminals } from "../use-terminals.tsx"
import { tabIdAfter, type VaultMove } from "../vault-moves.ts"
import type { CarriedView, CarriedViews } from "./carried-views.ts"
import {
  type Joined,
  MAIN,
  type TabElsewhere,
  type WindowMessage,
} from "./messages.ts"
import type { Peers } from "./peers.ts"

/** What a window gives of a tab that goes to another one. */
export type GivenTab = {
  content: Exclude<Tab["content"], ToolContent | NewTabContent>
  view: CarriedView
  terminal?: MovedTerminal
}

/** The ways out of this window for a tab, for its menu and the commands. */
export type TabMoves = {
  /** Why it cannot go to a window of its own; undefined when it can. */
  notToNew: (tab: Tab) => string | undefined
  toNew: (tab: Tab) => void
  /** The same for the main window, absent in that one. */
  toMain?: {
    not: (tab: Tab) => string | undefined
    run: (tab: Tab) => void
  }
}

/** Answers a message of the window `from` about a tab that moves. */
export type TabMoveAnswers = (
  message: WindowMessage & {
    type: "give-tab" | "tab-taken" | "tab-kept" | "take-tab"
  },
  from: string,
) => unknown

export const TabMovesContext = createContext<TabMoves | undefined>(undefined)

/** The items that move `tab` to another window: none where there is one only. */
export function MoveToWindowItems({ tab }: { tab: Tab }) {
  const moves = use(TabMovesContext)
  if (!moves) return null
  const { notToNew, toNew, toMain } = moves
  return (
    <>
      <ContextMenuItem
        icon={<AppWindowMacIcon aria-hidden />}
        unavailable={notToNew(tab)}
        onClick={() => toNew(tab)}
      >
        Move to new window
      </ContextMenuItem>
      {toMain && (
        <ContextMenuItem
          icon={<PanelTopIcon aria-hidden />}
          unavailable={toMain.not(tab)}
          onClick={() => toMain.run(tab)}
        >
          Move to main window
        </ContextMenuItem>
      )}
    </>
  )
}

/** Why `tab` stays in the window it is in; undefined for one that need not. */
export function whyItStays({ id, content }: Tab): string | undefined {
  if (content.type === "tool") return "Tools stay in the main window"
  if (content.type === "new-tab" || id === SAMPLE_TAB_ID)
    return "There is nothing in this tab to move"
  return undefined
}

/** `tab` without its text, which another window reads itself. */
export function withoutText<T extends Pick<Tab, "content">>(tab: T): T {
  if (tab.content.type !== "note") return tab
  const { path, name } = tab.content.note
  const content = { type: "note", note: { path, name, text: "" } } as const
  return { ...tab, content }
}

/**
 * Moving tabs between windows (ADR-0046). The window a tab goes to asks the one
 * it is in for it, opens it, and only then has the other close its own: so it is
 * always in one of them, and stays where it was when anything fails on the way.
 *
 * Called on every render of the app: the functions it gives see that render's.
 */
export function useTabMoves({
  peers,
  joined,
  layoutRef,
  tools,
  moving,
  saves,
  terminals,
  pdfPlaces,
  views,
  openMoved,
  openWindow,
  focusAfter,
  setNotice,
}: {
  peers: Peers | undefined
  joined: Joined | undefined
  layoutRef: RefObject<LayoutState>
  tools: readonly ToolDefault[]
  moving: RefObject<VaultMove | undefined>
  saves: TabSaves
  terminals: Terminals
  pdfPlaces: PdfPlaces
  views: CarriedViews
  openMoved: ReturnType<typeof useOpening>["openMoved"]
  /** Opens a window; only the main one can. */
  openWindow: (message: WindowMessage & { type: "open" }) => Promise<void>
  focusAfter: (change: "open") => void
  setNotice: (notice: string) => void
}) {
  const { layoutDispatch, settleTab } = saves
  const host = peers?.host
  // The tabs on their way out, by the id each was asked for with: where to, and
  // the id it has by now.
  const given = useRef(new Map<string, { to: string; tabId: string }>())

  const tabsNow = () =>
    layoutPanels(layoutRef.current).flatMap(({ tabs }) => tabs)
  const tabNow = (tabId: string) => tabsNow().find(({ id }) => id === tabId)

  function tell(tab: Tab | undefined, cause: unknown) {
    const title = tab ? tabTitle(tab, tools) : "The tab"
    setNotice(`${title} could not be moved: ${messageOf(cause)}`)
  }

  /** Has the terminal of a tab that stays go on here. */
  async function keep(asked: string) {
    const kept = given.current.get(asked)
    if (!kept) return
    given.current.delete(asked)
    await terminals.takeBack(kept.tabId)
  }
  const keepRef = useRef(keep)
  useEffect(() => {
    keepRef.current = keep
  })
  useEffect(
    () =>
      host?.watchClosed((name) => {
        for (const [asked, { to }] of given.current)
          if (to === name)
            keepRef
              .current(asked)
              .catch((cause: unknown) => setNotice(messageOf(cause)))
      }),
    [host, setNotice],
  )

  /** Saves the tab `asked` and gives it to the window `to`. */
  async function give(asked: string, to: string): Promise<GivenTab> {
    if (given.current.has(asked))
      throw new Error("it is on its way to another window")
    let tab = tabNow(asked)
    const own = { to, tabId: asked }
    given.current.set(asked, own)
    try {
      const move = moving.current
      if (move) {
        await move.done
        own.tabId = tabIdAfter(move, own.tabId)
      }
      await settleTab(own.tabId)
      tab = tabNow(own.tabId) ?? tab
      const now = tabNow(own.tabId)
      if (!now) throw new Error("it is closed")
      const { content } = now
      if (content.type === "tool" || content.type === "new-tab")
        throw new Error("only the window it is in can have it")
      const terminal =
        now.content.type === "terminal"
          ? await terminals.handOver(own.tabId)
          : undefined
      const pdf =
        content.type === "plugin-file"
          ? pdfPlaces.keptAt(content.file.path)
          : undefined
      return {
        ...withoutText({ content }),
        view: { ...views.read(own.tabId), ...(pdf && { pdf }) },
        terminal,
      }
    } catch (cause) {
      await keep(asked)
      tell(tab, cause)
      throw cause
    }
  }

  /** The window has the tab `asked` now: false when it has to stay here too. */
  async function taken(asked: string): Promise<boolean> {
    const own = given.current.get(asked)
    if (!own) return true
    const gone = await layoutDispatch({ type: "closeTab", tabId: own.tabId })
    given.current.delete(asked)
    return gone
  }

  const focusMoved = () => focusAfter("open")
  const placed = async (action: LayoutAction) => {
    if (!(await layoutDispatch(action, focusMoved)))
      throw new Error("what is in its place could not be saved")
  }

  /** Opens what another window gave at `at`. Gives the ids it can have. */
  async function openGiven(
    { content, view, terminal }: GivenTab,
    at: TabPlace,
  ): Promise<{ tabId?: string; isNew: boolean }> {
    const before = new Set(tabsNow().map(({ id }) => id))
    if (content.type === "terminal") {
      const tabId = newTerminalTabId()
      if (terminal) terminals.expect(tabId, terminal)
      await placed({ type: "openTerminal", tabId, cwd: content.cwd, at })
      try {
        if (terminal) await terminals.arrived(tabId)
      } catch (cause) {
        await layoutDispatch({ type: "closeTab", tabId })
        throw cause
      }
      return { tabId, isNew: true }
    }
    if (content.type === "web-page") {
      await placed({ type: "openWebPage", url: content.url, at })
      return { isNew: true }
    }
    const tabId = await openMoved(content, at, (id) => {
      if (!before.has(id)) {
        views.arrive(id, view)
        if (view.pdf && content.type === "plugin-file")
          pdfPlaces.keep(content.file.path, view.pdf)
      }
      focusMoved()
    })
    if (tabId === undefined)
      throw new Error("what is in its place could not be saved")
    return { tabId, isNew: !before.has(tabId) }
  }

  /**
   * Moves the tab `asked` of the window `from` to `at` in this one. False when
   * it stays there, which that window tells of.
   */
  async function take(
    from: string,
    asked: string,
    at: TabPlace,
  ): Promise<boolean> {
    if (!peers) return false
    let answer: GivenTab | undefined
    try {
      answer = (await peers.ask({ type: "give-tab", tabId: asked }, from)) as
        | GivenTab
        | undefined
    } catch {
      return false
    }
    if (!answer) return false
    let opened: Awaited<ReturnType<typeof openGiven>>
    try {
      opened = await openGiven(answer, at)
    } catch (cause) {
      const reason = messageOf(cause)
      peers.tell({ type: "tab-kept", tabId: asked, reason }, from)
      return false
    }
    // No answer: that window closed, and the tab with it.
    const gone = await peers.ask({ type: "tab-taken", tabId: asked }, from)
    if (gone === false) {
      if (opened.isNew && opened.tabId !== undefined)
        await layoutDispatch({ type: "closeTab", tabId: opened.tabId })
      return false
    }
    peers.host
      .focus()
      .catch((cause: unknown) =>
        console.warn(`The window did not come forward: ${String(cause)}`),
      )
    return true
  }

  /** The place after the tab that shows in the main zone. */
  function besideShown(): TabPlace {
    const { main, focusedPanelId } = layoutRef.current
    const panel =
      main.panels.find(({ id }) => id === focusedPanelId) ?? main.panels[0]
    const shown = panel.tabs.findIndex(({ id }) => id === panel.activeTabId)
    return { panelId: panel.id, index: shown + 1 }
  }

  async function sendToNew(tabId: string, place?: WindowPlace) {
    if (!host) return
    const tab = tabNow(tabId)
    try {
      // First, so that no window opens for a tab that cannot go.
      await settleTab(tabId)
      const takes = { from: host.name, tabId }
      await openWindow({ type: "open", window: emptyWindow(place), takes })
    } catch (cause) {
      tell(tab, cause)
    }
  }

  async function sendToMain(tabId: string) {
    await peers?.ask({ type: "take-tab", tabId }, MAIN)
  }

  const isAlone = () => joined !== undefined && tabsNow().length === 1
  const notToNew = (tab: Tab) =>
    whyItStays(tab) ??
    (isAlone() ? "This tab is the only one in its window" : undefined)

  return {
    /** The items and commands; undefined where there is one window only. */
    moves: peers && {
      notToNew,
      toNew: (tab: Tab) => void sendToNew(tab.id),
      toMain: joined && {
        not: whyItStays,
        run: (tab: Tab) =>
          void sendToMain(tab.id).catch((cause: unknown) => tell(tab, cause)),
      },
    },
    take,
    /** Moves a tab to a window of its own, at `place`. */
    sendToNew,
    /** Has a window that has just opened take the tab it is there for. */
    takeFirst: ({ from, tabId }: TabElsewhere): Promise<boolean> =>
      take(from, tabId, "next").catch(() => false),
    answer: ((message, from) => {
      const { tabId } = message
      switch (message.type) {
        case "give-tab":
          return give(tabId, from)
        case "tab-taken":
          return taken(tabId)
        case "tab-kept":
          tell(tabNow(given.current.get(tabId)?.tabId ?? tabId), message.reason)
          return keep(tabId)
        case "take-tab":
          return take(from, tabId, besideShown())
      }
    }) satisfies TabMoveAnswers,
    /** Files moved from `from` to `to`, and the tabs with them. */
    renamed(from: string, to: string) {
      for (const own of given.current.values())
        own.tabId = renamedTabId(own.tabId, from, to)
    },
  }
}
