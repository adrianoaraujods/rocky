import "@rocky/editor/theme.css"
import "./note-editor.css"

import { EditorView } from "@codemirror/view"
import type { Client, NoteProperties, Property } from "@rocky/client"
import {
  hostDiagnosticsEffect,
  type LinkDropHost,
  type LinkPickerController,
  linkDrop,
  livePreview,
  pasteUrlLink,
  type PreviewMode,
  previewModeEffect,
  type RockyCompletionSource,
  type RockyLinks,
  recompileEffect,
  rockyCompletions,
  rockyLinks,
  TYPST_EDITOR_LINE_HEIGHT,
} from "@rocky/editor"
import { darkTheme, type Engine, lightTheme } from "@rocky/engine"
import { cn } from "@rocky/ui/lib/utils"
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react"

import { frameTheme } from "./frame-theme.ts"
import { PropertiesPanel } from "./properties-panel.tsx"
import type { Theme } from "./theme.ts"
import { ViewModeSwitch } from "./view-mode-switch.tsx"
import type { ViewMode } from "./view-mode.ts"

/** What the note editor needs to read and write properties. */
export type PropertiesClient = Pick<
  Client,
  "readProperties" | "writeProperties"
>

export type NoteEditorProps = {
  engine: Engine
  /**
   * The note's name, or another title for it. Its `title` property, when
   * it has one, is shown instead.
   */
  title: string
  path: string
  /** The note's text when the editor opens. */
  text: string
  theme: Theme
  /** Called with the whole text after every edit. */
  onChange?: (text: string) => void
  /**
   * Reads and writes the note's properties header (ADR-0020). With it, the
   * note shows its display title and a properties panel in place of the
   * header.
   */
  properties?: PropertiesClient
  /**
   * Resolves and follows the vault links in the note's frames (ADR-0021).
   * `from` is the note's own path.
   */
  links?: RockyLinks
  /**
   * The host's suggestions for text typed inside a `link("…")` destination:
   * note names while a name is typed, the note's headings once the target
   * carries a `#` (issue #63).
   */
  completions?: RockyCompletionSource
  /**
   * Opens the link picker on Ctrl+K — and on typing `[[` when `doubleBracket`
   * is on (issue #62). See `linkPickerController`.
   */
  linkPicker?: LinkPickerController
  /**
   * Builds the link a tree item dropped into the editor becomes (issue
   * #64): the host turns the dragged item's vault path into link text.
   */
  linkDropHost?: LinkDropHost
  /** Typing `[[` opens the picker, the workspace's setting (ADR-0021). */
  doubleBracket?: boolean
  /** Enabled snippet contents, changing when frame tokens need re-reading. */
  styleKey?: string
  /** Reports the note's editor view and its path as it opens and closes,
   * for opening the picker from outside the note, such as the toolbar's
   * button, and for re-rendering dependents after a save (issue #68). */
  onView?: (view: EditorView | null, path: string) => void
}

/** The mode of the editor that owns the note's text, per view mode. */
const editorMode: Record<ViewMode, PreviewMode> = {
  live: "live",
  source: "source",
  "side-by-side": "source",
  read: "read",
}

/**
 * A note in the editor, shown in one of four view modes: live preview (every
 * block rendered except the one under the cursor), source, side-by-side
 * (source beside a rendered preview) or read.
 */
