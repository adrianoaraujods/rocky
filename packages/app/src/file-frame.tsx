import type { Property } from "@rocky/client"
import { useEffect, useMemo, useRef, useState } from "react"

import {
  type DrawingProperties,
  DrawingPropertiesPanel,
} from "./drawing-properties.tsx"
import {
  type FramePage,
  frameFile,
  type OpenFrameFile,
  type PropertiesHost,
} from "./frame-file.ts"
import {
  FrameSaveError,
  type FrameSaves,
  PluginFrame,
  type PluginFrameProps,
} from "./plugin-frame.tsx"
import { messageOf } from "./tab-state.tsx"

/** A plugin's page with a file open, as the app reaches it. */
export type OpenFrame = OpenFrameFile &
  FrameSaves & {
    /**
     * Opens the page anew if its file is not as it knows it. Fails when the
     * file cannot be read.
     */
    readAgain(): Promise<void>
  }

/** An edit of the properties that is not in the file. */
type PropertyEdit = {
  before: readonly Property[]
  after: readonly Property[]
  /** Why it could not be saved, once it could not. */
  error?: string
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
  register,
  propertiesHost,
  ...frame
}: Omit<PluginFrameProps, "context" | "registerSaves" | "onOpenProperties"> & {
  tabId: string
  path: string
  /** Changes when the file may have changed, by the page's own saves too. */
  revision?: number
  /** Hands over the page while it is there, by its tab. */
  register: (tabId: string, frame: OpenFrame | undefined) => void
  /** For a drawing, whose properties its page's menu shows. */
  propertiesHost?: PropertiesHost
}) {
  const [file] = useState(() => frameFile(path, propertiesHost !== undefined))
  const [page, setPage] = useState<FramePage>({ count: 0, path })
  const saves = useRef<FrameSaves>(undefined)

  const files = useMemo(
    () => file.forPage(page, client, onVaultWrite),
    [file, page, client, onVaultWrite],
  )

  const container = useRef<HTMLDivElement>(null)
  const [showsProperties, setShowsProperties] = useState(false)
  const {
    properties,
    flush: flushProperties,
    unsaved: unsavedProperties,
    drop: dropProperties,
  } = usePropertyEdits(file, client, propertiesHost, onVaultWrite)

  function closeProperties() {
    // One that could not be saved is given up with the panel that shows it.
    dropProperties()
    setShowsProperties(false)
    container.current?.querySelector("iframe")?.focus()
  }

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
      async readAgain() {
        const next = await file.changedOutside(client)
        if (next) setPage(next)
      },
    })
    return () => register(tabId, undefined)
  }, [file, register, tabId, client, flushProperties, unsavedProperties])

  const seen = useRef(revision)
  useEffect(() => {
    if (seen.current === revision) return
    seen.current = revision
    void file.changedOutside(client).then(
      (next) => next && setPage(next),
      // A file that cannot be read now leaves the page as it is.
      () => {},
    )
  }, [file, revision, client])

  return (
    <div ref={container} className="relative size-full">
      <PluginFrame
        {...frame}
        key={page.count}
        client={files}
        context={{ kind: "file", path: page.path }}
        registerSaves={(next) => {
          saves.current = next
        }}
        onOpenProperties={
          propertiesHost ? () => setShowsProperties(true) : undefined
        }
      />
      {showsProperties && (
        <DrawingPropertiesPanel
          properties={properties}
          revision={revision}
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
  onWrite: PluginFrameProps["onVaultWrite"],
) {
  const live = useRef({ client, host, onWrite })
  useEffect(() => {
    live.current = { client, host, onWrite }
  })
  const edits = useRef(new Set<PropertyEdit>())
  const waiting = useRef(new Set<() => void>())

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
        await file.changeProperties(withHost(), edit.before, edit.after)
      } catch (cause) {
        edit.error = messageOf(cause)
        throw cause
      }
      edits.current.delete(edit)
      settled()
      live.current.onWrite?.(file.path())
    }
    const dropFailed = () => {
      for (const edit of edits.current)
        if (edit.error !== undefined) edits.current.delete(edit)
      settled()
    }
    const unsaved = () => edits.current.size > 0
    return {
      settle,
      properties: {
        read: async () => file.properties(withHost()),
        async change(before, after) {
          // The panel shows the last failure only, and builds on the file.
          dropFailed()
          const edit: PropertyEdit = { before, after }
          edits.current.add(edit)
          await save(edit)
        },
        unsaved,
      } satisfies DrawingProperties,
      unsaved,
      drop: dropFailed,
      /** Done once what was edited is in the file; tries again what failed. */
      async flush() {
        // Those under way are ahead in the file's queue.
        if (edits.current.size > 0 && live.current.host)
          await file.properties(withHost()).catch(() => {})
        for (const edit of edits.current) {
          if (edit.error === undefined) continue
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
