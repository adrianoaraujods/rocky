import "@rocky/editor/theme.css"
import "./note-editor.css"

import { EditorView } from "@codemirror/view"
import type { Client, NoteProperties, Property } from "@rocky/client"
import {
  external,
  fileText,
  hostDiagnosticsEffect,
  type LinkDropHost,
  type LinkPickerController,
  lineEndings,
  linkDrop,
  propertiesHeaderEnd,
  livePreview,
  pasteUrlLink,
  type PreviewMode,
  previewModeEffect,
  type RockyCompletionSource,
  type RockyLinks,
  recompileEffect,
  rockyCompletions,
  rockyLinks,
  spelling,
  TYPST_EDITOR_LINE_HEIGHT,
} from "@rocky/editor"
import { darkTheme, type Engine, lightTheme } from "@rocky/engine"
import { cn } from "@rocky/ui/lib/utils"
import {
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react"

import { frameTheme } from "./frame-theme.ts"
import type { OpenedPluginFile } from "./layout.ts"
import { NoteScroller } from "./note-scroller.tsx"
import {
  PropertiesPanel,
  type PropertiesPanelHandle,
} from "./properties-panel.tsx"
import type { PropertyMove } from "./property-moves.ts"
import { type PropertyLinks, useFollowedAfter } from "./property-links.ts"
import {
  holdScrollAnchor,
  readScrollAnchor,
  type ScrollAnchor,
} from "./scroll-anchor.ts"
import { SpellingContext } from "./spelling.tsx"
import {
  messageOf,
  RefusedProperties,
  SaveFailure,
  TabLoading,
  TabNotice,
} from "./tab-state.tsx"
import {
  TabToolbar,
  ToolbarLocation,
  ToolbarSaveStatus,
} from "./tab-toolbar.tsx"
import { discardEdits } from "./text-change.ts"
import type { Theme } from "./theme.ts"
import { usePropertyWrites } from "./use-property-writes.ts"
import type { Autosave, SaveState } from "./use-autosave.ts"
import {
  CarriedViewContext,
  carriedEditor,
  goOn,
  useCarriedMode,
} from "./windows/carried-views.ts"
import { useAddProperty } from "./use-add-property.ts"
import { useModeToggle } from "./use-mode-toggle.ts"
import { ViewModeSwitch } from "./view-mode-switch.tsx"
import type { ViewMode } from "./view-mode.ts"
import { noteInput } from "./writing/note-input.ts"
import { WritingContext } from "./writing/writing-menu.tsx"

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
  /** The note's autosave, shown in the toolbar; none for the sample note. */
  save?: SaveState &
    Pick<
      Autosave,
      | "flush"
      | "discard"
      | "upcoming"
      | "fieldTyped"
      | "refused"
      | "dropRefused"
    >
  /** Edits that did not save were dropped; the file holds `text`. */
  onDiscard?: (text: string) => void
  /** The file the note is in, named in the toolbar. */
  file?: OpenedPluginFile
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
  /** Shows, follows and makes the links in the properties. */
  propertyLinks?: PropertyLinks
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
  save,
  onDiscard,
  file,
  properties,
  links,
  propertyLinks,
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
  const scroller = useRef<HTMLDivElement>(null)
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
    follow: (target, chip, newTab) =>
      linksRef.current?.follow(target, chip, newTab),
    openWeb: (url, system) => linksRef.current?.openWeb?.(url, system) ?? false,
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
  const [mode, setMode] = useCarriedMode<ViewMode>(
    ["live", "source", "side-by-side", "read"],
    "live",
  )
  // The mode a newly opened editor starts in.
  const modeRef = useRef(mode)
  // Why the engine could not be configured, and why the last compile failed.
  const [configError, setConfigError] = useState<string>()
  const [renderError, setRenderError] = useState<string>()
  const error = configError ?? renderError
  const [showRenderError] = useState(
    () => (cause: unknown) =>
      setRenderError(cause === undefined ? undefined : messageOf(cause)),
  )
  // The editor opens once the engine is configured, so its first compile is
  // already in the right theme and is the only one.
  const [configured, setConfigured] = useState(false)
  const configuredStyle = useRef<string | undefined>(undefined)
  const { links: panelLinks, track } = useFollowedAfter(propertyLinks)
  const header = useProperties(properties, view, track)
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
        setConfigError(undefined)
        if (!view.current || !recompile) return setConfigured(true)
        view.current.dispatch({ effects: recompileEffect.of(null) })
      })
      .catch((cause: unknown) => {
        if (!current) return
        setConfigError(messageOf(cause))
        // The source still opens, so the text can be read and edited.
        setConfigured(true)
      })
    return () => {
      current = false
    }
  }, [engine, theme, styleKey, noteClassKey])

  // The text at the top of the tab, read before the mode changes how the
  // note is laid out, and kept there while the new mode settles.
  const anchor = useRef<ScrollAnchor | undefined>(undefined)
  const panel = useRef<PropertiesPanelHandle>(null)
  const changeMode = (next: ViewMode) => {
    if (next === mode) return
    panel.current?.enter()
    anchor.current =
      view.current && scroller.current
        ? readScrollAnchor(
            view.current,
            scroller.current,
            header.read?.header?.to,
          )
        : undefined
    setMode(next)
  }
  const takeFocus = useModeToggle(mode, changeMode)
  useAddProperty(() => {
    if (mode !== "live") {
      changeMode("live")
      // The properties are at the top, wherever the text was.
      anchor.current = undefined
      return false
    }
    panel.current?.add()
    return panel.current !== null
  })
  const speller = use(SpellingContext)
  const writing = use(WritingContext)
  // Not the sample, nor a file from outside.
  const inVault = file !== undefined && !file.outside

  const carriedPlace = use(CarriedViewContext)
  const carriedRef = useRef(carriedPlace)
  useEffect(() => {
    carriedRef.current = carriedPlace
    return carriedPlace?.views.register(carriedPlace.tabId, () =>
      view.current && scroller.current
        ? carriedEditor(view.current, scroller.current)
        : {},
    )
  }, [carriedPlace])

  // The editor owns the text once it opens; whoever has it take another does so
  // through its view. Its edits reach the side-by-side preview, and so does
  // what has it compile again.
  const opensWith = useRef(text)
  useEffect(() => {
    opensWith.current = text
  }, [text])
  useEffect(() => {
    const parent = host.current
    if (!parent || !configured) return
    const opening = opensWith.current
    const { views, tabId } = carriedRef.current ?? {}
    const carried = tabId === undefined ? undefined : views?.arrivedAt(tabId)
    const { selection, extensions: past } = goOn(carried, opening)
    const editor = new EditorView({
      parent,
      doc: opening,
      selection,
      extensions: [
        past,
        lineEndings(opening),
        livePreview({
          engine,
          path,
          mode: editorMode[modeRef.current],
          onError: showRenderError,
        }),
        rockyLinks(linkHost),
        rockyCompletions(rockySource),
        ...(linkPicker?.extensions ?? []),
        ...(linkDropHost
          ? [linkDrop(linkDropHost, { headerEnd: propertiesHeaderEnd })]
          : []),
        pasteUrlLink(),
        writing ? noteInput({ language: "typst", path, inVault }, writing) : [],
        speller
          ? spelling(speller, {
              source: (state) => state.doc,
              read: ({ doc }) => engine.prose({ path, text: doc.toString() }),
            })
          : [],
        EditorView.contentAttributes.of({ "aria-label": `${title} source` }),
        EditorView.updateListener.of((update) => {
          if (!update.docChanged) return
          if (!update.transactions.some((tr) => tr.annotation(external)))
            changed.current?.(fileText(update.state))
          readProperties.current(update.state.doc.toString())
        }),
      ],
      dispatchTransactions(transactions, target) {
        target.update(transactions)
        for (const { changes, docChanged, effects } of transactions) {
          const recompiles = effects.filter((e) => e.is(recompileEffect))
          if (docChanged || recompiles.length > 0)
            preview.current?.dispatch({ changes, effects: recompiles })
        }
      },
    })
    view.current = editor
    linkPicker?.setDoubleBracket(editor, bracketed.current)
    reported.current?.(editor, path)
    readProperties.current(editor.state.doc.toString())
    takeFocus(editor, true)
    if (carried?.anchor && scroller.current)
      holdScrollAnchor(editor, scroller.current, carried.anchor)
    return () => {
      view.current = null
      reported.current?.(null, path)
      editor.destroy()
    }
  }, [
    configured,
    engine,
    path,
    title,
    linkHost,
    rockySource,
    linkPicker,
    linkDropHost,
    showRenderError,
    takeFocus,
    speller,
    writing,
    inVault,
  ])

  useEffect(() => {
    modeRef.current = mode
    const editor = view.current
    if (!editor) return
    editor.dispatch({ effects: previewModeEffect.of(editorMode[mode]) })
    takeFocus(editor)
    const kept = anchor.current
    anchor.current = undefined
    if (kept && scroller.current)
      return holdScrollAnchor(editor, scroller.current, kept)
  }, [mode, takeFocus])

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
          onError: showRenderError,
        }),
        rockyLinks(linkHost),
        writing ? noteInput({ language: "typst", path, inVault }, writing) : [],
        EditorView.contentAttributes.of({ "aria-label": `${title} preview` }),
      ],
    })
    preview.current = mirror
    return () => {
      preview.current = null
      mirror.destroy()
    }
  }, [
    mode,
    configured,
    engine,
    path,
    title,
    linkHost,
    showRenderError,
    writing,
    inVault,
  ])

  const sideBySide = mode === "side-by-side"

  return (
    <article
      ref={note}
      aria-label={displayTitle}
      data-note-editor=""
      data-view-mode={mode}
      className={cn("flex size-full min-h-0 flex-col", noteClasses)}
    >
      <TabToolbar>
        {file ? <ToolbarLocation file={file} /> : <span className="flex-1" />}
        {save && <ToolbarSaveStatus save={save} />}
        <ViewModeSwitch mode={mode} onChange={changeMode} />
      </TabToolbar>
      {save && (
        <SaveFailure
          save={save}
          onRetry={() => void save.flush()}
          onDiscard={() => {
            const kept = discardEdits(view.current, save)
            if (kept !== undefined) onDiscard?.(kept)
          }}
        />
      )}
      {save && (
        <RefusedProperties
          reason={save.refused}
          onDiscard={() => {
            save.dropRefused()
            header.discard()
          }}
        />
      )}
      {error && (
        <TabNotice>
          The note could not be rendered: {error}. Its text is safe; switch to
          Source to edit it.
        </TabNotice>
      )}
      <NoteScroller view={view} scrollerRef={scroller} wide={sideBySide}>
        {properties && (
          <h1 className="font-heading truncate text-3xl font-bold tracking-tight">
            {displayTitle}
          </h1>
        )}
        {header.read && (
          <PropertiesPanel
            ref={panel}
            key={header.discarded}
            read={header.read}
            readOnly={mode === "read"}
            inText={editorMode[mode] === "source"}
            writeError={header.writeError}
            links={panelLinks}
            onChange={(next, key) => {
              const work = header.write(next, key)
              // One that failed is told of in the panel.
              if (save) save.upcoming(work)
              else work.catch(() => {})
            }}
            onMove={(key, before) => {
              const work = header.move({ key, before })
              if (save) save.upcoming(work)
              else work.catch(() => {})
            }}
            onTyped={save?.fieldTyped}
          />
        )}
        {/* Side by side while both fit; a narrow panel stacks them. */}
        <div className="relative flex flex-wrap gap-6">
          <div ref={host} className="min-w-0 flex-1 basis-72" />
          <div
            ref={previewHost}
            hidden={!sideBySide}
            className="min-w-0 flex-1 basis-72"
          />
        </div>
        {!configured && <TabLoading label="Opening note…" />}
      </NoteScroller>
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
  /**
   * Writes `properties`, after an edit to `key`, into the editor's header;
   * fails when it cannot.
   */
  write: (properties: Property[], key: string) => Promise<void>
  /** Moves a property in the editor's header. */
  move: (move: PropertyMove) => Promise<void>
  /** Has the panel forget the edit that failed. */
  discard: () => void
  /** How often that was done: a new panel has nothing typed in it. */
  discarded: number
}

/**
 * The properties in the editor's text, kept current as it changes, and a
 * writer for the panel's edits. Invalid properties are shown as a diagnostic
 * on the header.
 */
function useProperties(
  client: PropertiesClient | undefined,
  view: { readonly current: EditorView | null },
  /** Takes each write under way. */
  track: (write: Promise<unknown>) => void,
): PropertiesState {
  const [discarded, setDiscarded] = useState(0)
  const { read, writeError, show, fail, write, move, dropRefused } =
    usePropertyWrites(client, view, track)
  const latest = useRef(0)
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
          show(text, result)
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
          if (request === latest.current) fail(cause)
        })
    },
    [client, view, show, fail],
  )

  const discard = useCallback(() => {
    dropRefused()
    const editor = view.current
    if (editor) refresh(editor.state.doc.toString())
    setDiscarded((count) => count + 1)
  }, [view, refresh, dropRefused])

  return { read, writeError, refresh, write, move, discard, discarded }
}
