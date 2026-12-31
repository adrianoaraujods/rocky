import type { PropertyValue } from "@rocky/client"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"

import {
  type DrawingProperties,
  DrawingPropertiesPanel,
} from "./drawing-properties.tsx"
import { type DrawingVault, useDrawingFiles } from "./drawing-files.ts"
import { FileDropZone } from "./file-drop-zone.tsx"
import { FormulaBox } from "./formula-box.tsx"
import {
  type FramePage,
  frameFile,
  type OpenFrameFile,
  type PropertiesHost,
  type PropertyChanges,
  withChanges,
} from "./frame-file.ts"
import { JUMP_WAIT_MS } from "./jumps.ts"
import { type PropertyMove, withMoves } from "./property-moves.ts"
import { NO_VAULT_LINKS, type PropertyLinksOptions } from "./property-links.ts"
import {
  type DrawingPage,
  type FormulaRequest,
  FrameSaveError,
  type FrameSaves,
  PluginFrame,
  type PluginFrameProps,
} from "./plugin-frame.tsx"
import { messageOf } from "./tab-state.tsx"
import { useAddProperty } from "./use-add-property.ts"
import { useFileTurn } from "./use-file-turn.tsx"

/** A plugin's page with a file open, as the app reaches it. */
export type OpenFrame = OpenFrameFile &
  FrameSaves & {
    /**
     * Opens the page anew if its file is not as it knows it. Fails when the
     * file cannot be read.
     */
    readAgain(): Promise<void>
    /** Shows a place in the file, as a link to it has it after `#`. */
    goTo(place: string): void
    /** Whether the page takes no edits, for the time its file is changed. */
    block(blocked: boolean): void
  }

/** An edit of the properties that is not in the file. */
type PropertyEdit = {
  changes: PropertyChanges
  /** Made after the changes. */
  moves: readonly PropertyMove[]
  /** Whether it was tried, and could not be saved. */
  failed: boolean
}

/**
 * A vault file in a `sandboxed-ui` plugin's page. The page stays as it is when
 * its file is renamed or moved, and is opened anew when something other than
 * itself changed the file.
 */
