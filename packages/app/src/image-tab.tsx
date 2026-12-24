import { useEffect, useState } from "react"

import type { OpenedPluginFile } from "./layout.ts"
import { messageOf, TabError, TabLoading } from "./tab-state.tsx"
import { TabToolbar, ToolbarLocation } from "./tab-toolbar.tsx"

const MIME_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
}

export function imageMimeType(path: string): string | undefined {
  return MIME_TYPES[path.slice(path.lastIndexOf(".")).toLowerCase()]
}

/** An image from the vault, read through the same client on every platform. */
export function ImageTab({
  file,
  readFile,
  revision = 0,
}: {
  file: OpenedPluginFile
  readFile: (path: string) => Promise<Uint8Array | null>
  /** Changes when the file did: it is read again, and shown once it is there. */
  revision?: number
}) {
  const [result, setResult] = useState<{
    path: string
    /** Which try at reading the file this came from. */
    attempt: number
    url?: string
    /** The picture's own size, once the browser has decoded it. */
    size?: { width: number; height: number }
    error?: string
  }>()
  // Counts the tries at reading the file; a new one reads it again.
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let current = true
    void readFile(file.path).then(
      (bytes) => {
        if (!current) return
        if (!bytes) {
          setResult({
            path: file.path,
            attempt,
            error: `${file.name} is no longer in the vault.`,
          })
          return
        }
        const blob = new Blob([new Uint8Array(bytes)], {
          type: imageMimeType(file.path) ?? "application/octet-stream",
        })
        setResult({ path: file.path, attempt, url: URL.createObjectURL(blob) })
      },
      (cause: unknown) => {
        if (current)
          setResult({ path: file.path, attempt, error: messageOf(cause) })
      },
    )
    return () => {
      current = false
    }
    // A new revision means the file changed, so it is read again.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, [file.path, file.name, readFile, attempt, revision])

  const url = result?.url
  useEffect(() => {
    if (url) return () => URL.revokeObjectURL(url)
  }, [url])

  // A result from the previously-open file must not flash while this file's
  // bytes load; keying the result by path resets the view without an extra
  // synchronous state update in the effect.
  const displayed =
    result?.path === file.path && result.attempt === attempt
      ? result
      : undefined

  return (
    <div className="flex size-full min-h-0 flex-col">
      <TabToolbar>
        <ToolbarLocation file={file} />
        {displayed?.size && (
          <span className="text-muted-foreground shrink-0 px-1 text-xs tabular-nums">
            {displayed.size.width} × {displayed.size.height}
          </span>
        )}
      </TabToolbar>
      <div className="relative min-h-0 flex-1">
        {displayed?.error ? (
          <TabError
            title={`${file.name} could not be shown`}
            detail={displayed.error}
            onRetry={() => setAttempt((count) => count + 1)}
          />
        ) : displayed?.url ? (
          <div className="absolute inset-0 flex items-center justify-center p-4">
            <img
              src={displayed.url}
              alt={file.name}
              className="max-h-full max-w-full object-contain"
              onLoad={({ currentTarget: image }) =>
                // An SVG without a size of its own has none to show.
                image.naturalWidth > 0 &&
                setResult((now) =>
                  now && now.url === displayed.url
                    ? {
                        ...now,
                        size: {
                          width: image.naturalWidth,
                          height: image.naturalHeight,
                        },
                      }
                    : now,
                )
              }
              onError={() =>
                setResult((now) =>
                  now && now.url === displayed.url
                    ? {
                        path: file.path,
                        attempt,
                        error:
                          "The file is damaged, or it is not an image this system can show.",
                      }
                    : now,
                )
              }
            />
          </div>
        ) : (
          <TabLoading />
        )}
      </div>
    </div>
  )
}
