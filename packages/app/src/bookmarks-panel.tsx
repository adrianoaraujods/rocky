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
  ToolTitle,
  ToolWaiting,
} from "./tool-panel.tsx"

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
  const [paths, setPaths] = useState<string[]>()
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
          setPaths([...found].toSorted(byName))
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
    <ToolPanel
      label="Bookmarks"
      busy={Boolean(vault) && !paths && !error}
      header={
        vault &&
        !error &&
        paths &&
        paths.length > 0 && (
          <ToolTitle title="Bookmarks" detail={String(paths.length)} />
        )
      }
    >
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
