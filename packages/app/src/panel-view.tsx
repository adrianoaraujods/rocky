import type { EditorView } from "@codemirror/view"
import type { Client } from "@rocky/client"
import type { LinkDropHost, LinkPickerController } from "@rocky/editor"
import type { Engine } from "@rocky/engine"
import { Button } from "@rocky/ui/components/button"
import { cn } from "@rocky/ui/lib/utils"
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  Columns2Icon,
  XIcon,
} from "lucide-react"
import { type PointerEvent, type ReactNode, type RefObject } from "react"

import { CodeTab } from "./code-tab.tsx"
import { ImageTab } from "./image-tab.tsx"
import type { PdfLoader } from "./pdf-document.ts"
import { PdfTab } from "./pdf-tab.tsx"
import { MarkdownTab } from "./markdown-tab.tsx"
import {
  type LayoutAction,
  type Panel,
  type SidebarEdge,
  type Tab,
  type ToolDefault,
  SAMPLE_TAB_ID,
  SAMPLE_TAB_TITLE,
  tabTitle,
} from "./layout.ts"
import { NoteEditor } from "./note-editor.tsx"
import sampleNote from "./sample-note.typ?raw"
import type { Theme } from "./theme.ts"
import { VaultNote } from "./vault-note.tsx"
import { readVaultText } from "./vault-text.ts"

/** The view a file tab shows: its document type's, as its plugin declared. */
function pluginFileView(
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
  /** Whether new notes open in this panel and keyboard input targets it. */
  focused: boolean
  engine?: Engine
  client?: Client
  theme: Theme
  /** Receives the open note's save-now function (see `VaultNote`). */
  saveSlot: RefObject<(() => Promise<void>) | undefined>
  /** Sends an action to the layout state. */
  dispatch: (action: LayoutAction) => void
  /** The tab being dragged, wherever it is; its tab here is dimmed. */
  draggedTabId?: string
  /** A press on a tab, which becomes a drag once the pointer moves. */
  onPressTab: (event: PointerEvent<HTMLElement>, tabId: string) => void
  /** Shows `tabId` in the panel, re-reading its note so the text is current. */
  onActivate: (panelId: string, tabId: string) => void
  /**
   * Follows a vault link clicked in a frame of the note. `beside` is true
   * when the click held Ctrl (Cmd on macOS), asking for a panel beside this
   * one (#66).
   */
  onFollowLink: (
    target: string,
    chip: Element,
    beside: boolean,
    sourcePath?: string,
  ) => void
  /** Opens an `http(s)` link clicked in a note (issue #101); true when taken. */
  onOpenWebLink?: (url: string, system: boolean) => boolean
  /** The empty panel's "New note" shortcut. */
  onNewNote: () => void
  /** The empty panel's "Switch vault" shortcut. */
  onSwitchVault: () => void
  /** The empty panel's "Quick open" shortcut (issue #70). */
  onQuickOpen: () => void
  /** Opens the link picker on Ctrl+K and `[[` (issue #62). */
  linkPicker?: LinkPickerController
  /** Builds the link a tree item dropped into the editor becomes (issue #64). */
  linkDropHost?: LinkDropHost
  /** Typing `[[` opens the picker, the workspace's setting (ADR-0021). */
  doubleBracket?: boolean
  /** Enabled snippet contents, changing when frame tokens need re-reading. */
  styleKey?: string
  /** Reports the note's editor view and its path as it opens and closes. */
  onView?: (view: EditorView | null, path: string) => void
  /** Called with the note's path after a save landed (issue #68). */
  onSaved?: (path: string) => void
  /**
   * Called after a code or text file's save landed. `source` is true for a
   * Typst note's raw source, whose other tabs then take the new text.
   */
  onFileSaved?: (path: string, text: string, source: boolean) => void
}

/**
 * One panel of any zone. Main, top and bottom panels have horizontal tabs;
 * left and right sidebar panels stack them vertically on their own side.
 */
