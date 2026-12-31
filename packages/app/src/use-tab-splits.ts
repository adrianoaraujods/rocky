import type { RefObject } from "react"

import {
  copyIdFor,
  hasRoomBeside,
  layoutPanels,
  type LayoutState,
  newTerminalTabId,
  SAMPLE_TAB_ID,
  type Tab,
  tabTitle,
  type ToolDefault,
} from "./layout.ts"
import { messageOf } from "./tab-state.tsx"
import type { Side } from "./tiling.ts"
import type { TabSaves } from "./use-tab-saves.ts"
import { tabIdAfter, type VaultMove } from "./vault-moves.ts"
import type { CarriedViews } from "./windows/carried-views.ts"

/** Opening what a tab has in one more tab, in a panel beside it. */
export type TabSplits = {
  /** Whether what the tab has can ever be in two tabs. */
  fits: (tab: Tab) => boolean
  /** Why it cannot be split now; undefined when it can. */
  not: (tab: Tab) => string | undefined
  run: (tab: Tab, side: Side) => void
}

/**
 * Splitting tabs, which leaves each where it is. Undefined where one panel shows
 * at a time.
 *
 * Called on every render of the app: the functions it gives see that render's
 * `layout`.
 */
export function useTabSplits({
  layout,
  layoutRef,
  tools,
  narrow,
  moving,
  saves: { layoutDispatch, settleTab },
  views,
  sharesFile,
  focusAfter,
  setNotice,
}: {
  layout: LayoutState
  layoutRef: RefObject<LayoutState>
  tools: readonly ToolDefault[]
  narrow: boolean
  moving: RefObject<VaultMove | undefined>
  saves: TabSaves
  views: CarriedViews
  /** Whether two tabs with the file of `tab` keep each other's edits. */
  sharesFile: (tab: Tab) => boolean
  focusAfter: (change: "open") => void
  setNotice: (notice: string) => void
}): TabSplits | undefined {
  if (narrow) return undefined

  async function split(asked: string, side: Side) {
    // What the tab has in its text goes to the new one through the file.
    const move = moving.current
    await settleTab(asked)
    const tabId = move ? tabIdAfter(move, asked) : asked
    const now = layoutRef.current
    const tab = layoutPanels(now)
      .flatMap(({ tabs }) => tabs)
      .find(({ id }) => id === tabId)
    if (!tab || !hasRoomBeside(now, tabId)) return
    // It starts as this one looks, with an undo history of its own.
    const { mode, anchor } = views.read(tabId)
    views.arrive(copyIdFor(now, tabId), { mode, anchor })
    await layoutDispatch(
      { type: "splitTab", tabId, side, terminalId: newTerminalTabId() },
      () => focusAfter("open"),
    )
  }

  return {
    fits: ({ id, content }) =>
      id !== SAMPLE_TAB_ID && !(content.type === "tool" && content.permanent),
    not: (tab) =>
      !sharesFile(tab)
        ? "This plugin shows a file in one tab at a time"
        : hasRoomBeside(layout, tab.id)
          ? undefined
          : "There is no room for another panel",
    run: (tab, side) =>
      void split(tab.id, side).catch((cause: unknown) =>
        setNotice(
          `${tabTitle(tab, tools)} could not be split: ${messageOf(cause)}`,
        ),
      ),
  }
}
