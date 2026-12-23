import {
  type LinkRewrite,
  type TreeNode,
  type VaultRef,
  type WorkspaceSettings,
  vaultName,
} from "@rocky/client"
import { useCallback, useEffect, useRef, useState } from "react"

import { isInternetShortcut } from "./internet-shortcut.ts"
import {
  BUILT_IN_PLUGINS,
  documentTypeAt,
  type PluginManifest,
  pluginEnabled,
} from "./plugins.ts"
import { movedIds, parentFolder } from "./tree-rows.ts"
import { applyProfile, type Profile } from "./profiles.ts"
import sampleNote from "./sample-note.typ?raw"
import type { VaultSidebarProps } from "./vault-sidebar.tsx"

/** A note type "New note" can create: its id and its name ("Typst note"). */
export type NoteType = { id: string; name: string }

/**
 * The note types a vault can create besides the default: only listed once a
 * plugin besides Typst contributes one (issue #98), so with the Markdown
 * plugin off Typst is the only type and there is nothing to pick.
 */
export function creatableNoteTypes(
  plugins: readonly PluginManifest[],
  enabledPlugins: readonly string[] | undefined,
): NoteType[] {
  const contributed = plugins.flatMap((plugin) =>
    pluginEnabled(enabledPlugins, plugin.id)
      ? plugin.contributes.documentTypes
          .filter((type) => type.note)
          .map((type) => ({ id: type.id, name: type.name }))
      : [],
  )
  return contributed.length === 0
    ? []
    : [{ id: "typst", name: "Typst note" }, ...contributed]
}

/** What the name field is open for. */
export type Draft =
  | { action: "folder"; folder: string }
  /** A note in `folder`; of `documentType`, or the vault's default (issue #98). */
  | { action: "note"; folder: string; documentType?: NoteType }
  /** A child note under a note (ADR-0025). */
  | { action: "child"; parent: string; row: string }
  /** `row` is the tree row it opens at: a clone shares its path with its home. */
  | { action: "rename"; node: TreeNode; row: string }

/** A rename or move whose links would break (issue #67): the rewrites were
 * fetched before the operation and are previewed in a dialog, which waits
 * for the user's choice before the operation runs. */
type PendingRewrite = {
  /** The rewrites the operation would make, previewed in the dialog. */
  rewrites: LinkRewrite[]
  /** Does the rename or move, resolving to the path it lands at. */
  run: () => Promise<string>
  /** The path the entry has now, before the operation. */
  from: string
}

