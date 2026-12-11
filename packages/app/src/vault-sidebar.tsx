import {
  type Client,
  type LinkRewrite,
  type TreeNode,
  type VaultRef,
  type WorkspaceSettings,
  vaultName,
} from "@rocky/client"
import { ROCKY_DRAG_PATH_TYPE } from "@rocky/editor"
import { Button } from "@rocky/ui/components/button"
import { AppDialog } from "@rocky/ui/components/dialog"
import {
  DownloadIcon,
  FileIcon,
  FilePlusIcon,
  FileTextIcon,
  FolderIcon,
  FolderPlusIcon,
  PencilIcon,
  SettingsIcon,
  Trash2Icon,
  TrashIcon,
  TriangleAlertIcon,
  UnlinkIcon,
} from "lucide-react"
import {
  type ReactNode,
  useCallback,
  useEffect,
  useState,
  type RefObject,
} from "react"

import sampleNote from "./sample-note.typ?raw"
import { TrashView } from "./trash-view.tsx"
import { VaultPicker } from "./vault-picker.tsx"
import { WorkspaceSettingsPanel } from "./workspace-settings.tsx"

/** A note opened from the vault, with its text as it was read. */
export type OpenedNote = { path: string; name: string; text: string }

/** What the sidebar can be asked to do from outside, such as by the
 * empty main zone's shortcuts. */
export type SidebarActions = {
  /** Opens the new note's name field in the tree. */
  newNote: () => void
  /** Opens the new folder's name field in the tree. */
  newFolder: () => void
  /** Opens the workspace settings dialog. */
  showSettings: () => void
  /** Opens the Trash dialog. */
  showTrash: () => void
  /** Exports a browser vault, where that transport supports it. */
  exportVault?: () => void
  /** Closes the open vault, back to the vault picker. */
  switchVault: () => void
}

export type VaultSidebarProps = {
  client: Client
  /** Asks the user for a vault to open (see `VaultPicker`). */
  pickVault?: () => Promise<VaultRef | undefined>
  /** What the button that calls `pickVault` says. */
  pickVaultLabel?: string
  /** Offers the browser vault next to `pickVault` (see `VaultPicker`). */
  offerBrowserVault?: boolean
  /** Opens a note, or closes the open one (undefined). */
  onOpenNote: (note: OpenedNote | undefined) => void
  /**
   * Runs before a note or folder is renamed, so the open note's unsaved
   * edits reach its old path first.
   */
  onBeforeRename?: () => Promise<void>
  /** A note or folder was renamed from `from` to `to`. */
  onRenamed?: (from: string, to: string) => void
  /**
   * Runs before a note, file or folder is moved into another folder, so
   * the open note's unsaved edits reach its old path first.
   */
  onBeforeMove?: () => Promise<void>
  /** A note, file or folder was moved from `from` to `to`. */
  onMoved?: (from: string, to: string) => void
  /**
   * Runs before a note, file or folder is deleted, so the open note's
   * unsaved edits reach it before it goes to the trash.
   */
  onBeforeTrash?: () => Promise<void>
  /** The note, file or folder at `path` went to the trash. */
  onTrashed?: (path: string) => void
  /** Receives the sidebar's actions while a vault is open (see
   * `SidebarActions`), so shortcuts outside can invoke them. */
  actionsRef?: RefObject<SidebarActions | undefined>
  /** The open vault's settings were read or changed (the `[[` picker habit
   * and link targets reach the editor through them). */
  onSettingsChanged?: (settings: WorkspaceSettings) => void
}

/** What the name field is open for. */
type Draft =
  | { action: "note" | "folder"; folder: string }
  /** A child note under a note (ADR-0025). */
  | { action: "child"; parent: string }
  | { action: "rename"; node: TreeNode }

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

