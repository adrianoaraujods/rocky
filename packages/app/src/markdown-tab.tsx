import { insertNewlineContinueMarkupCommand } from "@codemirror/lang-markdown"
import { indentUnit } from "@codemirror/language"
import { Compartment, Prec } from "@codemirror/state"
import { EditorView, keymap } from "@codemirror/view"
import type { Client, NoteProperties, Property } from "@rocky/client"
import type { LinkPickerController } from "@rocky/editor"
import { obsidianMd, reparse } from "codemirror-obsidian-md/editor"
import { TableIcon } from "lucide-react"
import {
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"

import { CodeTab } from "./code-tab.tsx"
import { drawingFile, isDrawingNote } from "./drawing-note.ts"
import { type Drawings, DrawingView } from "./drawing-view.tsx"
import type { OpenedPluginFile } from "./layout.ts"
import {
  frontmatterPanel,
  hideFrontmatter,
  panelShows,
  setFrontmatterInPanel,
} from "./markdown-frontmatter.ts"
import { parseMarkdownPreview } from "./markdown-parse.ts"
import {
  type MarkdownPreviewHost,
  markdownPreview,
} from "./markdown-preview.ts"
import { insertTable, type TableMenuRequest } from "./markdown-table.ts"
import { TableMenu } from "./markdown-table-menu.tsx"
import { PropertiesPanel } from "./properties-panel.tsx"
import { holdScrollAnchor, readScrollAnchor } from "./scroll-anchor.ts"
import { ToolbarButton } from "./tab-toolbar.tsx"
import { smallestChange } from "./text-change.ts"
import { readVaultText } from "./vault-text.ts"
import { ViewModeSwitch } from "./view-mode-switch.tsx"

/** Markdown notes have the modes their one editor can show. */
const MODES = ["live", "source"] as const
type MarkdownMode = (typeof MODES)[number]

/** The Markdown language binds Enter too; Rocky's goes first. */
const listKeys = [
  Prec.highest(
    keymap.of([
      {
        key: "Enter",
        // An empty item ends its list at once, as in Obsidian, instead of
        // first putting a blank line above itself.
        run: insertNewlineContinueMarkupCommand({ nonTightLists: false }),
      },
    ]),
  ),
  // A new item is indented with what the item before it is.
  indentUnit.compute(["doc", "selection"], (state) => {
    const { text } = state.doc.lineAt(state.selection.main.head)
    return /^[\s>]*\t/.test(text) ? "\t" : "  "
  }),
]

export type MarkdownTabProps = {
  client: Pick<
    Client,
    | "readFile"
    | "writeFile"
    | "readProperties"
    | "writeProperties"
    | "resolveLink"
    | "watchVault"
  >
  file: OpenedPluginFile
  revision?: number
  onFollowLink: MarkdownPreviewHost["follow"]
  onOpenWebLink?: MarkdownPreviewHost["openWeb"]
  saveRef?: RefObject<(() => Promise<void>) | undefined>
  onSaved?: (path: string, text: string) => void
  /** The link picker's keys (Ctrl+K), when the app has a picker. */
  linkPicker?: LinkPickerController
  doubleBracket?: boolean
  /** Shows the notes that are drawings, and draws them in other notes. */
  drawings?: Drawings
  /**
   * Reports the editor's view as it takes focus, and `null` as it goes, or is
   * `covered` by a drawing.
   */
  onView?: (view: EditorView | null, path: string, covered?: boolean) => void
}

/**
 * A Markdown note (ADR-0031): source and live preview share the same editor
 * document. Live preview shows the frontmatter only in the properties panel.
 */
export function MarkdownTab({
  client,
  file,
  revision,
  onFollowLink,
  onOpenWebLink,
  saveRef,
  onSaved,
  linkPicker,
  doubleBracket,
  drawings,
  onView,
}: MarkdownTabProps) {
  const view = useRef<EditorView | null>(null)
  useEffect(() => {
    linkPicker?.setDoubleBracket(view.current, doubleBracket ?? false)
  }, [linkPicker, doubleBracket])
  const preview = useRef(new Compartment())
  const scroller = useRef<HTMLDivElement>(null)
  const [mode, setMode] = useState<MarkdownMode>("live")
  // The editor is there once the file has been read.
  const [editing, setEditing] = useState(false)
  const sourceRef = useRef(false)
  const actions = useRef({ onFollowLink, onOpenWebLink, drawings })
  useEffect(() => {
    actions.current = { onFollowLink, onOpenWebLink, drawings }
  }, [onFollowLink, onOpenWebLink, drawings])
  // The note's text while it is a drawing.
  const [drawing, setDrawing] = useState<string>()
  const covered = drawings && mode === "live" ? drawing : undefined
  const [tableMenu, setTableMenu] = useState<TableMenuRequest>()
  // Read as a table's cell opens.
  const cellLinks = useRef({ linkPicker, doubleBracket })
  useEffect(() => {
    cellLinks.current = { linkPicker, doubleBracket }
  }, [linkPicker, doubleBracket])
  const buildPreview = useCallback(
    () => [
      markdownPreview(
        {
          client,
          follow: (...args) => actions.current.onFollowLink(...args),
          openWeb: (...args) =>
            actions.current.onOpenWebLink?.(...args) ?? false,
          drawing: (text, path) => {
            const shown = actions.current.drawings
            return (
              shown &&
              drawingFile(text, path, client, document).then(shown.picture)
            )
          },
          openTableMenu: setTableMenu,
          cellExtensions: () => cellLinks.current.linkPicker?.extensions ?? [],
          onCellOpen: (cell) => {
            const { linkPicker: picker, doubleBracket: brackets } =
              cellLinks.current
            picker?.setDoubleBracket(cell, brackets ?? false)
          },
        },
        [file.path],
      ),
      hideFrontmatter,
    ],
    [client, file.path],
  )

  const releaseScroll = useRef<(() => void) | undefined>(undefined)
  useEffect(() => () => releaseScroll.current?.(), [])

  function changeMode(next: MarkdownMode) {
    if (next === mode) return
    sourceRef.current = next === "source"
    setMode(next)
    const editor = view.current
    if (!editor) return
    const place = scroller.current
    const anchor = place && readScrollAnchor(editor, place)
    editor.dispatch({
      effects: preview.current.reconfigure(
        sourceRef.current ? [] : buildPreview(),
      ),
    })
    reparse(editor)
    releaseScroll.current?.()
    releaseScroll.current =
      place && anchor ? holdScrollAnchor(editor, place, anchor) : undefined
  }

  useEffect(
    () =>
      client.watchVault?.((delta) => {
        const editor = view.current
        if (!editor || sourceRef.current) return
        const otherFileChanged = delta.changed.some(
          (path) => path !== file.path,
        )
        if (otherFileChanged || delta.added.length || delta.removed.length) {
          editor.dispatch({
            effects: preview.current.reconfigure(buildPreview()),
          })
          reparse(editor)
        }
      }),
    [client, file.path, buildPreview],
  )

  // The drawings in the note follow the plugin that shows them.
  const drawn = drawings !== undefined
  const drawnBefore = useRef(drawn)
  useEffect(() => {
    if (drawnBefore.current === drawn) return
    drawnBefore.current = drawn
    const editor = view.current
    if (!editor || sourceRef.current) return
    editor.dispatch({ effects: preview.current.reconfigure(buildPreview()) })
    reparse(editor)
  }, [drawn, buildPreview])

  const [read, setRead] = useState<NoteProperties>()
  // Frontmatter of only comments is left to the text: the panel shows none.
  const [readable, setReadable] = useState(false)
  const [writeError, setWriteError] = useState<string>()
  const latestRead = useRef(0)
  const latestWrite = useRef(0)

  const refresh = useCallback(
    (text: string) => {
      const request = ++latestRead.current
      client.readProperties(text, true).then(
        (result) => {
          if (request !== latestRead.current) return
          const inPanel = panelShows(result, text)
          setRead(result)
          setReadable(inPanel)
          if (view.current) setFrontmatterInPanel(view.current, inPanel)
        },
        (cause: unknown) => {
          if (request !== latestRead.current) return
          setWriteError(String(cause))
          if (view.current) setFrontmatterInPanel(view.current, false)
        },
      )
    },
    [client],
  )

  const write = useCallback(
    (properties: Property[]) => {
      const editor = view.current
      if (!editor) return
      const before = editor.state.doc.toString()
      const request = ++latestWrite.current
      // Show the edit at once; the next click builds on it.
      latestRead.current++
      setRead((current) => {
        if (!current) return current
        const title = properties.find((property) => property.key === "title")
        return {
          ...current,
          properties,
          title: typeof title?.value === "string" ? title.value : null,
        }
      })
      client.writeProperties(before, properties, true).then(
        (after) => {
          if (request !== latestWrite.current) return
          setWriteError(undefined)
          if (view.current !== editor) return
          const current = editor.state.doc.toString()
          // An edit typed meanwhile wins; the panel follows it.
          if (current !== before) return refresh(current)
          editor.dispatch({
            changes: smallestChange(before, after),
            userEvent: "input.properties",
          })
        },
        (cause: unknown) => {
          if (request !== latestWrite.current) return
          setWriteError(cause instanceof Error ? cause.message : String(cause))
          refresh(before)
        },
      )
    },
    [client, refresh],
  )

  const onViewRef = useRef(onView)
  useEffect(() => {
    onViewRef.current = onView
  }, [onView])
  useEffect(() => {
    const path = file.path
    return () => onViewRef.current?.(null, path)
  }, [file.path])
  // Commands write in the text only while it shows.
  const hidden = covered !== undefined
  useEffect(() => {
    if (hidden) onViewRef.current?.(null, file.path, true)
    else if (view.current) onViewRef.current?.(view.current, file.path)
  }, [hidden, file.path])

  const extensions = useMemo(
    () => [
      ...(linkPicker?.extensions ?? []),
      EditorView.domEventHandlers({
        // Must not dispatch: a click moves the caret right after, and
        // CodeMirror then drops the focus change it had queued behind the
        // first transaction, so the preview never learns of the focus.
        focus: (_event, editor) => onView?.(editor, file.path),
      }),
    ],
    [linkPicker, file.path, onView],
  )

  const onText = useCallback(
    (text: string) => {
      setEditing(true)
      refresh(text)
      const isDrawing = isDrawingNote(text)
      setDrawing(isDrawing ? text : undefined)
      // The editor may have opened after the setting was last applied.
      linkPicker?.setDoubleBracket(view.current, doubleBracket ?? false)
      const shown = isDrawing && actions.current.drawings && !sourceRef.current
      if (view.current && !shown) onViewRef.current?.(view.current, file.path)
    },
    [refresh, file.path, linkPicker, doubleBracket],
  )

  return (
    <>
      <CodeTab
        prose
        scrollerRef={scroller}
        controls={
          <>
            {covered === undefined && (
              <ToolbarButton
                label="Insert table"
                icon={TableIcon}
                disabled={!editing}
                onClick={() => view.current && insertTable(view.current)}
              />
            )}
            <ViewModeSwitch mode={mode} modes={MODES} onChange={changeMode} />
          </>
        }
        header={
          read &&
          ((read.header && readable) || read.error || writeError) && (
            <PropertiesPanel
              read={read}
              readOnly={false}
              writeError={writeError}
              onChange={write}
            />
          )
        }
        cover={
          drawings &&
          covered !== undefined && (
            <DrawingView
              drawings={drawings}
              client={client}
              path={file.path}
              text={covered}
            />
          )
        }
        file={file}
        revision={revision}
        read={(path) => readVaultText(client, path, { preserveBom: true })}
        write={(path, text) => client.writeFile(path, text)}
        saveRef={saveRef}
        onSaved={onSaved}
        viewRef={view}
        onText={onText}
        extensions={extensions}
        documentExtensions={(text) => [
          obsidianMd(text, { parser: parseMarkdownPreview }),
          frontmatterPanel,
          listKeys,
          preview.current.of(sourceRef.current ? [] : buildPreview()),
        ]}
      />
      <TableMenu
        request={tableMenu}
        view={view}
        onClose={() => {
          tableMenu?.onClose()
          setTableMenu(undefined)
        }}
      />
    </>
  )
}
