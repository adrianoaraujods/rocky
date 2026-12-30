import type { VaultRef } from "@rocky/client"
import {
  ContextMenuItem,
  ContextSubmenu,
} from "@rocky/ui/components/context-menu"
import {
  ClipboardCopyIcon,
  Columns2Icon,
  CopyPlusIcon,
  FolderInputIcon,
  SquarePlusIcon,
} from "lucide-react"
import { createContext, type ReactNode, useContext } from "react"

import { copyPath, systemPaths } from "./copy-path.ts"
import { canAddPanel, type LayoutState } from "./layout.ts"
import type { NewTab } from "./new-tab-click.ts"
import type { PluginPlatform } from "./plugins.ts"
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
  /** Copies the path of a file or folder, as seen from the vault's folder. */
  copyVaultPath: (path: string) => void
  /** Copies its path in the system; undefined where the app does not know it. */
  copySystemPath?: (path: string) => void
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
  vault,
  platform,
  setNotice,
}: {
  opensInTab: (path: string) => boolean
  openPath: (path: string, newTab: NewTab, own: Turn) => Promise<boolean>
  turn: (newTab: NewTab) => Turn
  focusAfter: (change: "open") => void
  layout: LayoutState
  /** One panel shows at a time, as on a phone. */
  narrow: boolean
  vault: VaultRef | undefined
  platform: PluginPlatform
  setNotice: Parameters<typeof copyPath>[2]
}): FileMenuActions {
  const systemPath = systemPaths(vault, platform)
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
    copyVaultPath: (path) => void copyPath(path, path, setNotice),
    copySystemPath:
      systemPath &&
      ((path) => void copyPath(path, systemPath(path), setNotice)),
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

/** Moves a file or folder to one the user picks. */
export function MoveToItem({
  folder,
  clone,
  onClick,
}: {
  /** What it moves is a folder. */
  folder: boolean
  /** The item is a clone's, which stays where its settings put it. */
  clone?: boolean
  onClick: () => void
}) {
  return (
    <ContextMenuItem
      icon={<FolderInputIcon aria-hidden />}
      unavailable={
        clone ? "Only the file itself can be moved, not its clone" : undefined
      }
      onClick={onClick}
    >
      {folder ? "Move folder to…" : "Move file to…"}
    </ContextMenuItem>
  )
}

/** Copies the path of the file or folder at `path`: from the vault or the system. */
export function CopyPathItem({ path }: { path: string }) {
  const actions = useContext(FileMenuContext)
  if (!actions) return null
  const { copyVaultPath, copySystemPath } = actions
  return (
    <ContextSubmenu icon={<ClipboardCopyIcon aria-hidden />} label="Copy path">
      <ContextMenuItem onClick={() => copyVaultPath(path)}>
        From vault folder
      </ContextMenuItem>
      {copySystemPath && (
        <ContextMenuItem onClick={() => copySystemPath(path)}>
          From system root
        </ContextMenuItem>
      )}
    </ContextSubmenu>
  )
}
