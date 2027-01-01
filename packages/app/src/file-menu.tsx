import type { VaultRef } from "@rocky/client"
import {
  ContextMenuItem,
  ContextSubmenu,
} from "@rocky/ui/components/context-menu"
import {
  AppWindowIcon,
  AppWindowMacIcon,
  ClipboardCopyIcon,
  Columns2Icon,
  CopyPlusIcon,
  FolderInputIcon,
  ListTreeIcon,
  PencilIcon,
  FileDownIcon,
  FolderSearchIcon,
  FolderSymlinkIcon,
  SmilePlusIcon,
  SquarePlusIcon,
  Trash2Icon,
  UnlinkIcon,
} from "lucide-react"
import { createContext, type ReactNode, useContext } from "react"

import type { IconActions } from "./change-icon.tsx"
import { copyPath, systemPaths } from "./copy-path.ts"
import { canAddPanel, type LayoutState, type Tab } from "./layout.ts"
import type { PdfExports } from "./export-pdf.ts"
import type { NewTab } from "./new-tab-click.ts"
import type { PluginPlatform } from "./plugins.ts"
import type { SystemApps } from "./system-apps.ts"
import { messageOf } from "./tab-state.tsx"
import type { Turn } from "./use-opening.ts"

/** What the app does with a file for any menu that has the file's items. */
export type FileMenuActions = SystemApps &
  IconActions & {
    /** Whether the file at `path` can show in a tab. */
    opensInTab: (path: string) => boolean
    /** Opens it in a tab that stays, which gets the focus. */
    openInTab: (path: string, where: Exclude<NewTab, false>) => void
    /** Whether there is one more panel's room; undefined where one shows at a time. */
    panelRoom?: boolean
    /** Opens it in a new window; undefined where there is one window only. */
    openInWindow?: (path: string) => void
    /** Copies the path of a file or folder, as seen from the vault's folder. */
    copyVaultPath: (path: string) => void
    /** Copies its path in the system; undefined where the app does not know it. */
    copySystemPath?: (path: string) => void
    /** Saves the Typst note in a tab as a PDF; undefined where the app cannot. */
    exportPdf?: PdfExports
  }

export const FileMenuContext = createContext<FileMenuActions | undefined>(
  undefined,
)

/** The commands that do one of these actions to the open file. */
const OPEN_FILE_COMMANDS = {
  "open-in-new-window": "openInWindow",
  "copy-vault-path": "copyVaultPath",
  "copy-system-path": "copySystemPath",
  "open-in-app": "openInApp",
  "show-in-explorer": "showInExplorer",
  "change-icon": "changeIcon",
} as const satisfies Record<string, keyof FileMenuActions>

export function isOpenFileCommand(
  runs: string,
): runs is keyof typeof OPEN_FILE_COMMANDS {
  return Object.hasOwn(OPEN_FILE_COMMANDS, runs)
}

/** What the command `runs` does to a file; undefined where the app cannot. */
export function openFileAction(
  actions: FileMenuActions,
  runs: keyof typeof OPEN_FILE_COMMANDS,
): ((path: string) => void) | undefined {
  return actions[OPEN_FILE_COMMANDS[runs]]
}

/** Whether the command `runs` can be done to the file at `path`. */
export function openFileActionFits(
  { hasIcon, opensInTab }: FileMenuActions,
  runs: keyof typeof OPEN_FILE_COMMANDS,
  path: string,
): boolean {
  if (runs === "change-icon") return hasIcon(path)
  return runs !== "open-in-new-window" || opensInTab(path)
}

