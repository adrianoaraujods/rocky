import type { EditorView } from "@codemirror/view"
import type { Client } from "@rocky/client"
import type { LinkDropHost, LinkPickerController } from "@rocky/editor"
import type { Engine } from "@rocky/engine"
import { cn } from "@rocky/ui/lib/utils"
import {
  type PointerEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useMemo,
} from "react"

import { CodeTab } from "./code-tab.tsx"
import { ImageTab } from "./image-tab.tsx"
import type { PdfLoader } from "./pdf-document.ts"
import { PdfTab } from "./pdf-tab.tsx"
import { MarkdownTab } from "./markdown-tab.tsx"
import type { LinkPlace } from "./drawing-link.ts"
import type { Drawings } from "./drawing-view.tsx"
import type { Tables } from "./frame-tables.ts"
import {
  type LayoutAction,
  type Panel,
  type SidebarEdge,
  type Tab,
  type ToolDefault,
  SAMPLE_PATH,
  SAMPLE_TAB_ID,
  SAMPLE_TAB_TITLE,
  tabTitle,
} from "./layout.ts"
import { NewTabPage } from "./new-tab-page.tsx"
import { NoteEditor } from "./note-editor.tsx"
import sampleNote from "./sample-note.typ?raw"
import { tabHint } from "./tab-label.ts"
import { activeTabElementId, panelContentId, TabStrip } from "./tab-strip.tsx"
import { TabToolbar } from "./tab-toolbar.tsx"
import type { Theme } from "./theme.ts"
import type { AutosaveOptions, OpenEditor } from "./use-autosave.ts"
import type { PickerRequest } from "./use-link-picker.ts"
import { ModeToggleContext, type ModeToggles } from "./use-mode-toggle.ts"
import { VaultNote } from "./vault-note.tsx"
import { readVaultText } from "./vault-text.ts"
import type { VaultWrites } from "./vault-writes.ts"
import { windowDrag } from "./window-frame.tsx"
import {
  CarriedViewContext,
  type CarriedViews,
} from "./windows/carried-views.ts"

/** The view a file tab shows: its document type's, as its plugin declared. */
export function pluginFileView(
  content: { pluginId: string; documentType: string },
  documentView: PanelViewProps["documentView"],
): string {
  return (
    documentView?.(content.pluginId, content.documentType) ??
    content.documentType
  )
}

