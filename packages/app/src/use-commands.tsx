import type {
  Client,
  SelectedFilesHost,
  VaultRef,
  WorkspaceSettings,
} from "@rocky/client"
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react"

import { isZoomCommand, type useAppZoom } from "./app-zoom.tsx"
import { CommandDialog, type CommandDialogEntry } from "./command-dialog.tsx"
import {
  type FileMenuActions,
  isOpenFileCommand,
  openFileAction,
  openFileActionFits,
} from "./file-menu.tsx"
import type { useHiddenFiles } from "./hidden-files.ts"
import {
  hasViewModes,
  isClosable,
  isDrawingTab,
  type LayoutAction,
  layoutPanels,
  type LayoutState,
  newTerminalTabId,
  type OpenedPluginFile,
  type Panel,
  type SidebarEdge,
  type Tab,
  type ToolId,
} from "./layout.ts"
import type { FrameSaves } from "./plugin-frame.tsx"
import {
  documentTypeAt,
  FRAME_VIEW,
  pluginEnabled,
  type PluginManifest,
} from "./plugins.ts"
import { FIELD_COMMANDS, sidebarCommandEdges } from "./registry.ts"
import { isSelectedTypst } from "./selected-typst-tab.tsx"
import type { useFocusAfter } from "./tab-strip.tsx"
import type { Theme } from "./theme.ts"
import type { Trail } from "./trail.ts"
import type { ModeToggles } from "./use-mode-toggle.ts"
import type { useOpening } from "./use-opening.ts"
import type { PhoneLayout } from "./use-phone-layout.ts"
import type { usePluginRegistry } from "./use-plugin-registry.ts"
import { ignoresKey, useShortcuts } from "./use-shortcuts.ts"
import type { useTabSaves } from "./use-tab-saves.ts"
import type { SidebarActions } from "./vault-sidebar.tsx"
import type { TabFiles } from "./use-tab-files.ts"
import type { TabSplits } from "./use-tab-splits.ts"
import { whyNoProperties } from "./use-add-property.ts"
import { filePathOf } from "./use-open-path.ts"
import type { TabMoves } from "./windows/use-tab-moves.tsx"
import {
  isWritingCommand,
  itemOf,
  type WritingCommand,
} from "./writing/items.ts"

const showToolPrefix = "show-tool:"
const newToolPrefix = "new-tool-instance:"

/** How a command shows in the palette. */
type CommandState = { disabled?: boolean; title?: string; hidden?: boolean }

/** What the commands read of the app, and what they do in it. */
type CommandsHost = Pick<
  ReturnType<typeof useOpening>,
  "openPluginFile" | "openSource" | "go"
> &
  Pick<ReturnType<typeof useTabSaves>, "layoutDispatch"> & {
    client: Client | undefined
    registry: ReturnType<typeof usePluginRegistry>["registry"]
    plugins: readonly PluginManifest[]
    settings: WorkspaceSettings | undefined
    layoutState: LayoutState
    trail: Trail
    openVaultRef: VaultRef | undefined
    openFilePath: string | undefined
    focusedPanel: Panel | undefined
    focusedTab: Tab | undefined
    focusedMarkdown: boolean
    /** The note that "Open note as source" shows raw. */
    sourceTarget: OpenedPluginFile | undefined
    narrow: boolean
    phone: PhoneLayout
    windowBody: RefObject<HTMLElement | null>
    changingNow: RefObject<boolean>
    selectedFiles: SelectedFilesHost | undefined
    webPagesOn: boolean
    terminalsOffered: boolean
    appZoom: ReturnType<typeof useAppZoom>
    fileMenu: FileMenuActions
    tabMoves: TabMoves | undefined
    tabSplits: TabSplits | undefined
    tabFiles: TabFiles
    hiddenFiles: ReturnType<typeof useHiddenFiles>
    modeToggles: ModeToggles
    sidebarActions: RefObject<SidebarActions | undefined>
    frameSaves: RefObject<Map<string, FrameSaves>>
    nextTheme: Theme
    toggleTheme: () => void
    dispatch: (action: LayoutAction) => void
    focusAfter: ReturnType<typeof useFocusAfter>
    closeCover: () => void
    /** Closes the other dialogs that the palette takes the place of. */
    closeOthers: () => void
    showTool: (toolId: ToolId, then?: () => void) => void
    showQuickOpen: () => void
    toggleSidebar: (edge: SidebarEdge) => void
    openNewTab: () => void
    /** What closing the New tab that is all there is does, if anything. */
    closeLastTab: (() => void) | undefined
    /** Opens an instance of a tool in the window that has them, if not this. */
    newToolElsewhere: ((toolId: ToolId) => void) | undefined
    chooseShortcutFolder: (url: string) => void
    insertLink: () => void
    /** Whether the focused tab is a note of the vault written as text. */
    focusedText: boolean
    insertTemplate: () => void
    /** Does what an item of the writing menu does to the focused note. */
    runWriting: (command: WritingCommand) => void
    setNotice: (notice: string | undefined) => void
  }

