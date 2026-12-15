import { useEffect, useState } from "react"

import type { OpenedPluginFile } from "./layout.ts"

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
}: {
  file: OpenedPluginFile
  readFile: (path: string) => Promise<Uint8Array | null>
}) {
  const [result, setResult] = useState<{
    path: string
    url?: string
    error?: string
  }>()

  useEffect(() => {
    let current = true
    let objectUrl: string | undefined
    void readFile(file.path).then(
      (bytes) => {
        if (!current) return
        if (!bytes) {
          setResult({
            path: file.path,
            error: `${file.name} is no longer in the vault.`,
          })
          return
        }
        const blob = new Blob([new Uint8Array(bytes)], {
          type: imageMimeType(file.path) ?? "application/octet-stream",
        })
        objectUrl = URL.createObjectURL(blob)
        setResult({ path: file.path, url: objectUrl })
      },
      (cause: unknown) => {
        if (current) {
          setResult({
            path: file.path,
            error: `The image could not be read: ${String(cause)}`,
          })
        }
      },
    )
    return () => {
      current = false
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [file.path, file.name, readFile])

  // A result from the previously-open file must not flash while this file's
  // bytes load; keying the result by path resets the view without an extra
  // synchronous state update in the effect.
  const displayed = result?.path === file.path ? result : undefined

  return (
    <div className="flex size-full items-center justify-center overflow-auto p-4">
      {displayed?.url ? (
        <img
          src={displayed.url}
          alt={file.name}
          className="max-h-full max-w-full object-contain"
        />
      ) : (
        displayed?.error && (
          <p role="alert" className="text-destructive text-sm">
            {displayed.error}
          </p>
        )
      )}
    </div>
  )
}