export type PanelViewProps = {
  panel: Panel
  /** The panel's place among its zone's panels, from the left. */
  index: number
  /** The main zone's panels, whose last New tab cannot be closed. */
  mainPanels: readonly Panel[]
  /** The sidebar edge this panel belongs to; omitted for the main zone. */
  edge?: SidebarEdge
  /** Renders one tool tab's content, kept mounted while another tab shows. */
  renderTool?: (tab: Tab, active: boolean) => ReactNode
  /**
   * Renders one terminal tab's content (issue #99). Like a tool, it stays
   * mounted while another tab shows: its shell keeps running.
   */
  renderTerminal?: (tab: Tab, active: boolean) => ReactNode
  /**
   * The built-in view a plugin's document type shows (ADR-0029), by plugin id
   * and document type id. Without it the document type's id names the view.
   */
  documentView?: (pluginId: string, documentType: string) => string | undefined
  /**
   * Renders a file tab whose view PanelView does not draw itself, such as a
   * `sandboxed-ui` plugin's frame.
   */
  renderPluginFile?: (tab: Tab) => ReactNode
  /**
   * Renders a web page tab (issue #101). Like a tool, a page stays mounted
   * while another tab shows, so its page keeps its history and scroll.
   */
  renderWebPage?: (tab: Tab, active: boolean) => ReactNode
  /** How the PDF tab opens a document; pdf.js in a Worker when omitted. */
  pdfLoader?: PdfLoader
  /** The registered tools: they name the tool tabs and say which can have extras. */
  tools?: readonly ToolDefault[]
  /** Tells apart the tabs of files with one name, by tab id (`tabDetails`). */
  tabDetails?: ReadonlyMap<string, string>
  /** Whether new notes open in this panel and keyboard input targets it. */
  focused: boolean
  engine?: Engine
  client?: Client
  theme: Theme
  /** Receives what the app can ask of the open text editor. */
  saveSlot: RefObject<OpenEditor | undefined>
  /** Room kept free in the tab strip, for the window's controls. */
  endInset?: number
  /** Whether the panel's top row, past its tabs, moves the window. */
  movesWindow?: boolean
  /** Sends an action to the layout state. */
  dispatch: (action: LayoutAction) => void
  /** The tab being dragged, wherever it is; its tab here is dimmed. */
  draggedTabId?: string
  /** A press on a tab, which becomes a drag once the pointer moves. */
  onPressTab: (event: PointerEvent<HTMLElement>, tabId: string) => void
  /** Shows `tabId` in the panel, re-reading its note so the text is current. */
  onActivate: (panelId: string, tabId: string) => void
  /**
   * Follows a vault link clicked in a frame of the note. `newTab` is true for a
   * Ctrl+click (Cmd on macOS) or a middle-click, which ask for a tab that stays.
   */
  onFollowLink: (
    target: string,
    chip: LinkPlace,
    newTab: boolean,
    sourcePath?: string,
  ) => void
  /** Opens an `http(s)` link clicked in a note (issue #101); true when taken. */
  onOpenWebLink?: (url: string, system: boolean) => boolean
  /** Converts the Obsidian drawing at `path` to an `.excalidraw` file. */
  onConvertDrawing?: (path: string) => void
  /** Opens a New tab in the panel; only for those of the main zone. */
  onNewTab: (panelId: string) => void
  /** Runs one of the commands a New tab offers. */
  onRun: (commandId: string) => void
  /** Whether an enabled plugin has this command. */
  offersCommand: (commandId: string) => boolean
  /** Where the note shown registers what switches its mode. */
  modeToggles: ModeToggles
  /** Where what the panel shows tells how it looks, for another window. */
  carriedViews: CarriedViews
  /** The keybind a command has now, as shown: `Ctrl+O`. */
  keybindOf: (commandId: string) => string | undefined
  /** Opens the link picker on Ctrl+K and `[[` (issue #62). */
  linkPicker?: LinkPickerController
  /** Opens the link picker for a link in a note's properties. */
  onPickLink?: (request: PickerRequest) => void
  /** Builds the link a tree item dropped into the editor becomes (issue #64). */
  linkDropHost?: LinkDropHost
  /** Typing `[[` opens the picker, the workspace's setting (ADR-0021). */
  doubleBracket?: boolean
  /** Enabled snippet contents, changing when frame tokens need re-reading. */
  styleKey?: string
  /** What to put in a Markdown note when a text is pasted there. */
  pasted?: (text: string, path: string) => string
  /** Shows the Markdown notes that are drawings. */
  drawings?: Drawings
  /** Reads the spreadsheets that Markdown notes embed. */
  tables?: Tables
  /** What Rocky does to the files of the vault. */
  writes?: VaultWrites
  /** Reports the note's editor view and its path as it opens and closes. */
  onView?: (
    panelId: string,
    view: EditorView | null,
    path: string,
    covered?: boolean,
  ) => void
  /** Called with the note's path and text after a save landed (issue #68). */
  onSaved?: (path: string, text: string) => void
  /** Called with what is still to be saved as a note leaves the screen. */
  onLeave?: AutosaveOptions["onLeave"]
  /**
   * Called after a code or text file's save landed. `source` is true for a
   * Typst note's raw source, whose other tabs then take the new text.
   */
  onFileSaved?: (path: string, text: string, source: boolean) => void
}

/** The accessible name of a panel, by its place in its zone. */
export function panelLabel(index: number, edge?: SidebarEdge): string {
  return edge
    ? `${edge[0].toUpperCase()}${edge.slice(1)} sidebar panel${index ? ` ${index + 1}` : ""}`
    : `Panel ${index + 1}`
}

/** Tells what is drawn which tab it is in, for `CarriedViews`. */
function CarriedFrom({
  tabId,
  views,
  children,
}: {
  tabId: string | undefined
  views: CarriedViews
  children: ReactNode
}) {
  const place = useMemo(
    () => (tabId === undefined ? undefined : { tabId, views }),
    [tabId, views],
  )
  return <CarriedViewContext value={place}>{children}</CarriedViewContext>
}

/**
 * One panel of any zone: its tabs along the top and what the active one
 * shows. The left sidebar's tabs are in the ribbon instead (ADR-0032), so its
 * panels have a title in that place.
 */