/** The open vault's folder tree, or a way to open a vault. */
export function VaultSidebar({
  client,
  pickVault,
  pickVaultLabel,
  offerBrowserVault,
  onOpenNote,
  onBeforeRename,
  onRenamed,
  onBeforeMove,
  onMoved,
  onBeforeTrash,
  onTrashed,
  actionsRef,
  onSettingsChanged,
}: VaultSidebarProps) {
  const [vault, setVault] = useState<{ ref: VaultRef; tree: TreeNode }>()
  const [error, setError] = useState<string>()
  const [draft, setDraft] = useState<Draft>()
  const [showTrash, setShowTrash] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  // Drag-and-drop in the tree: the path picked up and the folder it hovers.
  const [dragging, setDragging] = useState<string>()
  const [dropTarget, setDropTarget] = useState<string>()
  // A rename or move waiting on the link-rewrite preview dialog (issue #67).
  const [pending, setPending] = useState<PendingRewrite>()

  /** Closes the open vault, back to the vault picker. */
  const closeVault = useCallback(() => {
    // Closing the note saves it into this vault while it is still the open
    // one, and closes its tabs: they belong to the vault going away.
    onOpenNote(undefined)
    setVault(undefined)
    setDraft(undefined)
    setShowTrash(false)
    setError(undefined)
    setShowSettings(false)
  }, [onOpenNote])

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

  // Hands the actions to whoever asked for them while a vault is open.
  useEffect(() => {
    if (!actionsRef) return
    actionsRef.current = vault
      ? {
          newNote: () => setDraft({ action: "note", folder: "" }),
          newFolder: () => setDraft({ action: "folder", folder: "" }),
          showSettings: () => setShowSettings(true),
          showTrash: () => setShowTrash(true),
          ...(client.exportVault && vault.ref.kind === "browser"
            ? { exportVault: () => void exportVault(vault.ref) }
            : {}),
          switchVault: closeVault,
        }
      : undefined
    return () => {
      actionsRef.current = undefined
    }
  }, [actionsRef, vault, closeVault, client, exportVault])

  const refreshTree = useCallback(async () => {
    const tree = await client.tree()
    setVault((open) => open && { ...open, tree })
  }, [client])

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
    try {
      await action.run()
      if (updateLinks) await client.applyLinkRewrites(action.rewrites)
      setError(undefined)
    } catch (cause) {
      setError(
        `${displayNameOf(action.from)} could not be updated: ${String(cause)}`,
      )
    }
    await refreshTree()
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
    setDragging(undefined)
    setDropTarget(undefined)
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
      const to = await client.moveTo(path, folder)
      if (to !== path) onMoved?.(path, to)
      setError(undefined)
    } catch (cause) {
      const name = path.slice(path.lastIndexOf("/") + 1)
      setError(`${name} could not be moved: ${String(cause)}`)
    }
    await refreshTree()
  }

  async function openVault(ref: VaultRef) {
    try {
      await client.openVault(ref)
      let opened = await client.tree()
      if (opened.children.length === 0 && ref.kind === "browser") {
        // A new browser vault starts with a note to try the editor on.
        // Folders on the device are left as they are.
        await client.writeNote("Welcome.typ", sampleNote)
        opened = await client.tree()
      }
      setVault({ ref, tree: opened })
      setError(undefined)
      // The vault's settings decide how the editor behaves (the `[[` picker
      // habit above all); hand them on so the editor follows this vault.
      void client.readSettings().then(
        (settings) => onSettingsChanged?.(settings),
        () => {},
      )
    } catch (cause) {
      setError(`The vault could not be opened: ${String(cause)}`)
    }
  }

  /** Opens a note, or a folder's folder note (ADR-0022). */
  async function openNote(node: TreeNode) {
    const path = node.folderNote ?? node.path
    try {
      const text = await client.readNote(path)
      onOpenNote({ path, name: noteName(node.name), text })
    } catch (cause) {
      setError(`The note could not be opened: ${String(cause)}`)
    }
  }

  /** Opens a non-note file in its system application (issue #78). */
  async function openFile(node: TreeNode) {
    try {
      await client.openFile?.(node.path)
      setError(undefined)
    } catch (cause) {
      setError(`${displayName(node)} could not be opened: ${String(cause)}`)
    }
  }

  /** Applies the name typed for `draft`; throws when it is refused. */
  async function submit(target: Draft, name: string) {
    switch (target.action) {
      case "note": {
        const path = await client.createNote(target.folder, name)
        onOpenNote({ path, name, text: "" })
        break
      }
      case "folder":
        await client.createFolder(target.folder, name)
        break
      case "child": {
        // The parent may move (`X.typ` to `X/X.typ`): save its edits first.
        await onBeforeRename?.()
        const { path, parent } = await client.createChildNote(target.parent, name)
        if (parent !== target.parent) onRenamed?.(target.parent, parent)
        onOpenNote({ path, name, text: "" })
        break
      }
      case "rename": {
        await onBeforeRename?.()
        const from = target.node.path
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
        break
      }
    }
    setDraft(undefined)
    await refreshTree()
  }

  const field = (target: Draft) => (
    <NameField
      key={
        target.action === "rename"
          ? target.node.path
          : target.action === "child"
            ? `child:${target.parent}`
            : target.action
      }
      label={fieldLabel(target)}
      initial={target.action === "rename" ? displayName(target.node) : ""}
      onSubmit={(name) => submit(target, name)}
      onCancel={() => setDraft(undefined)}
    />
  )

  return (
    <nav
      aria-label="Vault"
      className="w-64 shrink-0 overflow-y-auto border-r p-2 text-sm"
    >
      {error && (
        <p role="alert" className="text-destructive px-2 py-1">
          {error}
        </p>
      )}
      {vault ? (
        <>
          <div className="flex items-center justify-between gap-2 px-2 pb-1">
            <h2 className="truncate font-medium">{vaultName(vault.ref)}</h2>
            <Button variant="ghost" size="sm" onClick={closeVault}>
              Switch vault
            </Button>
          </div>
          {vault.ref.kind === "browser" && (
            <div className="border-border bg-muted/50 mx-2 mb-1 flex flex-col gap-1.5 rounded-md border p-2 text-xs">
              <p className="flex items-start gap-1.5">
                <TriangleAlertIcon
                  className="mt-0.5 size-4 shrink-0"
                  aria-hidden
                />
                <span>
                  This vault's files live inside this browser, on this device
                  only. They are lost when the browser's storage is cleared;
                  export a copy to keep them.
                </span>
              </p>
              {client.exportVault && (
                <Button
                  variant="outline"
                  size="sm"
                  className="self-start"
                  onClick={() => void exportVault(vault.ref)}
                >
                  <DownloadIcon aria-hidden />
                  Export vault
                </Button>
              )}
            </div>
          )}
          <div className="flex justify-end gap-0.5 pb-1">
            <ActionButton
              label="Workspace settings"
              onClick={() => setShowSettings(true)}
            >
              <SettingsIcon />
            </ActionButton>
            <ActionButton
              label="New note"
              onClick={() => setDraft({ action: "note", folder: "" })}
            >
              <FilePlusIcon />
            </ActionButton>
            <ActionButton
              label="New folder"
              onClick={() => setDraft({ action: "folder", folder: "" })}
            >
              <FolderPlusIcon />
            </ActionButton>
            <ActionButton label="Trash" onClick={() => setShowTrash(true)}>
              <TrashIcon />
            </ActionButton>
          </div>
          <AppDialog
            open={showSettings}
            onOpenChange={setShowSettings}
            title="Workspace settings"
          >
            <WorkspaceSettingsPanel
              client={client}
              onSaved={async (settings) => {
                onSettingsChanged?.(settings)
                const tree = await client.tree()
                setVault((open) => open && { ...open, tree })
              }}
            />
          </AppDialog>
          <AppDialog open={showTrash} onOpenChange={setShowTrash} title="Trash">
            <TrashView client={client} onRestored={() => void refreshTree()} />
          </AppDialog>
          <AppDialog
            open={pending !== undefined}
            onOpenChange={(open) => {
              // Closing the dialog aborts the operation: nothing is renamed
              // or moved (issue #67).
              if (!open) setPending(undefined)
            }}
            title="Update links?"
          >
            {pending && (
              <>
                <p>
                  These links point at {displayNameOf(pending.from)}, which is
                  being renamed or moved:
                </p>
                <ul className="max-h-40 list-disc overflow-y-auto pl-5">
                  {pending.rewrites.map((rewrite, index) => (
                    <li key={index}>
                      {`${noteName(rewrite.note)}: rocky:${rewrite.oldTarget} → rocky:${rewrite.newTarget}`}
                    </li>
                  ))}
                </ul>
                <div className="flex justify-end gap-2">
                  <Button
                    variant="outline"
                    onClick={() => void finishPending(false)}
                  >
                    {"Don't update"}
                  </Button>
                  <Button onClick={() => void finishPending(true)}>
                    Update links
                  </Button>
                </div>
              </>
            )}
          </AppDialog>
          {(draft?.action === "note" || draft?.action === "folder") &&
            draft.folder === "" && <div className="pb-0.5">{field(draft)}</div>}
          <TreeList
            nodes={vault.tree.children}
            draft={draft}
            field={field}
            onDraft={setDraft}
            onOpenNote={openNote}
            onOpenFile={
              client.openFile ? (node) => void openFile(node) : undefined
            }
            onTrash={(node) => void trash(node)}
            onMove={(path, folder) => void moveNode(path, folder)}
            dragging={dragging}
            dropTarget={dropTarget}
            onDragStartNode={setDragging}
            onDragEndNode={() => {
              setDragging(undefined)
              setDropTarget(undefined)
            }}
            onDragOverFolder={setDropTarget}
          />
        </>
      ) : (
        <VaultPicker
          client={client}
          pickVault={pickVault}
          pickVaultLabel={pickVaultLabel}
          offerBrowserVault={offerBrowserVault}
          onOpen={(ref) => void openVault(ref)}
          onError={setError}
        />
      )}
    </nav>
  )
}

