import type { Client, Trash } from "@rocky/client"
import { Button } from "@rocky/ui/components/button"
import {
  FileIcon,
  FileTextIcon,
  FolderIcon,
  RotateCcwIcon,
  XIcon,
} from "lucide-react"
import { useEffect, useState } from "react"

export type TrashViewProps = {
  client: Client
  /** A trash entry was restored to `path`. */
  onRestored: (path: string) => void
  onClose: () => void
}

/**
 * The open vault's trash (ADR-0019): what the vault's fallback trash holds,
 * each restorable to the path it was deleted from.
 */
export function TrashView({ client, onRestored, onClose }: TrashViewProps) {
  const [trash, setTrash] = useState<Trash>()
  const [error, setError] = useState<string>()

  useEffect(() => {
    let current = true
    client.trashed().then(
      (read) => current && setTrash(read),
      (cause) => current && setError(`The trash could not be read: ${cause}`),
    )
    return () => {
      current = false
    }
  }, [client])

  async function restore(path: string) {
    try {
      const restored = await client.restore(path)
      setError(undefined)
      onRestored(restored)
      setTrash(await client.trashed())
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  return (
    <section aria-labelledby="trash-heading" className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2 px-2 pb-1">
        <h3 id="trash-heading" className="font-medium">
          Trash
        </h3>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Close trash"
          title="Close trash"
          onClick={onClose}
        >
          <XIcon />
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-destructive px-2 py-1">
          {error}
        </p>
      )}
      {trash?.system && (
        <p className="text-muted-foreground px-2 py-1 text-xs">
          Files deleted here go to your system's trash. Restore them from there.
        </p>
      )}
      {trash &&
        (trash.entries.length === 0 ? (
          <p className="text-muted-foreground px-2 py-1">The trash is empty.</p>
        ) : (
          <ul className="flex flex-col gap-0.5">
            {trash.entries.map((entry) => (
              <li
                key={entry.path}
                className="hover:bg-muted/50 flex items-center gap-2 rounded-md px-2 py-1"
              >
                {entry.kind === "folder" ? (
                  <FolderIcon className="size-4 shrink-0" aria-hidden />
                ) : entry.kind === "note" ? (
                  <FileTextIcon className="size-4 shrink-0" aria-hidden />
                ) : (
                  <FileIcon className="size-4 shrink-0" aria-hidden />
                )}
                <span
                  className="min-w-0 flex-1 truncate"
                  title={entry.original}
                >
                  {entry.original}
                </span>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Restore ${entry.original}`}
                  title={`Restore ${entry.original}`}
                  onClick={() => void restore(entry.path)}
                >
                  <RotateCcwIcon />
                </Button>
              </li>
            ))}
          </ul>
        ))}
    </section>
  )
}