export function PanelView({
  panel,
  index,
  edge,
  renderTool,
  renderTerminal,
  documentView,
  renderPluginFile,
  renderWebPage,
  pdfLoader,
  tools,
  focused,
  engine,
  client,
  theme,
  saveSlot,
  dispatch,
  draggedTabId,
  onPressTab,
  onActivate,
  onFollowLink,
  onOpenWebLink,
  onNewNote,
  onSwitchVault,
  onQuickOpen,
  linkPicker,
  linkDropHost,
  doubleBracket,
  styleKey,
  onView,
  onSaved,
  onFileSaved,
}: PanelViewProps) {
  const active = panel.tabs.find((tab) => tab.id === panel.activeTabId)
  const source =
    active?.content.type === "plugin-file" && active.content.source === true
  const vertical = edge === "left" || edge === "right"
  const edgeName = edge ? `${edge[0].toUpperCase()}${edge.slice(1)}` : ""
  const label = edge
    ? `${edgeName} sidebar panel${index ? ` ${index + 1}` : ""}`
    : `Panel ${index + 1}`
  const tablistLabel =
    edge === "left" && index === 0 ? "Tools" : `Tabs of ${label}`
  return (
    <section
      aria-label={label}
      data-edge={edge}
      data-focused={focused || undefined}
      className={cn(
        "flex min-h-0 min-w-0 flex-1",
        vertical ? "flex-row" : "flex-col",
        !focused && "bg-muted/30",
      )}
      // Focusable so clicking (or tabbing into) the panel focuses it; out
      // of the tab order because its tabs and buttons are the keyboard's
      // way in.
      tabIndex={-1}
      onFocusCapture={() => dispatch({ type: "focusPanel", panelId: panel.id })}
    >
      <header
        data-strip={panel.id}
        className={cn(
          "flex shrink-0 gap-1",
          vertical
            ? "max-w-1/2 flex-col items-stretch justify-start py-1"
            : "items-center justify-between border-b pr-1",
          edge === "left" && "border-r",
          edge === "right" && "order-2 border-l",
        )}
      >
        <div
          role="tablist"
          aria-label={tablistLabel}
          aria-orientation={vertical ? "vertical" : "horizontal"}
          className={cn(
            "flex min-w-0",
            vertical
              ? "min-h-0 flex-col items-stretch overflow-x-hidden overflow-y-auto"
              : "items-center overflow-x-auto",
          )}
        >
          {panel.tabs.map((tab, tabIndex) => {
            const title = tabTitle(tab, tools)
            const selected = tab.id === panel.activeTabId
            return (
              <div
                key={tab.id}
                data-tab-id={tab.id}
                className={cn(
                  "flex shrink-0 items-center",
                  tab.id === draggedTabId && "opacity-40",
                )}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onPointerDown={(event) => onPressTab(event, tab.id)}
                  onClick={() => onActivate(panel.id, tab.id)}
                  className={cn(
                    "max-w-60 min-w-0 truncate px-2 py-1 text-sm select-none",
                    selected
                      ? "bg-muted font-medium"
                      : "text-muted-foreground hover:bg-muted/50",
                  )}
                >
                  {title}
                </button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Move ${title} left`}
                  title={`Move ${title} left`}
                  disabled={tabIndex === 0}
                  onClick={() =>
                    dispatch({
                      type: "reorderTab",
                      panelId: panel.id,
                      tabId: tab.id,
                      toIndex: tabIndex - 1,
                    })
                  }
                >
                  <ChevronLeftIcon aria-hidden />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Move ${title} right`}
                  title={`Move ${title} right`}
                  disabled={tabIndex === panel.tabs.length - 1}
                  onClick={() =>
                    dispatch({
                      type: "reorderTab",
                      panelId: panel.id,
                      tabId: tab.id,
                      toIndex: tabIndex + 1,
                    })
                  }
                >
                  <ChevronRightIcon aria-hidden />
                </Button>
                {!(tab.content.type === "tool" && tab.content.permanent) && (
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Close ${title}`}
                    title={`Close ${title}`}
                    onClick={() =>
                      dispatch({ type: "closeTab", tabId: tab.id })
                    }
                  >
                    <XIcon aria-hidden />
                  </Button>
                )}
              </div>
            )
          })}
        </div>
        {!edge && (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Split panel"
            title="Split panel"
            onClick={() => dispatch({ type: "splitPanel" })}
          >
            <Columns2Icon aria-hidden />
          </Button>
        )}
      </header>
      <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
        {active?.content.type === "note" ? (
          active.id === SAMPLE_TAB_ID ? (
            engine && (
              <NoteEditor
                engine={engine}
                title={SAMPLE_TAB_TITLE}
                path="Welcome.typ"
                text={sampleNote}
                theme={theme}
                linkPicker={linkPicker}
                linkDropHost={linkDropHost}
                doubleBracket={doubleBracket}
                styleKey={styleKey}
                onView={onView}
              />
            )
          ) : engine && client ? (
            <VaultNote
              key={active.id}
              client={client}
              engine={engine}
              note={active.content.note}
              theme={theme}
              saveRef={saveSlot}
              onFollowLink={onFollowLink}
              onOpenWebLink={onOpenWebLink}
              linkPicker={linkPicker}
              linkDropHost={linkDropHost}
              doubleBracket={doubleBracket}
              styleKey={styleKey}
              onView={onView}
              onSaved={onSaved}
            />
          ) : null
        ) : active?.content.type === "plugin-file" ? (
          active.content.file.outside ? (
            renderPluginFile?.(active)
          ) : pluginFileView(active.content, documentView) === "image" &&
            client ? (
            <ImageTab file={active.content.file} readFile={client.readFile} />
          ) : pluginFileView(active.content, documentView) === "pdf" &&
            client ? (
            <PdfTab
              key={active.id}
              file={active.content.file}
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
              doubleBracket={doubleBracket}
              onView={onView}
              onSaved={(path, text) => onFileSaved?.(path, text, false)}
            />
          ) : pluginFileView(active.content, documentView) === "code" &&
            client ? (
            <CodeTab
              key={active.id}
              file={active.content.file}
              revision={active.content.revision}
              read={(path) => readVaultText(client, path)}
              write={(path, text) => client.writeFile(path, text)}
              saveRef={saveSlot}
              onSaved={(path, text) => onFileSaved?.(path, text, source)}
            />
          ) : (
            renderPluginFile?.(active)
          )
        ) : active ? null : (
          <div className="flex h-full flex-col items-start gap-2 overflow-auto p-4">
            <p className="text-muted-foreground text-sm">No note is open.</p>
            <Button variant="outline" size="sm" onClick={onNewNote}>
              New note
            </Button>
            <Button variant="outline" size="sm" onClick={onSwitchVault}>
              Switch vault
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!client}
              aria-label="Quick open"
              title="Quick open (Ctrl+O)"
              onClick={onQuickOpen}
            >
              Quick open
            </Button>
          </div>
        )}
        {panel.tabs.map((tab) => {
          if (tab.content.type !== "tool" && tab.content.type !== "terminal") {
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
    </section>
  )
}
