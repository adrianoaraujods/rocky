import type { Client, TreeNode, VaultRef } from "@rocky/client"
import { useEffect, useState } from "react"

import { isInternetShortcut } from "./internet-shortcut.ts"

export function BookmarksPanel({
  client,
  vault,
  onOpen,
}: {
  client: Client
  vault: VaultRef | undefined
  onOpen: (path: string) => void
}) {
  const [paths, setPaths] = useState<string[]>([])
  const [error, setError] = useState<string>()

  useEffect(() => {
    let generation = 0
    if (!vault) return
    function refresh() {
      const request = ++generation
      void client.tree().then(
        (tree) => {
          if (request !== generation) return
          const found = new Set<string>()
          function walk(node: TreeNode) {
            if (node.kind === "file" && isInternetShortcut(node.path))
              found.add(node.path)
            node.children.forEach(walk)
          }
          walk(tree)
          setPaths([...found].toSorted((a, b) => a.localeCompare(b)))
          setError(undefined)
        },
        (cause: unknown) => {
          if (request === generation)
            setError(`Bookmarks could not be read: ${String(cause)}`)
        },
      )
    }
    refresh()
    const unsubscribe = client.watchVault?.(refresh)
    return () => {
      generation++
      unsubscribe?.()
    }
  }, [client, vault])

  return (
    <section
      aria-label="Bookmarks"
      className="w-64 shrink-0 overflow-y-auto border-r p-2 text-sm"
    >
      {error && (
        <p role="alert" className="text-destructive px-2 py-1">
          {error}
        </p>
      )}
      {!error && paths.length === 0 && (
        <p className="text-muted-foreground px-2 py-1">No bookmarks.</p>
      )}
      {(vault ? paths : []).map((path) => (
        <button
          key={path}
          type="button"
          title={path}
          onClick={() => onOpen(path)}
          className="hover:bg-muted/50 block w-full truncate rounded-md px-2 py-1 text-left"
        >
          {path}
        </button>
      ))}
    </section>
  )
}