export function PanelView({
  panel,
  index,
  mainPanels,
  edge,
  renderTool,
  renderTerminal,
  documentView,
  renderPluginFile,
  renderWebPage,
  pdfLoader,
  tools,
  tabDetails,
  focused,
  engine,
  client,
  theme,
  saveSlot,
  endInset,
  movesWindow = false,
  dispatch,
  draggedTabId,
  onPressTab,
  onActivate,
  onFollowLink,
  onOpenWebLink,
  onConvertDrawing,
  onNewTab,
  onRun,
  offersCommand,
  modeToggles,
  carriedViews,
  keybindOf,
  linkPicker,
  onPickLink,
  linkDropHost,
  doubleBracket,
  styleKey,
  pasted,
  drawings,
  tables,
  onView,
  onSaved,
  writes,
  onLeave,
  onFileSaved,
}: PanelViewProps) {
  const { id: panelId } = panel
  const modeToggle = useMemo(
    () => ({ panelId, toggles: modeToggles }),
    [panelId, modeToggles],
  )
  const reportView = useCallback(
    (view: EditorView | null, path: string, covered?: boolean) =>
      onView?.(panelId, view, path, covered),
    [panelId, onView],
  )
  const active = panel.tabs.find((tab) => tab.id === panel.activeTabId)
  const activeDetail =
    active &&
    (tabDetails?.get(active.id) ??
      (active.content.type === "tool" ? tabHint(active) : undefined))
  const source =
    active?.content.type === "plugin-file" && active.content.source === true
  const keep = active?.temporary
    ? () => dispatch({ type: "keepTab", tabId: active.id })
    : undefined
  const inRibbon = edge === "left"
  const label = panelLabel(index, edge)
  return (
    <section
      aria-label={label}
      data-edge={edge}
      data-focused={focused || undefined}
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col outline-none",
        edge ? "bg-sidebar" : "bg-background",
      )}
      // Focusable so clicking (or tabbing into) the panel focuses it; out
      // of the tab order because its tabs and buttons are the keyboard's
      // way in.
      tabIndex={-1}
      onFocusCapture={() => dispatch({ type: "focusPanel", panelId: panel.id })}
    >
      {!inRibbon && (
        <TabStrip
          panel={panel}
          mainPanels={mainPanels}
          edge={edge}
          label={`Tabs of ${label}`}
          tools={tools}
          details={tabDetails}
          focused={focused}
          endInset={endInset}
          movesWindow={movesWindow}
          draggedTabId={draggedTabId}
          dispatch={dispatch}
          onPressTab={onPressTab}
          onActivate={onActivate}
          onNewTab={edge ? undefined : () => onNewTab(panelId)}
          newTabKeybind={keybindOf("new-tab")}
        />
      )}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {inRibbon && active && (
          // The ribbon's tabs are icons, so the panel says what it shows. The
          // content is already named after its tab for screen readers.
          <p
            aria-hidden
            data-panel-title
            {...windowDrag(movesWindow)}
            title={tabHint(active)}
            className="bg-chrome flex h-10 shrink-0 items-center border-b px-3 text-sm font-medium"
          >
            <span className="min-w-0 truncate">
              {tabTitle(active, tools)}
              {activeDetail && (
                <span className="text-muted-foreground font-normal">
                  {" "}
                  {activeDetail}
                </span>
              )}
            </span>
          </p>
        )}
        <div
          id={panelContentId(panel.id)}
          role={active && "tabpanel"}
          aria-labelledby={active && activeTabElementId(panel.id)}
          className="relative min-h-0 min-w-0 flex-1 overflow-hidden in-data-vault-opening:invisible"
        >
          <ModeToggleContext value={modeToggle}>
            <CarriedFrom tabId={active?.id} views={carriedViews}>
              {active?.content.type === "note" ? (
                active.id === SAMPLE_TAB_ID ? (
                  engine && (
                    <NoteEditor
                      engine={engine}
                      title={SAMPLE_TAB_TITLE}
                      path={SAMPLE_PATH}
                      text={sampleNote}
                      theme={theme}
                      linkPicker={linkPicker}
                      linkDropHost={linkDropHost}
                      doubleBracket={doubleBracket}
                      styleKey={styleKey}
                      onView={reportView}
                    />
                  )
                ) : engine && client ? (
                  <VaultNote
                    key={active.id}
                    client={client}
                    engine={engine}
                    note={active.content.note}
                    unsaved={active.content.unsaved?.text}
                    revision={active.content.revision}
                    theme={theme}
                    saveRef={saveSlot}
                    onFollowLink={onFollowLink}
                    onOpenWebLink={onOpenWebLink}
                    linkPicker={linkPicker}
                    onPickLink={onPickLink}
                    writes={writes}
                    linkDropHost={linkDropHost}
                    doubleBracket={doubleBracket}
                    styleKey={styleKey}
                    onView={reportView}
                    onEdit={keep}
                    onSaved={onSaved}
                    onLeave={onLeave}
                  />
                ) : null
              ) : active?.content.type === "plugin-file" ? (
                active.content.file.outside ? (
                  renderPluginFile?.(active)
                ) : pluginFileView(active.content, documentView) === "image" &&
                  client ? (
                  <ImageTab
                    file={active.content.file}
                    revision={active.content.revision}
                    readFile={client.readFile}
                  />
                ) : pluginFileView(active.content, documentView) === "pdf" &&
                  client ? (
                  <PdfTab
                    key={active.id}
                    file={active.content.file}
                    revision={active.content.revision}
                    readFile={client.readFile}
                    load={pdfLoader}
                  />
                ) : active.content.pluginId === "markdown" &&
                  active.content.documentType === "markdown" &&
                  client ? (
                  <MarkdownTab
                    key={active.id}
                    client={client}
                    file={active.content.file}
                    revision={active.content.revision}
                    saveRef={saveSlot}
                    onFollowLink={onFollowLink}
                    onOpenWebLink={onOpenWebLink}
                    linkPicker={linkPicker}
                    linkDropHost={linkDropHost}
                    onPickLink={onPickLink}
                    doubleBracket={doubleBracket}
                    pasted={pasted}
                    drawings={drawings}
                    tables={tables}
                    onConvertDrawing={onConvertDrawing}
                    writes={writes}
                    onView={reportView}
                    onEdit={keep}
                    onSaved={(path, text) => onFileSaved?.(path, text, false)}
                  />
                ) : pluginFileView(active.content, documentView) === "code" &&
                  client ? (
                  <CodeTab
                    key={active.id}
                    file={active.content.file}
                    revision={active.content.revision}
                    read={(path) => readVaultText(client, path)}
                    write={(path, text, base) =>
                      client.writeFile(path, text, base)
                    }
                    saveRef={saveSlot}
                    onEdit={keep}
                    onSaved={(path, text) => onFileSaved?.(path, text, source)}
                  />
                ) : (
                  renderPluginFile?.(active)
                )
              ) : active?.content.type === "new-tab" ? (
                <div className="flex h-full flex-col">
                  {/* Back still leads to the notes closed here. */}
                  <TabToolbar />
                  <NewTabPage
                    hasVault={client !== undefined}
                    offers={offersCommand}
                    keybindOf={keybindOf}
                    onRun={onRun}
                  />
                </div>
              ) : null}
            </CarriedFrom>
          </ModeToggleContext>
          {panel.tabs.map((tab) => {
            if (
              tab.content.type !== "tool" &&
              tab.content.type !== "terminal"
            ) {
              return null
            }
            const selected = tab.id === active?.id
            return (
              <div
                key={tab.id}
                hidden={!selected}
                // A tool fills its panel, whatever the panel is resized to.
                className={cn(
                  "h-full min-h-0 overflow-auto *:h-full *:w-full *:border-r-0",
                  !selected && "hidden",
                )}
              >
                {tab.content.type === "tool"
                  ? renderTool?.(tab, selected)
                  : renderTerminal?.(tab, selected)}
              </div>
            )
          })}
          {panel.tabs.map((tab) => {
            if (tab.content.type !== "web-page") return null
            const selected = tab.id === active?.id
            return (
              <div
                key={tab.id}
                hidden={!selected}
                className={cn("h-full min-h-0", !selected && "hidden")}
              >
                {renderWebPage?.(tab, selected)}
              </div>
            )
          })}
        </div>
      </div>
    </section>
  )
}