export function NoteEditor({
  engine,
  title,
  path,
  text,
  theme,
  onChange,
  properties,
  links,
  completions,
  linkPicker,
  linkDropHost,
  doubleBracket,
  styleKey,
  onView,
}: NoteEditorProps) {
  const note = useRef<HTMLElement>(null)
  const host = useRef<HTMLDivElement>(null)
  const previewHost = useRef<HTMLDivElement>(null)
  // Read at edit time, so a new callback never reopens the editor.
  const changed = useRef(onChange)
  useEffect(() => {
    changed.current = onChange
  }, [onChange])
  // Read at click time, like `onChange`.
  const linksRef = useRef(links)
  useEffect(() => {
    linksRef.current = links
  }, [links])
  const [linkHost] = useState<RockyLinks>(() => ({
    resolve: (target) =>
      linksRef.current?.resolve(target) ?? Promise.resolve("resolved"),
    follow: (target, chip, beside) =>
      linksRef.current?.follow(target, chip, beside),
    preview: (target) =>
      linksRef.current?.preview?.(target) ?? Promise.resolve(null),
  }))
  // Read at completion time, like `changed`.
  const completionsRef = useRef(completions)
  useEffect(() => {
    completionsRef.current = completions
  }, [completions])
  // One stable source: the completion state matches sources by identity, so a
  // fresh one per read would lose the offer on every update.
  const [rockySource] = useState<RockyCompletionSource>(
    () => (target: string) => completionsRef.current?.(target) ?? [],
  )
  const view = useRef<EditorView | null>(null)
  // Read when the editor opens and as the setting changes, like `changed`.
  const bracketed = useRef(doubleBracket ?? false)
  // A layout effect: the editor follows the setting before the next keystroke
  // arrives, not after a paint, so typing "[[" right after the change already
  // opens the picker.
  useLayoutEffect(() => {
    bracketed.current = doubleBracket ?? false
    linkPicker?.setDoubleBracket(view.current, bracketed.current)
  }, [linkPicker, doubleBracket])
  // Read when the editor opens and closes, like `changed`.
  const reported = useRef(onView)
  useEffect(() => {
    reported.current = onView
  }, [onView])
  const preview = useRef<EditorView | null>(null)
  const [mode, setMode] = useState<ViewMode>("live")
  // The mode a newly opened editor starts in.
  const modeRef = useRef(mode)
  const [error, setError] = useState<string>()
  // The editor opens once the engine is configured, so its first compile is
  // already in the right theme and is the only one.
  const [configured, setConfigured] = useState(false)
  const configuredStyle = useRef<string | undefined>(undefined)
  const header = useProperties(properties, view)
  const displayTitle = header.read?.title ?? title
  const noteClasses = cssClasses(header.read)
  const noteClassKey = noteClasses.join(" ")
  // Read at edit time, like `onChange`.
  const readProperties = useRef(header.refresh)
  useEffect(() => {
    readProperties.current = header.refresh
  }, [header.refresh])

  // Frames are typeset in the note view's colour tokens, read once the app's
  // theme class is in place (the app applies it in a layout effect).
  useEffect(() => {
    const element = note.current
    if (!element) return
    let current = true
    const style = `${styleKey ?? ""}\0${noteClassKey}`
    const recompile = configuredStyle.current === style
    configuredStyle.current = style
    engine
      .configure({
        theme: frameTheme(element, theme === "dark" ? darkTheme : lightTheme),
        lineHeightRatio: TYPST_EDITOR_LINE_HEIGHT,
      })
      .then(() => {
        if (!current) return
        if (!view.current || !recompile) return setConfigured(true)
        for (const editor of [view.current, preview.current])
          editor?.dispatch({ effects: recompileEffect.of(null) })
      })
      .catch((cause: unknown) => {
        if (current) setError(String(cause))
      })
    return () => {
      current = false
    }
  }, [engine, theme, styleKey, noteClassKey])

  // The editor owns the text once it opens; a new `text` opens a new editor
  // (saving edits comes with vaults, M1). Its edits reach the side-by-side
  // preview.
  useEffect(() => {
    const parent = host.current
    if (!parent || !configured) return
    const editor = new EditorView({
      parent,
      doc: text,
      extensions: [
        livePreview({
          engine,
          path,
          mode: editorMode[modeRef.current],
          onError: (cause) => setError(String(cause)),
        }),
        rockyLinks(linkHost),
        rockyCompletions(rockySource),
        ...(linkPicker?.extensions ?? []),
        ...(linkDropHost ? [linkDrop(linkDropHost)] : []),
        pasteUrlLink(),
        EditorView.contentAttributes.of({ "aria-label": `${title} source` }),
        EditorView.updateListener.of((update) => {
          if (!update.docChanged) return
          const edited = update.state.doc.toString()
          changed.current?.(edited)
          readProperties.current(edited)
        }),
      ],
      dispatchTransactions(transactions, target) {
        target.update(transactions)
        for (const transaction of transactions)
          if (transaction.docChanged)
            preview.current?.dispatch({ changes: transaction.changes })
      },
    })
    view.current = editor
    linkPicker?.setDoubleBracket(editor, bracketed.current)
    reported.current?.(editor, path)
    readProperties.current(text)
    return () => {
      view.current = null
      reported.current?.(null, path)
      editor.destroy()
    }
  }, [
    configured,
    engine,
    path,
    text,
    title,
    linkHost,
    rockySource,
    linkPicker,
    linkDropHost,
  ])

  useEffect(() => {
    modeRef.current = mode
    view.current?.dispatch({
      effects: previewModeEffect.of(editorMode[mode]),
    })
  }, [mode])

  // Side-by-side mode adds a read-only preview of the editor's text.
  useEffect(() => {
    const parent = previewHost.current
    const editor = view.current
    if (mode !== "side-by-side" || !configured || !parent || !editor) return
    const mirror = new EditorView({
      parent,
      doc: editor.state.doc,
      extensions: [
        livePreview({
          engine,
          path,
          mode: "read",
          onError: (cause) => setError(String(cause)),
        }),
        rockyLinks(linkHost),
        EditorView.contentAttributes.of({ "aria-label": `${title} preview` }),
      ],
    })
    preview.current = mirror
    return () => {
      preview.current = null
      mirror.destroy()
    }
  }, [mode, configured, engine, path, title, linkHost])

  const sideBySide = mode === "side-by-side"

  return (
    <article
      ref={note}
      aria-label={displayTitle}
      data-note-editor=""
      data-view-mode={mode}
      className={cn(
        "mx-auto flex w-full flex-col gap-4 px-6 py-4",
        sideBySide ? "max-w-6xl" : "max-w-3xl",
        noteClasses,
      )}
    >
      <div className="flex items-center justify-between gap-4">
        {properties ? (
          <h1 className="font-heading min-w-0 truncate text-2xl font-semibold">
            {displayTitle}
          </h1>
        ) : (
          <span />
        )}
        <ViewModeSwitch mode={mode} onChange={setMode} />
      </div>
      {header.read && (
        <PropertiesPanel
          read={header.read}
          readOnly={mode === "read"}
          writeError={header.writeError}
          onChange={header.write}
        />
      )}
      {error && (
        <p role="alert" className="text-destructive text-sm">
          The note could not be rendered: {error}
        </p>
      )}
      <div className={cn("grid gap-6", sideBySide && "md:grid-cols-2")}>
        <div ref={host} className="min-w-0" />
        <div
          ref={previewHost}
          hidden={!sideBySide}
          className="min-w-0 md:border-l md:pl-6"
        />
      </div>
    </article>
  )
}

