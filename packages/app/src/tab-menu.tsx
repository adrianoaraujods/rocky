import { ContextMenuItem } from "@rocky/ui/components/context-menu"
import {
  PinIcon,
  SquareSplitHorizontalIcon,
  SquareSplitVerticalIcon,
  XIcon,
} from "lucide-react"
import { createContext, type ReactNode, use } from "react"

import { ExportPdfItem, FileMenuContext } from "./file-menu.tsx"
import type { Tab } from "./layout.ts"
import type { TabSplits } from "./use-tab-splits.ts"
import { MoveToWindowItems, TabMovesContext } from "./windows/use-tab-moves.tsx"

/** What the app does with a tab for its menu. */
export type TabActions = {
  splits?: TabSplits
}

export const TabActionsContext = createContext<TabActions>({})

/**
 * The sections of the menu of `tab`, each with only the items that fit it: one
 * of none leaves no line, and a tab with none at all has no menu.
 */
export function useTabSections(
  tab: Tab | undefined,
  {
    onKeep,
    onClose,
  }: {
    /** Has a temporary tab stay. */
    onKeep?: () => void
    /** Absent for a tab that cannot be closed. */
    onClose?: () => void
  },
): ReactNode[][] {
  const { splits } = use(TabActionsContext)
  const moves = use(TabMovesContext)
  const exportPdf = use(FileMenuContext)?.exportPdf
  if (!tab) return []
  const split = splits?.fits(tab) ? splits : undefined
  return [
    [
      onKeep && (
        <ContextMenuItem
          key="keep"
          icon={<PinIcon aria-hidden />}
          onClick={onKeep}
        >
          Keep open
        </ContextMenuItem>
      ),
      onClose && (
        <ContextMenuItem
          key="close"
          icon={<XIcon aria-hidden />}
          shortcut="Delete"
          onClick={onClose}
        >
          Close
        </ContextMenuItem>
      ),
    ],
    [
      moves && <MoveToWindowItems key="window" tab={tab} />,
      split && (
        <ContextMenuItem
          key="right"
          icon={<SquareSplitHorizontalIcon aria-hidden />}
          unavailable={split.not(tab)}
          onClick={() => split.run(tab, "right")}
        >
          Split right
        </ContextMenuItem>
      ),
      split && (
        <ContextMenuItem
          key="down"
          icon={<SquareSplitVerticalIcon aria-hidden />}
          unavailable={split.not(tab)}
          onClick={() => split.run(tab, "bottom")}
        >
          Split down
        </ContextMenuItem>
      ),
    ],
    [
      exportPdf?.noteIn(tab) !== undefined && (
        <ExportPdfItem key="pdf" tab={tab} />
      ),
    ],
  ].map((section) => section.filter(Boolean))
}