export function FileFrame({
  tabId,
  path,
  revision = 0,
  client,
  onVaultWrite,
  onEdit,
  register,
  propertiesHost,
  propertyLinks,
  drawingVault,
  outside,
  ...frame
}: Omit<
  PluginFrameProps,
  | "context"
  | "place"
  | "view"
  | "registerSaves"
  | "onSaveOver"
  | "onNoEdits"
  | "onOpenProperties"
  | "onOpenFormula"
  | "registerDrawing"
  | "onFilesReady"
  | "onPickPicture"
> & {
  tabId: string
  path: string
  /** Changes when the file may have changed, by the page's own saves too. */
  revision?: number
  /** Hands over the page while it is there, by its tab. */
  register: (tabId: string, frame: OpenFrame | undefined) => void
  /** For a drawing, whose properties its page's menu shows. */
  propertiesHost?: PropertiesHost
  /** What follows and makes the links in those; no client, no vault to link to. */
  propertyLinks?: Partial<Omit<PropertyLinksOptions, "path">>
  /** What the shell knows a file outside the vault as. */
  outside?: string
  /** For a drawing in the vault, which takes files of it. */
  drawingVault?: DrawingVault
}) {
  // Whether the page cannot save because another program changed its file.
  const [conflict, setConflict] = useState(false)
  const [file] = useState(() =>
    frameFile(path, propertiesHost !== undefined, setConflict),
  )
  const [page, setPage] = useState<FramePage>({ count: 0, path })
  const saves = useRef<FrameSaves>(undefined)
  const view = useRef<string>(undefined)

  // Whether the file changed while the page held edits.
  const outdated = useRef(false)
  /**
   * Opens the page anew if its file is not as it knows it. One with edits
   * stays: it is refused as it saves them, and the user can then choose. If it
   * comes to have none, it is opened anew after all.
   */
  const showChanged = useCallback(async () => {
    const next = await file.changedOutside(
      client,
      () => saves.current?.unsaved() ?? false,
    )
    outdated.current = next === "unsaved"
    if (next && next !== "unsaved") setPage(next)
  }, [file, client])

  const drawing = useRef<DrawingPage>(undefined)
  const registerDrawing = useCallback((next: DrawingPage | undefined) => {
    drawing.current = next
  }, [])
  const {
    pictures,
    place: placeFiles,
    pick,
  } = useDrawingFiles(drawingVault, path, drawing)
  const takesFiles = drawingVault !== undefined

  const files = useMemo(() => {
    const own = file.forPage(page, client, onVaultWrite)
    if (!takesFiles) return own
    // What the page has read or saved says which images it is to be sent.
    return {
      ...own,
      async readFile(at: string) {
        const bytes = await own.readFile(at)
        if (at === page.path && bytes)
          pictures.heard(new TextDecoder().decode(bytes))
        return bytes
      },
      async writeFile(at: string, text: string) {
        await own.writeFile(at, text)
        if (at === page.path) pictures.heard(text)
      },
    }
  }, [file, page, client, onVaultWrite, takesFiles, pictures])

  const container = useRef<HTMLDivElement>(null)
  const [blocked, setBlocked] = useState(false)
  // Kept a while, for a page that is on its way or about to be replaced.
  const [going, setGoing] = useState<{ place: string }>()
  useEffect(() => {
    if (!going) return
    const timer = setTimeout(() => setGoing(undefined), JUMP_WAIT_MS)
    return () => clearTimeout(timer)
  }, [going])
  const [showsProperties, setShowsProperties] = useState(false)
  const [addsProperty, setAddsProperty] = useState(false)
  useAddProperty(() => {
    setShowsProperties(true)
    setAddsProperty(true)
    return true
  })
  const propertyAdded = useCallback(() => setAddsProperty(false), [])
  const {
    properties,
    flush: flushProperties,
    unsaved: unsavedProperties,
    enterField,
  } = usePropertyEdits(file, client, propertiesHost, { onVaultWrite, onEdit })

  function closeProperties() {
    setShowsProperties(false)
    container.current?.querySelector("iframe")?.focus()
  }

  // Beside the page, so that what is typed outlives one that is replaced.
  const [formula, setFormula] = useState<FormulaRequest>()
  const isDrawing = propertiesHost !== undefined
  // The box that is open stays with the formula it is open for.
  const openFormula = useCallback(
    (request: FormulaRequest) => setFormula((open) => open ?? request),
    [],
  )

  const fileNow = useCallback(
    () => (outside === undefined ? file.path() : `outside:${outside}`),
    [file, outside],
  )
  const flushPage = useCallback(async () => saves.current?.flush(), [])
  const { waits, setEdits, cover } = useFileTurn(container, {
    file: fileNow,
    readAgain: showChanged,
    flush: flushPage,
  })

  useEffect(() => {
    const { path: at, hold, release, moveTo } = file
    register(tabId, {
      path: at,
      hold,
      release,
      moveTo,
      async flush() {
        await flushProperties()
        await saves.current?.flush()
      },
      unsaved: () => unsavedProperties() || (saves.current?.unsaved() ?? false),
      enterField,
      insertFormula: isDrawing ? () => openFormula({ source: "" }) : undefined,
      readAgain: showChanged,
      goTo: (place) => setGoing({ place }),
      block: setBlocked,
    })
    return () => register(tabId, undefined)
  }, [
    file,
    register,
    tabId,
    flushProperties,
    unsavedProperties,
    enterField,
    isDrawing,
    openFormula,
    showChanged,
  ])

  const seen = useRef(revision)
  useEffect(() => {
    if (seen.current === revision) return
    seen.current = revision
    // A file that cannot be read now leaves the page as it is.
    void showChanged().catch(() => {})
  }, [revision, showChanged])

  return (
    <div ref={container} className="relative size-full">
      <div inert={blocked || waits} className="size-full">
        <PluginFrame
          {...frame}
          key={page.count}
          client={files}
          context={{ kind: "file", path: page.path }}
          place={going}
          view={view}
          onEdit={() => {
            setEdits(true)
            onEdit?.()
          }}
          registerSaves={(next) => {
            saves.current = next
            if (!next) setEdits(false)
          }}
          onNoEdits={() => {
            setEdits(false)
            // A file that cannot be read now leaves the page as it is.
            if (outdated.current) void showChanged().catch(() => {})
          }}
          onSaveOver={conflict ? () => file.saveOver(client) : undefined}
          onOpenProperties={
            isDrawing ? () => setShowsProperties(true) : undefined
          }
          onOpenFormula={isDrawing ? openFormula : undefined}
          registerDrawing={registerDrawing}
          onFilesReady={takesFiles ? pictures.sendAll : undefined}
          onPickPicture={takesFiles ? () => void pick() : undefined}
        />
      </div>
      {cover}
      {takesFiles && !blocked && !waits && (
        <FileDropZone
          onDrop={(dropped, at) => {
            // For the keyboard, and so that this is the panel in use.
            container.current?.querySelector("iframe")?.focus()
            void placeFiles(dropped, at)
          }}
        />
      )}
      {formula && (
        <FormulaBox
          source={formula.source}
          editing={formula.element !== undefined}
          onPlace={async (picture) => {
            if (!drawing.current) throw new Error("The drawing is not open.")
            await drawing.current.placeFormula(picture, formula.element)
          }}
          onClose={() => setFormula(undefined)}
          focusAfter={() => container.current?.querySelector("iframe") ?? true}
        />
      )}
      {showsProperties && (
        <DrawingPropertiesPanel
          properties={properties}
          revision={revision}
          links={{ client: NO_VAULT_LINKS, ...propertyLinks, path }}
          adding={addsProperty}
          onAdding={propertyAdded}
          onClose={closeProperties}
        />
      )}
    </div>
  )
}