/** Vault lifecycle and file-tree operations, separate from tree rendering. */
export function useVaultSidebar({
  client,
  initialVault,
  onVaultOpen,
  onVaultOpening,
  offerProfile: offered,
  onOfferProfile,
  onOpenNote,
  onNoteCreated,
  onOpenInternetShortcut,
  onOpenPluginFile,
  onBeforeRename,
  onRenamed,
  onBeforeMove,
  onMoved,
  onBeforeTrash,
  onTrashed,
  actionsRef,
  onSettingsChanged,
  root = "",
  plugins = BUILT_IN_PLUGINS,
}: VaultSidebarProps) {
  const [vault, setVault] = useState<
    { ref: VaultRef; tree: TreeNode } | undefined
  >(() =>
    initialVault
      ? {
          ref: initialVault,
          tree: { name: "", path: "", kind: "folder", children: [] },
        }
      : undefined,
  )
  const [vaultSettings, setVaultSettings] = useState<WorkspaceSettings>()
  // A joined vault's tree is still to be read.
  const [treeState, setTreeState] = useState<"loading" | "ready" | "failed">(
    initialVault ? "loading" : "ready",
  )
  const [error, setError] = useState<string>()
  const [draft, setOpenDraft] = useState<Draft>()
  // The open rows; the rest of the tree is closed, as all of it starts.
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set())
  // The entry the tree goes to after it was made, renamed or moved.
  const [target, setTarget] = useState<{ path: string }>()
  const [showTrash, setShowTrash] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  // A vault opened without saved settings offers a profile (issue #106).
  const [ownOffer, setOwnOffer] = useState(false)
  const offerProfile = offered ?? ownOffer
  const setOfferProfile = useCallback(
    (offer: boolean) => {
      setOwnOffer(offer)
      onOfferProfile?.(offer)
    },
    [onOfferProfile],
  )
  // A rename or move waiting on the link-rewrite preview dialog (issue #67).
  const [pending, setPending] = useState<PendingRewrite>()

  /** Opens or closes a row of the tree. */
  const toggleRow = useCallback((id: string, open: boolean) => {
    setOpened((current) => {
      if (current.has(id) === open) return current
      const next = new Set(current)
      if (open) next.add(id)
      else next.delete(id)
      return next
    })
  }, [])

  /** Opens a name field, and the row it is in; undefined closes it. */
  const setDraft = useCallback(
    (next: Draft | undefined) => {
      setOpenDraft(next)
      if (next?.action === "child") toggleRow(next.row, true)
      else if (next && next.action !== "rename") toggleRow(next.folder, true)
    },
    [toggleRow],
  )

  /** Keeps folders open, and goes to the entry, after a rename or move. */
  const entryMoved = useCallback((from: string, to: string) => {
    if (to !== from) setOpened((current) => movedIds(current, from, to))
    setTarget({ path: to })
  }, [])

  // What had the focus when the settings or the Trash last opened.
  const dialogOpener = useRef<Element | null>(null)
  /**
   * Where the focus goes as they close: back to it (`true`), or, when it was a
   * ribbon button and a resize to or from a phone's width made the ribbon
   * anew, to the button that took its place.
   */
  const dialogFocus = useCallback((): HTMLElement | true => {
    const opener = dialogOpener.current
    const label = opener?.isConnected
      ? null
      : opener?.getAttribute("aria-label")
    return (
      (label &&
        document.querySelector<HTMLElement>(
          `[data-ribbon] button[aria-label="${CSS.escape(label)}"]`,
        )) ||
      true
    )
  }, [])

  /** Closes the open vault, back to the vault picker. */
  const closeVault = useCallback(async () => {
    // Closing the note saves it into this vault while it is still the open
    // one, and closes its tabs: they belong to the vault going away.
    onVaultOpening?.(true)
    try {
      await onOpenNote(undefined)
      setVault(undefined)
      setVaultSettings(undefined)
      setDraft(undefined)
      setOpened(new Set())
      setShowTrash(false)
      setError(undefined)
      setShowSettings(false)
      setOfferProfile(false)
    } finally {
      onVaultOpening?.(false)
    }
  }, [onOpenNote, onVaultOpening, setDraft, setOfferProfile])

  /** Saves the browser vault as a zip, downloaded like any browser download. */
  const exportVault = useCallback(
    async (ref: VaultRef) => {
      try {
        const bytes = await client.exportVault?.()
        if (!bytes) return
        // A copy on a plain ArrayBuffer: a worker's bytes may be a view of
        // shared or WASM memory, which `Blob` does not take.
        const url = URL.createObjectURL(
          new Blob([new Uint8Array(bytes)], { type: "application/zip" }),
        )
        const link = document.createElement("a")
        link.href = url
        link.download = `${vaultName(ref)}.zip`
        document.body.append(link)
        link.click()
        link.remove()
        URL.revokeObjectURL(url)
        setError(undefined)
      } catch (cause) {
        setError(`The vault could not be exported: ${String(cause)}`)
      }
    },
    [client],
  )

  const refreshTree = useCallback(async () => {
    const tree = await client.tree()
    setVault((open) => open && { ...open, tree })
    setTreeState("ready")
  }, [client])

  /** Reads the tree again after it could not be read. */
  const retryTree = useCallback(() => {
    setTreeState("loading")
    refreshTree().catch(() => setTreeState("failed"))
  }, [refreshTree])

  // Hands the actions to whoever asked for them while a vault is open.
  useEffect(() => {
    if (!actionsRef) return
    actionsRef.current = vault
      ? {
          newNote: (documentType) => {
            if (!documentType) {
              setDraft({ action: "note", folder: root })
              return
            }
            // A type whose plugin is off cannot be created.
            const type = creatableNoteTypes(
              plugins,
              vaultSettings?.enabledPlugins,
            ).find((candidate) => candidate.id === documentType)
            if (type)
              setDraft({ action: "note", folder: root, documentType: type })
          },
          newFolder: () => setDraft({ action: "folder", folder: root }),
          refreshTree,
          showSettings: () => {
            dialogOpener.current = document.activeElement
            setShowSettings(true)
          },
          showTrash: () => {
            dialogOpener.current = document.activeElement
            setShowTrash(true)
          },
          ...(client.exportVault && vault.ref.kind === "browser"
            ? { exportVault: () => void exportVault(vault.ref) }
            : {}),
          switchVault: closeVault,
        }
      : undefined
    return () => {
      actionsRef.current = undefined
    }
  }, [
    actionsRef,
    vault,
    closeVault,
    client,
    exportVault,
    refreshTree,
    plugins,
    root,
    setDraft,
    vaultSettings?.enabledPlugins,
  ])

  // Extra instances join the vault the shared client already has open. The
  // permanent instance did the opening and settings propagation; this instance
  // only needs its own tree and document-type settings.
  useEffect(() => {
    if (!initialVault) return
    let current = true
    void client.tree().then(
      (tree) => {
        if (!current) return
        setVault((open) => open && { ...open, tree })
        setTreeState("ready")
      },
      () => {
        if (current) setTreeState("failed")
      },
    )
    void client.readSettings().then(
      (read) => {
        if (current) setVaultSettings(read)
      },
      () => {
        // As in the permanent tree, a settings read failure is non-fatal.
      },
    )
    return () => {
      current = false
    }
  }, [client, initialVault])

  // The watcher's sweep (issue #60): when the vault's storage changes
  // outside Rocky, re-read the tree so added, changed and deleted entries
  // show up.
  useEffect(() => {
    if (!vault || !client.watchVault) return
    return client.watchVault(() => void refreshTree())
  }, [client, vault, refreshTree])

  /** Runs the pending rename or move (issue #67), rewriting links when the
   * user chose to update them. Closing the dialog leaves it unrun. */
  async function finishPending(updateLinks: boolean) {
    const action = pending
    setPending(undefined)
    if (!action) return
    let landed: string | undefined
    try {
      landed = await action.run()
      if (updateLinks) await client.applyLinkRewrites(action.rewrites)
      setError(undefined)
    } catch (cause) {
      setError(
        `${displayNameOf(action.from)} could not be updated: ${String(cause)}`,
      )
    }
    await refreshTree()
    if (landed !== undefined) entryMoved(action.from, landed)
  }

  /** Removes a clone position, or sends a home note, file or folder to trash. */
  async function trash(node: TreeNode) {
    if (node.clone) {
      try {
        if (!node.cloneParent) throw new Error("the clone's parent is unknown")
        await client.removeClone(node.path, node.cloneParent)
        setError(undefined)
      } catch (cause) {
        setError(`${displayName(node)} could not be unlinked: ${String(cause)}`)
      }
      await refreshTree()
      return
    }
    try {
      await onBeforeTrash?.()
      await client.trash(node.path)
      onTrashed?.(node.path)
      setError(undefined)
    } catch (cause) {
      setError(`${displayName(node)} could not be deleted: ${String(cause)}`)
    }
    await refreshTree()
  }

  /** Moves the entry at `path` into `folder` ("" for the vault root). */
  async function moveNode(path: string, folder: string) {
    let landed: string | undefined
    try {
      await onBeforeMove?.()
      // Issue #67: preview the link rewrites the move would make. When
      // there are some, the dialog waits for the user's choice; closing it
      // aborts the move.
      const rewrites = await client.moveRewrites(path, folder)
      if (rewrites.length > 0) {
        setPending({
          rewrites,
          from: path,
          run: async () => {
            const to = await client.moveTo(path, folder)
            if (to !== path) onMoved?.(path, to)
            return to
          },
        })
        return
      }
      landed = await client.moveTo(path, folder)
      if (landed !== path) onMoved?.(path, landed)
      setError(undefined)
    } catch (cause) {
      const name = path.slice(path.lastIndexOf("/") + 1)
      setError(`${name} could not be moved: ${String(cause)}`)
    }
    await refreshTree()
    if (landed !== undefined) entryMoved(path, landed)
  }

  async function openVault(ref: VaultRef) {
    onVaultOpening?.(true)
    try {
      await client.openVault(ref)
      let tree = await client.tree()
      if (tree.children.length === 0 && ref.kind === "browser") {
        // A new browser vault starts with a note to try the editor on.
        // Folders on the device are left as they are.
        await client.writeNote("Welcome.typ", sampleNote)
        tree = await client.tree()
      }
      // Settings decide which files have plugin views. Apply them before the
      // tree becomes interactive so an Image-disabled vault never opens an
      // image tab while its settings are still arriving. A settings read
      // failure stays non-fatal, as it was when this read happened in the
      // background.
      const settings = await client.readSettings().catch(() => undefined)
      if (settings) {
        setVaultSettings(settings)
        onSettingsChanged?.(settings)
      }
      // A vault without saved settings is being opened for the first time.
      const fresh = !(await client.hasSettings().catch(() => true))
      await onVaultOpen?.(ref, settings)
      setVault({ ref, tree })
      setTreeState("ready")
      setOfferProfile(fresh)
      setError(undefined)
    } catch (cause) {
      setError(`The vault could not be opened: ${String(cause)}`)
    } finally {
      onVaultOpening?.(false)
    }
  }

  /** Applies saved settings to the editor and refreshes name warnings. */
  async function settingsSaved(settings: WorkspaceSettings) {
    setVaultSettings(settings)
    onSettingsChanged?.(settings)
    const tree = await client.tree()
    setVault((open) => open && { ...open, tree })
  }

  /**
   * Writes the picked profile's settings once; closing the dialog instead
   * saves the settings as they are. Either way the vault has settings from
   * now on, and nothing records which profile it was (issue #106).
   */
  async function chooseProfile(profile: Profile | undefined) {
    setOfferProfile(false)
    try {
      const current = vaultSettings ?? (await client.readSettings())
      const next = profile ? applyProfile(current, profile) : current
      await client.writeSettings(next)
      await settingsSaved(next)
    } catch (cause) {
      setError(`The profile could not be applied: ${String(cause)}`)
    }
  }

  /** Opens the note at `path` in its plugin's editor when it is not a Typst
   * note (a Markdown note, say); false when it is one. */
  function openInPlugin(path: string): boolean {
    const documentType = documentTypeAt(BUILT_IN_PLUGINS, path)
    if (
      documentType?.note &&
      pluginEnabled(vaultSettings?.enabledPlugins, documentType.pluginId) &&
      onOpenPluginFile
    ) {
      onOpenPluginFile(
        { path, name: path.slice(path.lastIndexOf("/") + 1) },
        documentType.pluginId,
        documentType.id,
      )
      return true
    }
    return false
  }

  /** Opens a note, or a folder's folder note (ADR-0022). */
  async function openNote(node: TreeNode) {
    const path = node.folderNote ?? node.path
    if (openInPlugin(path)) {
      setError(undefined)
      return
    }
    try {
      const text = await client.readNote(path)
      onOpenNote({ path, name: noteName(node.name), text })
    } catch (cause) {
      setError(`The note could not be opened: ${String(cause)}`)
    }
  }

  /** Opens a non-note file in its enabled plugin view or system application. */
  async function openFile(node: TreeNode) {
    if (onOpenInternetShortcut && isInternetShortcut(node.path)) {
      setError(undefined)
      await onOpenInternetShortcut(node.path)
      return
    }
    const documentType = documentTypeAt(plugins, node.path, (id) =>
      pluginEnabled(vaultSettings?.enabledPlugins, id),
    )
    if (documentType && onOpenPluginFile) {
      onOpenPluginFile(
        { path: node.path, name: node.name },
        documentType.pluginId,
        documentType.id,
      )
      setError(undefined)
      return
    }
    try {
      await client.openFile?.(node.path)
      setError(undefined)
    } catch (cause) {
      setError(`${displayName(node)} could not be opened: ${String(cause)}`)
    }
  }

  /** Applies the name typed for `draft`; throws when it is refused. */
  async function submit(asked: Draft, name: string) {
    let made: { from?: string; to: string } | undefined
    switch (asked.action) {
      case "note": {
        const path = await client.createNote(
          asked.folder,
          name,
          asked.documentType?.id,
        )
        onNoteCreated?.(path)
        if (!openInPlugin(path)) onOpenNote({ path, name, text: "" })
        made = { to: path }
        break
      }
      case "folder":
        made = { to: await client.createFolder(asked.folder, name) }
        break
      case "child": {
        // The parent may move (`X.typ` to `X/X.typ`): save its edits first.
        await onBeforeRename?.()
        const { path, parent } = await client.createChildNote(
          asked.parent,
          name,
        )
        if (parent !== asked.parent) onRenamed?.(asked.parent, parent)
        // The parent's row may now be its folder's, which starts closed.
        toggleRow(parentFolder(path), true)
        onNoteCreated?.(path)
        if (!openInPlugin(path)) onOpenNote({ path, name, text: "" })
        made = { to: path }
        break
      }
      case "rename": {
        await onBeforeRename?.()
        const from = asked.node.path
        // Issue #67: preview the link rewrites the rename would make. When
        // there are some, the dialog waits for the user's choice; closing it
        // aborts the rename.
        const rewrites = await client.renameRewrites(from, name)
        if (rewrites.length > 0) {
          setPending({
            rewrites,
            from,
            run: async () => {
              const to = await client.rename(from, name)
              if (to !== from) onRenamed?.(from, to)
              return to
            },
          })
          break
        }
        const to = await client.rename(from, name)
        if (to !== from) onRenamed?.(from, to)
        made = { from, to }
        break
      }
    }
    // The field stays until the tree has the new name, so the old one never
    // shows again in between.
    try {
      if (made) await refreshTree()
    } finally {
      setDraft(undefined)
    }
    if (made) entryMoved(made.from ?? made.to, made.to)
  }

  return {
    vault,
    settings: vaultSettings,
    error,
    setError,
    draft,
    setDraft,
    showTrash,
    setShowTrash,
    showSettings,
    setShowSettings,
    offerProfile,
    chooseProfile,
    treeState,
    retryTree,
    opened,
    setOpened,
    toggleRow,
    target,
    pending,
    setPending,
    dialogFocus,
    closeVault,
    exportVault,
    refreshTree,
    finishPending,
    trash,
    moveNode,
    openVault,
    settingsSaved,
    openNote,
    openFile,
    submit,
  }
}

export function noteName(fileName: string): string {
  return fileName.replace(/\.(typ|md)$/, "")
}

/** An entry by its path: a note by its note name, anything else by its
 * file or folder name. */
export function displayNameOf(path: string): string {
  return noteName(path.slice(path.lastIndexOf("/") + 1))
}

/** A note by its note name, anything else by its file or folder name. */
export function displayName(node: TreeNode): string {
  return node.kind === "note" ? noteName(node.name) : node.name
}