/**
 * Rocky's built-in commands, by the name a manifest uses (ADR-0029): whether
 * each can run now, what it does, its keys and the command palette. Commands
 * that need an open vault or a navigation destination stay visible but
 * disabled, so the palette is a stable inventory of what Rocky can do.
 */
export function useCommands({
  client,
  registry,
  plugins,
  settings,
  layoutState,
  trail,
  openVaultRef,
  openFilePath,
  focusedPanel,
  focusedTab,
  focusedMarkdown,
  sourceTarget,
  narrow,
  phone,
  windowBody,
  changingNow,
  selectedFiles,
  webPagesOn,
  terminalsOffered,
  appZoom,
  fileMenu,
  tabMoves,
  tabSplits,
  tabFiles,
  hiddenFiles,
  modeToggles,
  sidebarActions,
  frameSaves,
  nextTheme,
  toggleTheme,
  dispatch,
  layoutDispatch,
  focusAfter,
  closeCover,
  closeOthers,
  showTool,
  showQuickOpen,
  toggleSidebar,
  openNewTab,
  closeLastTab,
  newToolElsewhere,
  openPluginFile,
  openSource,
  go,
  chooseShortcutFolder,
  insertLink,
  focusedText,
  insertTemplate,
  runWriting,
  setNotice,
}: CommandsHost): {
  commandState: (runs: string) => CommandState | undefined
  runCommand: (runs: string, event?: KeyboardEvent) => void
  showCommands: () => void
  /** The keys that a plugin's page hands over. */
  frameShortcuts: readonly string[]
  palette: ReactNode
} {
  const [commandsOpen, setCommandsOpen] = useState(false)
  // Extra-tool commands return focus to their new tab, not the old panel's
  // command trigger; restoring that trigger would move the layout focus back.
  const extraToolCommand = useRef(false)
  // A command that opens a field (a name in the tree, a formula) leaves focus
  // there: restoring the palette's trigger would blur it, and cancel a name.
  const fieldCommand = useRef(false)

  // Base UI closes the palette before React has rendered the new tool. Wait
  // for that commit, then focus its tab without restoring the old trigger.
  // `layoutState` is a trigger, not read: the effect reruns on every commit.
  useEffect(() => {
    if (commandsOpen || !extraToolCommand.current) return
    extraToolCommand.current = false
    document
      .querySelector<HTMLElement>(
        '[data-focused="true"] [role="tab"][aria-selected="true"]',
      )
      ?.focus()
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, [commandsOpen, layoutState])

  const showCommands = useCallback(() => {
    extraToolCommand.current = false
    closeOthers()
    fieldCommand.current = false
    setCommandsOpen(true)
  }, [closeOthers])

  const runCommandRef = useRef(runCommand)
  useEffect(() => {
    runCommandRef.current = runCommand
  })
  const frameShortcuts = useShortcuts({
    keybindings: registry.keybindings,
    windowBody,
    changingNow,
    runCommand: runCommandRef,
  })
  // Of the open file, when what has the focus is a tool.
  const exportedTab = [
    focusedTab,
    ...layoutPanels(layoutState).map((panel) =>
      panel.tabs.find(({ id }) => id === panel.activeTabId),
    ),
  ].find(
    (tab) =>
      fileMenu.exportPdf?.noteIn(tab) !== undefined &&
      (tab === focusedTab || fileMenu.exportPdf.noteIn(tab) === openFilePath),
  )
  const currentWebUrl =
    focusedTab?.content.type === "web-page" ? focusedTab.content.url : undefined

  /**
   * How the built-in command `runs` shows in the palette: whether it is
   * disabled, a title that follows state, or hidden (the palette itself).
   * Undefined for a command this version of Rocky cannot run.
   */
  function commandState(runs: string): CommandState | undefined {
    if (runs.startsWith(showToolPrefix) || runs.startsWith(newToolPrefix)) {
      return { disabled: !client }
    }
    if (isZoomCommand(runs))
      return appZoom && { disabled: !appZoom.canRun(runs) }
    if (isOpenFileCommand(runs))
      return (
        openFileAction(fileMenu, runs) && {
          disabled:
            !client ||
            !openFilePath ||
            !openFileActionFits(fileMenu, runs, openFilePath),
        }
      )
    if (isWritingCommand(runs))
      return {
        disabled:
          !focusedText ||
          (itemOf(runs).markdownOnly === true && !focusedMarkdown) ||
          (runs === "embed-file" && !client),
      }
    const edge = sidebarCommandEdges.get(runs)
    if (edge) {
      const sidebar = layoutState.sidebars[edge]
      const expanded = narrow
        ? phone.drawer === edge
        : sidebar && !sidebar.collapsed
      return {
        title: `${expanded ? "Collapse" : "Expand"} ${edge} sidebar`,
        disabled: !client || !sidebar,
      }
    }
    switch (runs) {
      case "quick-open":
      case "new-note":
      case "new-typst-note":
      case "new-markdown-note":
      case "new-folder":
      case "new-drawing":
      case "new-spreadsheet":
      case "new-from-template":
      case "folder-settings":
      case "reorder-items":
      case "insert-link":
      case "workspace-settings":
      case "trash":
      case "switch-vault":
        return { disabled: !client }
      case "open-file-in-system-app":
        return selectedFiles ? {} : undefined
      case "open-web-page":
        return webPagesOn ? {} : undefined
      case "save-web-page-shortcut":
        return webPagesOn
          ? { disabled: !openVaultRef || !currentWebUrl }
          : undefined
      case "export-pdf":
        return fileMenu.exportPdf && { disabled: !exportedTab }
      case "move-to-new-window":
        return (
          tabMoves && {
            disabled:
              !client ||
              !focusedTab ||
              tabMoves.notToNew(focusedTab) !== undefined,
          }
        )
      case "move-to-main-window":
        return (
          tabMoves?.toMain && {
            disabled:
              !client ||
              !focusedTab ||
              tabMoves.toMain.not(focusedTab) !== undefined,
          }
        )
      case "split-right":
      case "split-down":
        return (
          tabSplits && {
            disabled:
              !client ||
              !focusedTab ||
              !tabSplits.fits(focusedTab) ||
              tabSplits.not(focusedTab) !== undefined,
          }
        )
      case "add-property":
        return {
          disabled:
            !openVaultRef ||
            !focusedTab ||
            filePathOf(focusedTab) === undefined ||
            whyNoProperties(focusedTab) !== undefined,
        }
      case "copy-file":
      case "reveal-file":
      case "move-file":
      case "show-also-in":
        return { disabled: !client || openFilePath === undefined }
      case "use-as-folder-note":
        return {
          disabled:
            !client ||
            !openFilePath?.includes("/") ||
            // Notes are what has an icon.
            !fileMenu.hasIcon(openFilePath),
        }
      case "insert-template":
        return { disabled: !client || !focusedText }
      case "toggle-source":
        return { disabled: !hasViewModes(focusedTab) }
      case "toggle-hidden-files":
        return {
          title: `${hiddenFiles.shown ? "Hide" : "Show"} hidden files`,
          disabled: !client || !openVaultRef || !settings,
        }
      case "insert-formula":
        return { disabled: !client || !isDrawingTab(focusedTab) }
      case "command-palette":
      // The file tree runs these, on the row that has the focus.
      case "rename-file":
      case "delete-file":
        return { hidden: true }
      case "back":
        return { disabled: trail.at < 1 }
      case "forward":
        return { disabled: trail.at >= trail.paths.length - 1 }
      case "split-panel":
        return {}
      case "new-tab":
        return {}
      case "close-tab":
        return {
          disabled:
            !focusedTab ||
            (!closeLastTab && !isClosable(focusedTab, layoutState.main.panels)),
        }
      case "open-as-source":
        return { disabled: !client || sourceTarget === undefined }
      case "new-terminal":
      case "new-terminal-beside":
        // Never offered where there is no shell to run, nor on a server's
        // vault (user story 37).
        return terminalsOffered ? {} : undefined
      case "export-vault":
        return { disabled: !client?.exportVault }
      case "toggle-theme":
        return { title: `Switch to ${nextTheme} theme` }
      default:
        return undefined
    }
  }

  const commandEntries: CommandDialogEntry[] = registry.commands.flatMap(
    (command) => {
      const state = commandState(command.runs)
      if (!state || state.hidden) return []
      return [
        {
          id: command.id,
          // A command that aliases a built-in one keeps its own title.
          label:
            command.runs === command.id
              ? (state.title ?? command.title)
              : command.title,
          keywords: command.keywords,
          shortcut: command.shortcut,
          disabled: state.disabled,
        },
      ]
    },
  )

  /** Runs a built-in command, closing the palette before opening its destination. */
  function runCommand(runs: string, event?: KeyboardEvent) {
    const state = commandState(runs)
    const edge = sidebarCommandEdges.get(runs)
    if (event && edge && state?.disabled) return
    event?.preventDefault()
    if (event && ignoresKey(runs, event)) return
    if (isZoomCommand(runs)) {
      appZoom?.run(runs)
      // Its keys leave the palette, or whatever else is open, as it is.
      if (event) return
    }
    if (isOpenFileCommand(runs) && openFilePath && !state?.disabled)
      openFileAction(fileMenu, runs)?.(openFilePath)
    extraToolCommand.current = runs.startsWith(newToolPrefix)
    fieldCommand.current = FIELD_COMMANDS.has(runs) || isWritingCommand(runs)
    setCommandsOpen(false)
    if (!state || state.disabled) return
    if (isWritingCommand(runs)) {
      runWriting(runs)
      return
    }
    if (runs.startsWith(showToolPrefix)) {
      showTool(runs.slice(showToolPrefix.length))
      return
    }
    if (runs.startsWith(newToolPrefix)) {
      const toolId = runs.slice(newToolPrefix.length)
      if (newToolElsewhere) {
        extraToolCommand.current = false
        newToolElsewhere(toolId)
        return
      }
      closeCover()
      layoutDispatch({ type: "openExtraTool", toolId })
      return
    }
    if (edge) {
      toggleSidebar(edge)
      return
    }
    switch (runs) {
      case "open-file-in-system-app":
        void (async () => {
          if (!selectedFiles) return
          const file = await selectedFiles.pick()
          if (!file) return
          if (isSelectedTypst(file.name)) {
            await openPluginFile(
              { path: file.id, name: file.name, outside: true },
              "core",
              "typst",
            )
            return
          }
          const type = documentTypeAt(plugins, file.name, (id) =>
            pluginEnabled(settings?.enabledPlugins, id),
          )
          if (
            !type ||
            !["code", "markdown", "image", "pdf", FRAME_VIEW].includes(
              type.view,
            )
          ) {
            await selectedFiles.open(file.id)
            return
          }
          await openPluginFile(
            { path: file.id, name: file.name, outside: true },
            type.pluginId,
            type.id,
          )
        })().catch((cause) =>
          setNotice(`File could not be opened: ${String(cause)}`),
        )
        break
      case "quick-open":
        showQuickOpen()
        break
      case "command-palette":
        showCommands()
        break
      case "new-note":
        showTool("files", () => sidebarActions.current?.newNote())
        break
      case "new-typst-note":
        showTool("files", () => sidebarActions.current?.newFile("core/typst"))
        break
      case "new-markdown-note":
        showTool("files", () =>
          sidebarActions.current?.newFile("markdown/markdown"),
        )
        break
      case "new-folder":
        showTool("files", () => sidebarActions.current?.newFolder())
        break
      case "export-pdf":
        if (exportedTab) fileMenu.exportPdf?.run(exportedTab)
        break
      case "copy-file":
        if (openFilePath)
          showTool("files", () =>
            sidebarActions.current?.makeCopy(openFilePath),
          )
        break
      case "move-file":
        if (openFilePath)
          showTool("files", () =>
            sidebarActions.current?.moveEntry(openFilePath),
          )
        break
      case "reveal-file":
        if (openFilePath) tabFiles.reveal(openFilePath)
        break
      case "add-property":
        if (focusedTab) tabFiles.addProperty(focusedTab)
        break
      case "split-right":
      case "split-down":
        if (focusedTab)
          tabSplits?.run(
            focusedTab,
            runs === "split-right" ? "right" : "bottom",
          )
        break
      case "show-also-in":
        if (openFilePath)
          showTool("files", () =>
            sidebarActions.current?.showAlsoIn(openFilePath),
          )
        break
      case "use-as-folder-note":
        if (openFilePath)
          showTool("files", () =>
            sidebarActions.current?.makeFolderNote(openFilePath),
          )
        break
      case "folder-settings":
        showTool("files", () => sidebarActions.current?.showFolderSettings())
        break
      case "reorder-items":
        showTool("files", () => sidebarActions.current?.reorderItems())
        break
      case "new-drawing":
        showTool("files", () =>
          sidebarActions.current?.newFile("excalidraw/drawing"),
        )
        break
      case "new-spreadsheet":
        showTool("files", () =>
          sidebarActions.current?.newFile("spreadsheet/spreadsheet"),
        )
        break
      case "new-from-template":
        showTool("files", () => sidebarActions.current?.newFromTemplate())
        break
      case "open-web-page":
        closeCover()
        layoutDispatch({ type: "openWebPage" })
        break
      case "save-web-page-shortcut":
        if (currentWebUrl) chooseShortcutFolder(currentWebUrl)
        break
      case "insert-link":
        insertLink()
        break
      case "insert-template":
        insertTemplate()
        break
      case "toggle-source":
        if (focusedPanel) modeToggles.toggle(focusedPanel.id)
        break
      case "toggle-hidden-files":
        hiddenFiles.toggle()
        break
      case "insert-formula":
        frameSaves.current.get(focusedTab?.id ?? "")?.insertFormula?.()
        break
      case "back":
        void go(-1)
        break
      case "forward":
        void go(1)
        break
      case "split-panel":
        dispatch({ type: "splitPanel" })
        break
      case "new-terminal":
      case "new-terminal-beside":
        closeCover()
        layoutDispatch({
          type: "openTerminal",
          // Made here, not in the reducer: React may run an updater twice,
          // and a tab id names a shell.
          tabId: newTerminalTabId(),
          beside: runs === "new-terminal-beside",
        })
        break
      case "move-to-new-window":
        if (focusedTab) tabMoves?.toNew(focusedTab)
        break
      case "move-to-main-window":
        if (focusedTab) tabMoves?.toMain?.run(focusedTab)
        break
      case "new-tab":
        openNewTab()
        break
      case "close-tab":
        if (!focusedTab) break
        if (!isClosable(focusedTab, layoutState.main.panels)) closeLastTab?.()
        else
          void layoutDispatch({ type: "closeTab", tabId: focusedTab.id }, () =>
            focusAfter("close"),
          )
        break
      case "open-as-source":
        if (sourceTarget) void openSource(sourceTarget)
        break
      case "workspace-settings":
        closeCover()
        sidebarActions.current?.showSettings()
        break
      case "trash":
        closeCover()
        sidebarActions.current?.showTrash()
        break
      case "export-vault":
        sidebarActions.current?.exportVault?.()
        break
      case "switch-vault":
        sidebarActions.current?.switchVault()
        break
      case "toggle-theme":
        toggleTheme()
        break
    }
  }

  const palette = commandsOpen && (
    <CommandDialog
      open
      title="Command palette"
      inputLabel="Filter commands"
      entries={commandEntries}
      emptyMessage="No commands match"
      finalFocus={() => !extraToolCommand.current && !fieldCommand.current}
      onOpenChange={setCommandsOpen}
      onPick={(entry) =>
        runCommand(
          registry.commands.find((command) => command.id === entry.id)?.runs ??
            entry.id,
        )
      }
    />
  )

  return { commandState, runCommand, showCommands, frameShortcuts, palette }
}
