import { isSelectedTypst, SelectedTypstTab } from "./selected-typst-tab.tsx"
import { SelectedMarkdownTab } from "./selected-markdown-tab.tsx"
import { writeSelectedText } from "./selected-text.ts"
import { selectedFrameClient } from "./selected-frame-client.ts"
import { BookmarksPanel } from "./bookmarks-panel.tsx"
import { EditorView } from "@codemirror/view"
import {
  type Client,
  type SelectedFilesHost,
  ClientError,
  type Snippet,
  type TerminalHost,
  type TreeNode,
  type VaultRef,
  type WebPageHost,
  type WindowHost,
  type WorkspaceSettings,
} from "@rocky/client"
import {
  type LinkDropHost,
  type LinkPickerHost,
  type LinkPickerController,
  linkPickerController,
  openLinkPicker,
  recompileEffect,
  toFileOffset,
} from "@rocky/editor"
import type { Engine } from "@rocky/engine"
import { Button } from "@rocky/ui/components/button"
import { SnippetStyles } from "@rocky/ui/components/snippet-styles"
import { Toaster } from "@rocky/ui/components/sonner"
import { CommandIcon, LinkIcon } from "lucide-react"
import {
  type CSSProperties,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"

import { BacklinksPanel } from "./backlinks-panel.tsx"
import { CodeTab } from "./code-tab.tsx"
import { FileFrame, type OpenFrame } from "./file-frame.tsx"
import { ImageTab } from "./image-tab.tsx"
import { PdfTab } from "./pdf-tab.tsx"
import { CommandDialog, type CommandDialogEntry } from "./command-dialog.tsx"
import { openDependents } from "./dependents.ts"
import { type LinkPlace, openDrawingLink } from "./drawing-link.ts"
import { framePictures } from "./frame-pictures.ts"
import { frameTables } from "./frame-tables.ts"
import { TocPanel } from "./toc-panel.tsx"
import {
  type LayoutAction,
  type OpenedPluginFile,
  type Panel,
  type SidebarEdge,
  type Tab,
  type ToolId,
  initialLayout,
  layout,
  layoutPanels,
  newTerminalTabId,
  notePathOf,
  noteNameOf,
  SAMPLE_PATH,
  SAMPLE_TAB_ID,
  SIDEBAR_EDGES,
  tabSidebarEdge,
  tabTitle,
  tabView,
  toolTabId,
} from "./layout.ts"
import {
  isInternetShortcut,
  parseInternetShortcut,
  serializeInternetShortcut,
} from "./internet-shortcut.ts"
import { noteLinkText } from "./link-text.ts"
import { opensOnClick } from "./new-tab-click.ts"
import { LinkPickerDialog } from "./link-picker-dialog.tsx"
import { insertTable, writingEditor } from "./markdown-table.ts"
import {
  restoreLayout,
  savedPaths,
  serializeLayout,
  vaultPaths,
} from "./layout-persist.ts"
import { middleComfort, middleMinimum, minimumCss } from "./layout-size.ts"
import { measureWindow } from "./measure-window.ts"
import { missedChanges } from "./missed-changes.ts"
import { PanelView, panelLabel } from "./panel-view.tsx"
import { tabDetails } from "./tab-label.ts"
import { isDrawingPath, isSpreadsheetPath } from "./paths.ts"
import {
  BUILT_IN_PLUGINS,
  documentTypeAt,
  FRAME_VIEW,
  type PluginManifest,
  type PluginPlatform,
  pluginAvailability,
  pluginEnabled,
  TERMINAL_PLUGIN_ID,
  WEB_PAGE_PLUGIN_ID,
} from "./plugins.ts"
import { loadWithPdfjs, type PdfLoader } from "./pdf-document.ts"
import { indexPdfText, PDF_DOCUMENT_TYPE } from "./pdf-text-index.ts"
import { BUILT_IN_FRAME_PAGES, type FramePages } from "./built-in-frames.ts"
import { CloseWindowDialog } from "./close-window-dialog.tsx"
import { type FrameSaves, PluginFrame } from "./plugin-frame.tsx"
import {
  buildRegistry,
  type RegisteredTool,
  sidebarCommandEdges,
} from "./registry.ts"
import { SearchPanel } from "./search-panel.tsx"
import {
  loadQuickOpenNotes,
  QuickOpenDialog,
  type QuickOpenList,
} from "./quick-open.tsx"
import { systemTheme, type Theme, useTheme } from "./theme.ts"
import {
  type InstalledPlugin,
  loadInstalledPlugins,
} from "./third-party-plugins.ts"
import { Ribbon, ThemeButton } from "./ribbon.tsx"
import {
  SidebarToggle,
  SidebarToggles,
  togglesWidth,
} from "./sidebar-toggle.tsx"
import { SidebarView } from "./sidebar-view.tsx"
import { TabStrip } from "./tab-strip.tsx"
import { NoteHistoryContext } from "./tab-toolbar.tsx"
import { TabDragOverlay } from "./tab-drag-overlay.tsx"
import { droppedTab } from "./tab-drop.ts"
import { cornerPanel, tilesAcross, topPanels, zoneTiling } from "./tiling.ts"
import type { TerminalController } from "./terminal-controller.ts"
import { WebPageTab } from "./web-page-tab.tsx"
import { type VaultFileReader } from "./vault-files.ts"
import { editableText, textWrites } from "./vault-text.ts"
import { vaultWrites } from "./vault-writes.ts"
import { PhoneBar, TabSheet } from "./phone-bar.tsx"
import type { OpenEditor } from "./use-autosave.ts"
import {
  JUMP_AGAIN_MS,
  JUMP_WAIT_MS,
  type Jump,
  scrollToHeading,
  showMatch,
  typingElsewhere,
} from "./jumps.ts"
import { inTime, type KeptTab, keptText } from "./tab-problems.ts"
import { type Trail, withRename, withoutTrashed } from "./trail.ts"
import { useLastVault } from "./use-last-vault.ts"
import { useLeavingPage } from "./use-leaving-page.ts"
import { useOpening } from "./use-opening.ts"
import { useStart } from "./use-start.ts"
import { useTabSaves } from "./use-tab-saves.ts"
import { useVaultMoves } from "./use-vault-moves.ts"
import { useVaultOpening } from "./use-vault-opening.tsx"
import { type Opening, updateOpenings, type VaultMove } from "./vault-moves.ts"
import { useAppHeight } from "./use-app-height.ts"
import { useMediaQuery } from "./use-media-query.ts"
import { useLinkPicker } from "./use-link-picker.ts"
import { useOpenPath } from "./use-open-path.ts"
import { usePhoneLayout } from "./use-phone-layout.ts"
import { useTabDrag } from "./use-tab-drag.ts"
import {
  TITLE_BAR_HEIGHT,
  TitleBar,
  WINDOW_CONTROLS_WIDTH,
  WINDOW_GRIP,
  WindowControls,
} from "./window-frame.tsx"
import { ZoneView } from "./zone-view.tsx"
import { type OpenedNote, VaultSidebar } from "./vault-sidebar.tsx"
import type { SidebarActions } from "./vault-sidebar.tsx"

export type AppProps = {
  /** Theme to start in. Defaults to the OS preference. */
  initialTheme?: Theme
  /**
   * The Typst engine. Each shell creates it (the web app in a Web Worker).
   * Without one, no note is rendered.
   */
  engine?: Engine
  /**
   * The vault core, behind the transport each shell picks (the web app's
   * runs in a Web Worker). Without one, only the sample note is shown.
   */
  client?: Client
  /**
   * Asks the user for a vault to open, such as the desktop's folder dialog;
   * undefined when they cancel. Without one, the browser vault is offered.
   */
  selectedFiles?: SelectedFilesHost
  pickVault?: () => Promise<VaultRef | undefined>
  /** What the button that calls `pickVault` says; "Open folder…" by default. */
  pickVaultLabel?: string
  /**
   * Offers the browser vault next to `pickVault` too (the web in Chromium,
   * where a folder can be picked but browser storage stays on offer).
   */
  offerBrowserVault?: boolean
  /**
   * The engine's file reader backed by the open vault (issue #68): a
   * `vaultFileReader()` holder. `App` points it at `client` as the client
   * changes, so engine source and file requests read the vault's files.
   */
  vaultFiles?: VaultFileReader
  /**
   * The plugins that ship with Rocky (ADR-0029). The built-in ones by default;
   * a vault turns them on and off in its workspace settings. A vault that
   * allows third-party plugins adds the ones in its `.rocky/plugins/`.
   */
  plugins?: readonly PluginManifest[]
  /**
   * Where this shell runs. A plugin that does not list it is shown but cannot
   * be turned on. The web app by default.
   */
  platform?: PluginPlatform
  /**
   * Opens a link outside Rocky for a plugin with the `open-external`
   * permission: the system browser. A new browser tab by default.
   */
  openExternal?: (url: string) => Promise<void> | void
  /**
   * Opens a PDF for the PDF plugin's tab. pdf.js in a Web Worker by default;
   * tests give a fake, as jsdom has neither a canvas nor a Worker.
   */
  pdfLoader?: PdfLoader
  /**
   * The pages of the built-in `sandboxed-ui` plugins, which ship inside the
   * app and have no folder in the vault. The built-in ones by default.
   */
  framePages?: FramePages
  /**
   * Runs a shell for a terminal tab (issue #99): the desktop shell's PTY
   * transport. Without it (the web, Android) no terminal command exists;
   * a vault from a self-hosted server never offers one either.
   */
  terminals?: TerminalHost
  /**
   * Shows web pages in child webviews (issue #101); only the desktop shell
   * has one. Without it, or off the desktop, the web page plugin offers
   * nothing.
   */
  webPages?: WebPageHost
  /**
   * The app's own window, whose frame the app may draw (ADR-0033); only the
   * desktop shell has one.
   */
  appWindow?: WindowHost
}

/** How long a layout change waits for another before it is written. */
const LAYOUT_SAVE_DELAY_MS = 300
/** Files changed at once from which every open note renders again. */
const MANY_CHANGES = 50
const nothing = () => {}

/** The built-in plugins whose pages hold links that Rocky opens. */
const PAGES_WITH_LINKS = new Set(["excalidraw", "spreadsheet"])

/** The Rocky app shell, shared by every entry point (web, Tauri). */
export function App({
  initialTheme = systemTheme(),
  engine,
  client: vaultClient,
  pickVault,
  selectedFiles,
  pickVaultLabel,
  offerBrowserVault,
  vaultFiles,
  plugins: builtInPlugins = BUILT_IN_PLUGINS,
  platform = "web",
  openExternal,
  pdfLoader,
  framePages = BUILT_IN_FRAME_PAGES,
  terminals,
  webPages,
  appWindow,
}: AppProps) {
  const [writes] = useState(vaultWrites)
  const [missed] = useState(missedChanges)
  const client = useMemo(
    () => vaultClient && writes.through(missed.through(vaultClient)),
    [writes, missed, vaultClient],
  )
  // The vault for the pages of plugins.
  const [frameWrites] = useState(textWrites)
  const frameClient = useMemo(
    () => client && frameWrites.through(client),
    [frameWrites, client],
  )
  const { theme, toggleTheme } = useTheme(initialTheme)
  // The open vault's settings: the `[[` picker habit reaches the editor
  // through them (VaultSidebar reports them as they are read or changed).
  const [settings, setSettings] = useState<WorkspaceSettings>()
  // The folders of the vault's `.rocky/plugins/`, read once the vault allows
  // third-party plugins (ADR-0029); none before that.
  const [installed, setInstalled] = useState<InstalledPlugin[]>([])
  // Every plugin Rocky knows in this vault, listed in the plugins tab; those
  // that can run on this platform are the ones whose contributions count.
  const knownPlugins = useMemo(
    () => [
      ...builtInPlugins,
      ...installed.flatMap((plugin) => plugin.manifest ?? []),
    ],
    [builtInPlugins, installed],
  )
  const plugins = useMemo(
    () =>
      knownPlugins.filter((plugin) => pluginAvailability(plugin, platform).ok),
    [knownPlugins, platform],
  )
  // What the plugins that are on in this vault contribute: its tools,
  // commands, keybindings and settings (ADR-0029).
  const registry = useMemo(
    () =>
      buildRegistry(
        plugins,
        settings?.enabledPlugins,
        settings?.sidebarShortcuts,
      ),
    [plugins, settings?.enabledPlugins, settings?.sidebarShortcuts],
  )
  // Web pages (issue #101) need the plugin on here, and a shell that shows
  // them: only the desktop one does.
  const webPagesOn =
    webPages !== undefined &&
    pluginEnabled(settings?.enabledPlugins, WEB_PAGE_PLUGIN_ID) &&
    plugins.some((plugin) => plugin.id === WEB_PAGE_PLUGIN_ID)
  // Obsidian keeps drawings in Markdown notes: the drawing plugin shows them.
  const drawingPages = framePages.excalidraw
  const drawingPicture = useMemo(
    () => drawingPages && framePictures(drawingPages),
    [drawingPages],
  )
  const drawingPlugin = pluginEnabled(settings?.enabledPlugins, "excalidraw")
    ? plugins.find((plugin) => plugin.id === "excalidraw")
    : undefined
  const drawings = useMemo(
    () =>
      drawingPlugin && drawingPicture
        ? {
            plugin: drawingPlugin,
            pageFiles: drawingPages,
            picture: drawingPicture,
            theme,
          }
        : undefined,
    [drawingPlugin, drawingPicture, drawingPages, theme],
  )
  const spreadsheetPages = framePages.spreadsheet
  const readTable = useMemo(
    () => spreadsheetPages && frameTables(spreadsheetPages),
    [spreadsheetPages],
  )
  const spreadsheetsOn =
    pluginEnabled(settings?.enabledPlugins, "spreadsheet") &&
    plugins.some((plugin) => plugin.id === "spreadsheet")
  const tables = spreadsheetsOn ? readTable : undefined
  const [layoutState, setLayoutState] = useState(() =>
    initialLayout(buildRegistry(plugins, undefined).tools),
  )
  const [trail, setTrail] = useState<Trail>({
    paths: [],
    at: -1,
  })
  const [candidates, setCandidates] = useState<{
    paths: string[]
    /** The link was clicked for a new tab. */
    newTab: boolean
    x: number
    y: number
  }>()
  const [notice, setNotice] = useState<string>()
  // The tabs that could not go, as they could not be saved: told of until each
  // is saved, dropped or gone, whatever happens in the others.
  const [keptTabs, setKeptTabs] = useState<readonly KeptTab[]>([])
  const keptNow = useRef(keptTabs)
  const setKept = useCallback(
    (change: (tabs: readonly KeptTab[]) => readonly KeptTab[]) => {
      keptNow.current = change(keptNow.current)
      setKeptTabs(keptNow.current)
    },
    [],
  )
  // What closing the window would lose, while the user is asked about it.
  const [closing, setClosing] = useState<{
    reasons: { tabId: string; text: string }[]
    close: () => Promise<void>
  }>()
  // Third-party plugins the vault no longer allows, for their pages that have
  // yet to save.
  const [disallowed, setDisallowed] = useState<readonly PluginManifest[]>([])
  // The tools whose plugin was turned off while they were on, for their pages
  // that have yet to save. They get no new instances.
  const [toolsLeft, setToolsLeft] = useState<readonly RegisteredTool[]>([])
  const shownTools = useMemo(
    () => [
      ...registry.tools,
      ...toolsLeft.filter(
        (tool) => !registry.tools.some(({ id }) => id === tool.id),
      ),
    ],
    [registry.tools, toolsLeft],
  )
  // Quick open and the command palette (issue #70) are app-level dialogs:
  // their shortcuts work from the editor as well as from the app chrome.
  const [quickOpen, setQuickOpen] = useState<{
    /** Which opening this is: answers to an earlier one are dropped. */
    opening: symbol
    list?: QuickOpenList
  }>()
  // The vault that quick open has listed in full: its notes have been read.
  const listedVault = useRef<VaultRef>(undefined)
  const [shortcut, setShortcut] = useState<{
    url: string
    folders?: CommandDialogEntry[]
  }>()
  const [commandsOpen, setCommandsOpen] = useState(false)
  // Extra-tool commands return focus to their new tab, not the old panel's
  // command trigger; restoring that trigger would move the layout focus back.
  const extraToolCommand = useRef(false)
  // A command that opens a name field in the tree must leave focus there:
  // restoring the palette's trigger would blur the field, which cancels it.
  const nameFieldCommand = useRef(false)
  // Extra file trees join this already-open vault instead of opening another.
  const [openVaultRef, setOpenVaultRef] = useState<VaultRef>()
  const start = useStart(client)
  const vaultOpening = useVaultOpening({
    open: openVaultRef,
    start,
    onLeave: () => leaveStart(),
  })
  const { changing, changingNow, outOfUse } = vaultOpening
  const lastVault = useLastVault()
  // The server the vault is on cannot be reached now.
  const [disconnected, setDisconnected] = useState(false)
  // Kept here, not in the file tree: restoring a layout mounts the tree anew,
  // and the offer must be known before the vault shows, not asked for again
  // once it is in use.
  const [offerProfile, setOfferProfile] = useState(false)
  const [snippets, setSnippets] = useState<Snippet[]>([])
  const narrow = useMediaQuery("(max-width: 640px)")
  const phone = usePhoneLayout(layoutState, narrow)
  useAppHeight()
  const windowBody = useRef<HTMLDivElement>(null)
  // The tab a drop has just moved, until the layout shows it in its place.
  const dropped = useRef<Tab | undefined>(undefined)
  // Each panel's open text editor hands itself over through its own slot.
  const [saveSlots] = useState(
    () => new Map<string, { current: OpenEditor | undefined }>(),
  )
  // Each mounted sandboxed frame hands its saves here, by tab id (see
  // `PluginFrameProps.registerSaves`).
  const frameSaves = useRef(new Map<string, FrameSaves>())
  // The same frames that show a vault file, by tab id too.
  const openFrames = useRef(new Map<string, OpenFrame>())
  // Files of the vault are moving, or their links are being updated: what
  // saves or replaces a tab waits for it.
  const moving = useRef<VaultMove>(undefined)
  const openings = useRef(new Set<Opening>())
  // What the tabs about to close, or be covered, wait for, by tab id.
  const leavings = useRef(new Map<string, Promise<boolean>>())
  const sidebarActions = useRef<SidebarActions | undefined>(undefined)
  const nextTheme = theme === "dark" ? "light" : "dark"

  // Terminal tabs (issue #99). The shells and their xterm views belong to
  // the app, not to the tab components: a tab dragged to another panel
  // remounts its component and must keep its shell. A controller is made
  // when its tab first renders and disposed when the tab leaves the layout.
  // xterm loads on the first terminal, so the web build never carries it.
  const terminalControllers = useRef(new Map<string, TerminalController>())
  const [terminalKit, setTerminalKit] =
    useState<typeof import("./terminal-kit.ts")>()
  const hasTerminalTabs = layoutPanels(layoutState).some((panel) =>
    panel.tabs.some((tab) => tab.content.type === "terminal"),
  )
  useEffect(() => {
    if (!hasTerminalTabs || terminalKit) return
    let cancelled = false
    void import("./terminal-kit.ts").then((kit) => {
      if (!cancelled) setTerminalKit(kit)
    })
    return () => {
      cancelled = true
    }
  }, [hasTerminalTabs, terminalKit])
  useEffect(() => {
    const live = new Set(
      layoutPanels(layoutState).flatMap((panel) =>
        panel.tabs
          .filter((tab) => tab.content.type === "terminal")
          .map((tab) => tab.id),
      ),
    )
    for (const [id, controller] of terminalControllers.current) {
      if (live.has(id)) continue
      controller.dispose()
      terminalControllers.current.delete(id)
    }
  }, [layoutState])
  useEffect(() => {
    for (const controller of terminalControllers.current.values()) {
      controller.setTheme(theme)
    }
  }, [theme])
  useEffect(() => {
    const controllers = terminalControllers.current
    return () => {
      for (const controller of controllers.values()) controller.dispose()
      controllers.clear()
    }
  }, [])

  /** Whether the plugin `id` may run in this vault. */
  const pluginOn = (id: string) =>
    pluginEnabled(settings?.enabledPlugins, id) &&
    plugins.some((plugin) => plugin.id === id)
  const pluginOnRef = useRef(pluginOn)
  useEffect(() => {
    pluginOnRef.current = pluginOn
  })

  // The same by the settings last applied, which may not be rendered yet.
  const allowedNow = useRef<(id: string) => boolean>(() => false)

  const dispatch = useCallback((action: LayoutAction) => {
    setLayoutState((current) => layout(current, action))
  }, [])

  // The layout as it stands, readable from the watcher's callback without
  // re-subscribing on every state change.
  const layoutRef = useRef(layoutState)
  useEffect(() => {
    layoutRef.current = layoutState
  }, [layoutState])

  /**
   * Gives the layout the tools `tools`. A page in a frame may have yet to save:
   * `closePluginTabs` takes those that are off. One whose tool none of `known`
   * has, as its plugin is gone, goes at once.
   */
  const syncTools = useCallback(
    (
      tools: readonly RegisteredTool[],
      known: readonly PluginManifest[],
    ): void => {
      const ids = new Set(
        known.flatMap(({ contributes }) =>
          (contributes.tools ?? []).map(({ id }) => id),
        ),
      )
      const except = layoutPanels(layoutRef.current).flatMap(({ tabs }) =>
        tabs.flatMap(({ id, content }) =>
          content.type === "tool" &&
          ids.has(content.toolId) &&
          frameSaves.current.has(id)
            ? [id]
            : [],
        ),
      )
      dispatch({ type: "syncTools", tools, except })
    },
    [dispatch],
  )

  /**
   * Applies vault settings: a plugin just turned on gets its tools on their
   * default edges, one just turned off loses its tools and views (ADR-0029),
   * once their pages have saved, but for those that cannot.
   */
  function settingsChanged(changed: WorkspaceSettings) {
    setSettings(changed)
    // Without the vault's leave, its plugins contribute nothing and lose
    // their tabs, whichever of them were on.
    const allowed = changed.allowThirdPartyPlugins === true
    const thirdParty = new Set(installed.map((plugin) => plugin.folder))
    const current = allowed
      ? plugins
      : plugins.filter((plugin) => !thirdParty.has(plugin.id))
    if (!allowed)
      setDisallowed((before) => [
        ...plugins.filter((plugin) => thirdParty.has(plugin.id)),
        ...before,
      ])
    const foreign = new Set([...thirdParty, ...disallowed.map(({ id }) => id)])
    allowedNow.current = (id) =>
      pluginEnabled(changed.enabledPlugins, id) && (allowed || !foreign.has(id))
    const { tools } = buildRegistry(current, changed.enabledPlugins)
    const gone = registry.tools.flatMap((tool) =>
      tools.some(({ id }) => id === tool.id)
        ? []
        : [{ ...tool, extra: undefined }],
    )
    setToolsLeft((before) => [
      ...gone,
      ...before.filter(({ id }) => !gone.some((tool) => tool.id === id)),
    ])
    syncTools(tools, [...plugins, ...disallowed])
    for (const plugin of plugins) {
      if (
        !pluginEnabled(changed.enabledPlugins, plugin.id) ||
        !current.includes(plugin)
      ) {
        layoutDispatch({
          type: "closePluginTabs",
          pluginId: plugin.id,
          tools: (plugin.contributes.tools ?? [])
            .map(({ id }) => id)
            .filter((id) => !tools.some((tool) => tool.id === id)),
        })
        if (plugin.id === TERMINAL_PLUGIN_ID)
          dispatch({ type: "closeTerminals" })
        if (plugin.id === WEB_PAGE_PLUGIN_ID)
          dispatch({ type: "closeWebPages" })
      }
    }
  }

  // The vault's third-party plugins are read when it allows them, and again
  // when it is opened (a switch toggled or a vault switched changes
  // `settings`). A plugin turned on already (a synced vault) gets its tools.
  // The workspace settings as they are now, for the stable link hosts.
  const settingsRef = useRef<WorkspaceSettings | undefined>(settings)
  useEffect(() => {
    settingsRef.current = settings
  }, [settings])
  const allowThirdParty = settings?.allowThirdPartyPlugins === true
  // PDF text for search (issue #94): extracted while the PDF plugin's
  // setting is on, dropped from the index otherwise. A new run replaces the
  // one before it; a PDF added or changed outside Rocky starts one too.
  const pdfRun = useRef({ cancelled: false })
  const syncPdfText = useCallback(
    (current: WorkspaceSettings | undefined) => {
      pdfRun.current.cancelled = true
      const run = { cancelled: false }
      pdfRun.current = run
      if (!client || !current) return
      const wanted =
        current["pdf.indexText"] === true &&
        pluginEnabled(current.enabledPlugins, "pdf") &&
        plugins.some((plugin) => plugin.id === "pdf")
      if (!wanted) {
        client.clearText(PDF_DOCUMENT_TYPE).catch(() => {})
        return
      }
      void indexPdfText({
        client,
        load: pdfLoader ?? loadWithPdfjs,
        cancelled: () => run.cancelled,
      }).catch((cause: unknown) => {
        console.warn(`PDF text could not be indexed: ${String(cause)}`)
      })
    },
    [client, plugins, pdfLoader],
  )
  useEffect(() => {
    syncPdfText(settings)
    return () => {
      pdfRun.current.cancelled = true
    }
  }, [settings, syncPdfText])
  useEffect(() => {
    if (!client || !allowThirdParty) return
    let current = true
    void loadInstalledPlugins(client, builtInPlugins).then(
      (read) => {
        if (!current) return
        setInstalled(read)
        const known = [
          ...builtInPlugins,
          ...read.flatMap((plugin) => plugin.manifest ?? []),
        ].filter((plugin) => pluginAvailability(plugin, platform).ok)
        syncTools(
          buildRegistry(known, settingsRef.current?.enabledPlugins).tools,
          known,
        )
      },
      (cause: unknown) => {
        if (!current) return
        setNotice(`The vault's plugins could not be read: ${String(cause)}`)
      },
    )
    return () => {
      current = false
      // What was read belongs to this vault and this leave only.
      setInstalled([])
    }
  }, [client, allowThirdParty, builtInPlugins, platform, syncTools])

  // The layout is kept per vault in `.rocky/layout.json` (issue #87, ADR-0028).
  // `layoutBaseline` is the text last read from or written to the open vault's
  // layout file; it is undefined until that vault's layout has been restored,
  // so nothing is saved before then, and nothing is written for a vault whose
  // layout has not changed since it was opened. `layoutPending` is a change
  // waiting for its debounce.
  const layoutBaseline = useRef<string>(undefined)
  const layoutPending = useRef<string>(undefined)
  const restoreRun = useRef(0)

  const flushLayout = useCallback(async () => {
    const text = layoutPending.current
    layoutPending.current = undefined
    if (text === undefined || text === layoutBaseline.current || !client) {
      return
    }
    layoutBaseline.current = text
    try {
      await client.writeLayout(text)
    } catch (cause) {
      setNotice(`The layout could not be saved: ${String(cause)}`)
    }
  }, [client])

  useEffect(() => {
    if (layoutBaseline.current === undefined) return
    const text = serializeLayout(layoutState)
    if (text === layoutBaseline.current) {
      layoutPending.current = undefined
      return
    }
    layoutPending.current = text
    const timer = setTimeout(() => void flushLayout(), LAYOUT_SAVE_DELAY_MS)
    return () => clearTimeout(timer)
  }, [layoutState, flushLayout])

  /**
   * Replaces the layout with the one the vault just opened was left with:
   * its saved tabs whose files still exist, or the default layout for a
   * vault with no layout file (or one that cannot be read).
   */
  async function restoreVaultLayout(
    vaultRef: VaultRef,
    vaultSettings: WorkspaceSettings | undefined,
  ) {
    if (!client) return
    const run = ++restoreRun.current
    layoutBaseline.current = undefined
    layoutPending.current = undefined
    let text: string | null = null
    try {
      text = await client.readLayout()
    } catch {
      // An unreadable layout file gives the default layout, as a missing one.
    }
    const wanted = savedPaths(text)
    let existing = vaultPaths({
      name: "",
      path: "",
      kind: "folder",
      children: [],
    })
    const notes = new Map<string, OpenedNote>()
    let enabledPlugins = settings?.enabledPlugins
    let restorePlugins: readonly PluginManifest[] = plugins
    try {
      const read = vaultSettings
      if (!read) throw new Error("Settings unavailable")
      enabledPlugins = read.enabledPlugins
      // The vault's own plugins are as known as the built-in ones when it
      // allows them, so their tabs and tools come back too.
      restorePlugins = builtInPlugins
      if (read.allowThirdPartyPlugins === true) {
        const known = await loadInstalledPlugins(client, builtInPlugins)
        restorePlugins = [
          ...builtInPlugins,
          ...known.flatMap((plugin) => plugin.manifest ?? []),
        ]
      }
      restorePlugins = restorePlugins.filter(
        (plugin) => pluginAvailability(plugin, platform).ok,
      )
    } catch {
      // Without the settings, the plugins as last known stay in force.
    }
    if (text) {
      try {
        existing = vaultPaths(await client.tree())
        for (const path of new Set(wanted.notes)) {
          if (!existing.notes.has(path)) continue
          try {
            notes.set(path, {
              path,
              name: noteNameOf(path),
              text: await client.readNote(path),
            })
          } catch {
            // A note that cannot be read is dropped, as a missing one is.
          }
        }
      } catch {
        // Without the vault's contents no saved tab can be checked.
      }
    }
    if (run !== restoreRun.current) return
    const restored = restoreLayout(text, {
      notes,
      files: new Set([...existing.files, ...existing.notes]),
      folders: existing.folders,
      terminalsAvailable: terminals !== undefined && vaultRef.kind !== "server",
      pluginEnabled: (id) =>
        pluginEnabled(enabledPlugins, id) &&
        restorePlugins.some((plugin) => plugin.id === id),
      tools: buildRegistry(restorePlugins, enabledPlugins).tools,
    })
    const restoredText = serializeLayout(restored)
    layoutBaseline.current = restoredText
    // A layout equal to the one showing keeps it, so a vault without a layout
    // file does not remount the tools (and the tree that opened the vault).
    if (restoredText !== serializeLayout(layoutRef.current)) {
      setLayoutState(restored)
    }
  }

  const tabDrag = useTabDrag({
    state: layoutState,
    tools: shownTools,
    measure: () =>
      windowBody.current
        ? measureWindow(
            windowBody.current,
            narrow
              ? { drawer: phone.drawer, shown: phone.shownPanelId }
              : undefined,
          )
        : undefined,
    onDrop: (target, tab) => {
      dropped.current = tab
      // The drop's preview was already in the drawer's place.
      if (narrow && target.drawer) phone.openDrawer(target.drawer, true)
      else phone.close()
      void Promise.resolve(layoutDispatch(target.action)).then((moved) => {
        // Kept where it is, so there is nothing to focus.
        if (!moved && dropped.current === tab) dropped.current = undefined
      })
    },
  })
  const draggedTabId = tabDrag.drag?.tab.id

  // A dropped tab takes the keyboard focus once it is in its new panel, which
  // for a drawing is only after its frame has saved.
  useEffect(() => {
    const place = dropped.current && droppedTab(layoutState, dropped.current)
    if (!place) return
    dropped.current = undefined
    const strip = document.querySelector(
      `[data-strip="${CSS.escape(place.panelId)}"]`,
    )
    strip
      ?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
      ?.focus()
  }, [dropped, layoutState])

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

  // The focused note's path as it stands, for rendering: the sidebar's
  // backlinks tool reads it, so it follows the focused tab as it changes.
  const focusedPanel = layoutPanels(layoutState).find(
    (panel) => panel.id === layoutState.focusedPanelId,
  )
  const focusedTab = focusedPanel?.tabs.find(
    (tab) => tab.id === focusedPanel.activeTabId,
  )
  const focusedPath = (focusedTab ? notePathOf(focusedTab) : undefined) ?? ""
  const focusedMarkdown =
    focusedTab?.content.type === "plugin-file" &&
    focusedTab.content.documentType === "markdown"
  const openFilePath = useOpenPath(layoutState)
  // The note "Open note as source" would show raw: the focused panel's note,
  // not the built-in sample, which is no file in the vault.
  const sourceTarget: OpenedPluginFile | undefined =
    focusedTab?.content.type === "note" && focusedTab.id !== SAMPLE_TAB_ID
      ? {
          path: focusedTab.content.note.path,
          name: focusedTab.content.note.path.slice(
            focusedTab.content.note.path.lastIndexOf("/") + 1,
          ),
        }
      : undefined

  // The link picker (issue #62): the request the editor opened it with, the
  // note it was opened from, and the vault's files as they are read. The
  // host is stable, so the editor's Ctrl+K and the toolbar's button share it.
  const clientRef = useRef<Client | undefined>(client)
  useEffect(() => {
    clientRef.current = client
  }, [client])

  // The engine's file reader follows the open vault (issue #68): it is a
  // holder the shells created before the engine, so App only points it at
  // the current client — and back at nothing when none is open.
  useEffect(() => {
    vaultFiles?.setClient(client ?? null)
  }, [vaultFiles, client])

  // Snippet contents come from the open vault. Settings name the enabled
  // files; changing a toggle filters the styles already read immediately,
  // while this refresh also picks up files added or edited in the vault.
  useEffect(() => {
    let current = true
    if (!client || !settings) return
    void client.listSnippets().then(
      (read) => current && setSnippets(read),
      (cause: unknown) => {
        if (current)
          setNotice(
            `The vault's CSS snippets could not be read: ${String(cause)}`,
          )
      },
    )
    return () => {
      current = false
    }
  }, [client, settings])

  /** The path of the note in the focused panel's active tab, "" when none.
   * Links are built as seen from that note (ADR-0021). */
  function focusedNotePath(): string {
    const currentLayout = layoutRef.current
    const focused = layoutPanels(currentLayout).find(
      (candidate) => candidate.id === currentLayout.focusedPanelId,
    )
    const activeTab = focused?.tabs.find(
      (tab) => tab.id === focused.activeTabId,
    )
    return (activeTab ? notePathOf(activeTab) : undefined) ?? ""
  }

  /** The link text for `path` as seen from the note at `from`: the given
   * `fragment` after the target's `#`, the selection as the link's text when
   * there is one, else the file's name. The target takes the workspace's
   * configured form — the vault's index decides what is unique (ADR-0021). */
  async function buildLinkText(
    from: string,
    path: string,
    selection: string,
    fragment = "",
  ): Promise<string> {
    const current = clientRef.current
    if (!current) throw new Error("no vault is open")
    const target = await current.linkTarget(from, path)
    const name = path.slice(path.lastIndexOf("/") + 1)
    return noteLinkText({
      from,
      syntax: settingsRef.current?.["markdown.links"],
      target,
      fragment,
      selection,
      name,
    })
  }

  const {
    picker,
    openPicker,
    closePicker,
    pickLink,
    pickerReady,
    pickFrameLink,
    frameLinkStates,
  } = useLinkPicker(clientRef, setNotice)
  const [linkPickerHost] = useState<LinkPickerHost>(() => ({
    open: ({ selection, insert }) => {
      const from = focusedNotePath()
      openPicker({
        async pick(path, heading) {
          // When they picked a heading (issue #63), the target carries its
          // link form: its label when it has one, else its text.
          const fragment = heading ? `#${heading.label ?? heading.text}` : ""
          const text = await buildLinkText(from, path, selection, fragment)
          return () => insert(text)
        },
      })
    },
  }))

  // The link drop (issue #64): a tree item dropped into the editor becomes a
  // link built the same way as one the picker chose. The host is stable, so
  // the editor reads the layout and the client as they are at the drop.
  const [linkDropHost] = useState<LinkDropHost>(() => ({
    drop: (request) => {
      void buildLinkText(
        focusedNotePath(),
        request.path,
        request.selection,
      ).then(
        (text) => request.insert(text),
        (cause: unknown) =>
          setNotice(`The link could not be made: ${String(cause)}`),
      )
    },
  }))
  const [linkPicker] = useState<LinkPickerController>(() =>
    linkPickerController(linkPickerHost),
  )
  // The open notes' editor views, by vault path (issue #68): a save
  // re-renders the open notes that use the saved one.
  const views = useRef(new Map<string, EditorView>())
  // A heading link or a search result can open a note whose editor has not
  // mounted yet. Keep where to go in it until that editor reports its view
  // (issue #63).
  const pendingJump = useRef<Jump>(undefined)
  // A note just made in the file tree, whose editor takes the focus once it
  // is there.
  const createdNote = useRef<string>(undefined)
  // What was asked of the note on screen before its editor was there.
  const awaitingEditor = useRef<{
    tabId: string | undefined
    path: string
    act: (view: EditorView) => void
  }>(undefined)
  // Notes whose editor is there but out of sight, behind their drawing: what
  // is asked of them is not kept for when it shows.
  const coveredNotes = useRef(new Set<string>())
  const focusedTabId = focusedTab?.id
  useEffect(
    () => () => {
      if (awaitingEditor.current?.tabId === focusedTabId)
        awaitingEditor.current = undefined
    },
    [focusedTabId],
  )
  const visitNow = useCallback((jump: Jump, view: EditorView) => {
    jump.view = view
    jump.visit(view)
    setTimeout(() => {
      if (pendingJump.current === jump) pendingJump.current = undefined
    }, JUMP_AGAIN_MS)
  }, [])
  const reportView = useCallback(
    (view: EditorView | null, path: string, covered = false) => {
      if (covered) coveredNotes.current.add(path)
      else coveredNotes.current.delete(path)
      if (view) {
        views.current.set(path, view)
        const pending = pendingJump.current
        // Markdown notes report the same view again with every edit.
        if (pending?.path === path && pending.view !== view)
          visitNow(pending, view)
        if (createdNote.current === path) {
          createdNote.current = undefined
          if (!typingElsewhere()) view.focus()
        }
        const waiting = awaitingEditor.current
        if (waiting?.path === path) {
          awaitingEditor.current = undefined
          waiting.act(view)
        }
      } else views.current.delete(path)
    },
    [visitNow],
  )

  // Files changed (issue #68, ADR-0024): the engine forgets its cached copies,
  // and every open note that uses one re-renders. A folder stands for what is in
  // it. Failures are logged, not shown — a save itself already landed.
  const refreshDependents = useCallback(
    async (paths: readonly string[]) => {
      try {
        const current = clientRef.current
        if (!engine || !current || paths.length === 0) return
        const readers = await engine.invalidate(paths.map((path) => "/" + path))
        // Another vault was opened, and none of its notes show yet.
        if (paths.includes("")) return
        const shown = () => [...views.current.keys()]
        const stale = async () => {
          // After a sync or a checkout, rendering the few open notes again is
          // quicker than asking about each of thousands of files.
          if (paths.length > MANY_CHANGES) return shown()
          const dependents = await Promise.all(
            paths.map((path) => current.dependents(path)),
          )
          // The index knows the paths that a note names, and the engine those
          // it computes too.
          return openDependents([...dependents.flat(), ...readers], shown())
        }
        for (const p of await stale()) {
          views.current.get(p)?.dispatch({ effects: recompileEffect.of(null) })
        }
      } catch (cause) {
        console.warn(`The dependents could not be refreshed: ${String(cause)}`)
      }
    },
    [engine],
  )
  useEffect(
    () =>
      writes.subscribe(
        ({ added, changed, removed }) =>
          void refreshDependents([...added, ...changed, ...removed]),
      ),
    [writes, refreshDependents],
  )

  // Goes up when the vault's content changes, so the tools that list it read
  // it again.
  const [contentRevision, setContentRevision] = useState(0)

  // A tab saved `text`: another one with the same file takes the change, and
  // keeps the edits it has yet to save.
  const shareSaved = useCallback(
    (path: string, text: string) => {
      for (const { current } of saveSlots.values())
        if (current?.path() === path) current.takeRewrite(text, "edits")
      updateOpenings(openings.current, path, text)
    },
    [saveSlots],
  )

  // A note saved from its tab: what else shows the file has the new text.
  const noteSaved = useCallback(
    (path: string, text: string) => {
      shareSaved(path, text)
      dispatch({ type: "noteTextSaved", path, text })
      dispatch({ type: "reloadPluginFile", path })
      setContentRevision((revision) => revision + 1)
    },
    [dispatch, shareSaved],
  )

  // A note leaves the screen with edits on their way to its file: what shows it
  // next, perhaps before they are there, starts with them.
  const lastSaves = useRef(
    new Set<{ path: string; saved: Promise<string | undefined> }>(),
  )
  const noteLeft = useCallback(
    (path: string, text: string, saved: Promise<string | undefined>) => {
      dispatch({ type: "noteTextLeft", path, text })
      const last = { path, saved }
      lastSaves.current.add(last)
      void saved.then((error) => {
        lastSaves.current.delete(last)
        if (error !== undefined)
          dispatch({ type: "noteTextLeft", path, text, error })
      })
    },
    [dispatch],
  )

  // A code or text file saved from its tab. A Typst note saved from its raw
  // source gives its other tab the new text in place.
  const fileSaved = useCallback(
    (path: string, text: string, source: boolean) => {
      shareSaved(path, text)
      if (source) dispatch({ type: "noteRewritten", path, text, of: "edits" })
      setContentRevision((revision) => revision + 1)
    },
    [dispatch, shareSaved],
  )

  // What a plugin's page writes in a text file reaches the tabs with that file,
  // as what another tab saves does.
  useEffect(
    () =>
      frameWrites.subscribe((path, text) => {
        shareSaved(path, text)
        dispatch({ type: "noteRewritten", path, text, of: "edits" })
        setContentRevision((revision) => revision + 1)
      }),
    [frameWrites, dispatch, shareSaved],
  )

  /** Has the tab of the note at `path`, if any, take its text as it is now. */
  const rereadNote = useCallback(
    async (path: string) => {
      const text = await client?.readNote(path)
      if (text === undefined) return
      updateOpenings(openings.current, path, text)
      dispatch({ type: "updateNoteText", path, text })
    },
    [client, dispatch],
  )

  // The watcher's sweep (issue #60): an open note that changed outside
  // Rocky takes the new text; a note that was deleted closes, as trashed
  // ones do. The tree refreshes itself in `VaultSidebar`.
  const watching = openVaultRef !== undefined || changing
  const catchUpRef = useRef<() => Promise<void>>(async () => {})
  useEffect(() => {
    // From before the vault is read, so that no change after that is missed.
    if (!client?.watchVault || !watching) return
    return client.watchVault((delta) => {
      // What comes while the tabs are read again is read along with them.
      if (delta.changed.includes("") || missed.any()) {
        void catchUpRef.current()
        return
      }
      setContentRevision((revision) => revision + 1)
      // A dependency need not be open itself: invalidate it and recompile every
      // open note that uses it. This includes images and other non-note files.
      void refreshDependents([
        ...delta.added,
        ...delta.changed,
        ...delta.removed,
      ])
      if (
        [...delta.added, ...delta.changed].some((path) =>
          path.toLowerCase().endsWith(".pdf"),
        )
      ) {
        syncPdfText(settingsRef.current)
      }
      for (const path of delta.changed) {
        // Code and text tabs (and a note's raw source) read the file again.
        dispatch({ type: "reloadPluginFile", path })
        const isOpen =
          layoutPanels(layoutRef.current).some((panel) =>
            panel.tabs.some(
              (tab) => tab.id === path && tab.content.type === "note",
            ),
          ) ||
          // A Typst note on its way to a tab.
          [...openings.current].some(
            (opening) => opening.path === path && path.endsWith(".typ"),
          )
        if (!isOpen) continue
        // The note is gone after all: close it rather than show stale text.
        rereadNote(path).catch(() => dispatch({ type: "closePath", path }))
      }
      for (const path of delta.removed) {
        dispatch({ type: "closePath", path })
        setTrail((current) => withoutTrashed(current, path))
      }
    })
  }, [
    client,
    watching,
    missed,
    dispatch,
    refreshDependents,
    rereadNote,
    syncPdfText,
  ])

  // A server that goes away: what a tab saves then could undo what changed
  // meanwhile, so nothing is saved until `catchUp`.
  const connected = useRef(true)
  // When what could not be read again is tried once more.
  const nextTry = useRef<{ tries: number; timer?: number }>({ tries: 0 })
  useEffect(() => {
    if (!client?.watchConnection || !watching) return
    let was = false
    const stop = client.watchConnection((now) => {
      connected.current = now
      // One that was never there, as behind a proxy that lets no such
      // connection through, must not keep anything from being saved.
      if (was && !now) missed.away()
      was ||= now
      setDisconnected(!now)
    })
    return () => {
      stop()
      connected.current = true
      window.clearTimeout(nextTry.current.timer)
      nextTry.current = { tries: 0 }
      missed.caughtUp()
      setDisconnected(false)
    }
  }, [client, watching, missed])

  /**
   * The editor of the note shown in the focused panel. Every panel's editor
   * stays mounted, on a phone too, so the last one mounted may be another.
   */
  function focusedView(): EditorView | undefined {
    return views.current.get(focusedPath || SAMPLE_PATH)
  }

  /** Whether the focused panel shows a note to write in, or is about to. */
  const showsNote =
    (focusedPath !== "" && !isDrawingPath(focusedPath)) ||
    focusedTab?.id === SAMPLE_TAB_ID

  /** Runs `act` on the focused note's editor, once it is there. */
  function withFocusedView(act: (view: EditorView) => void) {
    const view = focusedView()
    if (view) act(view)
    else if (showsNote && !coveredNotes.current.has(focusedPath))
      awaitingEditor.current = {
        tabId: focusedTabId,
        path: focusedPath || SAMPLE_PATH,
        act,
      }
  }

  /** Opens the link picker at the focused note's cursor, as Ctrl+K does. */
  function insertLink() {
    withFocusedView((view) =>
      openLinkPicker(writingEditor(view), linkPickerHost),
    )
  }

  const showQuickOpen = useCallback(() => {
    if (!client) return
    setCommandsOpen(false)
    closePicker()
    setCandidates(undefined)
    setNotice(undefined)
    const opening = Symbol("quick open")
    setQuickOpen({ opening })
    const show = (list: QuickOpenList) => {
      if (list.titles === "read") listedVault.current = openVaultRef
      setQuickOpen((current) =>
        current?.opening === opening ? { opening, list } : current,
      )
    }
    const namesFirst = listedVault.current !== openVaultRef
    loadQuickOpenNotes(client, show, namesFirst).catch((cause: unknown) => {
      setQuickOpen((current) => {
        if (current?.opening !== opening) return current
        // Listed by name and path, the notes can still be opened.
        const { list } = current
        return list && { opening, list: { ...list, titles: "failed" } }
      })
      setNotice(`The vault's notes could not be read: ${String(cause)}`)
    })
  }, [client, openVaultRef, closePicker])

  const showCommands = useCallback(() => {
    extraToolCommand.current = false
    setQuickOpen(undefined)
    closePicker()
    setCandidates(undefined)
    nameFieldCommand.current = false
    setCommandsOpen(true)
  }, [closePicker])

  // Keybindings the plugins contribute (ADR-0029; Rocky's own are the core
  // plugin's: Ctrl+O quick open, Ctrl+P commands, Ctrl+B sidebar, with Cmd on
  // macOS). Listening at the window means they also work while CodeMirror has
  // focus; preventing a match's default keeps, for instance, the browser's
  // Print dialog closed for Ctrl+P. Editor-scoped keys are the editor's own.
  const runCommandRef = useRef<(runs: string, event?: KeyboardEvent) => void>(
    () => {},
  )
  useEffect(() => {
    runCommandRef.current = runCommand
  })
  useEffect(() => {
    const bindings = registry.keybindings.filter(
      (binding) => binding.scope === "app",
    )
    function onKeyDown(event: KeyboardEvent) {
      if (changingNow.current) return
      if (!(event.ctrlKey || event.metaKey)) return
      // Behind the sign-in screen, the app is out of use.
      if (windowBody.current?.closest("[inert]")) return
      // A shell in a terminal owns Ctrl+P, Ctrl+B and the rest; only the
      // Shift combinations (which shells don't use) reach the app.
      if (
        !event.shiftKey &&
        event.target instanceof Element &&
        event.target.closest("[data-terminal]")
      ) {
        return
      }
      const key = event.key.toLowerCase()
      const binding = bindings.find((candidate) => {
        const parts = candidate.key.toLowerCase().split("+")
        return (
          parts.at(-1) === key &&
          parts.includes("shift") === event.shiftKey &&
          parts.includes("alt") === event.altKey
        )
      })
      if (binding) runCommandRef.current(binding.runs, event)
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [registry.keybindings, windowBody, changingNow])

  /** The save slot of `panelId`, made on first use. */
  const saves = useTabSaves({
    layoutRef,
    dispatch,
    saveSlots,
    frameSaves,
    openFrames,
    lastSaves,
    moving,
    leavings,
    keptNow,
    setKept,
    shownTools,
    pluginOnRef,
    allowedNow,
    setNotice,
  })
  const {
    anyUnsaved,
    enterFields,
    flushDrawings,
    flushFor,
    keep,
    layoutDispatch,
    registerFrame,
    registerFrameSaves,
    registerSelectedFrame,
    saveAll,
    saveSlot,
    settleSaves,
  } = saves
  // Where a followed link leads in a spreadsheet whose page is not there yet.
  const pendingPlace = useRef<{ path: string; place: string }>(undefined)
  const registerPage = useCallback<typeof registerFrame>(
    (tabId, frame) => {
      registerFrame(tabId, frame)
      const pending = pendingPlace.current
      if (!frame || pending?.path !== frame.path()) return
      pendingPlace.current = undefined
      frame.goTo(pending.place)
    },
    [registerFrame],
  )
  const { whileMoving } = useVaultMoves({
    client,
    engine,
    layoutRef,
    dispatch,
    moving,
    openings,
    openFrames,
    views,
    writes,
    missed,
    connected,
    nextTry,
    catchUpRef,
    sidebarActions,
    trail,
    setTrail,
    setKept,
    setNotice,
    setContentRevision,
    followRename,
    syncPdfText: () => syncPdfText(settingsRef.current),
    saves,
  })
  const { activateTab, go, open, openPluginFile, openSource, turn } =
    useOpening({
      client,
      layoutRef,
      moving,
      openings,
      leavings,
      trail,
      setTrail,
      saves,
      closeCover,
      closeVault,
      clearMessages: () => {
        setCandidates(undefined)
        setNotice(undefined)
      },
      typeOf,
      setNotice,
    })

  /** What the plugins that are on open the file at `path` as. */
  function typeOf(path: string) {
    return documentTypeAt(plugins, path, (id) =>
      pluginEnabled(settings?.enabledPlugins, id),
    )
  }

  /** Shows the picker instead of the vault Rocky is still starting on. */
  function leaveStart() {
    start.leave()
    restoreRun.current += 1
    layoutBaseline.current = undefined
    vaultOpening.changed(false)
    if (narrow) showTool("files")
  }

  /** Leaves the open vault, whose tabs are saved, for the start page. */
  async function closeVault() {
    // The closing vault keeps the layout it was left with; the next one
    // starts from the default until its own is restored.
    await flushLayout()
    restoreRun.current += 1
    layoutBaseline.current = undefined
    setShortcut(undefined)
    setOpenVaultRef(undefined)
    setSettings(undefined)
    setSnippets([])
    setKept(() => [])
    setDisallowed([])
    setToolsLeft([])
    setTrail({ paths: [], at: -1 })
    setLayoutState(initialLayout(buildRegistry(plugins, undefined).tools))
  }

  function chooseShortcutFolder(url: string) {
    if (!client) return
    const request = { url }
    setShortcut(request)
    setNotice(undefined)
    void client.tree().then(
      (tree) => {
        const folders: CommandDialogEntry[] = []
        function addFolder(node: TreeNode) {
          if (node.kind !== "folder") return
          folders.push({ id: node.path, label: node.path || "Vault root" })
          node.children.forEach(addFolder)
        }
        addFolder(tree)
        setShortcut((current) =>
          current === request ? { url, folders } : current,
        )
      },
      (cause: unknown) => {
        setShortcut((current) => (current === request ? undefined : current))
        setNotice(`The vault folders could not be read: ${String(cause)}`)
      },
    )
  }

  async function saveShortcut(folder: string, url: string) {
    setShortcut(undefined)
    if (!client) return
    const contents = serializeInternetShortcut(url)
    if (!contents) return
    const host = new URL(url).hostname
      .replace(/[^a-z0-9.-]/gi, "_")
      .slice(0, 120)
    const stem = `Web page - ${host}`
    try {
      for (let attempt = 1; attempt <= 100; attempt++) {
        const suffix = attempt === 1 ? "" : ` ${attempt}`
        try {
          await client.createFile(folder, `${stem}${suffix}.url`, contents)
        } catch (cause) {
          if (cause instanceof ClientError && cause.code === "AlreadyExists") {
            continue
          }
          throw cause
        }
        await sidebarActions.current?.refreshTree()
        return
      }
      setNotice("No available filename for the web shortcut")
    } catch (cause) {
      setNotice(`The web shortcut could not be saved: ${String(cause)}`)
    }
  }

  /** Opens a vault shortcut from the tree, a path link or another tool. */
  async function openShortcut(path: string) {
    if (!client) return
    setCandidates(undefined)
    setNotice(undefined)
    try {
      const bytes = await client.readFile(path)
      const url = bytes && parseInternetShortcut(bytes)
      if (!url) {
        setNotice(`${path} does not contain a valid HTTP or HTTPS shortcut`)
        return
      }
      if (webPagesOn) {
        closeCover()
        layoutDispatch({ type: "openWebPage", url })
      } else if (openExternal) {
        await openExternal(url)
      } else {
        window.open(url, "_blank", "noopener,noreferrer")
      }
    } catch (cause) {
      setNotice(`${path} could not be opened: ${String(cause)}`)
    }
  }

  /**
   * Opens the note at vault path `path`, as a link to it was followed.
   * `newTab` opens it in a tab of its own, which stays. False when no tab here
   * shows it now.
   */
  async function openPath(
    path: string,
    newTab = false,
    own = turn(newTab),
  ): Promise<boolean> {
    if (!client) return false
    if (isInternetShortcut(path)) {
      await openShortcut(path)
      return false
    }
    const documentType = typeOf(path)
    if (documentType) {
      return openPluginFile(
        {
          path,
          name: path.slice(path.lastIndexOf("/") + 1),
        },
        documentType.pluginId,
        documentType.id,
        newTab,
        own,
      )
    }
    if (!path.endsWith(".typ")) {
      if (client.openFile) {
        if (!(await settleSaves())) return false
        await client.openFile(path)
      } else {
        setNotice(`${path} is not a note; it cannot be opened here`)
      }
      return false
    }
    if (!(await settleSaves())) return false
    const name = noteNameOf(path)
    return open({ path, name }, newTab, own)
  }

  /**
   * Opens the spreadsheet at `path` and shows `place` in it, the part of the
   * link after `#`.
   */
  async function openSheetAt(
    path: string,
    place: string,
    newTab: boolean,
    own: ReturnType<typeof turn>,
  ) {
    const jump = { path, place }
    pendingPlace.current = jump
    const drop = () => {
      if (pendingPlace.current === jump) pendingPlace.current = undefined
    }
    try {
      if (!(await openPath(path, newTab, own))) return drop()
    } catch (cause) {
      drop()
      throw cause
    }
    // A page that is there takes it now, one on its way as it registers.
    if (pendingPlace.current !== jump) return
    for (const frame of openFrames.current.values())
      if (frame.path() === path) {
        frame.goTo(place)
        drop()
      }
    setTimeout(drop, JUMP_WAIT_MS)
  }

  /** Opens the note at `path` and goes to a place in it, when given one. */
  async function openAt(
    path: string,
    visit?: Jump["visit"] | null,
    newTab = false,
    own = turn(newTab),
  ) {
    // Nothing opens while an edit cannot be saved, so nothing may wait for it.
    if (!(await settleSaves())) return
    const jump: Jump | undefined = visit ? { path, visit } : undefined
    pendingJump.current = jump
    const drop = () => {
      if (pendingJump.current === jump) pendingJump.current = undefined
    }
    try {
      if (!(await openPath(path, newTab, own))) drop()
    } catch (cause) {
      drop()
      throw cause
    }
    if (!jump || pendingJump.current !== jump) return
    // An already-open editor does not report its view again, so jump now; a
    // newly opened one jumps in `reportView` once it has mounted. So does one
    // about to replace the open one, as the note is read again.
    const view = views.current.get(path)
    if (view && jump.view !== view) visitNow(jump, view)
    setTimeout(drop, JUMP_WAIT_MS)
  }

  /**
   * Follows a clicked vault link: opens it, or lists its candidates.
   * `newTab` (a Ctrl+click or a middle-click) opens it in a tab that stays.
   */
  async function followLink(
    panelId: string,
    target: string,
    chip: LinkPlace,
    newTab: boolean,
    sourcePath?: string,
  ) {
    if (!client) return
    const panel = layoutPanels(layoutState).find((p) => p.id === panelId)
    const activeTab = panel?.tabs.find((tab) => tab.id === panel.activeTabId)
    const from = sourcePath ?? (activeTab && notePathOf(activeTab))
    if (!from) return
    const own = turn(newTab)
    setNotice(undefined)
    setCandidates(undefined)
    const link = await client.resolveLink(from, target)
    if (link.status === "resolved") {
      const { heading } = link
      const hash = target.indexOf("#")
      if (hash >= 0 && isSpreadsheetPath(link.path) && typeOf(link.path))
        return openSheetAt(link.path, target.slice(hash + 1), newTab, own)
      return openAt(
        link.path,
        heading && ((view) => scrollToHeading(view, heading.offset)),
        newTab,
        own,
      )
    }
    if (link.status === "missing") {
      setCandidates(undefined)
      return setNotice(`Nothing in the vault matches "${target}"`)
    }
    const { left: x, bottom: y } = chip.getBoundingClientRect()
    setCandidates({ paths: link.candidates, newTab, x, y })
  }

  function follow(...link: Parameters<typeof followLink>) {
    followLink(...link).catch((cause: unknown) => setNotice(String(cause)))
  }

  /** Follows a rename of `from` to `to` through the history and the tabs. */
  function followRename(from: string, to: string) {
    if (!client) return
    setTrail((current) => withRename(current, from, to))
    dispatch({ type: "renamePath", from, to })
  }

  /**
   * Closes what covers a phone's screen. The focus goes back to the main
   * panel shown, so that is where the next note opens.
   */
  function closeCover() {
    if (!narrow) return
    phone.close()
    if (!layoutState.main.panels.some(({ id }) => id === focusedPanel?.id)) {
      dispatch({ type: "focusPanel", panelId: phone.shownPanelId })
    }
  }

  /**
   * Shows a sidebar tool, expanding the sidebar or drawer when necessary, and
   * then runs `then`: not when an edit that cannot be saved is in its place.
   */
  function showTool(toolId: ToolId, then: () => void = nothing) {
    const shown = layoutDispatch({ type: "activateSidebarTool", toolId })
    if (shown === true) then()
    else void shown.then((done) => done && then())
    const edge = tabSidebarEdge(layoutRef.current, toolTabId(toolId)) ?? "left"
    if (narrow) phone.openDrawer(edge)
    else dispatch({ type: "setSidebarCollapsed", edge, collapsed: false })
  }

  // The commands the plugins contribute (ADR-0029) name what each one runs;
  // this is where Rocky's built-in actions are, by the name a manifest uses.
  // Commands that need an open vault or a navigation destination stay visible
  // but disabled, so the palette is a stable inventory of what Rocky can do.
  const terminalsOffered =
    terminals !== undefined &&
    client !== undefined &&
    openVaultRef !== undefined &&
    openVaultRef.kind !== "server"
  const showToolPrefix = "show-tool:"
  const newToolPrefix = "new-tool-instance:"

  const currentWebUrl =
    focusedTab?.content.type === "web-page" ? focusedTab.content.url : undefined

  /**
   * How the built-in command `runs` shows in the palette: whether it is
   * disabled, a title that follows state, or hidden (the palette itself).
   * Undefined for a command this version of Rocky cannot run.
   */
  function commandState(
    runs: string,
  ): { disabled?: boolean; title?: string; hidden?: boolean } | undefined {
    if (runs.startsWith(showToolPrefix) || runs.startsWith(newToolPrefix)) {
      return { disabled: !client }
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
      case "insert-table":
        return { disabled: !client || !focusedMarkdown }
      case "command-palette":
        return { hidden: true }
      case "back":
        return { disabled: trail.at < 1 }
      case "forward":
        return { disabled: trail.at >= trail.paths.length - 1 }
      case "split-panel":
        return {}
      case "close-tab":
        return { disabled: !focusedPanel?.activeTabId }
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
    if (edge && event?.repeat) return
    extraToolCommand.current = runs.startsWith(newToolPrefix)
    nameFieldCommand.current = NAME_FIELD_COMMANDS.has(runs)
    setCommandsOpen(false)
    if (!state || state.disabled) return
    if (runs.startsWith(showToolPrefix)) {
      showTool(runs.slice(showToolPrefix.length))
      return
    }
    if (runs.startsWith(newToolPrefix)) {
      closeCover()
      layoutDispatch({
        type: "openExtraTool",
        toolId: runs.slice(newToolPrefix.length),
      })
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
      case "insert-table":
        withFocusedView(insertTable)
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
      case "close-tab":
        if (focusedPanel?.activeTabId) {
          layoutDispatch({ type: "closeTab", tabId: focusedPanel.activeTabId })
        }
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

  const snippetStyleKey = snippets
    .filter((snippet) => settings?.snippets.includes(snippet.name))
    .map((snippet) => `${snippet.name}\0${snippet.css}`)
    .join("\0")

  // Closing the window keeps to the rule for closing a tab: what cannot be
  // saved, or not yet, keeps it open, unless the user would rather lose it.
  const closingNow = useRef(false)
  const leave = async (close: () => Promise<void>) => {
    if (closingNow.current) return
    closingNow.current = true
    try {
      const layoutSaved = flushLayout()
      let stuck = await saveAll()
      await inTime(layoutSaved, undefined)
      // What was edited meanwhile, in a tab that was done sooner. A page that
      // goes on saying it has edits, though it saved each time, is not heard.
      for (let more = 0; more < 3; more++) {
        enterFields()
        if (stuck.length > 0 || !anyUnsaved()) break
        stuck = await saveAll()
      }
      if (stuck.length > 0) {
        keep(stuck)
        const texts = stuck.map((tab) => keptText(tab))
        const reasons = stuck.map(({ tabId }, at) => {
          const text = texts[at]
          const alike = texts.filter((one) => one === text).length > 1
          return { tabId, text: alike ? `${text} (${tabId})` : text }
        })
        setClosing({ reasons, close })
        return
      }
      await close()
    } finally {
      closingNow.current = false
    }
  }

  const closeWindow = () => void leave(async () => appWindow?.close())
  const closeWindowRef = useRef<() => void>(nothing)
  useEffect(() => {
    closeWindowRef.current = closeWindow
  })
  useEffect(
    () => appWindow?.watchClose(() => closeWindowRef.current()),
    [appWindow, closeWindowRef],
  )
  useLeavingPage({
    anyUnsaved,
    enterFields,
    flushLayout,
    frameSaves,
    saveSlots,
  })

  /** One tool's content. PanelView keeps inactive tools mounted and hidden. */
  function renderTool(tab: Tab, active: boolean) {
    if (!client || !frameClient || tab.content.type !== "tool") return null
    // The tool's plugin picked the built-in view that shows it (ADR-0029).
    const { toolId } = tab.content
    const tool = shownTools.find((candidate) => candidate.id === toolId)
    if (!tool) return null
    switch (tool.view) {
      case "files":
        return (
          <VaultSidebar
            client={client}
            initialVault={openVaultRef}
            plugins={plugins}
            settingsPlugins={knownPlugins}
            installedPlugins={installed}
            platform={platform}
            appWindow={
              appWindow && {
                host: appWindow,
                restart: () => leave(() => appWindow.restart()),
              }
            }
            // The permanent tree reads and changes them; the others follow.
            settings={tab.content.permanent ? undefined : settings}
            onVaultOpening={
              tab.content.permanent ? vaultOpening.changed : undefined
            }
            onVaultFailed={vaultOpening.failed}
            starting={tab.content.permanent && start.starting}
            startLeft={start.left}
            onVaultRemembered={lastVault.opened}
            onVaultRemoved={lastVault.removed}
            onStarted={({ failed }) => {
              start.end()
              // On a phone the picker, and why it is there, is in a drawer.
              if (failed && narrow) showTool(toolId)
            }}
            offerProfile={tab.content.permanent && offerProfile}
            onOfferProfile={tab.content.permanent ? setOfferProfile : undefined}
            onVaultOpen={async (ref, vaultSettings) => {
              if (tab.content.type === "tool" && tab.content.permanent) {
                const run = restoreRun.current + 1
                await restoreVaultLayout(ref, vaultSettings)
                // Left meanwhile, or another one is opening.
                if (run !== restoreRun.current) return
              }
              setOpenVaultRef(ref)
              listedVault.current = undefined
            }}
            activePath={openFilePath}
            root={tab.content.root ?? ""}
            onRootChange={(root) =>
              dispatch({ type: "setToolRoot", tabId: tab.id, root })
            }
            pickVault={pickVault}
            pickVaultLabel={pickVaultLabel}
            offerBrowserVault={offerBrowserVault}
            onOpenNote={open}
            onNoteCreated={(path) => {
              createdNote.current = path
              setContentRevision((revision) => revision + 1)
            }}
            onOpenInternetShortcut={openShortcut}
            onOpenPluginFile={(file, pluginId, documentType, newTab) =>
              void openPluginFile(file, pluginId, documentType, newTab)
            }
            onBeforeRename={flushFor}
            onBeforeMove={flushFor}
            onBeforeRewrite={flushDrawings}
            whileMoving={whileMoving}
            onMoved={(from, to) => moving.current?.renames.push({ from, to })}
            onRewritten={(paths, of = "links") => {
              for (const path of paths) moving.current?.rewritten.set(path, of)
            }}
            onBeforeTrash={flushFor}
            onTrashed={(path) => {
              setTrail((current) => withoutTrashed(current, path))
              dispatch({ type: "closePath", path })
              setContentRevision((revision) => revision + 1)
            }}
            actionsRef={tab.content.permanent ? sidebarActions : undefined}
            onSettingsChanged={
              tab.content.permanent ? settingsChanged : undefined
            }
          />
        )
      case FRAME_VIEW: {
        const plugin = [...plugins, ...disallowed].find(
          (candidate) => candidate.id === tool.pluginId,
        )
        if (!plugin) return null
        return (
          <PluginFrame
            key={tab.id}
            plugin={plugin}
            client={frameClient}
            context={{ kind: "tool", toolId: tool.id }}
            theme={theme}
            pageFiles={framePages[plugin.id]}
            openExternal={openExternal}
            onVaultWrite={(path) =>
              dispatch({ type: "reloadPluginFile", path })
            }
            registerSaves={registerFrameSaves(tab.id)}
            onPickLink={(signal, ready) => pickFrameLink("", signal, ready)}
            onLinkStates={(links) => frameLinkStates("", links)}
            vaultRevision={contentRevision}
            styleKey={snippetStyleKey}
          />
        )
      }
      case "bookmarks":
        return (
          <BookmarksPanel
            client={client}
            vault={openVaultRef}
            onOpen={openShortcut}
          />
        )
      case "search":
        return (
          <SearchPanel
            client={client}
            query={tab.content.query ?? ""}
            onQueryChange={(query) =>
              dispatch({ type: "setToolQuery", tabId: tab.id, query })
            }
            active={active}
            revision={contentRevision}
            currentPath={focusedPath}
            onOpen={(path, place, newTab) =>
              void openAt(
                path,
                place && ((view) => showMatch(view, place)),
                newTab,
              ).catch((cause: unknown) => setNotice(String(cause)))
            }
          />
        )
      case "backlinks":
        return (
          <BacklinksPanel
            client={client}
            path={focusedPath}
            active={active}
            revision={contentRevision}
            onOpen={(path, newTab) => void openPath(path, newTab)}
          />
        )
      case "toc":
        return (
          <TocPanel
            client={client}
            path={focusedPath}
            active={active}
            revision={contentRevision}
            getCaret={() => {
              const state = views.current.get(focusedPath)?.state
              return state && toFileOffset(state, state.selection.main.head)
            }}
            onJump={(offset) => {
              const view = focusedView()
              if (view) scrollToHeading(view, offset)
              closeCover()
            }}
          />
        )
    }
  }

  /** Renders a main-zone or sidebar panel with the same editing and DnD wiring. */
  /** A file tab whose document type shows a plugin's frame. */
  function renderPluginFile(tab: Tab, panelId: string) {
    if (tab.content.type !== "plugin-file") return null
    const { pluginId, documentType, file } = tab.content
    const onEdit = tab.temporary
      ? () => layoutDispatch({ type: "keepTab", tabId: tab.id })
      : undefined
    if (file.outside && selectedFiles) {
      if (pluginId === "core" && documentType === "typst" && engine)
        return (
          <SelectedTypstTab
            key={tab.id}
            selected={selectedFiles}
            file={file}
            engine={engine}
            theme={theme}
            saveRef={saveSlot(panelId)}
            onEdit={onEdit}
            onOpenWebLink={openWebLink}
          />
        )
      const view = plugins
        .find((p) => p.id === pluginId)
        ?.contributes.documentTypes.find((t) => t.id === documentType)?.view
      if (pluginId === "markdown" && documentType === "markdown" && client)
        return (
          <SelectedMarkdownTab
            key={tab.id}
            client={client}
            selected={selectedFiles}
            file={file}
            saveRef={saveSlot(panelId)}
            onEdit={onEdit}
            onOpenWebLink={openWebLink}
          />
        )
      if (view === "image")
        return (
          <ImageTab key={tab.id} file={file} readFile={selectedFiles.read} />
        )
      if (view === "pdf")
        return (
          <PdfTab
            key={tab.id}
            file={file}
            readFile={selectedFiles.read}
            load={pdfLoader}
          />
        )
      if (view === FRAME_VIEW && client) {
        const plugin = plugins.find((p) => p.id === pluginId)
        if (!plugin) return null
        return (
          <FileFrame
            key={tab.id}
            tabId={tab.id}
            path={file.name}
            register={registerSelectedFrame}
            plugin={plugin}
            client={selectedFrameClient(
              client,
              selectedFiles,
              file.path,
              file.name,
            )}
            propertiesHost={pluginId === "excalidraw" ? client : undefined}
            propertyLinks={{ onOpenWebLink: openWebLink }}
            theme={theme}
            pageFiles={framePages[plugin.id]}
            openExternal={openExternal}
            onEdit={onEdit}
            // A file on its own has no vault to look for notes in.
            onOpenLink={
              PAGES_WITH_LINKS.has(pluginId)
                ? (link) =>
                    openDrawingLink(link, {
                      follow: () => {},
                      openWeb: openWebLink,
                    })
                : undefined
            }
          />
        )
      }
      return (
        <CodeTab
          key={tab.id}
          file={file}
          saveRef={saveSlot(panelId)}
          onEdit={onEdit}
          read={async (id) =>
            editableText(await selectedFiles.read(id), file.name)
          }
          write={(id, text) => writeSelectedText(selectedFiles, id, text)}
        />
      )
    }
    if (!client || !frameClient) return null
    const plugin = [...plugins, ...disallowed].find(
      (candidate) => candidate.id === pluginId,
    )
    const view = plugin?.contributes.documentTypes.find(
      (candidate) => candidate.id === documentType,
    )?.view
    if (!plugin || view !== FRAME_VIEW) return null
    const isDrawing = pluginId === "excalidraw"
    return (
      <FileFrame
        key={tabView(tab)}
        tabId={tab.id}
        path={file.path}
        revision={tab.content.revision}
        register={registerPage}
        plugin={plugin}
        client={frameClient}
        propertiesHost={isDrawing ? frameClient : undefined}
        propertyLinks={{
          client,
          writes,
          onFollowLink: (target, place, newTab) =>
            follow(panelId, target, place, newTab, file.path),
          onOpenWebLink: openWebLink,
          onPickLink: openPicker,
        }}
        theme={theme}
        pageFiles={framePages[plugin.id]}
        openExternal={openExternal}
        onVaultWrite={(path) => dispatch({ type: "reloadPluginFile", path })}
        onPickLink={(signal, ready) => pickFrameLink(file.path, signal, ready)}
        onLinkStates={(links) => frameLinkStates(file.path, links)}
        vaultRevision={contentRevision}
        styleKey={snippetStyleKey}
        onEdit={onEdit}
        onOpenLink={
          PAGES_WITH_LINKS.has(pluginId)
            ? (link) =>
                openDrawingLink(link, {
                  follow: (target, place, newTab) =>
                    follow(panelId, target, place, newTab, file.path),
                  openWeb: openWebLink,
                })
            : undefined
        }
      />
    )
  }

  /** A terminal tab: its controller is made on first render and kept. */
  function renderTerminal(tab: Tab, active: boolean) {
    if (!terminals || !terminalKit || tab.content.type !== "terminal") {
      return null
    }
    let controller = terminalControllers.current.get(tab.id)
    if (!controller) {
      controller = terminalKit.createTerminalController({
        host: terminals,
        cwd: tab.content.cwd,
        theme,
      })
      terminalControllers.current.set(tab.id, controller)
    }
    return <terminalKit.TerminalTab controller={controller} active={active} />
  }

  /**
   * An `http(s)` link was clicked in a note (issue #101). With the web page
   * plugin on, it opens a Rocky tab, or the system browser when Ctrl, Cmd or
   * Shift was held. Otherwise the link is left to the browser, as before.
   */
  function openWebLink(url: string, system: boolean): boolean {
    if (!webPagesOn) return false
    if (system) {
      if (!openExternal) return false
      void openExternal(url)
      return true
    }
    closeCover()
    layoutDispatch({ type: "openWebPage", url })
    return true
  }

  /** A web page tab; its webview is a native view over the tab's area. */
  function renderWebPage(tab: Tab, active: boolean) {
    if (!webPages || !webPagesOn || tab.content.type !== "web-page") return null
    return (
      <WebPageTab
        key={tab.id}
        tabId={tab.id}
        url={tab.content.url}
        host={webPages}
        active={active}
        dispatch={dispatch}
        onNewWindow={(url) => layoutDispatch({ type: "openWebPage", url })}
        openExternal={openExternal}
      />
    )
  }

  const sameNameDetails = tabDetails(
    layoutPanels(layoutState).flatMap((panel) => panel.tabs),
    shownTools,
  )
  /** The keybind a command has now, as shown: `Ctrl+O`. */
  const keybindOf = (id: string) =>
    registry.commands.find((command) => command.id === id)?.shortcut

  /** The keybind that toggles a sidebar, as shown: `Ctrl+B`. */
  const toggleKeybindOf = (edge: SidebarEdge) =>
    registry.commands.find(
      (command) => sidebarCommandEdges.get(command.id) === edge,
    )?.shortcut

  // A note left behind another tab tells of its edits itself, once shown.
  const keptShown = keptTabs.filter(
    ({ tabId, covered }) =>
      !covered ||
      layoutPanels(layoutState).some((panel) =>
        panel.tabs.some(
          ({ id, content }) =>
            id === tabId &&
            content.type === "note" &&
            content.unsaved !== undefined,
        ),
      ),
  )

  const ownFrame = appWindow && appWindow.frame !== "native"
  // A window as narrow as a phone has no row of tabs to hold the controls.
  const titleBar = ownFrame && (appWindow.frame === "rocky" || narrow)
  const controlsInRow = ownFrame && !titleBar
  const controlsInset = controlsInRow ? WINDOW_CONTROLS_WIDTH : 0

  // The other sidebars' toggles stand in the window's top right corner, over
  // the tab strip that reaches it.
  const toggles = narrow
    ? []
    : (["top", "bottom", "right"] as const).flatMap((edge) => {
        const sidebar = layoutState.sidebars[edge]
        return client && sidebar ? [{ edge, collapsed: sidebar.collapsed }] : []
      })
  const cornerEdge = (["top", "right"] as const).find(
    (edge) => layoutState.sidebars[edge]?.collapsed === false,
  )
  const cornerPanelId = cornerPanel(
    zoneTiling(
      (cornerEdge && layoutState.sidebars[cornerEdge]) ?? layoutState.main,
      cornerEdge ?? "main",
    ),
  )

  // The panels whose tab strips are the window's top row.
  const topZones = (
    layoutState.sidebars.top?.collapsed === false
      ? (["top"] as const)
      : (["left", "main", "right"] as const)
  ).filter(
    (key) => key === "main" || layoutState.sidebars[key]?.collapsed === false,
  )
  const topPanelIds = new Set(
    topZones.flatMap((key) => {
      const zone = key === "main" ? layoutState.main : layoutState.sidebars[key]
      return zone ? topPanels(zoneTiling(zone, key)) : []
    }),
  )

  const leftSidebar = client ? layoutState.sidebars.left : undefined
  const ribbon = (
    <Ribbon
      toggle={
        narrow
          ? undefined
          : leftSidebar && (
              <SidebarToggle
                edge="left"
                collapsed={leftSidebar.collapsed}
                shortcut={toggleKeybindOf("left")}
                onToggle={() => toggleSidebar("left")}
              />
            )
      }
      movesWindow={controlsInRow}
      disconnected={disconnected}
      theme={theme}
      onToggleTheme={toggleTheme}
      // There while a vault opens, so that the others don't move as it is ready.
      {...((openVaultRef || changing) && {
        onCommandPalette: showCommands,
        commandPaletteKeybind: keybindOf("command-palette"),
        onTrash: () => runCommand("trash"),
        onSettings: () => runCommand("workspace-settings"),
        onSwitchVault: () => runCommand("switch-vault"),
        switchVaultKeybind: keybindOf("switch-vault"),
      })}
    >
      {leftSidebar?.panels.map((panel, index) => (
        <TabStrip
          key={panel.id}
          panel={panel}
          edge="left"
          label={index === 0 ? "Tools" : `Tabs of ${panelLabel(index, "left")}`}
          tools={shownTools}
          details={sameNameDetails}
          focused={panel.id === layoutState.focusedPanelId}
          collapsed={!narrow && leftSidebar.collapsed}
          draggedTabId={draggedTabId}
          dispatch={layoutDispatch}
          onPressTab={tabDrag.press}
          onActivate={(panelId, tabId) => {
            void activateTab(panelId, tabId)
            // The ribbon stays when its sidebar collapses; a tool brings it back.
            if (!narrow && leftSidebar.collapsed) toggleSidebar("left")
          }}
        />
      ))}
    </Ribbon>
  )

  const history = client && {
    canGoBack: trail.at > 0,
    canGoForward: trail.at < trail.paths.length - 1,
    go: (step: -1 | 1) => void go(step),
  }

  function renderPanel(panel: Panel, index: number, edge?: SidebarEdge) {
    return (
      <PanelView
        key={panel.id}
        panel={panel}
        index={index}
        edge={edge}
        renderTool={renderTool}
        renderTerminal={renderTerminal}
        renderPluginFile={(tab) => renderPluginFile(tab, panel.id)}
        renderWebPage={renderWebPage}
        pdfLoader={pdfLoader}
        documentView={(pluginId, documentType) =>
          plugins
            .find((plugin) => plugin.id === pluginId)
            ?.contributes.documentTypes.find(
              (candidate) => candidate.id === documentType,
            )?.view
        }
        tools={shownTools}
        drawings={drawings}
        tables={tables}
        writes={writes}
        tabDetails={sameNameDetails}
        focused={panel.id === layoutState.focusedPanelId}
        engine={engine}
        client={client}
        theme={theme}
        saveSlot={saveSlot(panel.id)}
        endInset={
          panel.id === cornerPanelId
            ? togglesWidth(toggles.length) +
              (controlsInRow ? controlsInset + WINDOW_GRIP : 0)
            : 0
        }
        movesWindow={controlsInRow && topPanelIds.has(panel.id)}
        dispatch={layoutDispatch}
        draggedTabId={draggedTabId}
        onPressTab={tabDrag.press}
        onActivate={activateTab}
        onOpenWebLink={openWebLink}
        onFollowLink={(target, chip, newTab, sourcePath) =>
          follow(panel.id, target, chip, newTab, sourcePath)
        }
        onNewNote={() => runCommand("new-note")}
        onSwitchVault={() => runCommand("switch-vault")}
        onQuickOpen={showQuickOpen}
        onCommandPalette={() => runCommand("command-palette")}
        keybinds={{
          newNote: keybindOf("new-note"),
          quickOpen: keybindOf("quick-open"),
          commandPalette: keybindOf("command-palette"),
          switchVault: keybindOf("switch-vault"),
        }}
        linkPicker={linkPicker}
        onPickLink={openPicker}
        linkDropHost={linkDropHost}
        doubleBracket={settings?.doubleBracket ?? false}
        styleKey={snippetStyleKey}
        onView={reportView}
        onSaved={noteSaved}
        onLeave={noteLeft}
        onFileSaved={fileSaved}
      />
    )
  }

  const windowTab = focusedPanel?.tabs.find(
    (tab) => tab.id === focusedPanel.activeTabId,
  )
  const windowTitle = windowTab
    ? `${tabTitle(windowTab, shownTools)} - Rocky`
    : "Rocky"

  const mainColumns = narrow
    ? 1
    : tilesAcross(zoneTiling(layoutState.main, "main"), "row")

  function toggleSidebar(edge: SidebarEdge) {
    const sidebar = layoutState.sidebars[edge]
    if (!sidebar) return
    if (narrow) {
      if (phone.drawer === edge) closeCover()
      else phone.openDrawer(edge)
    } else {
      dispatch({
        type: "setSidebarCollapsed",
        edge,
        collapsed: !sidebar.collapsed,
      })
    }
  }

  function renderSidebar(edge: SidebarEdge) {
    const sidebar = layoutState.sidebars[edge]
    if (!client || !sidebar) return null
    return (
      <SidebarView
        edge={edge}
        sidebar={sidebar}
        mainColumns={mainColumns}
        narrow={narrow}
        drawerOpen={phone.drawer === edge}
        drawerStill={phone.still}
        swipeOpens={!phone.covered}
        onResize={(sizes) => dispatch({ type: "resizeSidebars", sizes })}
        onOpenDrawer={() => phone.openDrawer(edge)}
        onCloseDrawer={closeCover}
        ribbon={edge === "left" ? ribbon : undefined}
      >
        <ZoneView
          zone={sidebar}
          zoneKey={edge}
          name={`${edge} sidebar`}
          onResize={(change) => dispatch({ type: "resizeTiles", ...change })}
        >
          {(panel, index) => renderPanel(panel, index, edge)}
        </ZoneView>
      </SidebarView>
    )
  }

  return (
    <NoteHistoryContext value={history}>
      {/* Outside the shell, which is inert while a vault opens. */}
      {titleBar && (
        <TitleBar host={appWindow} title={windowTitle} onClose={closeWindow} />
      )}
      {controlsInRow && (
        <WindowControls
          host={appWindow}
          onClose={closeWindow}
          className="fixed top-0 right-0 z-30"
        />
      )}
      <Toaster theme={theme} />
      <div
        data-shell
        // What the panels hold hides until the vault is there. At the start it
        // is first unknown whether there is one, which decides the ribbon's end.
        data-vault-opening={
          outOfUse && !openVaultRef
            ? changing
              ? "known"
              : "unknown"
            : undefined
        }
        data-phone={narrow || undefined}
        className="bg-chrome flex h-(--app-height) overflow-hidden pt-(--safe-top) pr-(--safe-right) pb-(--safe-bottom) pl-(--safe-left)"
        // What keeps clear of a phone's notch keeps clear of the title bar too.
        style={
          (titleBar
            ? {
                "--safe-top": `${TITLE_BAR_HEIGHT}px`,
              }
            : {}) as CSSProperties
        }
        inert={outOfUse}
        aria-busy={outOfUse}
      >
        <SnippetStyles snippets={snippets} enabled={settings?.snippets ?? []} />
        {!narrow && ribbon}
        <div
          ref={windowBody}
          data-window-body
          className="relative flex min-h-0 min-w-0 flex-1 flex-col"
        >
          <SidebarToggles
            sidebars={toggles}
            endInset={controlsInset}
            shortcutOf={toggleKeybindOf}
            onToggle={toggleSidebar}
          />
          {renderSidebar("top")}
          {/* The middle gives way only once the sidebars are at their least. */}
          <div
            data-zone="middle"
            className="flex min-h-(--zone-min) min-w-0 grow basis-(--zone-size) overflow-hidden"
            style={
              {
                "--zone-size": `${middleComfort("y")}px`,
                "--zone-min": minimumCss(middleMinimum("y")),
              } as CSSProperties
            }
          >
            {renderSidebar("left")}
            <main
              data-zone="middle"
              inert={phone.covered}
              className="flex min-h-0 min-w-(--zone-min) grow basis-(--zone-size) flex-col overflow-hidden"
              style={
                {
                  "--zone-size": `${middleComfort("x", mainColumns)}px`,
                  "--zone-min": minimumCss(middleMinimum("x")),
                } as CSSProperties
              }
            >
              {narrow && (
                <PhoneBar
                  edges={
                    client
                      ? SIDEBAR_EDGES.filter(
                          (edge) => layoutState.sidebars[edge],
                        )
                      : []
                  }
                  drawer={phone.drawer}
                  panels={layoutState.main.panels}
                  shownPanelId={phone.shownPanelId}
                  tools={shownTools}
                  switcherOpen={phone.switcherOpen}
                  actions={
                    <>
                      {client && (
                        <Button
                          variant="ghost"
                          className="size-11"
                          aria-label="Insert link"
                          title="Insert link"
                          disabled={!showsNote}
                          onClick={insertLink}
                        >
                          <LinkIcon aria-hidden />
                        </Button>
                      )}
                      {/* The ribbon is in the left drawer. Without one, the
                          command palette has all that the ribbon does. */}
                      {!leftSidebar &&
                        (openVaultRef ? (
                          <Button
                            variant="ghost"
                            className="size-11"
                            aria-label="Command palette"
                            title="Command palette"
                            onClick={showCommands}
                          >
                            <CommandIcon aria-hidden />
                          </Button>
                        ) : (
                          <ThemeButton
                            theme={theme}
                            onToggleTheme={toggleTheme}
                          />
                        ))}
                    </>
                  }
                  onOpenDrawer={phone.openDrawer}
                  onOpenSwitcher={phone.openSwitcher}
                />
              )}
              {/* On narrow screens the main zone shows one panel at a time. */}
              <ZoneView
                zone={layoutState.main}
                zoneKey="main"
                name="main zone"
                only={narrow ? phone.shownPanelId : undefined}
                onResize={(change) =>
                  dispatch({ type: "resizeTiles", ...change })
                }
              >
                {(panel, index) => renderPanel(panel, index)}
              </ZoneView>
              {(notice || lastVault.problem || keptShown.length > 0) && (
                <output className="text-muted-foreground mx-auto max-w-3xl shrink-0 px-6 text-sm">
                  {notice && <p>{notice}</p>}
                  {lastVault.problem && <p>{lastVault.problem}</p>}
                  {keptShown.map((tab) => (
                    <p key={tab.tabId}>
                      {keptText(
                        tab,
                        tab.outlived !== undefined && !pluginOn(tab.outlived),
                      )}
                    </p>
                  ))}
                </output>
              )}
            </main>
            {renderSidebar("right")}
          </div>
          {renderSidebar("bottom")}
          {candidates && (
            <ul
              aria-label="Link candidates"
              data-covers-web-pages
              className="bg-popover text-popover-foreground fixed top-(--y) left-(--x) z-50 min-w-48 rounded-md border p-1 shadow-md"
              style={
                {
                  "--x": `${candidates.x}px`,
                  "--y": `${candidates.y}px`,
                } as CSSProperties
              }
            >
              {candidates.paths.map((path) => (
                <li key={path}>
                  <button
                    type="button"
                    className="hover:bg-accent w-full rounded px-2 py-1 text-left text-sm"
                    {...opensOnClick(
                      (newTab) =>
                        void openPath(path, newTab || candidates.newTab),
                    )}
                  >
                    {path}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {picker && (
            <LinkPickerDialog
              open
              onOpenChange={(next) => !next && closePicker()}
              files={picker.files}
              loadHeadings={
                picker.request.headings === false
                  ? undefined
                  : (path) =>
                      clientRef.current?.noteHeadings(path) ??
                      Promise.resolve([])
              }
              onPick={(path, heading) => void pickLink(path, heading)}
              onReady={pickerReady}
            />
          )}
          {quickOpen && (
            <QuickOpenDialog
              list={quickOpen.list}
              onOpenChange={(next) => !next && setQuickOpen(undefined)}
              onPick={(path, newTab) => {
                setQuickOpen(undefined)
                void openPath(path, newTab).catch((cause: unknown) => {
                  setNotice(`The note could not be opened: ${String(cause)}`)
                })
              }}
            />
          )}
          {shortcut && (
            <CommandDialog
              open
              title="Save web page as shortcut"
              inputLabel="Filter folders"
              entries={shortcut.folders}
              emptyMessage="No folders match"
              onOpenChange={(next) => !next && setShortcut(undefined)}
              onPick={(entry) => void saveShortcut(entry.id, shortcut.url)}
            />
          )}
          {commandsOpen && (
            <CommandDialog
              open
              title="Command palette"
              inputLabel="Filter commands"
              entries={commandEntries}
              emptyMessage="No commands match"
              finalFocus={() =>
                !extraToolCommand.current && !nameFieldCommand.current
              }
              onOpenChange={setCommandsOpen}
              onPick={(entry) =>
                runCommand(
                  registry.commands.find((command) => command.id === entry.id)
                    ?.runs ?? entry.id,
                )
              }
            />
          )}
        </div>
        {narrow && (
          <TabSheet
            open={phone.switcherOpen}
            panels={layoutState.main.panels}
            shownPanelId={phone.shownPanelId}
            tools={shownTools}
            onPick={(panelId, tabId) => {
              closeCover()
              void activateTab(panelId, tabId)
            }}
            onCloseTab={(tabId) => layoutDispatch({ type: "closeTab", tabId })}
            onClose={phone.close}
          />
        )}
      </div>
      <CloseWindowDialog
        reasons={closing?.reasons}
        onKeepOpen={() => setClosing(undefined)}
        onClose={() => {
          setClosing(undefined)
          void closing?.close()
        }}
      />
      {tabDrag.drag && (
        <TabDragOverlay
          drag={tabDrag.drag}
          handle={tabDrag}
          tools={shownTools}
        />
      )}
    </NoteHistoryContext>
  )
}

/** Commands that open a name field in the file tree. */
const NAME_FIELD_COMMANDS = new Set([
  "new-note",
  "new-typst-note",
  "new-markdown-note",
  "new-folder",
  "new-drawing",
  "new-spreadsheet",
])
