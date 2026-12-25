import type { Client, TreeNode, VaultRef } from "@rocky/client"
import { useEffect, useState } from "react"

import { isInternetShortcut } from "./internet-shortcut.ts"
import {
  FileLabel,
  fileNameOf,
  folderOf,
  ToolError,
  ToolMessage,
  ToolPanel,
  ToolRow,
  ToolWaiting,
} from "./tool-panel.tsx"
import { useHeldWhilePressed } from "./use-pressed.ts"

/** By name, as they are listed, then by folder. */
function byName(a: string, b: string): number {
  return (
    fileNameOf(a).localeCompare(fileNameOf(b)) ||
    folderOf(a).localeCompare(folderOf(b))
  )
}

/** The vault's web page shortcuts (`.url` files); picking one opens it. */
export function BookmarksPanel({
  client,
  vault,
  onOpen,
}: {
  client: Client
  vault: VaultRef | undefined
  onOpen: (path: string) => void
}) {
  const [found, setPaths] = useState<string[]>()
  const [problem, setError] = useState<string>()
  const { paths, error } = useHeldWhilePressed({ paths: found, error: problem })

  useEffect(() => {
    let generation = 0
    if (!vault) return
    function refresh() {
      const request = ++generation
      void client.tree().then(
        (tree) => {
          if (request !== generation) return
          const shortcuts = new Set<string>()
          function walk(node: TreeNode) {
            if (node.kind === "file" && isInternetShortcut(node.path))
              shortcuts.add(node.path)
            node.children.forEach(walk)
          }
          walk(tree)
          setPaths([...shortcuts].toSorted(byName))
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
    <ToolPanel label="Bookmarks" busy={Boolean(vault) && !paths && !error}>
      {!vault ? (
        <ToolMessage>Open a vault to see its bookmarks.</ToolMessage>
      ) : error ? (
        <ToolError>{error}</ToolError>
      ) : !paths ? (
        <ToolWaiting>Reading…</ToolWaiting>
      ) : paths.length === 0 ? (
        <ToolMessage hint="Web pages saved in the vault as .url files are listed here.">
          No bookmarks.
        </ToolMessage>
      ) : (
        <ul aria-label="Bookmarks">
          {paths.map((path) => (
            <li key={path}>
              <ToolRow
                aria-label={path}
                title={path}
                onClick={() => onOpen(path)}
              >
                <FileLabel name={fileNameOf(path)} folder={folderOf(path)} />
              </ToolRow>
            </li>
          ))}
        </ul>
      )}
    </ToolPanel>
  )
}
