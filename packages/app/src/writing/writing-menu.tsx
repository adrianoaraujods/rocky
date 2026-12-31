import type { EditorView } from "@codemirror/view"
import { holdOpen } from "@rocky/editor"
import {
  ContextMenu,
  ContextMenuItem,
  ContextMenuSections,
  ContextSubmenu,
} from "@rocky/ui/components/context-menu"
import { createContext, use, useEffect, useState } from "react"

import { writingEditor } from "../markdown-table.ts"
import { isMac } from "../shortcut-keys.ts"
import {
  FORMAT_ITEMS,
  INSERT_ITEMS,
  itemOf,
  PARAGRAPH_ITEMS,
  type WritingCommand,
} from "./items.ts"
import { type Format, FORMATS, formatOf, subtract } from "./marks.ts"
import { type MenuAnchor, noteIn, type WritingHost } from "./note-input.ts"
import { paragraphOf } from "./paragraphs.ts"
import { readNow } from "./run.ts"
import { misspelledWord, useSpellingItems } from "./spelling-items.tsx"

/** What the notes and their menu use of the app; it stays the same object. */
export type Writing = WritingHost & {
  /** The shortcut of an item, as shown to the user. */
  shortcutOf(command: WritingCommand | "insert-template"): string | undefined
  /** Asks for a template; undefined where there are none. */
  insertTemplate(): ((view: EditorView) => void) | undefined
  /** Says why nothing was done; undefined once something was. */
  tell(message: string | undefined): void
}

export const WritingContext = createContext<Writing | undefined>(undefined)

/** The keys that a system has for these, which are not Rocky's to change. */
const SYSTEM_KEYS: Partial<Record<WritingCommand, string>> = {
  "select-all": "A",
  cut: "X",
  copy: "C",
  paste: "V",
}

const NOTHING_SELECTED = "Nothing is selected."
const NO_FORMATS = "Code, properties and tables have no formatting."
const NO_PARAGRAPHS = "The selection is not in paragraphs."

type Read = {
  isMarkdown: boolean
  inVault: boolean
  readOnly: boolean
  inCell: boolean
  isEmpty: boolean
  /** The formats the selection has, each with its highlight's colour. */
  formats: Map<Format, string>
  noFormats?: string
  paragraph?: string
  noParagraphs?: string
}

/** What the menu says of the text selected, as it opens. */
function readSelection(view: EditorView): Read {
  const note = noteIn(view)
  const editor = writingEditor(view)
  const { main } = editor.state.selection
  const read: Read = {
    isMarkdown: note?.language === "markdown",
    inVault: note?.inVault ?? false,
    readOnly: editor.state.readOnly,
    inCell: editor !== view,
    isEmpty: main.empty,
    formats: new Map(),
  }
  if (read.readOnly) return read
  if (read.inCell) read.noParagraphs = "A table's cell has no paragraphs."
  const reading = readNow(editor)
  if (!reading) return read
  for (const format of FORMATS) {
    const mark = formatOf(reading, main, format)
    if (mark) read.formats.set(format, mark.color ?? "")
  }
  const isOutside = (ranges: readonly { from: number; to: number }[]) =>
    main.empty
      ? !ranges.some(({ from, to }) => from < main.from && to > main.from)
      : subtract(main, ranges).length > 0
  if (!isOutside(reading.excluded) || main.to < reading.start)
    read.noFormats = NO_FORMATS
  if (read.inCell) return read
  read.paragraph = paragraphOf(reading, main)
  if (!isOutside(reading.fixed) || main.to < reading.start)
    read.noParagraphs = NO_PARAGRAPHS
  return read
}

/**
 * What the writing menu has for the text selected in `view`, or in the cell of
 * a table that is open there. It holds open what the cursor opened.
 */