/** The properties of the drawing `file`, and the edits of them yet to save. */
function usePropertyEdits(
  file: ReturnType<typeof frameFile>,
  client: PluginFrameProps["client"],
  host: PropertiesHost | undefined,
  tell: Pick<PluginFrameProps, "onVaultWrite" | "onEdit">,
) {
  const live = useRef({ client, host, tell })
  useEffect(() => {
    live.current = { client, host, tell }
  })
  const edits = useRef(new Set<PropertyEdit>())
  const waiting = useRef(new Set<() => void>())
  const field = useRef<() => void>(undefined)

  const [actions] = useState(() => {
    const settle = () => {
      for (const done of waiting.current) done()
      waiting.current.clear()
    }
    const settled = () => {
      if (edits.current.size === 0) settle()
    }
    const withHost = () => {
      const { client: files, host: reader } = live.current
      if (!reader) throw new Error("This file has no properties")
      return {
        readFile: (path: string) => files.readFile(path),
        writeFile: (path: string, text: string) => files.writeFile(path, text),
        readProperties: reader.readProperties.bind(reader),
        writeProperties: reader.writeProperties.bind(reader),
      }
    }
    async function save(edit: PropertyEdit) {
      try {
        await file.changeProperties(withHost(), edit.changes, edit.moves)
      } catch (cause) {
        edit.failed = true
        throw cause
      }
      edits.current.delete(edit)
      settled()
      live.current.tell.onVaultWrite?.(file.path())
    }
    /** Takes out the edits that failed. */
    const takeFailed = () => {
      const failed = [...edits.current].filter((edit) => edit.failed)
      for (const edit of failed) edits.current.delete(edit)
      return {
        changes: failed.flatMap(({ changes }) => [...changes]),
        moves: failed.flatMap(({ moves }) => moves),
      }
    }
    /** Saves an edit, along with what could not be saved before. */
    const make = async (
      changes: Iterable<readonly [string, PropertyValue | undefined]>,
      moves: readonly PropertyMove[],
    ) => {
      const failed = takeFailed()
      const edit: PropertyEdit = {
        changes: new Map([...failed.changes, ...changes]),
        moves: [...failed.moves, ...moves],
        failed: false,
      }
      edits.current.add(edit)
      live.current.tell.onEdit?.()
      await save(edit)
    }
    /** Done once those under way are, which are ahead in the file's queue. */
    const underWay = async () => {
      if (edits.current.size > 0 && live.current.host)
        await file.properties(withHost()).catch(() => {})
    }
    const unsaved = () => edits.current.size > 0
    return {
      settle,
      properties: {
        async read() {
          const now = await file.properties(withHost())
          const properties = [...edits.current].reduce(
            (made, { changes, moves }) =>
              withMoves(withChanges(made, changes), moves),
            now.properties,
          )
          return { ...now, properties }
        },
        change: (key, value) => make([[key, value]], []),
        move: (move) => make([], [move]),
        async leave() {
          takeFailed()
          settled()
          await underWay()
          return edits.current.size === 0
        },
        typed(enter) {
          field.current = enter
        },
        unsaved,
      } satisfies DrawingProperties,
      enterField() {
        const enter = field.current
        // Once: the field tells of it again if more is typed.
        field.current = undefined
        enter?.()
      },
      unsaved,
      /** Done once what was edited is in the file; tries again what failed. */
      async flush() {
        await underWay()
        for (const edit of edits.current) {
          if (!edit.failed) continue
          try {
            await save(edit)
          } catch (cause) {
            throw new FrameSaveError(
              messageOf(cause),
              new Promise((done) => waiting.current.add(done)),
            )
          }
        }
      },
    }
  })
  // Nothing is left to save here: whoever waits goes on.
  const { settle } = actions
  useEffect(() => settle, [settle])
  return actions
}
