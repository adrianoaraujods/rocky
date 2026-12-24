import { useEffect, useMemo, useRef, useState } from "react"

import { type FramePage, frameFile, type OpenFrameFile } from "./frame-file.ts"
import {
  type FrameSaves,
  PluginFrame,
  type PluginFrameProps,
} from "./plugin-frame.tsx"

/** A plugin's page with a file open, as the app reaches it. */
export type OpenFrame = OpenFrameFile &
  FrameSaves & {
    /**
     * Opens the page anew if its file is not as it knows it. Fails when the
     * file cannot be read.
     */
    readAgain(): Promise<void>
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
  ...frame
}: Omit<PluginFrameProps, "context" | "registerSaves"> & {
  tabId: string
  path: string
  /** Changes when the file may have changed, by the page's own saves too. */
  revision?: number
  /** Hands over the page while it is there, by its tab. */
  register: (tabId: string, frame: OpenFrame | undefined) => void
}) {
  const [file] = useState(() => frameFile(path))
  const [page, setPage] = useState<FramePage>({ count: 0, path })
  const saves = useRef<FrameSaves>(undefined)

  const files = useMemo(
    () => file.forPage(page, client, onVaultWrite),
    [file, page, client, onVaultWrite],
  )

  useEffect(() => {
    const { path: at, hold, release, moveTo } = file
    register(tabId, {
      path: at,
      hold,
      release,
      moveTo,
      flush: async () => saves.current?.flush(),
      unsaved: () => saves.current?.unsaved() ?? false,
      async readAgain() {
        const next = await file.changedOutside(client)
        if (next) setPage(next)
      },
    })
    return () => register(tabId, undefined)
  }, [file, register, tabId, client])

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
    <PluginFrame
      {...frame}
      key={page.count}
      client={files}
      context={{ kind: "file", path: page.path }}
      registerSaves={(next) => {
        saves.current = next
      }}
    />
  )
}