export function fileMenuActions({
  opensInTab,
  openPath,
  turn,
  focusAfter,
  layout,
  narrow,
  vault,
  platform,
  apps,
  icons: { hasIcon, changeIcon },
  exportPdf,
  openInWindow,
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
  apps: SystemApps
  icons: IconActions
  exportPdf: FileMenuActions["exportPdf"]
  openInWindow: FileMenuActions["openInWindow"]
  setNotice: Parameters<typeof copyPath>[2]
}): FileMenuActions {
  const systemPath = systemPaths(vault, platform)
  return {
    ...apps,
    hasIcon,
    changeIcon,
    exportPdf,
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
    openInWindow,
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
  const { openInTab, panelRoom, openInWindow } = actions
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
    openInWindow && (
      <ContextMenuItem
        key="window"
        icon={<AppWindowMacIcon aria-hidden />}
        onClick={() => openInWindow(path)}
      >
        Open in new window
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

/** Gives a file or folder another name, which the user types. */
export function RenameItem({
  shortcut,
  onClick,
}: {
  shortcut?: string
  onClick: () => void
}) {
  return (
    <ContextMenuItem
      icon={<PencilIcon aria-hidden />}
      shortcut={shortcut}
      onClick={onClick}
    >
      Rename…
    </ContextMenuItem>
  )
}

/** Sends a file or folder to the trash, or takes a clone away. */
export function DeleteItem({
  what,
  shortcut,
  onClick,
}: {
  what: "file" | "folder" | "clone"
  shortcut?: string
  onClick: () => void
}) {
  const clone = what === "clone"
  return (
    <ContextMenuItem
      icon={clone ? <UnlinkIcon aria-hidden /> : <Trash2Icon aria-hidden />}
      shortcut={shortcut}
      // What a clone shows stays where it is.
      destructive={!clone}
      onClick={onClick}
    >
      {clone ? "Remove clone" : `Delete ${what}`}
    </ContextMenuItem>
  )
}

/** Goes to a file in the file tree, for menus that are elsewhere. */
export function RevealItem({ onClick }: { onClick: () => void }) {
  return (
    <ContextMenuItem icon={<ListTreeIcon aria-hidden />} onClick={onClick}>
      Reveal file in Files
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

/** Shows a file or folder in another folder too, which the user picks. */
export function ShowAlsoInItem({ onClick }: { onClick: () => void }) {
  return (
    <ContextMenuItem icon={<FolderSymlinkIcon aria-hidden />} onClick={onClick}>
      Show also in…
    </ContextMenuItem>
  )
}

/** Asks for another icon for the file at `path`: for files, not folders. */
export function ChangeIconItem({
  path,
  ask = (open) => open(),
}: {
  path: string
  /** Runs what opens the dialog, with what has the focus after it. */
  ask?: (open: (opener?: HTMLElement) => void) => void
}) {
  const actions = useContext(FileMenuContext)
  if (!actions) return null
  const { hasIcon, changeIcon } = actions
  return (
    <ContextMenuItem
      icon={<SmilePlusIcon aria-hidden />}
      unavailable={
        hasIcon(path)
          ? undefined
          : "The icon of this type of file can't be changed"
      }
      onClick={() => ask((opener) => changeIcon(path, opener))}
    >
      Change icon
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

/**
 * The items that hand what is at `path` to the system's programs, one section
 * of a menu: none in a shell that cannot, and no app to open a folder in.
 */
export function useSystemItems(
  path: string | undefined,
  folder: boolean,
): ReactNode[] {
  const actions = useContext(FileMenuContext)
  if (!actions || path === undefined) return []
  const { openInApp, showInExplorer } = actions
  return [
    openInApp && !folder && (
      <ContextMenuItem
        key="app"
        icon={<AppWindowIcon aria-hidden />}
        onClick={() => openInApp(path)}
      >
        Open in default app
      </ContextMenuItem>
    ),
    showInExplorer && (
      <ContextMenuItem
        key="explorer"
        icon={<FolderSearchIcon aria-hidden />}
        onClick={() => showInExplorer(path)}
      >
        Show in system explorer
      </ContextMenuItem>
    ),
  ]
}

/** Saves the note in `tab` as a PDF: only where it can be. */
export function ExportPdfItem({ tab }: { tab: Tab }) {
  const exportPdf = useContext(FileMenuContext)?.exportPdf
  if (exportPdf?.noteIn(tab) === undefined) return null
  return (
    <ContextMenuItem
      icon={<FileDownIcon aria-hidden />}
      onClick={() => exportPdf.run(tab)}
    >
      Export to PDF…
    </ContextMenuItem>
  )
}