export function WritingItems({
  writing,
  view,
}: {
  writing: Writing
  view: EditorView
}) {
  const [read] = useState(() => readSelection(view))
  const [wrong] = useState(() => misspelledWord(writingEditor(view)))
  const spelling = useSpellingItems(wrong, writing.tell)
  useEffect(() => {
    const editor = writingEditor(view)
    const release = [view, ...(editor === view ? [] : [editor])].map(holdOpen)
    return () => {
      // The focus comes back as the menu leaves the page, a moment later.
      setTimeout(() => {
        for (const letGo of release) letGo()
      })
    }
  }, [view])

  const { isMarkdown, inVault } = read
  function item(
    command: WritingCommand,
    extra: Partial<Parameters<typeof ContextMenuItem>[0]> = {},
  ) {
    const { label, markdownOnly } = itemOf(command)
    if (markdownOnly && !isMarkdown) return null
    const key = SYSTEM_KEYS[command]
    return (
      <ContextMenuItem
        key={command}
        shortcut={
          key
            ? isMac()
              ? `⌘${key}`
              : `Ctrl+${key}`
            : writing.shortcutOf(command)
        }
        onClick={() => writing.run(command, view)}
        {...extra}
      >
        {label}
      </ContextMenuItem>
    )
  }
  const needsSelection = {
    unavailable: read.isEmpty ? NOTHING_SELECTED : undefined,
  }
  if (read.readOnly)
    return (
      <ContextMenuSections
        sections={[
          spelling,
          [item("select-all"), item("copy", needsSelection)],
        ]}
      />
    )

  const format = (command: WritingCommand) => {
    const one = itemOf(command)
    if (one.kind !== "format") return null
    const isOn = read.formats.has(one.format)
    return item(command, {
      toggles: true,
      checked: isOn,
      unavailable: isOn ? undefined : read.noFormats,
    })
  }
  const color = (command: WritingCommand) => {
    const one = itemOf(command)
    if (one.kind !== "format") return null
    const isOn = read.formats.get(one.format) === (one.color ?? "")
    return item(command, {
      checked: isOn,
      unavailable: isOn ? undefined : read.noFormats,
    })
  }
  const paragraph = (command: WritingCommand) => {
    const one = itemOf(command)
    if (one.kind !== "paragraph") return null
    return item(command, {
      checked: read.paragraph === one.paragraph,
      unavailable: read.noParagraphs,
    })
  }
  const insertTemplate = inVault ? writing.insertTemplate() : undefined
  return (
    <ContextMenuSections
      sections={[
        spelling,
        [
          item("add-link", { unavailable: read.noFormats }),
          item("add-external-link", { unavailable: read.noFormats }),
          insertTemplate && (
            <ContextMenuItem
              key="insert-template"
              shortcut={writing.shortcutOf("insert-template")}
              onClick={() => insertTemplate(view)}
            >
              Insert template…
            </ContextMenuItem>
          ),
        ],
        [
          <ContextSubmenu key="format" label="Format">
            <ContextMenuSections
              sections={[
                [
                  ...FORMAT_ITEMS.before.map(format),
                  <ContextSubmenu key="highlight" label="Highlight">
                    {FORMAT_ITEMS.highlight.map(color)}
                  </ContextSubmenu>,
                  ...FORMAT_ITEMS.after.map(format),
                ],
                [item("clear-formatting", { unavailable: read.noFormats })],
              ]}
            />
          </ContextSubmenu>,
          <ContextSubmenu key="paragraph" label="Paragraph">
            <ContextMenuSections
              sections={PARAGRAPH_ITEMS.map((section) =>
                section.map(paragraph),
              )}
            />
          </ContextSubmenu>,
          <ContextSubmenu key="insert" label="Insert">
            <ContextMenuSections
              sections={[
                INSERT_ITEMS.map((command) =>
                  item(
                    command,
                    command === "insert-footnote"
                      ? { unavailable: read.noFormats }
                      : {},
                  ),
                ),
                [inVault && item("embed-file")],
              ]}
            />
          </ContextSubmenu>,
        ],
        [
          item("select-all"),
          item("cut", needsSelection),
          item("copy", needsSelection),
          item("paste"),
          item("paste-plain-text"),
        ],
      ]}
    />
  )
}

export type WritingMenuRequest = { view: EditorView; anchor: MenuAnchor }

/** The menu of a note's text. */
export function WritingMenu({
  request,
  onClose,
}: {
  request: WritingMenuRequest | undefined
  onClose: () => void
}) {
  const writing = use(WritingContext)
  // Closed, it still has to give the focus back to the note it was about.
  const [last, setLast] = useState(request)
  if (request && request !== last) setLast(request)
  return (
    <ContextMenu
      open={request !== undefined}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      label="Writing"
      anchor={request?.anchor}
      finalFocus={() => (last ? writingEditor(last.view).contentDOM : true)}
    >
      {request && writing && (
        <WritingItems writing={writing} view={request.view} />
      )}
    </ContextMenu>
  )
}
