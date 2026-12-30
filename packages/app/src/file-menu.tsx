import { ContextMenuItem } from "@rocky/ui/components/context-menu"
import { Columns2Icon, CopyPlusIcon, SquarePlusIcon } from "lucide-react"
import { createContext, type ReactNode, useContext } from "react"

import { canAddPanel, type LayoutState } from "./layout.ts"
import type { NewTab } from "./new-tab-click.ts"
import { messageOf } from "./tab-state.tsx"
import type { Turn } from "./use-opening.ts"

/** What the app does with a file for any menu that has the file's items. */
export type FileMenuActions = {
  /** Whether the file at `path` can show in a tab. */
  opensInTab: (path: string) => boolean
  /** Opens it in a tab that stays, which gets the focus. */
  openInTab: (path: string, where: Exclude<NewTab, false>) => void
  /** Whether there is one more panel's room; undefined where one shows at a time. */
  panelRoom?: boolean
}

export const FileMenuContext = createContext<FileMenuActions | undefined>(
  undefined,
)

export function fileMenuActions({
  opensInTab,
  openPath,
  turn,
  focusAfter,
  layout,
  narrow,
  setNotice,
}: {
  opensInTab: (path: string) => boolean
  openPath: (path: string, newTab: NewTab, own: Turn) => Promise<boolean>
  turn: (newTab: NewTab) => Turn
  focusAfter: (change: "open") => void
  layout: LayoutState
  /** One panel shows at a time, as on a phone. */
  narrow: boolean
  setNotice: (notice: string) => void
}): FileMenuActions {
  return {
    opensInTab,
    openInTab(path, where) {
      const own = turn(where)
      const shown = () => {
        own.shown()
        focusAfter("open")
      }
      openPath(path, where, { ...own, shown }).catch((cause: unknown) =>
        setNotice(`${path} could not be opened: ${messageOf(cause)}`),
      )
    },
    panelRoom: narrow ? undefined : canAddPanel(layout),
  }
}

/**
 * The items that open the file at `path`: none without one, or when no tab can
 * show it. They are one section of a menu (see `ContextMenuSections`), the same
 * in every menu that has them.
 */
export function useOpenItems(path: string | undefined): ReactNode[] {
  const actions = useContext(FileMenuContext)
  if (!actions || path === undefined || !actions.opensInTab(path)) return []
  const { openInTab, panelRoom } = actions
  return [
    <ContextMenuItem
      key="new-tab"
      icon={<SquarePlusIcon aria-hidden />}
      onClick={() => openInTab(path, true)}
    >
      Open in new tab
    </ContextMenuItem>,
    panelRoom !== undefined && (
      <ContextMenuItem
        key="beside"
        icon={<Columns2Icon aria-hidden />}
        unavailable={
          panelRoom ? undefined : "There is no room for another panel"
        }
        onClick={() => openInTab(path, "beside")}
      >
        Open to the right
      </ContextMenuItem>
    ),
  ]
}

/** Copies the file next to it: for files only, so a folder's menu has none. */
export function MakeCopyItem({ onClick }: { onClick: () => void }) {
  return (
    <ContextMenuItem icon={<CopyPlusIcon aria-hidden />} onClick={onClick}>
      Make a copy
    </ContextMenuItem>
  )
}
