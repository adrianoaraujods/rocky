import type { Client, Trash } from "@rocky/client"
import { Button } from "@rocky/ui/components/button"
import { FileIcon, FileTextIcon, FolderIcon, RotateCcwIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"

import { useHeldWhilePressed } from "./use-pressed.ts"

export type TrashViewProps = {
  client: Client
  /** A trash entry was restored to `path`. */
  onRestored: (path: string) => void
}

/**
 * The open vault's trash (ADR-0019): what the vault's fallback trash holds,
 * each restorable to the path it was deleted from. Shown in a dialog, which
 * provides its heading and close button.
 */
export function TrashView({ client, onRestored }: TrashViewProps) {
  const [read, setTrash] = useState<Trash>()
  const [problem, setError] = useState<string>()
  // The entries being restored or waiting their turn.
  const [restoring, setRestoring] = useState<ReadonlySet<string>>(new Set())
  const queue = useRef(Promise.resolve())
  const [done, setRestored] = useState<string>()
  const { trash, error, restored, busy } = useHeldWhilePressed({
    trash: read,
    error: problem,
    restored: done,
    busy: restoring,
  })
  const root = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let current = true
    client.trashed().then(
      (entries) => current && setTrash(entries),
      (cause) => current && setError(`The trash could not be read: ${cause}`),
    )
    return () => {
      current = false
    }
  }, [client])

  /** Restores an entry once the ones asked for before it are done. */
  function restore(path: string) {
    // What an earlier one in the queue reports stays until a fresh start.
    if (restoring.size === 0) {
      // One that came in under this very press was not seen yet.
      setError((current) => (current === error ? undefined : current))
      setRestored(undefined)
    }
    setRestoring((current) => new Set(current).add(path))
    queue.current = queue.current.then(() => restoreNow(path))
  }

  async function restoreNow(path: string) {
    try {
      const original = await client.restore(path)
      setRestored(original)
      onRestored(original)
      setTrash(await client.trashed())
      // The button that was pressed goes away with its row. Keep the keyboard
      // in the dialog instead of losing it to the page.
      root.current?.focus()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setRestoring((current) => {
        const next = new Set(current)
        next.delete(path)
        return next
      })
    }
  }

  return (
    <div
      ref={root}
      tabIndex={-1}
      className="flex flex-col gap-2 text-sm outline-none"
    >
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <p aria-live="polite" className="empty:hidden">
        {restored && `Restored ${restored}`}
      </p>
      {trash?.system && (
        <p className="text-muted-foreground text-xs">
          Files deleted here go to your system's trash. Restore them from there.
        </p>
      )}
      {trash &&
        (trash.entries.length === 0 ? (
          <p className="text-muted-foreground">The trash is empty.</p>
        ) : (
          <>
            <p className="text-muted-foreground text-xs">
              Restoring puts a file back where it was. Rocky never deletes what
              is here.
            </p>
            <ul className="divide-y border-y">
              {trash.entries.map((entry) => (
                <li key={entry.path} className="flex items-center gap-2 py-1.5">
                  {entry.kind === "folder" ? (
                    <FolderIcon className="size-4 shrink-0" aria-hidden />
                  ) : entry.kind === "note" ? (
                    <FileTextIcon className="size-4 shrink-0" aria-hidden />
                  ) : (
                    <FileIcon className="size-4 shrink-0" aria-hidden />
                  )}
                  <span className="min-w-0 flex-1" title={entry.original}>
                    <span className="block truncate">
                      {entry.original.slice(
                        entry.original.lastIndexOf("/") + 1,
                      )}
                    </span>
                    {entry.original.includes("/") && (
                      <span className="text-muted-foreground block truncate text-xs">
                        {entry.original}
                      </span>
                    )}
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={`Restore ${entry.original}`}
                    disabled={busy.has(entry.path)}
                    onClick={() => restore(entry.path)}
                  >
                    <RotateCcwIcon />
                    Restore
                  </Button>
                </li>
              ))}
            </ul>
          </>
        ))}
    </div>
  )
}
