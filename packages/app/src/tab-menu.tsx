import { ContextMenuItem } from "@rocky/ui/components/context-menu"
import {
  ListPlusIcon,
  PinIcon,
  SquareSplitHorizontalIcon,
  SquareSplitVerticalIcon,
  XIcon,
} from "lucide-react"
import { createContext, type ReactNode, use } from "react"

import {
  ChangeIconItem,
  CopyPathItem,
  DeleteItem,
  ExportPdfItem,
  FileMenuContext,
  MoveToItem,
  RenameItem,
  RevealItem,
  useSystemItems,
} from "./file-menu.tsx"
import { SAMPLE_TAB_ID, type Tab } from "./layout.ts"
import type { TabFiles } from "./use-tab-files.ts"
import { whyNoProperties } from "./use-add-property.ts"
import { filePathOf } from "./use-open-path.ts"
import type { TabSplits } from "./use-tab-splits.ts"
import { MoveToWindowItems, TabMovesContext } from "./windows/use-tab-moves.tsx"

/** What the app does with a tab for its menu. */
export type TabActions = {
  splits?: TabSplits
  /** Absent without a vault, whose files they are. */
  files?: TabFiles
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
    takeFocus,
  }: {
    /** Has a temporary tab stay. */
    onKeep?: () => void
    /** Absent for a tab that cannot be closed. */
    onClose?: () => void
    /**
     * Called by an item that puts the focus elsewhere, so that the menu does not
     * give it back: with what gets it after a dialog.
     */
    takeFocus?: () => HTMLElement | undefined
  },
): ReactNode[][] {
  const { splits, files: actions } = use(TabActionsContext)
  const moves = use(TabMovesContext)
  const exportPdf = use(FileMenuContext)?.exportPdf
  // The sample is no file of the vault.
  const path = tab && tab.id !== SAMPLE_TAB_ID ? filePathOf(tab) : undefined
  const systemItems = useSystemItems(path, false)
  if (!tab) return []
  const split = splits?.fits(tab) ? splits : undefined
  const file = path === undefined ? undefined : actions && { path, ...actions }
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
      file && (
        <RenameItem
          key="rename"
          onClick={() => file.rename(file.path, takeFocus?.())}
        />
      ),
      file && (
        <MoveToItem
          key="move"
          folder={false}
          onClick={() => file.move(file.path, takeFocus?.())}
        />
      ),
      exportPdf?.noteIn(tab) !== undefined && (
        <ExportPdfItem key="pdf" tab={tab} />
      ),
    ],
    [
      file && (
        <ContextMenuItem
          key="property"
          icon={<ListPlusIcon aria-hidden />}
          unavailable={whyNoProperties(tab)}
          onClick={() => {
            takeFocus?.()
            file.addProperty(tab)
          }}
        >
          Add property
        </ContextMenuItem>
      ),
      file && (
        <ChangeIconItem
          key="icon"
          path={file.path}
          ask={(open) => open(takeFocus?.())}
        />
      ),
    ],
    [file && <CopyPathItem key="copy" path={file.path} />],
    [
      file && (
        <RevealItem
          key="reveal"
          onClick={() => {
            takeFocus?.()
            file.reveal(file.path)
          }}
        />
      ),
      ...(file ? systemItems : []),
    ],
    [
      file && (
        <DeleteItem
          key="delete"
          what="file"
          onClick={() => file.remove(file.path)}
        />
      ),
    ],
  ].map((section) => section.filter(Boolean))
}
