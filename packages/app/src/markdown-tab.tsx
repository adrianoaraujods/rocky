import { indentUnit } from "@codemirror/language"
import { Compartment, Prec } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import type {
  Client,
  NoteProperties,
  Property,
  VaultDelta,
} from "@rocky/client"
import {
  linkDrop,
  type LinkDropHost,
  type LinkPickerController,
  spelling,
} from "@rocky/editor"
import { obsidianMd, reparse } from "codemirror-obsidian-md/editor"
import { FilePenIcon, TableIcon } from "lucide-react"
import {
  type RefObject,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"

import { CodeTab, type HeaderSave } from "./code-tab.tsx"
import { drawingFile, isDrawingNote } from "./drawing-note.ts"
import { picturesOf } from "./drawing-files.ts"
import { drawnText } from "./drawing-text.ts"
import { type Drawings, DrawingView } from "./drawing-view.tsx"
import type { Tables } from "./frame-tables.ts"
import type { OpenedPluginFile } from "./layout.ts"
import { linkCompletions, placesIn } from "./markdown-completion.ts"
import { markupEnter } from "./markdown-enter.ts"
import {
  frontmatterPanel,
  hideFrontmatter,
  noteHeaderEnd,
  panelShows,
  setFrontmatterInPanel,
} from "./markdown-frontmatter.ts"
import { parseMarkdownPreview } from "./markdown-parse.ts"
import { markdownProse } from "./markdown-prose.ts"
import {
  type MarkdownPreviewHost,
  markdownPreview,
} from "./markdown-preview.ts"
import {
  insertTable,
  leaveCell,
  type TableMenuRequest,
} from "./markdown-table.ts"
import { TableMenu } from "./markdown-table-menu.tsx"
import type { FramePicture } from "./frame-pictures.ts"
import { keptAnswers } from "./kept-answers.ts"
import type { ShownSheet } from "./markdown-sheet.ts"
import { isDrawingPath } from "./paths.ts"
import {
  PropertiesPanel,
  type PropertiesPanelHandle,
} from "./properties-panel.tsx"
import {
  type PropertyLinksClient,
  useFollowedAfter,
  usePropertyLinks,
} from "./property-links.ts"
import { holdScrollAnchor, readScrollAnchor } from "./scroll-anchor.ts"
import { SpellingContext } from "./spelling.tsx"
import { messageOf } from "./tab-state.tsx"
import { ToolbarButton } from "./tab-toolbar.tsx"
import { smallestChange } from "./text-change.ts"
import type { OpenEditor } from "./use-autosave.ts"
import { UnwrittenProperties, withProperties } from "./unwritten-properties.ts"
import type { PickerRequest } from "./use-link-picker.ts"
import { readVaultText } from "./vault-text.ts"
import { heldChanges } from "./use-pressed.ts"
import { useModeToggle } from "./use-mode-toggle.ts"
import type { VaultWrites } from "./vault-writes.ts"
import { ViewModeSwitch } from "./view-mode-switch.tsx"

/** Markdown notes have the modes their one editor can show. */
const MODES = ["live", "source"] as const
type MarkdownMode = (typeof MODES)[number]

/** What `answer` comes to, to compare with another. */
const asText = (answer: Promise<unknown>): Promise<string> =>
  answer.then(JSON.stringify, String)

/** The Markdown language binds Enter too; Rocky's goes first. */
const listKeys = [
  Prec.highest(markupEnter),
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
  > &
    PropertyLinksClient &
    Partial<Pick<Client, "noteHeadings">>
  file: OpenedPluginFile
  revision?: number
  onFollowLink: MarkdownPreviewHost["follow"]
  onOpenWebLink?: MarkdownPreviewHost["openWeb"]
  saveRef?: RefObject<OpenEditor | undefined>
  /** Called with every edit. */
  onEdit?: () => void
  onSaved?: (path: string, text: string) => void
  /** The link picker's keys (Ctrl+K), when the app has a picker. */
  linkPicker?: LinkPickerController
  /** Builds the link a tree item dropped on the note becomes. */
  linkDropHost?: LinkDropHost
  /** Opens the link picker for a link in the properties. */
  onPickLink?: (request: PickerRequest) => void
  doubleBracket?: boolean
  /** What to put in the note at `path` when `text` is pasted there. */
  pasted?: (text: string, path: string) => string
  /** Shows the notes that are drawings, and draws them in other notes. */
  drawings?: Drawings
  /** Reads the spreadsheets that the note embeds, while their plugin is on. */
  tables?: Tables
  /** Converts the Obsidian drawing at `path` to one Rocky can edit. */
  onConvertDrawing?: (path: string) => void
  /** What Rocky does to the files of the vault, some of which the note shows. */
  writes?: Pick<VaultWrites, "subscribe">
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
  onEdit,
  onSaved,
  linkPicker,
  linkDropHost,
  onPickLink,
  doubleBracket,
  pasted,
  drawings,
  tables,
  onConvertDrawing,
  writes,
  onView,
}: MarkdownTabProps) {
  const view = useRef<EditorView | null>(null)
  useEffect(() => {
    linkPicker?.setDoubleBracket(view.current, doubleBracket ?? false)
  }, [linkPicker, doubleBracket])
  const preview = useRef(new Compartment())
  const scroller = useRef<HTMLDivElement>(null)
  const panel = useRef<PropertiesPanelHandle>(null)
  const [mode, setMode] = useState<MarkdownMode>("live")
  const [read, setRead] = useState<NoteProperties>()
  // The editor is there once the file has been read.
  const [editing, setEditing] = useState(false)
  const sourceRef = useRef(false)
  const actions = useRef({
    onFollowLink,
    onOpenWebLink,
    drawings,
    tables,
    pasted,
  })
  useEffect(() => {
    actions.current = { onFollowLink, onOpenWebLink, drawings, tables, pasted }
  }, [onFollowLink, onOpenWebLink, drawings, tables, pasted])
  const vaultLinks = usePropertyLinks({
    client,
    path: file.path,
    writes,
    onFollowLink: (target, place, newTab) =>
      onFollowLink(target, place, newTab, file.path),
    onOpenWebLink,
    onPickLink,
  })
  const { links: propertyLinks, track } = useFollowedAfter(vaultLinks)
  // The note's text while it is a drawing.
  const [drawing, setDrawing] = useState<string>()
  const covered = drawings && mode === "live" ? drawing : undefined
  const [tableMenu, setTableMenu] = useState<TableMenuRequest>()
  // Read as a table's cell opens.
  const cellLinks = useRef({ linkPicker, doubleBracket })
  useEffect(() => {
    cellLinks.current = { linkPicker, doubleBracket }
  }, [linkPicker, doubleBracket])
  // The files the note shows, and what reads them for it.
  const [filesShown] = useState(() => new Set<string>())
  // Where the links and embeds that show were found to lead, as text.
  const [found] = useState(() => new Map<string, Promise<string>>())
  const shownFiles = useMemo(
    () => ({
      readFile: (path: string) => {
        filesShown.add(path)
        return client.readFile(path)
      },
      resolveLink: (from: string, target: string) => {
        const answer = client.resolveLink(from, target)
        found.set(JSON.stringify([from, target]), asText(answer))
        return answer
      },
    }),
    [client, filesShown, found],
  )
  const speller = use(SpellingContext)
  // What the note's text and the cells of its tables are written with.
  const writing = useCallback(
    () => [
      linkCompletions((target) =>
        placesIn(client, file.path, target, actions.current.tables),
      ),
      EditorView.clipboardInputFilter.of(
        (text) => actions.current.pasted?.(text, file.path) ?? text,
      ),
      speller ? spelling(speller, markdownProse) : [],
    ],
    [client, file.path, speller],
  )
  // Shown while what the note shows is read again, so that it does not blink.
  const [lastDrawn] = useState(() => keptAnswers<FramePicture | ShownSheet>())
  // Goes up when a picture in the drawing the note is may have changed.
  const [drawingRevision, setDrawingRevision] = useState(0)
  const buildPreview = useCallback(
    () => [
      markdownPreview(
        {
          client: shownFiles,
          follow: (...args) => actions.current.onFollowLink(...args),
          openWeb: (...args) =>
            actions.current.onOpenWebLink?.(...args) ?? false,
          drawing: (text, path, wanted) => {
            const picture = actions.current.drawings?.picture
            if (!picture) return undefined
            if (isDrawingPath(path))
              return picturesOf(text, path, shownFiles).then((pictures) =>
                picture({ text: drawnText(text), pictures }, wanted),
              )
            return drawingFile(text, path, shownFiles, document).then((drawn) =>
              picture({ text: drawn }, wanted),
            )
          },
          table:
            actions.current.tables &&
            (async (path, place, wanted) => {
              const bytes = await shownFiles.readFile(path)
              if (!bytes) throw new Error("the file is missing")
              const { tables: reader } = actions.current
              if (!reader) throw new Error("the spreadsheet plugin is off")
              return reader.read({ path, bytes, place }, wanted)
            }),
          lastDrawn,
          openTableMenu: setTableMenu,
          cellWriting: writing,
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
    [shownFiles, lastDrawn, writing, file.path],
  )

  const releaseScroll = useRef<(() => void) | undefined>(undefined)
  useEffect(() => () => releaseScroll.current?.(), [])

  function changeMode(next: MarkdownMode) {
    if (next === mode) return
    panel.current?.enter()
    sourceRef.current = next === "source"
    setMode(next)
    const editor = view.current
    if (!editor) return
    const place = scroller.current
    leaveCell(editor)
    const anchor = place && readScrollAnchor(editor, place, read?.header?.to)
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

  const takeFocus = useModeToggle(mode, changeMode)
  // Not in `changeMode`: a drawing still covers the text then.
  // oxlint-disable-next-line react/exhaustive-effect-dependencies
  useEffect(() => takeFocus(view.current), [mode, takeFocus])

  useEffect(() => {
    const changes = heldChanges()
    /** How often the preview was drawn again. */
    let drawn = 0
    let stopped = false
    /** Shows the files again; not under a press, whose link would be replaced. */
    const redraw = () =>
      void changes.run(() => {
        const editor = view.current
        if (!editor || sourceRef.current) return
        drawn++
        found.clear()
        editor.dispatch({
          effects: preview.current.reconfigure(buildPreview()),
        })
        reparse(editor)
      })
    /** Whether a link or an embed leads elsewhere than when it was drawn. */
    const leadsElsewhere = async () => {
      const links = [...found].map(async ([link, before]) => {
        const [from, target] = JSON.parse(link) as [string, string]
        const now = asText(client.resolveLink(from, target))
        return (await now) !== (await before)
      })
      return (await Promise.all(links)).includes(true)
    }
    // Most changes, such as those of a build, are to files that this note has
    // nothing to do with.
    const follow = ({ added, changed, removed }: VaultDelta) => {
      const isShown = changed.some(
        (path) => path !== file.path && filesShown.has(path),
      )
      if (isShown || added.length > 0 || removed.length > 0)
        setDrawingRevision((current) => current + 1)
      if (isShown) return redraw()
      if (sourceRef.current) return
      const before = drawn
      void leadsElsewhere().then((elsewhere) => {
        if (elsewhere && !stopped && drawn === before) redraw()
      })
    }
    const stops = [
      client.watchVault?.(follow),
      writes?.subscribe((delta) => {
        // Rocky saves as the user types elsewhere.
        const { added, changed, removed } = delta
        if (
          added.length > 0 ||
          removed.length > 0 ||
          changed.some((path) => filesShown.has(path))
        )
          follow(delta)
      }),
    ]
    return () => {
      stopped = true
      changes.stop()
      for (const stop of stops) stop?.()
    }
  }, [client, writes, file.path, filesShown, found, buildPreview])

  // The drawings and spreadsheets in the note follow the plugins that show them.
  const drawn = `${drawings !== undefined} ${tables !== undefined}`
  const drawnBefore = useRef(drawn)
  useEffect(() => {
    if (drawnBefore.current === drawn) return
    drawnBefore.current = drawn
    const editor = view.current
    if (!editor || sourceRef.current) return
    editor.dispatch({ effects: preview.current.reconfigure(buildPreview()) })
    reparse(editor)
  }, [drawn, buildPreview])

  // Frontmatter that cannot be read is left to the text.
  const [readable, setReadable] = useState(false)
  const [writeError, setWriteError] = useState<string>()
  const headerSave = useRef<HeaderSave>(undefined)
  // Goes up as an edit is given up: a new panel has nothing typed in it.
  const [discarded, setDiscarded] = useState(0)
  const [unwritten] = useState(() => new UnwrittenProperties("markdown"))
  const latestRead = useRef(0)

  const refresh = useCallback(
    (text: string) => {
      const request = ++latestRead.current
      client.readProperties(text, "markdown").then(
        (result) => {
          if (request !== latestRead.current) return
          const inPanel = panelShows(result)
          setRead(unwritten.shown(text, result))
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
    [client, unwritten],
  )

  const write = useCallback(
    async (properties: Property[], key: string) => {
      const editor = view.current
      if (!editor) return
      // Show the edit at once; the next click builds on it.
      setRead((current) => current && withProperties(current, properties))
      const done = unwritten
        .write(
          client,
          () =>
            view.current === editor ? editor.state.doc.toString() : undefined,
          key,
          properties.find((property) => property.key === key)?.value,
        )
        .then(
          (written) => {
            if (!written) return
            setWriteError(undefined)
            editor.dispatch({
              changes: smallestChange(written.before, written.after),
              userEvent: "input.properties",
            })
          },
          (cause: unknown) => {
            setWriteError(messageOf(cause))
            throw cause
          },
        )
      track(done)
      return done
    },
    [client, unwritten, track],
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
      linkDropHost
        ? linkDrop(linkDropHost, {
            headerEnd: noteHeaderEnd,
            // Text next to a table would be a part of it.
            belowBlocks: true,
          })
        : [],
      EditorView.domEventHandlers({
        // Must not dispatch: a click moves the caret right after, and
        // CodeMirror then drops the focus change it had queued behind the
        // first transaction, so the preview never learns of the focus.
        focus: (_event, editor) => onView?.(editor, file.path),
      }),
    ],
    [linkPicker, linkDropHost, file.path, onView],
  )

  const onText = useCallback(
    (text: string) => {
      setEditing(true)
      takeFocus(view.current, true)
      refresh(text)
      const isDrawing = isDrawingNote(text)
      setDrawing(isDrawing ? text : undefined)
      // The editor may have opened after the setting was last applied.
      linkPicker?.setDoubleBracket(view.current, doubleBracket ?? false)
      const shown = isDrawing && actions.current.drawings && !sourceRef.current
      if (view.current && !shown) onViewRef.current?.(view.current, file.path)
    },
    [refresh, file.path, linkPicker, doubleBracket, takeFocus],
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
            {covered !== undefined && onConvertDrawing && (
              <ToolbarButton
                label="Convert to .excalidraw"
                icon={FilePenIcon}
                onClick={() => onConvertDrawing(file.path)}
              />
            )}
            <ViewModeSwitch mode={mode} modes={MODES} onChange={changeMode} />
          </>
        }
        header={
          read &&
          ((read.header && readable) || read.error || writeError) && (
            <PropertiesPanel
              ref={panel}
              key={discarded}
              read={read}
              readOnly={false}
              inText={mode === "source"}
              writeError={writeError}
              links={propertyLinks}
              onChange={(next, key) =>
                headerSave.current?.upcoming(write(next, key))
              }
              onTyped={(enter) => headerSave.current?.fieldTyped(enter)}
            />
          )
        }
        headerSaveRef={headerSave}
        onDropRefused={() => {
          unwritten.dropRefused()
          if (view.current) refresh(view.current.state.doc.toString())
          setWriteError(undefined)
          setDiscarded((count) => count + 1)
        }}
        cover={
          drawings &&
          covered !== undefined && (
            <DrawingView
              drawings={drawings}
              client={shownFiles}
              path={file.path}
              text={covered}
              revision={drawingRevision}
              onFollowLink={onFollowLink}
              onOpenWebLink={onOpenWebLink}
            />
          )
        }
        file={file}
        revision={revision}
        read={(path) => readVaultText(client, path, file.name)}
        write={(path, text) => client.writeFile(path, text)}
        saveRef={saveRef}
        onEdit={onEdit}
        onSaved={onSaved}
        viewRef={view}
        onText={onText}
        extensions={extensions}
        documentExtensions={(text) => [
          writing(),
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
