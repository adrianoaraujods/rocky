import type { Client } from "@rocky/client"
import { useEffect, useMemo, useState } from "react"

import { type LinkPlace, openDrawingLink } from "./drawing-link.ts"
import { drawingFile } from "./drawing-note.ts"
import type { FramePicture } from "./frame-pictures.ts"
import { type FramePageFiles, PluginFrame } from "./plugin-frame.tsx"
import type { PluginManifest } from "./plugins.ts"
import { messageOf, TabError, TabLoading } from "./tab-state.tsx"
import type { Theme } from "./theme.ts"

/** What shows the drawings of a vault, while the Excalidraw plugin is on. */
export type Drawings = {
  plugin: PluginManifest
  pageFiles?: () => Promise<FramePageFiles>
  theme: Theme
  /** Draws the text of an `.excalidraw` file. */
  picture: (text: string) => Promise<FramePicture>
}

const refuse = async () => {
  throw new Error("The drawing in a note is only shown.")
}

/**
 * The drawing of a note of Obsidian's Excalidraw plugin, to look around in:
 * Excalidraw's view mode, in the plugin's frame. Nothing is ever saved.
 */
export function DrawingView({
  drawings,
  client,
  path,
  text,
  revision,
  onFollowLink,
  onOpenWebLink,
}: {
  drawings: Drawings
  client: Pick<Client, "readFile" | "resolveLink">
  path: string
  /** The note's text. */
  text: string
  /** Changes when a file the drawing shows may have changed. */
  revision?: number
  onFollowLink: (
    target: string,
    place: LinkPlace,
    beside: boolean,
    from: string,
  ) => void
  onOpenWebLink?: (url: string, system: boolean) => boolean
}) {
  const [read, setRead] = useState<{ file?: string; error?: string }>({})
  useEffect(() => {
    let current = true
    drawingFile(text, path, client, document).then(
      (file) => current && setRead({ file }),
      (cause: unknown) => current && setRead({ error: messageOf(cause) }),
    )
    return () => {
      current = false
    }
    // A new revision means a file it shows changed, so it is made again.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, [client, path, text, revision])
  const { file, error } = read
  const frameClient = useMemo(
    () => ({
      readFile: async () => new TextEncoder().encode(file),
      writeFile: refuse,
      writeFileBytes: refuse,
      readPluginFile: async () => null,
    }),
    [file],
  )
  if (error !== undefined)
    return <TabError title="The drawing could not be shown" detail={error} />
  if (file === undefined) return <TabLoading />
  return (
    <PluginFrame
      // Another drawing is another page: this one reads its file once.
      key={file}
      plugin={drawings.plugin}
      client={frameClient}
      context={{ kind: "file", path, readOnly: true }}
      theme={drawings.theme}
      pageFiles={drawings.pageFiles}
      onOpenLink={(link) =>
        openDrawingLink(link, {
          follow: (target, place, beside) =>
            onFollowLink(target, place, beside, path),
          openWeb: onOpenWebLink,
        })
      }
    />
  )
}