function noteName(fileName: string): string {
  return fileName.replace(/\.typ$/, "")
}

/** An entry by its path: a note by its note name, anything else by its
 * file or folder name. */
function displayNameOf(path: string): string {
  return noteName(path.slice(path.lastIndexOf("/") + 1))
}

/** A note by its note name, anything else by its file or folder name. */
function displayName(node: TreeNode): string {
  return node.kind === "note" ? noteName(node.name) : node.name
}

function fieldLabel(draft: Draft): string {
  switch (draft.action) {
    case "note":
    case "child":
      return "Note name"
    case "folder":
      return "Folder name"
    case "rename":
      return `New name for ${displayName(draft.node)}`
  }
}

type TreeListProps = {
  nodes: TreeNode[]
  draft: Draft | undefined
  field: (draft: Draft) => ReactNode
  onDraft: (draft: Draft) => void
  onOpenNote: (node: TreeNode) => void
  /** Opens a non-note file where the transport has a system application. */
  onOpenFile: ((node: TreeNode) => void) | undefined
  onTrash: (node: TreeNode) => void
  /** Moves the entry at `path` into the folder `folder`. */
  onMove: (path: string, folder: string) => void
  /** The path picked up by a drag, undefined when nothing is dragged. */
  dragging: string | undefined
  /** The folder a drag hovers, marked as the drop target. */
  dropTarget: string | undefined
  /** A row was picked up by a drag. */
  onDragStartNode: (path: string) => void
  /** The drag ended, wherever it was dropped. */
  onDragEndNode: () => void
  /** The pointer moved over (`undefined` when off) the folder `path`. */
  onDragOverFolder: (path: string | undefined) => void
}

