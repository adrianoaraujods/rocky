import { useEffect, useState } from "react"

import type { OpenedPluginFile } from "./layout.ts"

const MIME_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
}

/** An image from the vault, read through the same client on every platform. */
export function ImageTab({
  file,
  readFile,
}: {
  file: OpenedPluginFile
  readFile: (path: string) => Promise<Uint8Array | null>
}) {
  const [url, setUrl] = useState<string>()
  const [error, setError] = useState<string>()

  useEffect(() => {
    let current = true
    let objectUrl: string | undefined
    setUrl(undefined)
    setError(undefined)
    void readFile(file.path).then(
      (bytes) => {
        if (!current) return
        if (!bytes) {
          setError(`${file.name} is no longer in the vault.`)
          return
        }
        const extension = file.path
          .slice(file.path.lastIndexOf("."))
          .toLowerCase()
        const blob = new Blob([new Uint8Array(bytes)], {
          type: MIME_TYPES[extension] ?? "application/octet-stream",
        })
        objectUrl = URL.createObjectURL(blob)
        setUrl(objectUrl)
      },
      (cause: unknown) => {
        if (current) setError(`The image could not be read: ${String(cause)}`)
      },
    )
    return () => {
      current = false
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [file.path, file.name, readFile])

  return (
    <div className="flex size-full items-center justify-center overflow-auto p-4">
      {url ? (
        <img
          src={url}
          alt={file.name}
          className="max-h-full max-w-full object-contain"
        />
      ) : (
        error && (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        )
      )}
    </div>
  )
}