/** The note classes declared by `cssclasses`: a string or a YAML list of
 * strings. They live on the note article only while that note is mounted. */
function cssClasses(read: NoteProperties | undefined): string[] {
  const value = read?.properties.find(
    (property) => property.key === "cssclasses",
  )?.value
  const declared = typeof value === "string" ? [value] : value
  if (!Array.isArray(declared)) return []
  return [
    ...new Set(
      declared.flatMap((item) =>
        typeof item === "string" ? item.split(/\s+/).filter(Boolean) : [],
      ),
    ),
  ]
}

type PropertiesState = {
  /** The properties in the editor's text, once read. */
  read?: NoteProperties
  /** Why the last panel edit could not be written. */
  writeError?: string
  /** Reads the properties in `text`, the editor's text after an edit. */
  refresh: (text: string) => void
  /** Writes `properties` into the editor's header. */
  write: (properties: Property[]) => void
}

/**
 * The properties in the editor's text, kept current as it changes, and a
 * writer for the panel's edits. Invalid properties are shown as a diagnostic
 * on the header.
 */
function useProperties(
  client: PropertiesClient | undefined,
  view: { readonly current: EditorView | null },
): PropertiesState {
  const [read, setRead] = useState<NoteProperties>()
  const [writeError, setWriteError] = useState<string>()
  const latest = useRef(0)
  const latestWrite = useRef(0)
  // The error each editor shows, so an unchanged one is not sent again.
  const shownErrors = useRef(new WeakMap<EditorView, string | undefined>())

  const refresh = useCallback(
    (text: string) => {
      if (!client) return
      const request = ++latest.current
      client
        .readProperties(text)
        .then((result) => {
          if (request !== latest.current) return
          setRead(result)
          const error = result.error
          const editor = view.current
          const key = error ? JSON.stringify(error) : undefined
          if (!editor || shownErrors.current.get(editor) === key) return
          shownErrors.current.set(editor, key)
          editor.dispatch({
            effects: hostDiagnosticsEffect.of(
              error
                ? [
                    {
                      from: error.from,
                      to: error.to,
                      severity: "error",
                      message: `Invalid properties: ${error.message}`,
                      hints: [],
                    },
                  ]
                : [],
            ),
          })
        })
        .catch((cause: unknown) => {
          if (request === latest.current) setWriteError(String(cause))
        })
    },
    [client, view],
  )

  const write = useCallback(
    (properties: Property[]) => {
      const editor = view.current
      if (!client || !editor) return
      const before = editor.state.doc.toString()
      const request = ++latestWrite.current
      // Invalidate reads of the old header and apply this edit to the panel
      // now: the next click must build on it even over a slower transport.
      latest.current++
      setRead((current) => {
        if (!current) return current
        const title = properties.find((property) => property.key === "title")
        return {
          ...current,
          properties,
          title: typeof title?.value === "string" ? title.value : null,
        }
      })
      client
        .writeProperties(before, properties)
        .then((after) => {
          // Only the latest panel edit may change the editor. Earlier HTTP
          // responses are stale, even when they arrive in call order.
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
        })
        .catch((cause: unknown) => {
          if (request !== latestWrite.current) return
          setWriteError(cause instanceof Error ? cause.message : String(cause))
          refresh(before)
        })
    },
    [client, view, refresh],
  )

  return { read, writeError, refresh, write }
}

/** The one change that turns `before` into `after`. */
function smallestChange(
  before: string,
  after: string,
): { from: number; to: number; insert: string } {
  let start = 0
  const shorter = Math.min(before.length, after.length)
  while (start < shorter && before[start] === after[start]) start++
  let end = 0
  while (
    end < shorter - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  )
    end++
  return {
    from: start,
    to: before.length - end,
    insert: after.slice(start, after.length - end),
  }
}