function TreeList({
  nodes,
  draft,
  field,
  onDraft,
  onOpenNote,
  onOpenFile,
  onTrash,
  onMove,
  dragging,
  dropTarget,
  onDragStartNode,
  onDragEndNode,
  onDragOverFolder,
}: TreeListProps) {
  // A transport that can open files (desktop) shows them; the web keeps them
  // in the core tree for links and embeds but hides them here (issue #78).
  // Folders are never filtered, including those containing only files.
  const visibleNodes = onOpenFile
    ? nodes
    : nodes.filter((node) => node.kind !== "file")
  return (
    <ul className="flex flex-col gap-0.5">
      {visibleNodes.map((node) => {
        const name = displayName(node)
        const renaming =
          draft?.action === "rename" && draft.node.path === node.path
        const creatingHere =
          ((draft?.action === "note" || draft?.action === "folder") &&
            node.kind === "folder" &&
            draft.folder === node.path) ||
          (draft?.action === "child" && draft.parent === node.path)
        const rename =
          node.kind === "file" ? null : (
            <ActionButton
              label={`Rename ${name}`}
              onClick={() => onDraft({ action: "rename", node })}
            >
              <PencilIcon />
            </ActionButton>
          )
        return (
          <li key={`${node.cloneParent ?? ""}:${node.path}`}>
            {renaming ? (
              field(draft)
            ) : (
              <div
                data-path={node.path}
                data-clone-parent={node.cloneParent}
                draggable={!node.clone}
                onDragStart={(event) => {
                  if (node.clone) return
                  event.dataTransfer.setData(ROCKY_DRAG_PATH_TYPE, node.path)
                  // The drag serves two drops: moving the item onto a folder
                  // and linking to it in the editor, which answers with its
                  // own drop effect (issue #64). The browser only honours
                  // effects the source allows, so both are allowed here.
                  event.dataTransfer.effectAllowed = "linkMove"
                  onDragStartNode(node.path)
                }}
                onDragEnd={onDragEndNode}
                onDragOver={(event) => {
                  if (node.kind !== "folder") return
                  event.preventDefault()
                  event.dataTransfer.dropEffect = "move"
                  onDragOverFolder(node.path)
                }}
                onDragLeave={(event) => {
                  if (
                    !(event.relatedTarget instanceof Node) ||
                    !event.currentTarget.contains(event.relatedTarget)
                  ) {
                    onDragOverFolder(undefined)
                  }
                }}
                onDrop={(event) => {
                  if (node.kind !== "folder") return
                  event.preventDefault()
                  const path = event.dataTransfer.getData(ROCKY_DRAG_PATH_TYPE)
                  if (path) onMove(path, node.path)
                }}
                className={`group hover:bg-muted/50 flex items-center gap-1 rounded-md pr-1 ${
                  dragging === node.path ? "opacity-60" : ""
                } ${
                  dropTarget === node.path &&
                  node.kind === "folder" &&
                  dragging !== node.path
                    ? "bg-accent ring-1 ring-primary/40 ring-inset"
                    : ""
                }`}
              >
                {node.kind === "note" ||
                node.folderNote ||
                (node.kind === "file" && onOpenFile) ? (
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1 text-left"
                    onClick={() =>
                      node.kind === "file"
                        ? onOpenFile?.(node)
                        : onOpenNote(node)
                    }
                  >
                    {node.kind === "folder" ? (
                      <FolderIcon className="size-4 shrink-0" aria-hidden />
                    ) : node.kind === "file" ? (
                      <FileIcon className="size-4 shrink-0" aria-hidden />
                    ) : (
                      <FileTextIcon className="size-4 shrink-0" aria-hidden />
                    )}
                    <span className="truncate">{name}</span>
                  </button>
                ) : (
                  <span className="text-muted-foreground flex min-w-0 flex-1 items-center gap-2 px-2 py-1">
                    {node.kind === "folder" ? (
                      <FolderIcon className="size-4 shrink-0" aria-hidden />
                    ) : (
                      <FileIcon className="size-4 shrink-0" aria-hidden />
                    )}
                    <span className="truncate">{name}</span>
                  </span>
                )}
                {node.clone && (
                  <span
                    className="border-border text-muted-foreground shrink-0 rounded border px-1 text-xs"
                    title="Extra tree position from the note's parents property; the note still has one home file"
                  >
                    Clone
                  </span>
                )}
                {node.nameProblem && (
                  <span
                    title={`This name breaks the note-name rules: ${node.nameProblem}. Rename it.`}
                    className="text-destructive shrink-0"
                  >
                    <TriangleAlertIcon
                      className="size-4"
                      aria-hidden={false}
                      aria-label={`This name breaks the note-name rules: ${node.nameProblem}`}
                    />
                  </span>
                )}
                {node.sameName && node.sameName.length > 0 && (
                  <SameNameWarning name={name} others={node.sameName} />
                )}
                <div className="flex opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
                  {node.kind === "folder" && (
                    <>
                      <ActionButton
                        label={`New note in ${name}`}
                        onClick={() =>
                          onDraft({ action: "note", folder: node.path })
                        }
                      >
                        <FilePlusIcon />
                      </ActionButton>
                      <ActionButton
                        label={`New folder in ${name}`}
                        onClick={() =>
                          onDraft({ action: "folder", folder: node.path })
                        }
                      >
                        <FolderPlusIcon />
                      </ActionButton>
                    </>
                  )}
                  {node.kind === "note" && (
                    <ActionButton
                      label={`New note in ${name}`}
                      onClick={() =>
                        onDraft({ action: "child", parent: node.path })
                      }
                    >
                      <FilePlusIcon />
                    </ActionButton>
                  )}
                  {rename}
                  {node.clone ? (
                    <ActionButton
                      label={`Remove clone ${name}`}
                      onClick={() => onTrash(node)}
                    >
                      <UnlinkIcon />
                    </ActionButton>
                  ) : (
                    <ActionButton
                      label={`Delete ${name}`}
                      onClick={() => onTrash(node)}
                    >
                      <Trash2Icon />
                    </ActionButton>
                  )}
                </div>
              </div>
            )}
            {(creatingHere || node.children.length > 0) && (
              <div className="pl-4">
                {creatingHere && <div className="pb-0.5">{field(draft)}</div>}
                {node.children.length > 0 && (
                  <TreeList
                    nodes={node.children}
                    draft={draft}
                    field={field}
                    onDraft={onDraft}
                    onOpenNote={onOpenNote}
                    onOpenFile={onOpenFile}
                    onTrash={onTrash}
                    onMove={onMove}
                    dragging={dragging}
                    dropTarget={dropTarget}
                    onDragStartNode={onDragStartNode}
                    onDragEndNode={onDragEndNode}
                    onDragOverFolder={onDragOverFolder}
                  />
                )}
              </div>
            )}
          </li>
        )
      })}
    </ul>
  )
}

