import "./code-tab.css"

import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from "@codemirror/commands"
import {
  bracketMatching,
  indentOnInput,
  LanguageDescription,
  syntaxHighlighting,
} from "@codemirror/language"
import { Compartment, EditorState, type Extension } from "@codemirror/state"
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view"
import { classHighlighter } from "@lezer/highlight"
import { documentText, external, fileText, lineEndings } from "@rocky/editor"
import {
  type ReactNode,
  type RefObject,
  use,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react"

import { codeLanguages } from "./code-languages.ts"
import type { OpenedPluginFile } from "./layout.ts"
import { NoteScroller } from "./note-scroller.tsx"
import { holdScrollAnchor } from "./scroll-anchor.ts"
import {
  messageOf,
  RefusedProperties,
  SaveFailure,
  TabError,
  TabLoading,
  TabNotice,
} from "./tab-state.tsx"
import {
  TabToolbar,
  ToolbarLocation,
  ToolbarSaveStatus,
} from "./tab-toolbar.tsx"
import { discardEdits, mergeFileText, takeFileText } from "./text-change.ts"
import type { ChangeOf } from "./text-merge.ts"
import {
  type Autosave,
  type OpenEditor,
  useAutosave,
  useOpenEditor,
} from "./use-autosave.ts"
import {
  CarriedViewContext,
  carriedEditor,
  goOn,
} from "./windows/carried-views.ts"

const editorTheme = EditorView.theme({
  "&": {
    backgroundColor: "var(--background)",
    color: "var(--foreground)",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": {
    fontFamily: "var(--font-mono, ui-monospace, monospace)",
    fontSize: "0.875rem",
    lineHeight: "1.5",
    overflow: "auto",
  },
  ".cm-gutters": {
    backgroundColor: "var(--muted)",
    color: "var(--muted-foreground)",
    border: "none",
  },
  ".cm-activeLine": {
    backgroundColor: "color-mix(in oklab, var(--muted) 60%, transparent)",
  },
  ".cm-activeLineGutter": { backgroundColor: "var(--accent)" },
  ".cm-cursor, .cm-dropCursor": {
    borderLeft: "2px solid var(--foreground)",
    marginLeft: "-1px",
  },
  // As specific as CodeMirror's own rule for a focused editor, whose colour
  // is made for a light page.
  ".cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground":
    {
      backgroundColor: "color-mix(in oklab, var(--primary) 25%, transparent)",
    },
  ".cm-matchingBracket": {
    backgroundColor: "color-mix(in oklab, var(--primary) 25%, transparent)",
  },
})

/** A file of code fills its tab and scrolls inside it, both ways. */
const codeLayout: Extension = [
  lineNumbers(),
  highlightActiveLineGutter(),
  highlightActiveLine(),
  EditorView.theme({ "&": { height: "100%" } }),
]

/** What takes the edits made in a note's header, and what is typed there. */
export type HeaderSave = Pick<Autosave, "upcoming" | "fieldTyped">

export type CodeTabProps = {
  file: OpenedPluginFile
  /** Reads the file's text; rejects with a readable message when it can't. */
  read: (path: string) => Promise<string>
  /** Saves the file's whole text. */
  write: (path: string, text: string, base?: string) => Promise<void>
  /**
   * Changes when the file changed outside this tab (the watcher's sweep, or
   * another tab's save): the text is read again, and the editor's takes what
   * changed.
   */
  revision?: number
  /** Receives what the app can ask of the open editor. */
  saveRef?: RefObject<OpenEditor | undefined>
  /** Called with every edit. */
  onEdit?: () => void
  /** Called with the path and text after a save landed. */
  onSaved?: (path: string, text: string) => void
  /** Receives the editor's view while it exists (`null` otherwise). */
  viewRef?: RefObject<EditorView | null>
  /**
   * Called with the whole text when the editor first shows it, after every
   * edit, and when it is replaced from outside. It is the editor's document,
   * whose line breaks are all `\n`.
   */
  onText?: (text: string) => void
  /** Extra extensions for the editor, such as the link picker's keys. */
  extensions?: Extension[]
  /** Configures extensions that need the file’s initial source. */
  documentExtensions?: (text: string) => Extension
  /**
   * The text is a note: it is written in a column, without line numbers, and
   * scrolls together with `header`.
   */
  prose?: boolean
  /** Shown above a note's text. */
  header?: ReactNode
  /** Receives what takes the edits made in the header, not in the text. */
  headerSaveRef?: RefObject<HeaderSave | undefined>
  /** The last such edit, which was refused, is given up. */
  onDropRefused?: () => void
  /** Shown in the place of the text, which stays as it is behind it. */
  cover?: ReactNode
  /** Controls at the end of the toolbar. */
  controls?: ReactNode
  /** The element a note scrolls in. */
  scrollerRef?: RefObject<HTMLDivElement | null>
}

/** What became of one try at reading the file at `path`. */
type Opened = { path: string; attempt: number; ready: boolean; error?: string }

/**
 * A code or plain-text file in CodeMirror 6, with the syntax highlighting
 * its extension asks for. Edits are saved once typing pauses, and when the
 * tab closes.
 */
export function CodeTab({
  file,
  read,
  write,
  revision = 0,
  saveRef,
  onEdit,
  onSaved,
  viewRef,
  onText,
  extensions: extra,
  documentExtensions,
  prose = false,
  header,
  headerSaveRef,
  onDropRefused,
  cover,
  controls,
  scrollerRef,
}: CodeTabProps) {
  const host = useRef<HTMLDivElement>(null)
  const ownView = useRef<EditorView | null>(null)
  const view = viewRef ?? ownView
  const language = useRef(new Compartment())
  const [opened, setOpened] = useState<Opened>()
  // Counts the tries at reading the file; a new one reads it again.
  const [attempt, setAttempt] = useState(0)

  // Read at edit time, so the editor is never rebuilt for a new callback.
  const readRef = useRef(read)
  const onTextRef = useRef(onText)
  const extraRef = useRef(extra)
  const documentExtensionsRef = useRef(documentExtensions)
  useEffect(() => {
    readRef.current = read
    onTextRef.current = onText
    extraRef.current = extra
    documentExtensionsRef.current = documentExtensions
  }, [read, onText, extra, documentExtensions])

  const save = useAutosave({ path: file.path, write, onEdit, onSaved })
  const { edit, flush, opened: fileOpened, rebased, fileText: savedText } = save
  const { upcoming, fieldTyped, reread } = save
  useEffect(() => {
    if (headerSaveRef) headerSaveRef.current = { upcoming, fieldTyped }
  }, [headerSaveRef, upcoming, fieldTyped])
  const editRef = useRef(edit)
  useEffect(() => {
    editRef.current = edit
  }, [edit])

  const takeRewrite = useCallback(
    (text: string, of: ChangeOf) => {
      const editor = view.current
      const before = savedText()
      if (before === text) return
      if (editor && before !== undefined)
        return rebased(text, of, mergeFileText(editor, before, text, of))
      // A file still being read is read again.
      rebased(text, of)
      setAttempt((count) => count + 1)
    },
    [view, savedText, rebased],
  )
  const takeFile = useCallback(
    (text: string) => {
      if (view.current) takeFileText(view.current, text)
    },
    [view],
  )
  useOpenEditor(saveRef, file.name, save, takeRewrite, takeFile)

  const loadedRevision = useRef(revision)

  const carriedPlace = use(CarriedViewContext)
  const carriedRef = useRef(carriedPlace)
  useEffect(() => {
    carriedRef.current = carriedPlace
    return carriedPlace?.views.register(carriedPlace.tabId, () =>
      view.current
        ? carriedEditor(
            view.current,
            scrollerRef?.current ?? view.current.scrollDOM,
          )
        : {},
    )
  }, [carriedPlace, view, scrollerRef])

  // The editor for this file: built once its text is read, and rebuilt for
  // another file.
  useEffect(() => {
    let current = true
    let created: EditorView | undefined
    const readNewest = async () => {
      for (;;) {
        const { current: since } = loadedRevision
        const text = await readRef.current(file.path)
        // The file may have changed after what was read of it.
        if (since === loadedRevision.current) return text
      }
    }
    void readNewest().then(
      (text) => {
        if (!current || !host.current) return
        setOpened({ path: file.path, attempt, ready: true })
        fileOpened(text)
        const doc = documentText(text)
        const extensions: Extension[] = [
          lineEndings(text),
          prose ? [] : codeLayout,
          history(),
          drawSelection(),
          indentOnInput(),
          bracketMatching(),
          syntaxHighlighting(classHighlighter),
          EditorState.tabSize.of(2),
          keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
          language.current.of([]),
          editorTheme,
          ...(extraRef.current ?? []),
          documentExtensionsRef.current?.(doc) ?? [],
          EditorView.updateListener.of((update) => {
            if (!update.docChanged) return
            if (!update.transactions.some((tr) => tr.annotation(external))) {
              editRef.current(fileText(update.state))
            }
            onTextRef.current?.(update.state.doc.toString())
          }),
        ]
        const { views, tabId } = carriedRef.current ?? {}
        const carried =
          tabId === undefined ? undefined : views?.arrivedAt(tabId)
        const { selection, extensions: past } = goOn(carried, doc)
        created = new EditorView({
          parent: host.current,
          state: EditorState.create({
            doc,
            selection,
            extensions: [...extensions, past],
          }),
        })
        view.current = created
        if (carried?.anchor)
          holdScrollAnchor(
            created,
            scrollerRef?.current ?? created.scrollDOM,
            carried.anchor,
          )
        onTextRef.current?.(doc)
        const description = LanguageDescription.matchFilename(
          codeLanguages,
          file.name,
        )
        if (description) {
          void description.load().then(
            (support) => {
              if (current && created) {
                created.dispatch({
                  effects: language.current.reconfigure(support),
                })
              }
            },
            // A grammar that fails to load leaves the file as plain text.
            () => {},
          )
        }
      },
      (cause: unknown) => {
        if (!current) return
        setOpened({
          path: file.path,
          attempt,
          ready: false,
          error: messageOf(cause),
        })
      },
    )
    return () => {
      current = false
      created?.destroy()
      view.current = null
    }
  }, [file.path, file.name, view, prose, attempt, fileOpened, scrollerRef])

  // A change from outside: take the new text in place, with the edits not
  // saved yet kept.
  useEffect(() => {
    if (loadedRevision.current === revision) return
    loadedRevision.current = revision
    if (!view.current) return
    let current = true
    void reread((path) => readRef.current(path)).then(
      () => {
        if (current) setOpened((now) => now && { ...now, error: undefined })
      },
      (cause: unknown) => {
        // The text already open stays, with the reason above it.
        if (current && view.current)
          setOpened((now) => now && { ...now, error: messageOf(cause) })
      },
    )
    return () => {
      current = false
    }
  }, [revision, reread, view])

  // What happened to a file open before this one says nothing about it.
  const shown =
    opened?.path === file.path && opened.attempt === attempt
      ? opened
      : undefined
  const failed = shown !== undefined && !shown.ready
  return (
    <div data-code-editor className="flex size-full min-h-0 flex-col">
      <TabToolbar>
        <ToolbarLocation file={file} />
        <ToolbarSaveStatus save={save} />
        {controls}
      </TabToolbar>
      <SaveFailure
        save={save}
        onRetry={() => void flush()}
        onDiscard={() => discardEdits(view.current, save)}
      />
      <RefusedProperties
        reason={save.refused}
        onDiscard={() => {
          save.dropRefused()
          onDropRefused?.()
        }}
      />
      {shown?.ready && shown.error && <TabNotice>{shown.error}</TabNotice>}
      <div className="relative flex min-h-0 flex-1 flex-col">
        {failed && (
          <TabError
            title={`${file.name} could not be opened`}
            detail={shown.error ?? ""}
            onRetry={() => setAttempt((count) => count + 1)}
          />
        )}
        {!shown && <TabLoading />}
        {cover}
        {prose ? (
          <div className={cover ? "hidden" : "contents"}>
            <NoteScroller view={view} scrollerRef={scrollerRef}>
              {header}
              <div ref={host} />
            </NoteScroller>
          </div>
        ) : (
          <div ref={host} hidden={failed} className="min-h-0 flex-1" />
        )}
      </div>
    </div>
  )
}
