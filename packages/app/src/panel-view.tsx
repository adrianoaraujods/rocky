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
import { type RefObject } from "react"

import { ImageTab } from "./image-tab.tsx"
import {
  type LayoutAction,
  type Panel,
  SAMPLE_TAB_ID,
  SAMPLE_TAB_TITLE,
  tabTitle,
} from "./layout.ts"
import { NoteEditor } from "./note-editor.tsx"
import sampleNote from "./sample-note.typ?raw"
import { isTabDrag, ROCKY_DRAG_TAB_TYPE } from "./tab-drag.ts"
import type { Theme } from "./theme.ts"
import { VaultNote } from "./vault-note.tsx"

/**
 * The place a dropped tab takes in a strip: before the first tab whose
 * middle the pointer has not passed, or at the end.
 */
function stripDropIndex(tablist: HTMLElement, x: number): number {
  const tabs = tablist.querySelectorAll<HTMLElement>("[data-tab-id]")
  for (let i = 0; i < tabs.length; i++) {
    const box = tabs[i].getBoundingClientRect()
    if (x < box.left + box.width / 2) return i
  }
  return tabs.length
}

export type PanelViewProps = {
  panel: Panel
  /** The panel's place among the main zone's panels, from the left. */
  index: number
  /** Whether new notes open in this panel and keyboard input targets it. */
  focused: boolean
  engine?: Engine
  client?: Client
  theme: Theme
  /** Receives the open note's save-now function (see `VaultNote`). */
  saveSlot: RefObject<(() => Promise<void>) | undefined>
  /** Sends an action to the layout state. */
  dispatch: (action: LayoutAction) => void
  /**
   * True while a tab is dragged anywhere, showing the panel's side drop
   * zones (issue #83).
   */
  dragging: boolean
  /** Reports the id of the tab a drag picked up, and when it ended. */
  onDragTabStart: (tabId: string) => void
  onDragTabEnd: () => void
  /** Shows `tabId` in the panel, re-reading its note so the text is current. */
  onActivate: (panelId: string, tabId: string) => void
  /**
   * Follows a vault link clicked in a frame of the note. `beside` is true
   * when the click held Ctrl (Cmd on macOS), asking for a panel beside this
   * one (#66).
   */
  onFollowLink: (target: string, chip: Element, beside: boolean) => void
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
}

/**
 * One panel of the main zone: a tab strip over the showing tab's note. The
 * panel is focused when it is clicked, so its tabs and keyboard follow it.
 */
export function PanelView({
  panel,
  index,
  focused,
  engine,
  client,
  theme,
  saveSlot,
  dispatch,
  dragging,
  onDragTabStart,
  onDragTabEnd,
  onActivate,
  onFollowLink,
  onNewNote,
  onSwitchVault,
  onQuickOpen,
  linkPicker,
  linkDropHost,
  doubleBracket,
  styleKey,
  onView,
  onSaved,
}: PanelViewProps) {
  const active = panel.tabs.find((tab) => tab.id === panel.activeTabId)
  return (
    <section
      aria-label={`Panel ${index + 1}`}
      data-focused={focused || undefined}
      className={cn("flex min-w-0 flex-1 flex-col", !focused && "bg-muted/30")}
      // Focusable so clicking (or tabbing into) the panel focuses it; out
      // of the tab order because its tabs and buttons are the keyboard's
      // way in.
      tabIndex={-1}
      onFocusCapture={() => dispatch({ type: "focusPanel", panelId: panel.id })}
    >
      <header className="flex items-center justify-between gap-1 border-b pr-1">
        <div
          role="tablist"
          aria-label={`Tabs of panel ${index + 1}`}
          className="flex min-w-0 items-center overflow-x-auto"
          // Focusable so the a11y rules accept its drag handlers; out of the
          // tab order, as the panel's section is.
          tabIndex={-1}
          // A dragged tab dropped on the strip joins it at the drop
          // position (issue #83).
          onDragOver={(event) => {
            if (!isTabDrag(event)) return
            event.preventDefault()
            event.dataTransfer.dropEffect = "move"
          }}
          onDrop={(event) => {
            if (!isTabDrag(event)) return
            const tabId = event.dataTransfer.getData(ROCKY_DRAG_TAB_TYPE)
            if (!tabId) return
            event.preventDefault()
            dispatch({
              type: "moveTab",
              tabId,
              toPanelId: panel.id,
              toIndex: stripDropIndex(event.currentTarget, event.clientX),
            })
            // The drop can unmount the dragged tab before its dragend
            // reaches React, so the drag ends here too.
            onDragTabEnd()
          }}
        >
          {panel.tabs.map((tab, tabIndex) => {
            const title = tabTitle(tab)
            const selected = tab.id === panel.activeTabId
            return (
              <div
                key={tab.id}
                data-tab-id={tab.id}
                className="flex items-center"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  draggable
                  onDragStart={(event) => {
                    event.dataTransfer.setData(ROCKY_DRAG_TAB_TYPE, tab.id)
                    event.dataTransfer.effectAllowed = "move"
                    onDragTabStart(tab.id)
                  }}
                  onDragEnd={onDragTabEnd}
                  onClick={() => onActivate(panel.id, tab.id)}
                  className={cn(
                    "truncate px-2 py-1 text-sm",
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
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Close ${title}`}
                  title={`Close ${title}`}
                  onClick={() => dispatch({ type: "closeTab", tabId: tab.id })}
                >
                  <XIcon aria-hidden />
                </Button>
              </div>
            )
          })}
        </div>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Split panel"
          title="Split panel"
          onClick={() => dispatch({ type: "splitPanel" })}
        >
          <Columns2Icon aria-hidden />
        </Button>
      </header>
      <div className="relative min-w-0 flex-1">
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
              linkPicker={linkPicker}
              linkDropHost={linkDropHost}
              doubleBracket={doubleBracket}
              styleKey={styleKey}
              onView={onView}
              onSaved={onSaved}
            />
          ) : null
        ) : active?.content.type === "plugin-file" ? (
          active.content.documentType === "image" && client ? (
            <ImageTab file={active.content.file} readFile={client.readFile} />
          ) : null
        ) : active ? null : (
          <div className="flex flex-col items-start gap-2 p-4">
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
        {/* While a tab is dragged, the panel's sides take it: a drop makes
            a fresh panel beside this one holding the tab (issue #83). */}
        {dragging &&
          (["left", "right"] as const).map((side) => (
            <div
              key={side}
              data-drop-zone={side}
              aria-hidden
              onDragOver={(event) => {
                if (!isTabDrag(event)) return
                event.preventDefault()
                event.dataTransfer.dropEffect = "move"
              }}
              onDrop={(event) => {
                if (!isTabDrag(event)) return
                const tabId = event.dataTransfer.getData(ROCKY_DRAG_TAB_TYPE)
                if (!tabId) return
                event.preventDefault()
                dispatch({
                  type: "moveTab",
                  tabId,
                  toPanelId: panel.id,
                  beside: true,
                  side,
                })
                onDragTabEnd()
              }}
              className={cn(
                "bg-accent/30 absolute inset-y-0 w-1/5",
                side === "left" ? "left-0" : "right-0",
              )}
            />
          ))}
      </div>
    </section>
  )
}