/** Flags a note whose name other notes share: links to it are ambiguous. */
function SameNameWarning({ name, others }: { name: string; others: string[] }) {
  const warning = `Other notes are also named "${name}" (${others.join(", ")}), so links to "${name}" are ambiguous`
  return (
    <span title={warning} className="text-muted-foreground shrink-0">
      <TriangleAlertIcon
        className="size-4"
        aria-hidden={false}
        aria-label={warning}
      />
    </span>
  )
}

function ActionButton({
  label,
  onClick,
  children,
}: {
  label: string
  onClick: () => void
  children: ReactNode
}) {
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      {children}
    </Button>
  )
}

type NameFieldProps = {
  label: string
  initial: string
  /** Applies the name; a rejection is shown and the field stays open. */
  onSubmit: (name: string) => Promise<void>
  onCancel: () => void
}

/**
 * A name typed in place in the tree. Enter applies it, Escape (or leaving
 * the field) cancels, keeping the old name.
 */
function NameField({ label, initial, onSubmit, onCancel }: NameFieldProps) {
  const [name, setName] = useState(initial)
  const [problem, setProblem] = useState<string>()
  const [busy, setBusy] = useState(false)

  async function apply() {
    setBusy(true)
    try {
      await onSubmit(name)
    } catch (cause) {
      setProblem(cause instanceof Error ? cause.message : String(cause))
      setBusy(false)
    }
  }

  return (
    <form
      className="flex flex-col gap-1 px-1 py-0.5"
      onSubmit={(event) => {
        event.preventDefault()
        void apply()
      }}
    >
      <input
        aria-label={label}
        aria-invalid={problem !== undefined}
        // Opened by a click on purpose, so the name can be typed right away.
        // oxlint-disable-next-line jsx-a11y/no-autofocus
        autoFocus
        value={name}
        readOnly={busy}
        onChange={(event) => {
          setName(event.target.value)
          setProblem(undefined)
        }}
        onFocus={(event) => event.target.select()}
        onKeyDown={(event) => {
          if (event.key === "Escape") onCancel()
        }}
        onBlur={() => {
          if (!busy) onCancel()
        }}
        className="border-input focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:border-destructive w-full rounded-md border bg-transparent px-2 py-1 outline-none focus-visible:ring-3"
      />
      {problem && (
        <p role="alert" className="text-destructive px-1 text-xs">
          {problem}
        </p>
      )}
    </form>
  )
}
