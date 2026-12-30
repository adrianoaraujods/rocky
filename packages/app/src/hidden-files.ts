import type {
  Client,
  TreeNode,
  VaultRef,
  WorkspaceSettings,
} from "@rocky/client"
import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useEffect,
  useRef,
} from "react"

/**
 * Whether `path` is a hidden file's: its name starts with a dot, or that of a
 * folder it is in does. `VaultPath::is_hidden` of the core says the same.
 */
export function isHidden(path: string): boolean {
  return path.startsWith(".") || path.includes("/.")
}

/** `node` without the hidden files in it. */
function withoutHidden(node: TreeNode): TreeNode {
  return {
    ...node,
    children: node.children
      .filter(({ path }) => !isHidden(path))
      .map(withoutHidden),
  }
}

/**
 * The vault's tree as what offers files by name lists it: without the hidden
 * ones, unless the workspace settings include them in search. The core leaves
 * them out of `search` and `listNotes` by itself.
 */
export async function offeredTree(
  client: Pick<Client, "readSettings" | "tree">,
): Promise<TreeNode> {
  const [tree, settings] = await Promise.all([
    client.tree(),
    client.readSettings(),
  ])
  return settings.includeHiddenInSearch ? tree : withoutHidden(tree)
}

/**
 * Whether the file trees of the open vault show hidden files, and what changes
 * that, kept in the workspace settings.
 */
export function useHiddenFiles({
  client,
  vault,
  settings,
  setSettings,
  setNotice,
}: {
  client: Client | undefined
  vault: VaultRef | undefined
  settings: WorkspaceSettings | undefined
  setSettings: Dispatch<SetStateAction<WorkspaceSettings | undefined>>
  setNotice: Dispatch<SetStateAction<string | undefined>>
}): { shown: boolean; toggle: () => void } {
  const shown = settings?.showHiddenFiles === true
  const vaultNow = useRef(vault)
  useEffect(() => {
    vaultNow.current = vault
  }, [vault])
  /** Counts the changes: only the last one is taken back when it fails. */
  const changes = useRef(0)
  const failure = useRef<string>(undefined)

  const toggle = useCallback(() => {
    if (!client || !vault) return
    const change = ++changes.current
    const isOpen = () => vaultNow.current === vault
    const show = (showHiddenFiles: boolean) =>
      setSettings((current) => current && { ...current, showHiddenFiles })
    const save = async () => {
      const saved = await client.readSettings()
      // Another vault's settings are not these.
      if (!isOpen()) return
      await client.writeSettings({ ...saved, showHiddenFiles: !shown })
    }
    show(!shown)
    save().then(
      () => {
        const said = failure.current
        failure.current = undefined
        if (said) setNotice((notice) => (notice === said ? undefined : notice))
      },
      (cause: unknown) => {
        if (!isOpen() || change !== changes.current) return
        show(shown)
        failure.current = `The choice to ${shown ? "hide" : "show"} hidden files could not be saved: ${String(cause)}`
        setNotice(failure.current)
      },
    )
  }, [client, vault, shown, setSettings, setNotice])
  return { shown, toggle }
}
